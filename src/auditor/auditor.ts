import { matchCapacitor } from '../specs/capacitor-match.ts';
import { buildHardwareSemanticGraph, getNetTraceWidthStats, getPadDistance } from '../parser/index.ts';
import type { HardwareSemanticGraph, HsgSchematicPin } from '../parser/types.ts';
import { enrichHsgSpecs } from '../specs/enricher.ts';
import type { EnrichedComponent } from '../specs/enricher.ts';
import { computeIpc2221OuterWidthMil } from './ipc2221.ts';
import { analyzePcbCraftsmanship, buildPcbCraftFindings } from './pcb-craft.ts';
import {
  findComponentPin,
  inferPowerRails,
  isGroundNetName,
  matchesPinList,
  mergeAuditOptions,
} from './rail-inference.ts';
import type { AuditFinding, AuditOptions, AuditResult, InferredRail } from './types.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function makeSchMarker(comp: EnrichedComponent, pin?: HsgSchematicPin, label?: string) {
  const x = pin?.x ?? comp.source.schematic?.x ?? 0;
  const y = pin?.y ?? comp.source.schematic?.y ?? 0;
  return { x, y, label: label ?? comp.designator };
}

function makePcbCompMarker(comp: EnrichedComponent, padNumber?: string, label?: string) {
  if (!comp.source.pcb) return null;
  if (padNumber) {
    const pad = comp.source.pcb.pads.find((p) => p.padNumber === padNumber);
    if (pad) {
      return {
        xMil: pad.xMil,
        yMil: pad.yMil,
        layerId: pad.layerId,
        primitiveId: comp.source.pcb.pcbComponentId,
        label: label ?? `${comp.designator}.${pad.padNumber}`,
      };
    }
  }
  return {
    xMil: comp.source.pcb.xMil,
    yMil: comp.source.pcb.yMil,
    layerId: comp.source.pcb.layerId,
    primitiveId: comp.source.pcb.pcbComponentId,
    label: label ?? comp.designator,
  };
}

function getTwoPinConnection(
  comp: EnrichedComponent,
): Array<{ netA: string; pinA: HsgSchematicPin; netB: string; pinB: HsgSchematicPin }> {
  const pins = (comp.source.schematic?.pins ?? []).filter((p) => !p.noConnect && p.net);
  if (pins.length < 2) return [];
  return [{ netA: pins[0].net, pinA: pins[0], netB: pins[1].net, pinB: pins[1] }];
}

function hasPdControllerOnNets(enriched: EnrichedComponent[], ccNets: Set<string>): boolean {
  for (const c of enriched) {
    if (c.category !== 'ic') continue;
    const text = `${c.mpn ?? ''} ${c.source.attributes['LCSC Part Name'] ?? ''}`;
    if (!/CH224|IP2721|FUSB30[23]|TUSB320|HD3SS3220|STUSB4500|TPS6598|TPS25810|CYPD|USB-PD/i.test(text)) continue;
    for (const p of c.source.schematic?.pins ?? []) {
      if (ccNets.has(p.net)) return true;
    }
  }
  return false;
}

/**
 * Run CircuitGuard's 5-category deterministic engineering audit across an already
 * constructed Hardware Semantic Graph (HSG).
 */
