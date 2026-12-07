import fs from 'node:fs';
import path from 'node:path';
import type { HardwareSemanticGraph, HsgSchematicPin } from '../parser/types.ts';
import type { EnrichedComponent } from '../specs/enricher.ts';
import type { AuditOptions, InferredRail } from './types.ts';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function isGroundNetName(netName: string): boolean {
  return /^(GND|AGND|DGND|PGND|VSS|GNDD|GNDA|EARTH)$/i.test(netName.trim());
}

export function matchesPinList(pin: HsgSchematicPin, candidates: string[]): boolean {
  const num = pin.pinNumber.trim().toUpperCase();
  const name = pin.pinName.trim().toUpperCase();
  for (const cand of candidates) {
    const c = cand.trim().toUpperCase();
    if (num === c || name === c) return true;
  }
  return false;
}

export function findComponentPin(
  comp: EnrichedComponent,
  candidates: string[],
): HsgSchematicPin | undefined {
  const pins = comp.source.schematic?.pins ?? [];
  return pins.find((p) => matchesPinList(p, candidates));
}

export function loadProjectAuditConfig(projectDir: string): AuditOptions {
  if (!projectDir) return {};
  const cfgPath = path.join(projectDir, 'circuitguard.config.json');
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as AuditOptions;
    return raw ?? {};
  } catch {
    return {};
  }
}

export function mergeAuditOptions(projectDir: string, options?: AuditOptions): AuditOptions {
  const diskCfg = loadProjectAuditConfig(projectDir);
  return {
    netVoltagesV: { ...(diskCfg.netVoltagesV ?? {}), ...(options?.netVoltagesV ?? {}) },
    netCurrentsA: { ...(diskCfg.netCurrentsA ?? {}), ...(options?.netCurrentsA ?? {}) },
    minPowerTrackWidthMil: options?.minPowerTrackWidthMil ?? diskCfg.minPowerTrackWidthMil,
    maxDecouplingDistanceMm: options?.maxDecouplingDistanceMm ?? diskCfg.maxDecouplingDistanceMm,
  };
}

function getOrInitRail(rails: Record<string, InferredRail>, net: string): InferredRail {
  if (!rails[net]) {
    const isGround = isGroundNetName(net);
    rails[net] = {
      net,
      voltageV: isGround ? 0 : null,
      isGround,
      isSupplyRail: false,
      estimatedCurrentA: null,
      sourceDescription: isGround ? 'Ground reference' : 'Unclassified net',
    };
  }
  return rails[net];
}

function setRail(
  rails: Record<string, InferredRail>,
  net: string,
  voltageV: number,
  sourceDescription: string,
  isSupplyRail = true,
): void {
  if (!net || isGroundNetName(net)) return;
  const r = getOrInitRail(rails, net);
  r.voltageV = round4(voltageV);
  r.isSupplyRail = isSupplyRail;
  r.sourceDescription = sourceDescription;
}

/**
 * Infer nominal DC voltages, supply rail flags, feedback setpoints, and branch currents
 * across the schematic connectivity graph.
 */