export function auditHardwareGraph(
  hsg: HardwareSemanticGraph,
  options?: AuditOptions,
): AuditResult {
  const startedAt = performance.now();
  const effectiveOpts = mergeAuditOptions(hsg.projectDir, options);
  const enriched = enrichHsgSpecs(hsg, options?.enrichOptions);
  const rails = inferPowerRails(hsg, enriched, effectiveOpts);
  const findings: AuditFinding[] = [];
  let seq = 1;

  const pushFinding = (f: Omit<AuditFinding, 'id'>) => {
    findings.push({
      id: `CG-${String(seq++).padStart(3, '0')}`,
      ...f,
    });
  };

  const byDes = new Map<string, EnrichedComponent>();
  for (const c of enriched) byDes.set(c.designator, c);

  const resistors = enriched.filter((c) => c.category === 'resistor' && c.resistanceOhms !== null);
  const capacitors = enriched.filter((c) => c.category === 'capacitor');
  const leds = enriched.filter((c) => c.category === 'led');
  const hasPcbData =
    hsg.summary.pcbTrackCount > 0 ||
    hsg.components.some((c) => c.pcb !== null && c.pcb.pads.length > 0);

  const getNetVoltage = (netName: string): number | null => rails[netName]?.voltageV ?? null;

  // Resolve each known IC's effective VDD supply net and voltage
  const icSupplyInfo = new Map<string, { vddNet: string; vddV: number }>();
  for (const c of enriched) {
    if (c.datasheetSpec?.kind === 'ic') {
      for (const p of c.source.schematic?.pins ?? []) {
        if (matchesPinList(p, c.datasheetSpec.vddPins) && p.net && !isGroundNetName(p.net)) {
          const v = getNetVoltage(p.net) ?? c.datasheetSpec.nominalVddV ?? null;
          if (v !== null) {
            icSupplyInfo.set(c.designator, { vddNet: p.net, vddV: v });
            break;
          }
        }
      }
    }
  }

  const fbReportedIcPairs = new Set<string>();

  // 1. Power tree: adjustable feedback over/under-voltage vs downstream load specs
  for (const rail of Object.values(rails)) {
    const fb = rail.regulatorFeedback;
    if (!fb) continue;

    // Inspect ICs powered on this rail
    for (const c of enriched) {
      const spec = c.datasheetSpec;
      if (spec?.kind !== 'ic') continue;
      const sup = icSupplyInfo.get(c.designator);
      if (!sup || sup.vddNet !== rail.net) continue;

      if (fb.voutSetpointV > spec.vddMaxV + 0.05) {
        fbReportedIcPairs.add(`${c.designator}:${rail.net}`);
        const regComp = byDes.get(fb.regulatorDesignator);
        const rTopComp = byDes.get(fb.rTopDesignator);
        const rBotComp = byDes.get(fb.rBotDesignator);
        const vTarget = spec.nominalVddV ?? Math.min(3.3, spec.vddMaxV);
        const idealRTop = Math.round(fb.rBotOhms * (vTarget / fb.vrefV - 1));

        const schMarkers = [regComp, rTopComp, rBotComp, c]
          .filter((x): x is EnrichedComponent => Boolean(x))
          .map((x) => makeSchMarker(x));
        const pcbMarkers = [regComp, rTopComp, rBotComp, c]
          .filter((x): x is EnrichedComponent => Boolean(x))
          .map((x) => makePcbCompMarker(x))
          .filter((m): m is NonNullable<typeof m> => m !== null);

        pushFinding({
          code: 'PWR_FB_OVER_VOLTAGE',
          severity: 'critical',
          category: 'power_tree',
          title: `电源反馈分压过压烧片风险 (${fb.regulatorDesignator} -> ${c.designator})`,
          message: `${fb.regulatorDesignator} 反馈分压 (${fb.rTopDesignator}=${fb.rTopOhms}Ω, ${fb.rBotDesignator}=${fb.rBotOhms}Ω) 计算输出 ${fb.voutSetpointV}V，超过负载 ${c.designator} (${spec.partFamily}) 最大耐压 ${spec.vddMaxV}V。`,
          mathEvidence: `Vout = Vref × (1 + R_top / R_bot) = ${fb.vrefV}V × (1 + ${fb.rTopOhms} / ${fb.rBotOhms}) = ${fb.voutSetpointV}V > ${c.designator} VDD_max (${spec.vddMaxV}V)`,
          components: [fb.regulatorDesignator, fb.rTopDesignator, fb.rBotDesignator, c.designator],
          nets: [rail.net],
          schematicMarkers: schMarkers,
          pcbMarkers,
          autoFixable: true,
          remediation: {
            summary: `若保持 ${fb.rBotDesignator}=${fb.rBotOhms}Ω，目标 ${vTarget}V 对应的 ${fb.rTopDesignator} 理论值约 ${idealRTop}Ω。采用其他阻值组合时需重新计算并校核误差。`,
            suggestedAction: {
              action: 'replace_feedback_resistor',
              regulator: fb.regulatorDesignator,
              rTop: fb.rTopDesignator,
              rBot: fb.rBotDesignator,
              rBotOhms: fb.rBotOhms,
              vrefV: fb.vrefV,
              targetVoutV: vTarget,
              idealRTopOhms: idealRTop,
            },
          },
        });
      } else if (fb.voutSetpointV + 0.05 < spec.vddMinV) {
        fbReportedIcPairs.add(`${c.designator}:${rail.net}`);
        const regComp = byDes.get(fb.regulatorDesignator);
        const rTopComp = byDes.get(fb.rTopDesignator);
        const rBotComp = byDes.get(fb.rBotDesignator);
        const vTarget = spec.nominalVddV ?? round2((spec.vddMinV + spec.vddMaxV) / 2);
        const idealRTop = Math.round(fb.rBotOhms * (vTarget / fb.vrefV - 1));
        const schMarkers = [regComp, rTopComp, rBotComp, c]
          .filter((x): x is EnrichedComponent => Boolean(x))
          .map((x) => makeSchMarker(x));
        const pcbMarkers = [regComp, rTopComp, rBotComp, c]
          .filter((x): x is EnrichedComponent => Boolean(x))
          .map((x) => makePcbCompMarker(x))
          .filter((m): m is NonNullable<typeof m> => m !== null);

        pushFinding({
          code: 'PWR_FB_UNDER_VOLTAGE',
          severity: 'critical',
          category: 'power_tree',
          title: `电源反馈分压欠压无法启动 (${fb.regulatorDesignator} -> ${c.designator})`,
          message: `${fb.regulatorDesignator} 输出 ${fb.voutSetpointV}V 低于负载 ${c.designator} (${spec.partFamily}) 最低工作电压 ${spec.vddMinV}V。`,
          mathEvidence: `Vout = ${fb.vrefV}V × (1 + ${fb.rTopOhms} / ${fb.rBotOhms}) = ${fb.voutSetpointV}V < ${spec.vddMinV}V`,
          components: [fb.regulatorDesignator, fb.rTopDesignator, fb.rBotDesignator, c.designator],
          nets: [rail.net],
          schematicMarkers: schMarkers,
          pcbMarkers,
          autoFixable: true,
          remediation: {
            summary: `若保持 ${fb.rBotDesignator}=${fb.rBotOhms}Ω，目标 ${vTarget}V 对应的 ${fb.rTopDesignator} 理论值约 ${idealRTop}Ω。采用其他阻值组合时需重新计算并校核误差。`,
            suggestedAction: {
              action: 'replace_feedback_resistor',
              regulator: fb.regulatorDesignator,
              rTop: fb.rTopDesignator,
              rBot: fb.rBotDesignator,
              rBotOhms: fb.rBotOhms,
              vrefV: fb.vrefV,
              targetVoutV: vTarget,
              idealRTopOhms: idealRTop,
            },
          },
        });
      }
    }
  }

  // 2. Power input / supply voltage vs absolute maximum ratings
  for (const c of enriched) {
    const spec = c.datasheetSpec;
    if (!spec) continue;

    let pinCandidates: string[] = [];
    let minV = 0;
    let maxV = Infinity;

    if (spec.kind === 'regulator_fixed' || spec.kind === 'regulator_adj' || spec.kind === 'charger') {
      pinCandidates = spec.vinPins;
      minV = spec.vinMinV;
      maxV = spec.vinMaxV;
    } else if (spec.kind === 'ic') {
      pinCandidates = spec.vddPins;
      minV = spec.vddMinV;
      maxV = spec.vddMaxV;
    } else {
      continue;
    }

    const supplyPin = findComponentPin(c, pinCandidates);
    if (!supplyPin?.net || isGroundNetName(supplyPin.net)) continue;
    if (fbReportedIcPairs.has(`${c.designator}:${supplyPin.net}`)) continue;

    const vin = getNetVoltage(supplyPin.net);
    if (vin === null) continue;

    if (vin > maxV + 0.05) {
      const mPcb = makePcbCompMarker(c, supplyPin.pinNumber);
      pushFinding({
        code: 'PWR_VIN_EXCEED_MAX',
        severity: 'critical',
        category: 'power_tree',
        title: `器件供电过压 (${c.designator} ${spec.partFamily})`,
        message: `${c.designator} 供电引脚 (${supplyPin.pinNumber}/${supplyPin.pinName}) 接入 ${supplyPin.net} (${vin}V)，超过极限耐压 ${maxV}V。`,
        mathEvidence: `V(${supplyPin.net}) = ${vin}V > ${c.designator} Vmax (${maxV}V)`,
        components: [c.designator],
        nets: [supplyPin.net],
        schematicMarkers: [makeSchMarker(c, supplyPin)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: false,
        remediation: {
          summary: `降低 ${supplyPin.net} 电压或更换更高耐压等级的前级稳压/主控器件。`,
        },
      });
    } else if (vin + 0.05 < minV) {
      pushFinding({
        code: 'PWR_VIN_UNDER_MIN',
        severity: 'warning',
        category: 'power_tree',
        title: `器件供电电压低于推荐最小值 (${c.designator})`,
        message: `${c.designator} 引脚 ${supplyPin.pinNumber} 所在网络 ${supplyPin.net} (${vin}V) 低于规格书最小输入电压 ${minV}V。`,
        mathEvidence: `V(${supplyPin.net}) = ${vin}V < Vmin (${minV}V)`,
        components: [c.designator],
        nets: [supplyPin.net],
        schematicMarkers: [makeSchMarker(c, supplyPin)],
        pcbMarkers: [],
        autoFixable: false,
        remediation: { summary: `核对前级电源压降裕量，确保达到 ${minV}V 以上。` },
      });
    }
  }

  // 3. Power EN pin left floating when pull-up/drive required
  for (const c of enriched) {
    const spec = c.datasheetSpec;
    if (!spec || !('enPins' in spec) || !spec.enPins || !spec.enRequiresPullup) continue;
    const enPin = findComponentPin(c, spec.enPins);
    if (enPin && !enPin.noConnect && !enPin.net) {
      const mPcb = makePcbCompMarker(c, enPin.pinNumber);
      pushFinding({
        code: 'PWR_EN_FLOATING',
        severity: 'critical',
        category: 'power_tree',
        title: `电源/充电芯片使能脚浮空 (${c.designator}.${enPin.pinNumber})`,
        message: `${c.designator} (${spec.partFamily}) 使能引脚 ${enPin.pinNumber}/${enPin.pinName} 未连接且未接上拉，上电可能无法使能输出。`,
        components: [c.designator],
        nets: [],
        schematicMarkers: [makeSchMarker(c, enPin)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: false,
        remediation: { summary: `将 ${c.designator}.${enPin.pinName} 经上拉电阻或直连至输入供电轨。` },
      });
    }
  }

  // 4. Charger PROG current programming validation (TP4056 etc.)
  for (const c of enriched) {
    const spec = c.datasheetSpec;
    if (spec?.kind !== 'charger') continue;
    const progPin = findComponentPin(c, spec.progPins);
    if (!progPin) continue;

    let rProg: EnrichedComponent | null = null;
    if (progPin.net) {
      for (const r of resistors) {
        const pair = getTwoPinConnection(r)[0];
        if (!pair || r.resistanceOhms === null) continue;
        if (
          (pair.netA === progPin.net && isGroundNetName(pair.netB)) ||
          (pair.netB === progPin.net && isGroundNetName(pair.netA))
        ) {
          rProg = r;
          break;
        }
      }
    }

    if (!progPin.net || !rProg || rProg.resistanceOhms! <= 0) {
      pushFinding({
        code: 'PWR_CHARGER_PROG_INVALID',
        severity: 'critical',
        category: 'power_tree',
        title: `锂电池充电电流设定电阻缺失 (${c.designator}.${progPin.pinNumber})`,
        message: `${c.designator} (${spec.partFamily}) PROG 脚未检测到对地设定电阻，无法合法设定充电电流。`,
        components: [c.designator],
        nets: progPin.net ? [progPin.net] : [],
        schematicMarkers: [makeSchMarker(c, progPin)],
        pcbMarkers: [],
        autoFixable: false,
        remediation: { summary: `在 ${c.designator}.PROG 与 GND 之间接入设定电阻（如 2kΩ 对应 600mA）。` },
      });
    } else {
      const iChgA = round4(spec.progK / rProg.resistanceOhms!);
      if (iChgA > spec.maxChargeCurrentA + 0.05) {
        const minSafeOhms = Math.ceil(spec.progK / spec.maxChargeCurrentA);
        pushFinding({
          code: 'PWR_CHARGER_PROG_INVALID',
          severity: 'critical',
          category: 'power_tree',
          title: `充电电流超芯片最大额定值 (${c.designator} -> ${rProg.designator})`,
          message: `${c.designator} PROG 电阻 ${rProg.designator}=${rProg.resistanceOhms}Ω 对应充电电流 ${iChgA}A，超过芯片上限 ${spec.maxChargeCurrentA}A。`,
          mathEvidence: `I_bat = ${spec.progK} / ${rProg.resistanceOhms}Ω = ${iChgA}A > ${spec.maxChargeCurrentA}A`,
          components: [c.designator, rProg.designator],
          nets: [progPin.net],
          schematicMarkers: [makeSchMarker(c, progPin), makeSchMarker(rProg)],
          pcbMarkers: [],
          autoFixable: true,
          remediation: {
            summary: `将 ${rProg.designator} 阻值增大至 ≥ ${minSafeOhms}Ω（推荐 2kΩ 对应 0.6A，C22975）。`,
            suggestedAction: {
              action: 'replace_prog_resistor',
              charger: c.designator,
              resistor: rProg.designator,
              minSafeOhms,
              lcscCandidates: ['C22975', 'C23162'],
            },
          },
        });
      }
    }
  }

  // 5. Cross-voltage-domain IO level mismatch
  const reportedIoEdges = new Set<string>();
  for (const net of hsg.netList) {
    const rail = rails[net.name];
    if (rail?.isGround || rail?.isSupplyRail) continue;

    // Collect known IC pins on this signal net
    const endpoints: Array<{
      comp: EnrichedComponent;
      pin: HsgSchematicPin;
      vddV: number;
      maxIoV: number;
      isTolerant: boolean;
      canDrive: boolean;
    }> = [];

    for (const sp of net.schematicPins) {
      const comp = byDes.get(sp.designator);
      if (!comp || comp.datasheetSpec?.kind !== 'ic') continue;
      const spec = comp.datasheetSpec;
      const sup = icSupplyInfo.get(comp.designator);
      const vddV = sup?.vddV ?? spec.nominalVddV ?? null;
      if (vddV === null) continue;

      const schPin = comp.source.schematic?.pins.find((p) => p.pinNumber === sp.pinNumber);
      if (!schPin) continue;

      // Skip open-drain I2C pins here; I2C rail tolerance depends on pull-up rail.
      if (spec.i2cPins && matchesPinList(schPin, spec.i2cPins)) continue;

      const isTolerant = Boolean(
        spec.fiveVoltTolerantPins && matchesPinList(schPin, spec.fiveVoltTolerantPins),
      );
      const maxIoV = isTolerant ? Math.max(5.5, spec.defaultIoMaxV ?? spec.vddMaxV) : spec.defaultIoMaxV ?? spec.vddMaxV;
      const isExplicitOutput = spec.outputPins ? matchesPinList(schPin, spec.outputPins) : false;
      const canDrive =
        spec.drivesRailVoltage === true ||
        isExplicitOutput ||
        schPin.pinType.toUpperCase() === 'OUT' ||
        schPin.pinType.toUpperCase() === 'IO';

      endpoints.push({ comp, pin: schPin, vddV, maxIoV, isTolerant, canDrive });
    }

    if (endpoints.length < 2) continue;
    for (const drv of endpoints) {
      if (!drv.canDrive) continue;
      for (const rcv of endpoints) {
        if (drv.comp.designator === rcv.comp.designator) continue;
        if (drv.vddV > rcv.maxIoV + 0.15) {
          const edgeKey = `${net.name}:${drv.comp.designator}->${rcv.comp.designator}`;
          if (reportedIoEdges.has(edgeKey)) continue;
          reportedIoEdges.add(edgeKey);

          const mDrvPcb = makePcbCompMarker(drv.comp, drv.pin.pinNumber);
          const mRcvPcb = makePcbCompMarker(rcv.comp, rcv.pin.pinNumber);
          pushFinding({
            code: 'IO_LEVEL_EXCEED_MAX',
            severity: 'critical',
            category: 'voltage_domain',
            title: `跨电压域直连烧毁 IO 风险 (${drv.comp.designator} -> ${rcv.comp.designator})`,
            message: `${drv.vddV}V 供电器件 ${drv.comp.designator}.${drv.pin.pinNumber} (${drv.pin.pinName}) 通过 ${net.name} 直连仅支持 ${rcv.maxIoV}V IO 耐压的 ${rcv.comp.designator}.${rcv.pin.pinNumber} (${rcv.pin.pinName}, VDD=${rcv.vddV}V)。`,
            mathEvidence: `V_OH(${drv.comp.designator}) ≈ ${drv.vddV}V > ${rcv.comp.designator}.${rcv.pin.pinName} V_IO_max (${rcv.maxIoV}V, 非 5V-Tolerant)`,
            components: [drv.comp.designator, rcv.comp.designator],
            nets: [net.name],
            schematicMarkers: [makeSchMarker(drv.comp, drv.pin), makeSchMarker(rcv.comp, rcv.pin)],
            pcbMarkers: [mDrvPcb, mRcvPcb].filter((m): m is NonNullable<typeof m> => m !== null),
            autoFixable: true,
            remediation: {
              summary: `在 ${net.name} 链路加入电阻分压（如 10kΩ + 20kΩ，使 ${drv.vddV}V 降至 ${(drv.vddV * 20) / 30}V）或双向电平转换器件。`,
              suggestedAction: {
                action: 'insert_level_divider',
                net: net.name,
                driver: drv.comp.designator,
                receiver: rcv.comp.designator,
              },
            },
          });
        }
      }
    }
  }

  // 6. USB Type-C CC1/CC2 5.1k pull-down resistors check
  for (const c of enriched) {
    if (c.datasheetSpec?.kind !== 'usb_typec') continue;
    const spec = c.datasheetSpec;
    const pins = c.source.schematic?.pins ?? [];
    const vbusConnected = pins.some((p) => matchesPinList(p, spec.vbusPins) && p.net);
    if (!vbusConnected) continue;

    const cc1Pin = pins.find((p) => matchesPinList(p, spec.cc1Pins));
    const cc2Pin = pins.find((p) => matchesPinList(p, spec.cc2Pins));
    const ccNets = new Set([cc1Pin?.net ?? '', cc2Pin?.net ?? ''].filter(Boolean));
    if (hasPdControllerOnNets(enriched, ccNets)) continue;

    const hasValid5k1ToGnd = (netName: string): boolean => {
      if (!netName) return false;
      return resistors.some((r) => {
        if (r.resistanceOhms === null || r.resistanceOhms < 4500 || r.resistanceOhms > 5600) {
          return false;
        }
        const pair = getTwoPinConnection(r)[0];
        if (!pair) return false;
        return (
          (pair.netA === netName && isGroundNetName(pair.netB)) ||
          (pair.netB === netName && isGroundNetName(pair.netA))
        );
      });
    };

    const cc1Ok = Boolean(cc1Pin && !cc1Pin.noConnect && hasValid5k1ToGnd(cc1Pin.net));
    const cc2Ok = Boolean(cc2Pin && !cc2Pin.noConnect && hasValid5k1ToGnd(cc2Pin.net));
    const distinctNets = Boolean(cc1Pin?.net && cc2Pin?.net && cc1Pin.net !== cc2Pin.net);

    if (!cc1Ok || !cc2Ok || !distinctNets) {
      const missingDesc: string[] = [];
      if (!cc1Ok) missingDesc.push('CC1(A5)');
      if (!cc2Ok) missingDesc.push('CC2(B5)');
      if (cc1Pin?.net && cc2Pin?.net && cc1Pin.net === cc2Pin.net) {
        missingDesc.push('CC1/CC2 短接同一网络违反 Type-C 规范');
      }
      const schMarkers: Array<{ x: number; y: number; label: string }> = [];
      if (!cc1Ok && cc1Pin) schMarkers.push(makeSchMarker(c, cc1Pin, `${c.designator}.CC1`));
      if (!cc2Ok && cc2Pin) schMarkers.push(makeSchMarker(c, cc2Pin, `${c.designator}.CC2`));
      if (schMarkers.length === 0) schMarkers.push(makeSchMarker(c));

      const pcbMarkers = [
        !cc1Ok && cc1Pin ? makePcbCompMarker(c, cc1Pin.pinNumber) : null,
        !cc2Ok && cc2Pin ? makePcbCompMarker(c, cc2Pin.pinNumber) : null,
      ].filter((m): m is NonNullable<typeof m> => m !== null);

      pushFinding({
        code: 'TYPEC_MISSING_CC_PD',
        severity: 'critical',
        category: 'interface_bus',
        title: `Type-C 接口缺少独立 5.1kΩ CC 下拉电阻 (${c.designator})`,
        message: `${c.designator} 未检测到合法 CC 下拉：${missingDesc.join('、')}。使用 C-to-C 线缆与 PD 充电器时将无 5V VBUS 输出。`,
        components: [c.designator],
        nets: Array.from(ccNets),
        schematicMarkers: schMarkers,
        pcbMarkers,
        autoFixable: true,
        remediation: {
          summary: `取消 ${c.designator} CC1(A5)/CC2(B5) NC 标记，各接一颗独立 5.1kΩ 基础库电阻 (C23186) 下拉至 GND。`,
          suggestedAction: {
            action: 'add_typec_cc_pulldowns',
            connector: c.designator,
            missingCc1: !cc1Ok,
            missingCc2: !cc2Ok,
            valueOhms: 5100,
            lcscPart: 'C23186',
          },
        },
      });
    }
  }

  // 7. I2C bus pull-up resistors check
  const isSpiModeComboPin = (comp: EnrichedComponent, netName: string): boolean => {
    if (/(^|_)(SCK|SCLK|MOSI|MISO|SDI|SDO|SPI\d*_(CLK|SCK|MOSI|MISO|SDI|SDO))($|_)/i.test(netName)) {
      return true;
    }
    const compPins = comp.source.schematic?.pins ?? [];
    const csPin = compPins.find((p) => /^(CS|CSB|NCS|NSS|SS)$/i.test(p.pinName.trim()));
    const hasActiveCs =
      Boolean(csPin && !csPin.noConnect && csPin.net && !isGroundNetName(csPin.net) && !rails[csPin.net]?.isSupplyRail);
    const hasSpiMiso = compPins.some(
      (p) =>
        /(SDO|MISO)/i.test(p.pinName) &&
        Boolean(p.net && /(MISO|SDO)/i.test(p.net)),
    );
    return hasActiveCs && hasSpiMiso;
  };

  const i2cNetPins = new Map<string, Array<{ comp: EnrichedComponent; pin: HsgSchematicPin }>>();
  for (const net of hsg.netList) {
    const netMatch = /^(I2C\d*_|IIC\d*_)?(SDA|SCL)\d*$/i.test(net.name);
    for (const sp of net.schematicPins) {
      const comp = byDes.get(sp.designator);
      const schPin = comp?.source.schematic?.pins.find((p) => p.pinNumber === sp.pinNumber);
      if (!comp || !schPin) continue;
      const pinMatch = Boolean(
        comp.datasheetSpec?.kind === 'ic' &&
          comp.datasheetSpec.i2cPins &&
          matchesPinList(schPin, comp.datasheetSpec.i2cPins),
      );
      if (netMatch || (pinMatch && !isSpiModeComboPin(comp, net.name))) {
        if (!i2cNetPins.has(net.name)) i2cNetPins.set(net.name, []);
        i2cNetPins.get(net.name)!.push({ comp, pin: schPin });
      }
    }
  }

  const missingPullupNets: string[] = [];
  const i2cComps = new Set<string>();
  const i2cSchMarkers: Array<{ x: number; y: number; label: string }> = [];
  const i2cPcbMarkers: Array<{ xMil: number; yMil: number; layerId?: number; primitiveId?: string; label: string }> = [];

  for (const [netName, attached] of i2cNetPins.entries()) {
    const hasPullup = resistors.some((r) => {
      if (r.resistanceOhms === null || r.resistanceOhms < 1000 || r.resistanceOhms > 22000) {
        return false;
      }
      const pair = getTwoPinConnection(r)[0];
      if (!pair) return false;
      const otherNet = pair.netA === netName ? pair.netB : pair.netB === netName ? pair.netA : null;
      if (!otherNet || isGroundNetName(otherNet)) return false;
      const v = getNetVoltage(otherNet);
      return rails[otherNet]?.isSupplyRail || (v !== null && v >= 1.65);
    });

    if (!hasPullup && attached.length > 0) {
      missingPullupNets.push(netName);
      for (const item of attached) {
        i2cComps.add(item.comp.designator);
        i2cSchMarkers.push(makeSchMarker(item.comp, item.pin, `${item.comp.designator}.${item.pin.pinName}`));
        const mp = makePcbCompMarker(item.comp, item.pin.pinNumber);
        if (mp) i2cPcbMarkers.push(mp);
      }
    }
  }

  if (missingPullupNets.length > 0) {
    pushFinding({
      code: 'I2C_MISSING_PULLUP',
      severity: 'critical',
      category: 'interface_bus',
      title: `I2C 开漏总线缺少上拉电阻 (${missingPullupNets.join(', ')})`,
      message: `I2C 网络 ${missingPullupNets.join('、')} 未检测到 1kΩ–22kΩ 上拉电阻至电源轨，总线将始终被拉低或无法正常通信。`,
      components: Array.from(i2cComps),
      nets: missingPullupNets,
      schematicMarkers: i2cSchMarkers,
      pcbMarkers: i2cPcbMarkers,
      autoFixable: true,
      remediation: {
        summary: `为 ${missingPullupNets.join('、')} 各补充一颗 4.7kΩ 基础库上拉电阻 (C23162) 接至 3.3V 电源轨。`,
        suggestedAction: {
          action: 'add_i2c_pullups',
          nets: missingPullupNets,
          valueOhms: 4700,
          lcscPart: 'C23162',
        },
      },
    });
  }

  // 8. MCU external reset missing pull-up
  for (const c of enriched) {
    if (c.datasheetSpec?.kind !== 'ic') continue;
    const spec = c.datasheetSpec;
    if (!spec.resetPins || spec.resetHasInternalPullup !== false) continue;
    const rstPin = findComponentPin(c, spec.resetPins);
    if (rstPin && !rstPin.noConnect && !rstPin.net) {
      pushFinding({
        code: 'MCU_RESET_MISSING_PULLUP',
        severity: 'warning',
        category: 'interface_bus',
        title: `芯片复位/使能脚缺乏外部上拉 RC (${c.designator}.${rstPin.pinName})`,
        message: `${c.designator} (${spec.partFamily}) ${rstPin.pinName} 无内部上拉且处于悬空状态，可能导致上电复位不可靠。`,
        components: [c.designator],
        nets: [],
        schematicMarkers: [makeSchMarker(c, rstPin)],
        pcbMarkers: [],
        autoFixable: false,
        remediation: { summary: `为 ${c.designator}.${rstPin.pinName} 增加 10kΩ 上拉电阻及 100nF 对地延时电容。` },
      });
    }
  }

  // 9. Capacitor voltage derating violation
  for (const cap of capacitors) {
    const pair = getTwoPinConnection(cap)[0];
    if (!pair) continue;

    let railNet: string | null = null;
    if (isGroundNetName(pair.netA) && !isGroundNetName(pair.netB)) railNet = pair.netB;
    else if (isGroundNetName(pair.netB) && !isGroundNetName(pair.netA)) railNet = pair.netA;
    if (!railNet) continue;

    const rail = rails[railNet];
    if (!rail?.isSupplyRail || rail.voltageV === null || rail.voltageV <= 0) continue;
    if (cap.ratedVoltageV === null) continue;

    const minSafeCrit = round2(rail.voltageV * 1.25);
    const minSafeWarn = round2(rail.voltageV * 1.5);
    if (cap.ratedVoltageV < minSafeCrit) {
      const minRecommendedRatedV = Math.max(25, Math.ceil(minSafeWarn));
      const candidate = matchCapacitor(cap, minRecommendedRatedV);
      const mPcb = makePcbCompMarker(cap);
      pushFinding({
        code: 'CAP_DERATING_VIOLATION',
        severity: 'critical',
        category: 'derating_polarity',
        title: `电容耐压严重不足/倒挂击穿风险 (${cap.designator})`,
        message: `${cap.designator} 跨接在 ${railNet} (${rail.voltageV}V) 与 GND 之间，标称耐压为 ${cap.ratedVoltageV}V，低于 1.25x 安全门槛 ${minSafeCrit}V（建议 ≥1.5x 即 ${minSafeWarn}V）。`,
        mathEvidence: `V_rated(${cap.designator}) = ${cap.ratedVoltageV}V < 1.25 × V_rail(${rail.voltageV}V) = ${minSafeCrit}V`,
        components: [cap.designator],
        nets: [railNet],
        schematicMarkers: [makeSchMarker(cap)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: Boolean(candidate),
        remediation: candidate ? {
          summary: `以同容量、同封装的 ${candidate.id}（${candidate.volts} V）替换 ${cap.designator}。需另核实直流偏压和纹波。`,
          suggestedAction: {
            action: 'replace_higher_voltage_cap',
            designator: cap.designator,
            railNet,
            railVoltageV: rail.voltageV,
            currentRatedV: cap.ratedVoltageV,
            minRecommendedRatedV,
            lcscPart: candidate.id,
          },
        } : {
          summary: `${cap.designator} 无同容量（${cap.source.value ?? '未知'}）、同封装（${cap.packageName ?? '未知'}）且耐压 ≥${minRecommendedRatedV} V 的已知候选，请人工复核。`,
        },
      });
    } else if (cap.ratedVoltageV < minSafeWarn) {
      const mPcb = makePcbCompMarker(cap);
      pushFinding({
        code: 'CAP_DERATING_VIOLATION',
        severity: 'warning',
        category: 'derating_polarity',
        title: `电容降额裕量偏紧 (${cap.designator})`,
        message: `${cap.designator} 额定耐压 ${cap.ratedVoltageV}V 处于 ${railNet} (${rail.voltageV}V) 的 1.25x–1.5x 边缘区间（建议 ≥${minSafeWarn}V）。`,
        mathEvidence: `${cap.ratedVoltageV}V < 1.5 × ${rail.voltageV}V = ${minSafeWarn}V`,
        components: [cap.designator],
        nets: [railNet],
        schematicMarkers: [makeSchMarker(cap)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: false,
        remediation: { summary: `建议升级为 ≥25V/50V 额定电压电容以提升陶瓷电容直流偏置余量。` },
      });
    }
  }

  // 10. P-MOS body diode reverse / drain-source orientation check
  for (const mos of enriched) {
    if (mos.datasheetSpec?.kind !== 'mosfet' || mos.datasheetSpec.channel !== 'P') continue;
    const spec = mos.datasheetSpec;
    const gPin = findComponentPin(mos, [spec.gatePin, 'G']);
    const sPin = findComponentPin(mos, [spec.sourcePin, 'S']);
    const dPin = findComponentPin(mos, [spec.drainPin, 'D']);
    if (!gPin?.net || !sPin?.net || !dPin?.net) continue;

    const sPins = hsg.nets[sPin.net]?.schematicPins ?? [];
    const dPins = hsg.nets[dPin.net]?.schematicPins ?? [];

    const hasPowerConnector = (pins: typeof sPins) =>
      pins.some((sp) => byDes.get(sp.designator)?.category === 'connector');
    const hasDownstreamIc = (pins: typeof sPins) =>
      pins.some((sp) => byDes.get(sp.designator)?.category === 'ic');

    const isGateGrounded =
      isGroundNetName(gPin.net) ||
      resistors.some((r) => {
        const pair = getTwoPinConnection(r)[0];
        return (
          pair &&
          ((pair.netA === gPin.net && isGroundNetName(pair.netB)) ||
            (pair.netB === gPin.net && isGroundNetName(pair.netA)))
        );
      });

    if (isGateGrounded) {
      // Reverse-polarity protection topology: Input connector MUST sit on Drain (D), load MUST sit on Source (S)
      if (hasPowerConnector(sPins) && hasDownstreamIc(dPins) && !hasPowerConnector(dPins)) {
        const mPcb = makePcbCompMarker(mos);
        pushFinding({
          code: 'MOS_BODY_DIODE_REVERSE',
          severity: 'critical',
          category: 'derating_polarity',
          title: `防反接 PMOS 源漏接反（体二极管失效: ${mos.designator}）`,
          message: `${mos.designator} (${spec.partFamily}) 栅极接地用作防反接，但输入接口接在 Source(2脚=${sPin.net})、后级负载接在 Drain(3脚=${dPin.net})。电源反接时体二极管 D->S 将通过负载 GND 回路导通，防反接完全失效！`,
          mathEvidence: `P-MOS 体二极管方向为 D(3)->S(2)；当前 S=${sPin.net}(外部输入), D=${dPin.net}(后级负载)，正确接法应为 D接输入、S接负载。`,
          components: [mos.designator],
          nets: [sPin.net, dPin.net],
          schematicMarkers: [makeSchMarker(mos)],
          pcbMarkers: mPcb ? [mPcb] : [],
          autoFixable: true,
          remediation: {
            summary: `对调 ${mos.designator} 的 Source(2) 与 Drain(3) 网络连接，使输入接 Drain、保护后电源轨接 Source。`,
            suggestedAction: {
              action: 'swap_pmos_source_drain',
              designator: mos.designator,
              sourceNet: sPin.net,
              drainNet: dPin.net,
            },
          },
        });
      }
    } else if (hasPowerConnector(dPins) && hasDownstreamIc(sPins) && !hasPowerConnector(sPins)) {
      // Active high-side switch with D connected to upstream input & S to load
      const mPcb = makePcbCompMarker(mos);
      pushFinding({
        code: 'MOS_BODY_DIODE_REVERSE',
        severity: 'critical',
        category: 'derating_polarity',
        title: `高边开关 PMOS 源漏接反（体二极管直通: ${mos.designator}）`,
        message: `${mos.designator} (${spec.partFamily}) 用作可控高边开关，但上游输入接在 Drain(3)、负载接在 Source(2)，导致关断状态下电流经体二极管 D->S 常通无法关断。`,
        components: [mos.designator],
        nets: [sPin.net, dPin.net],
        schematicMarkers: [makeSchMarker(mos)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: true,
        remediation: {
          summary: `对调 ${mos.designator} Source 与 Drain 网络，使高边开关 S 接上游电源、D 接负载。`,
          suggestedAction: {
            action: 'swap_pmos_source_drain',
            designator: mos.designator,
            sourceNet: sPin.net,
            drainNet: dPin.net,
          },
        },
      });
    }
  }

  // 11. LED direct across supply / reversed across rails
  for (const led of leds) {
    const ledPins = led.source.schematic?.pins ?? [];
    const byPinName = (names: string[]) =>
      ledPins.find((p) => names.includes(p.pinName.trim().toUpperCase()));
    let aPin = byPinName(['A', '+', 'ANODE']);
    let kPin = byPinName(['K', 'C', '-', 'CATHODE']);
    if (!aPin) aPin = ledPins.find((p) => p.pinNumber.trim() === '1' && p !== kPin);
    if (!kPin) kPin = ledPins.find((p) => p.pinNumber.trim() === '2' && p !== aPin);
    if (!aPin?.net || !kPin?.net) continue;
    const aRail = rails[aPin.net];
    const kRail = rails[kPin.net];
    if (aRail?.isSupplyRail && (aRail.voltageV ?? 0) >= 2.5 && isGroundNetName(kPin.net)) {
      pushFinding({
        code: 'LED_CIRCUIT_INVALID',
        severity: 'critical',
        category: 'derating_polarity',
        title: `LED 无限流电阻直连电源与地 (${led.designator})`,
        message: `${led.designator} 阳极直连 ${aPin.net} (${aRail.voltageV}V) 且阴极直连 ${kPin.net}，缺少限流电阻上电即烧毁。`,
        components: [led.designator],
        nets: [aPin.net, kPin.net],
        schematicMarkers: [makeSchMarker(led)],
        pcbMarkers: [],
        autoFixable: false,
        remediation: { summary: `在 ${led.designator} 串联 330Ω–1kΩ 限流电阻。` },
      });
    } else if (isGroundNetName(aPin.net) && kRail?.isSupplyRail && (kRail.voltageV ?? 0) >= 2.5) {
      pushFinding({
        code: 'LED_CIRCUIT_INVALID',
        severity: 'critical',
        category: 'derating_polarity',
        title: `LED 正负极性反接 (${led.designator})`,
        message: `${led.designator} 阳极接 ${aPin.net} 而阴极接正电源 ${kPin.net}，无法点亮。`,
        components: [led.designator],
        nets: [aPin.net, kPin.net],
        schematicMarkers: [makeSchMarker(led)],
        pcbMarkers: [],
        autoFixable: false,
        remediation: { summary: `调换 ${led.designator} A/K 引脚方向并确保串联限流电阻。` },
      });
    }
  }

  // 12 & 13. Cross-domain PCB physical layout checks
  if (hasPcbData) {
    const maxDecouplingMm = effectiveOpts.maxDecouplingDistanceMm ?? 10.0;

    // Group supply decoupling capacitors: railNet -> Array<{ cap, padNumber }>
    const capsByRail = new Map<string, Array<{ cap: EnrichedComponent; padNumber: string }>>();
    for (const cap of capacitors) {
      if (!cap.source.pcb) continue;
      const pair = getTwoPinConnection(cap)[0];
      if (!pair) continue;
      let railNet: string | null = null;
      let railPinNum: string | null = null;
      if (isGroundNetName(pair.netA) && !isGroundNetName(pair.netB)) {
        railNet = pair.netB;
        railPinNum = pair.pinB.pinNumber;
      } else if (isGroundNetName(pair.netB) && !isGroundNetName(pair.netA)) {
        railNet = pair.netA;
        railPinNum = pair.pinA.pinNumber;
      }
      if (!railNet || !railPinNum) continue;
      if (!capsByRail.has(railNet)) capsByRail.set(railNet, []);
      capsByRail.get(railNet)!.push({ cap, padNumber: railPinNum });
    }

    for (const comp of enriched) {
      const spec = comp.datasheetSpec;
      if (!spec || !('requiresDecoupling' in spec) || !spec.requiresDecoupling || !comp.source.pcb) {
        continue;
      }

      let powerCandidates: string[] = [];
      if (spec.kind === 'ic') powerCandidates = spec.vddPins;
      else if (spec.kind === 'charger') powerCandidates = [...spec.vinPins, ...spec.batPins];
      else if (spec.kind === 'regulator_fixed' || spec.kind === 'regulator_adj') {
        powerCandidates = [...spec.vinPins, ...(spec.voutPins ?? [])];
      }

      // Deduplicate by rail net (some regulators have 2 VOUT pins internally bridged)
      const padsByRail = new Map<string, string[]>();
      for (const p of comp.source.schematic?.pins ?? []) {
        if (!matchesPinList(p, powerCandidates) || !p.net || isGroundNetName(p.net)) continue;
        if (!rails[p.net]?.isSupplyRail) continue;
        if (!padsByRail.has(p.net)) padsByRail.set(p.net, []);
        padsByRail.get(p.net)!.push(p.pinNumber);
      }

      for (const [railNet, pinNums] of padsByRail.entries()) {
        const candCaps = capsByRail.get(railNet) ?? [];
        if (candCaps.length === 0) continue; // Only check placement distance when a decoupling cap exists on the rail

        let best: { cap: EnrichedComponent; distMm: number; distMil: number; icPadNum: string; capPadNum: string } | null =
          null;
        for (const icPadNum of pinNums) {
          for (const cc of candCaps) {
            const dist = getPadDistance(
              hsg,
              { designator: comp.designator, padNumber: icPadNum },
              { designator: cc.cap.designator, padNumber: cc.padNumber },
            );
            if (!dist) continue;
            if (!best || dist.distanceMm < best.distMm) {
              best = {
                cap: cc.cap,
                distMm: dist.distanceMm,
                distMil: dist.distanceMil,
                icPadNum,
                capPadNum: cc.padNumber,
              };
            }
          }
        }

        if (best && best.distMm > maxDecouplingMm) {
          const icMarker = makePcbCompMarker(comp, best.icPadNum);
          const capMarker = makePcbCompMarker(best.cap, best.capPadNum);
          pushFinding({
            code: 'PCB_DECOUPLING_TOO_FAR',
            severity: 'critical',
            category: 'pcb_layout',
            title: `PCB 去耦电容距芯片电源脚过远 (${best.cap.designator} <-> ${comp.designator}.${best.icPadNum})`,
            message: `网络 ${railNet} 上去耦电容 ${best.cap.designator} 焊盘距 ${comp.designator}.${best.icPadNum} 实测欧氏距离 ${round2(best.distMm)} mm (${round2(best.distMil)} mil)，超过上限 ${maxDecouplingMm} mm。`,
            mathEvidence: `dist(${comp.designator}.${best.icPadNum}, ${best.cap.designator}.${best.capPadNum}) = ${round2(best.distMm)} mm > ${maxDecouplingMm} mm`,
            components: [comp.designator, best.cap.designator],
            nets: [railNet],
            schematicMarkers: [makeSchMarker(comp), makeSchMarker(best.cap)],
            pcbMarkers: [icMarker, capMarker].filter((m): m is NonNullable<typeof m> => m !== null),
            autoFixable: true,
            remediation: {
              summary: `在 PCB 上将去耦电容 ${best.cap.designator} 重定位至距 ${comp.designator}.${best.icPadNum} ≤ 4mm 范围内并局部重连走线。`,
              suggestedAction: {
                action: 'move_decoupling_cap_closer',
                ic: comp.designator,
                icPad: best.icPadNum,
                capacitor: best.cap.designator,
                targetMaxDistanceMm: 4.0,
              },
            },
          });
        }
      }
    }

    // 13. PCB power trace width vs IPC-2221 / minPowerTrackWidthMil
    for (const rail of Object.values(rails)) {
      if (!rail.isSupplyRail) continue;
      const stats = getNetTraceWidthStats(hsg, rail.net);
      if (!stats || stats.segmentCount === 0 || stats.minWidthMil === null) continue;
      if (stats.hasCopperPour) continue;

      const ipcRequiredMil = rail.estimatedCurrentA
        ? computeIpc2221OuterWidthMil(rail.estimatedCurrentA, 10, 1)
        : 0;
      const overrideRequiredMil = effectiveOpts.minPowerTrackWidthMil ?? 0;
      const requiredMil = Math.max(ipcRequiredMil, overrideRequiredMil);
      if (requiredMil <= 0) continue;

      if (stats.minWidthMil + 0.2 < requiredMil) {
        const netObj = hsg.nets[rail.net];
        const badTracks = netObj.tracks.filter((t) => t.widthMil + 0.2 < requiredMil);
        const pcbMarkers = badTracks.slice(0, 10).map((t) => ({
          xMil: round2((t.startXMil + t.endXMil) / 2),
          yMil: round2((t.startYMil + t.endYMil) / 2),
          layerId: t.layerId,
          primitiveId: t.id,
          label: `${rail.net} (${t.widthMil}mil < ${round2(requiredMil)}mil)`,
        }));
        const targetRuleMil = Math.ceil(requiredMil);

        pushFinding({
          code: 'PCB_TRACE_CURRENT_UNDERSIZE',
          severity: 'critical',
          category: 'pcb_layout',
          title: `PCB 电源走线载流线宽不足 (${rail.net}: ${stats.minWidthMil}mil < ${round2(requiredMil)}mil)`,
          message: `网络 ${rail.net} 存在 ${badTracks.length} 段最细 ${stats.minWidthMil} mil (${round2(stats.minWidthMil * 0.0254)} mm) 走线，无法满足 ${rail.estimatedCurrentA ? `${rail.estimatedCurrentA}A (IPC-2221 1oz ΔT=10°C)` : '目标电源线宽规则'} 所需 ${round2(requiredMil)} mil。`,
          mathEvidence: rail.estimatedCurrentA
            ? `IPC-2221(I=${rail.estimatedCurrentA}A, 1oz, ΔT=10°C) => W_min=${ipcRequiredMil}mil; actual=${stats.minWidthMil}mil`
            : `Rule minPowerTrackWidthMil=${overrideRequiredMil}mil > actual=${stats.minWidthMil}mil`,
          components: [],
          nets: [rail.net],
          schematicMarkers: [],
          pcbMarkers,
          autoFixable: true,
          remediation: {
            summary: `在 PCB_Drc 写入网络类规则将 ${rail.net} 线宽加粗至 ≥${targetRuleMil}mil 并重布线。`,
            suggestedAction: {
              action: 'widen_power_net_tracks',
              net: rail.net,
              currentMinWidthMil: stats.minWidthMil,
              requiredWidthMil: targetRuleMil,
              offendingTrackIds: badTracks.map((t) => t.id),
            },
          },
        });
      }
    }
  }

  // 14. Unknown IC spec non-hallucination guardrail
  for (const c of enriched) {
    if (c.category === 'ic' && c.specStatus === 'UNKNOWN') {
      const mPcb = makePcbCompMarker(c);
      pushFinding({
        code: 'PART_SPEC_UNKNOWN',
        severity: 'info',
        category: 'component_spec',
        title: `未收录器件参数降级标注 (${c.designator}: ${c.mpn ?? c.designator})`,
        message: `器件 ${c.designator} (${c.mpn ?? 'N/A'}, LCSC=${c.lcscPart ?? '无'}) 在离线规格库及属性中缺少耐压/供电区间参数，已强制标记为 UNKNOWN (Confidence: Low)，严禁编造参数或自动改图。`,
        components: [c.designator],
        nets: [],
        schematicMarkers: [makeSchMarker(c)],
        pcbMarkers: mPcb ? [mPcb] : [],
        autoFixable: false,
        remediation: {
          summary: `请补充 ${c.designator} 官方 Datasheet PDF 或配置真实供电与耐压参数后人工复核。`,
        },
      });
    }
  }

  const pcbCraftsmanship = hasPcbData ? analyzePcbCraftsmanship(hsg, enriched) : undefined;
  if (pcbCraftsmanship && (effectiveOpts.includePcbCraftFindings || options?.includePcbCraftFindings)) {
    const craftFindings = buildPcbCraftFindings(pcbCraftsmanship, seq);
    for (const cf of craftFindings) {
      findings.push(cf);
      seq++;
    }
  }

  const counts = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    warning: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  return {
    projectName: hsg.projectName,
    projectDir: hsg.projectDir,
    auditDurationMs: round4(performance.now() - startedAt),
    hsg,
    enrichedComponents: enriched,
    rails,
    ...(pcbCraftsmanship ? { pcbCraftsmanship } : {}),
    findings,
    counts,
  };
}

/**
 * Convenience entry point: parse an `.eprj3` project from disk, build its HSG,
 * enrich component specs, and execute the full deterministic audit.
 */
export function auditProject(projectPathOrDir: string, options?: AuditOptions): AuditResult {
  const hsg = buildHardwareSemanticGraph(projectPathOrDir);
  return auditHardwareGraph(hsg, options);
}