export function inferPowerRails(
  hsg: HardwareSemanticGraph,
  enriched: EnrichedComponent[],
  options?: AuditOptions,
): Record<string, InferredRail> {
  const rails: Record<string, InferredRail> = {};
  const mergedOpts = mergeAuditOptions(hsg.projectDir, options);

  for (const net of hsg.netList) {
    getOrInitRail(rails, net.name);
  }

  // 1. Seed net names with unambiguous voltage encodings
  const SIGNAL_SUFFIX_RE = /_(EN|PG|FAULT|SENSE|DET|ADC|FB|CTRL|STAT|IRQ|INT|RST|GOOD)$/i;
  for (const net of hsg.netList) {
    const n = net.name.trim();
    if (isGroundNetName(n)) {
      rails[n].voltageV = 0;
      rails[n].isGround = true;
      rails[n].isSupplyRail = false;
    } else if (SIGNAL_SUFFIX_RE.test(n)) {
      continue;
    } else if (/^(\+?12V|VIN_?12V|VCC_?12V)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 12.0, `Inferred from rail name ${n}`);
    } else if (/^(\+?5V|VBUS|VBUS_?5V|VIN_?RAW_?5V|VCC_?5V|VDD_?5V|SYS_?5V)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 5.0, `Inferred from rail name ${n}`);
    } else if (/^(\+?3V3|\+?3\.3V|VCC_?3V3|VDD_?3V3)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 3.3, `Inferred from rail name ${n}`);
    } else if (/^(\+?2V5|\+?2\.5V|VCC_?2V5|VDD_?2V5)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 2.5, `Inferred from rail name ${n}`);
    } else if (/^(\+?1V8|\+?1\.8V|VCC_?1V8|VDD_?1V8)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 1.8, `Inferred from rail name ${n}`);
    } else if (/^(\+?1V2|\+?1\.2V|VCC_?1V2|VDD_?1V2)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 1.2, `Inferred from rail name ${n}`);
    } else if (/^(VBAT|LI_?BAT|BAT\+)(_[A-Z0-9]+)*$/i.test(n)) {
      setRail(rails, n, 4.2, `Inferred from Li-ion battery rail ${n}`);
    }
  }

  // 2. USB Type-C VBUS pins
  for (const comp of enriched) {
    if (comp.datasheetSpec?.kind === 'usb_typec') {
      for (const pin of comp.source.schematic?.pins ?? []) {
        if (matchesPinList(pin, comp.datasheetSpec.vbusPins) && pin.net && !isGroundNetName(pin.net)) {
          setRail(
            rails,
            pin.net,
            comp.datasheetSpec.vbusNominalV,
            `USB Type-C ${comp.designator} VBUS`,
          );
        }
      }
    }
  }

  // Build quick net -> resistors & inductors lookup for feedback/charger solving
  const resistors = enriched.filter((c) => c.category === 'resistor' && c.resistanceOhms !== null);
  const inductors = enriched.filter((c) => c.category === 'inductor');

  const getTwoPinNets = (c: EnrichedComponent): [string, string] | null => {
    const pins = c.source.schematic?.pins ?? [];
    if (pins.length < 2) return null;
    const n1 = pins[0].net;
    const n2 = pins[1].net;
    if (!n1 || !n2 || n1 === n2) return null;
    return [n1, n2];
  };

  // 3. Fixed regulators & Battery Chargers
  for (const comp of enriched) {
    const spec = comp.datasheetSpec;
    if (!spec) continue;

    if (spec.kind === 'regulator_fixed') {
      const outPin = findComponentPin(comp, spec.voutPins);
      if (outPin?.net && !isGroundNetName(outPin.net)) {
        setRail(rails, outPin.net, spec.voutV, `${comp.designator} (${spec.partFamily}) VOUT`);
      }
    } else if (spec.kind === 'charger') {
      const batPin = findComponentPin(comp, spec.batPins);
      if (batPin?.net && !isGroundNetName(batPin.net)) {
        setRail(rails, batPin.net, spec.vbatV, `${comp.designator} (${spec.partFamily}) BAT`);
      }
      const progPin = findComponentPin(comp, spec.progPins);
      const vinPin = findComponentPin(comp, spec.vinPins);
      if (progPin?.net) {
        for (const r of resistors) {
          const nets = getTwoPinNets(r);
          if (!nets) continue;
          const other =
            nets[0] === progPin.net ? nets[1] : nets[1] === progPin.net ? nets[0] : null;
          if (other && isGroundNetName(other) && r.resistanceOhms! > 0) {
            const chargeCurrentA = round4(spec.progK / r.resistanceOhms!);
            if (batPin?.net) {
              getOrInitRail(rails, batPin.net).estimatedCurrentA = Math.max(
                getOrInitRail(rails, batPin.net).estimatedCurrentA ?? 0,
                chargeCurrentA,
              );
            }
            if (vinPin?.net) {
              getOrInitRail(rails, vinPin.net).estimatedCurrentA = Math.max(
                getOrInitRail(rails, vinPin.net).estimatedCurrentA ?? 0,
                round4(chargeCurrentA + 0.02),
              );
            }
          }
        }
      }
    }
  }

  // 4. Adjustable regulators (LDO/Buck/Boost) feedback divider calculation
  const switchingNodes = new Set<string>();
  for (const comp of enriched) {
    const spec = comp.datasheetSpec;
    if (spec?.kind !== 'regulator_adj') continue;
    for (const p of comp.source.schematic?.pins ?? []) {
      if (spec.lxPins && matchesPinList(p, spec.lxPins) && p.net) {
        switchingNodes.add(p.net);
      }
    }

    const fbPin = findComponentPin(comp, spec.fbPins);
    if (!fbPin?.net) continue;
    const fbNet = fbPin.net;

    let rBot: EnrichedComponent | null = null;
    let rTop: EnrichedComponent | null = null;
    let outNet: string | null = null;

    for (const r of resistors) {
      const nets = getTwoPinNets(r);
      if (!nets) continue;
      if (nets[0] !== fbNet && nets[1] !== fbNet) continue;
      const otherNet = nets[0] === fbNet ? nets[1] : nets[0];
      if (isGroundNetName(otherNet)) {
        rBot = r;
      } else {
        rTop = r;
        outNet = otherNet;
      }
    }

    // Fallback: if voutPins exist directly (e.g. LDO adj), verify outNet matches
    if (rBot && rTop && outNet && rBot.resistanceOhms! > 0) {
      const voutSetpointV = round4(spec.vrefV * (1 + rTop.resistanceOhms! / rBot.resistanceOhms!));
      setRail(
        rails,
        outNet,
        voutSetpointV,
        `${comp.designator} (${spec.partFamily}) Vref=${spec.vrefV}V divider (${rTop.designator}/${rBot.designator})`,
      );
      rails[outNet].regulatorFeedback = {
        regulatorDesignator: comp.designator,
        rTopDesignator: rTop.designator,
        rBotDesignator: rBot.designator,
        rTopOhms: rTop.resistanceOhms!,
        rBotOhms: rBot.resistanceOhms!,
        vrefV: spec.vrefV,
        voutSetpointV,
      };
    }
  }

  // 5. Series pass propagation (switches, 0-ohm/shunt jumpers, ferrite beads, fuses, series filter inductors, P-MOS S<->D)
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;

    const propagateEdge = (netA: string, netB: string, reason: string) => {
      if (!netA || !netB || isGroundNetName(netA) || isGroundNetName(netB)) return;
      const rA = rails[netA];
      const rB = rails[netB];
      const tryDir = (
        src: InferredRail | undefined,
        dst: InferredRail | undefined,
        fromNet: string,
        toNet: string,
      ) => {
        if (!src?.isSupplyRail || src.voltageV === null) return;
        if (!dst?.isSupplyRail || dst.voltageV === null) {
          setRail(rails, toNet, src.voltageV, `${reason} from ${fromNet}`);
          const dstObj = rails[toNet];
          if (src.regulatorFeedback && !dstObj.regulatorFeedback) {
            dstObj.regulatorFeedback = src.regulatorFeedback;
          }
          if (
            src.estimatedCurrentA !== null &&
            (dstObj.estimatedCurrentA === null || dstObj.estimatedCurrentA < src.estimatedCurrentA)
          ) {
            dstObj.estimatedCurrentA = src.estimatedCurrentA;
          }
          changed = true;
        } else if (
          dst.isSupplyRail &&
          src.estimatedCurrentA !== null &&
          (dst.estimatedCurrentA === null || dst.estimatedCurrentA < src.estimatedCurrentA)
        ) {
          dst.estimatedCurrentA = src.estimatedCurrentA;
          changed = true;
        }
      };
      tryDir(rA, rB, netA, netB);
      tryDir(rB, rA, netB, netA);
    };

    for (const comp of enriched) {
      if (comp.category === 'switch') {
        const nonGndPins = (comp.source.schematic?.pins ?? []).filter(
          (p) => !p.noConnect && p.net && !isGroundNetName(p.net),
        );
        if (nonGndPins.length >= 2) {
          propagateEdge(nonGndPins[0].net, nonGndPins[1].net, `Switch ${comp.designator}`);
        }
      } else if (
        comp.category === 'resistor' &&
        comp.resistanceOhms !== null &&
        comp.resistanceOhms <= 0.1
      ) {
        const nets = getTwoPinNets(comp);
        if (nets) {
          const desc =
            comp.resistanceOhms === 0
              ? `0-ohm jumper ${comp.designator}`
              : `Low-ohm shunt ${comp.designator}`;
          propagateEdge(nets[0], nets[1], desc);
        }
      } else if (comp.category === 'ferrite_bead') {
        const nets = getTwoPinNets(comp);
        if (nets) propagateEdge(nets[0], nets[1], `Ferrite bead ${comp.designator}`);
      } else if (comp.category === 'fuse') {
        const nets = getTwoPinNets(comp);
        if (nets) propagateEdge(nets[0], nets[1], `Fuse ${comp.designator}`);
      } else if (comp.category === 'inductor') {
        const nets = getTwoPinNets(comp);
        if (nets && !switchingNodes.has(nets[0]) && !switchingNodes.has(nets[1])) {
          propagateEdge(nets[0], nets[1], `Filter inductor ${comp.designator}`);
        }
      } else if (comp.datasheetSpec?.kind === 'mosfet' && comp.datasheetSpec.channel === 'P') {
        const sPin = findComponentPin(comp, [comp.datasheetSpec.sourcePin, 'S']);
        const dPin = findComponentPin(comp, [comp.datasheetSpec.drainPin, 'D']);
        if (sPin?.net && dPin?.net) {
          propagateEdge(sPin.net, dPin.net, `P-MOS ${comp.designator}`);
        }
      }
    }

    if (!changed) break;
  }

  // 6. Explicit config / CLI options overrides
  for (const [netName, v] of Object.entries(mergedOpts.netVoltagesV ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      setRail(rails, netName, v, 'Configured net voltage override', v > 0);
    }
  }
  for (const [netName, curr] of Object.entries(mergedOpts.netCurrentsA ?? {})) {
    if (typeof curr === 'number' && Number.isFinite(curr) && curr > 0) {
      const r = getOrInitRail(rails, netName);
      r.estimatedCurrentA = curr;
      if (!r.isGround) r.isSupplyRail = true;
    }
  }

  return rails;
}
