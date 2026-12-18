import { parseStreamFile, type HardwareSemanticGraph, type HsgComponent } from '../parser/index.ts';

// Constructed from the plan before opening the editor. Never expand this set from
// observed changes or ratlines: doing so would silently authorize unrelated edits.
export class ChangeScope {
  readonly routes = new Set<string>();
  readonly moved = new Map<string, { xMil: number; yMil: number; angle: number }>();
  readonly pins = new Map<string, string>();
  readonly additions = new Map<string, string>();
  readonly replacements = new Map<string, string[]>();

  connect(des: string, number: string, net: string): void {
    if (!des || !number || !net) throw new Error('Missing pin or target net in repair plan');
    const key = des + '.' + number;
    if (this.pins.has(key) && this.pins.get(key) !== net) throw new Error('Conflicting edits: ' + key);
    this.pins.set(key, net);
    this.routes.add(net);
  }

  resistor(des: string, lcsc: string, a: string, b: string): void {
    this.additions.set(des, lcsc);
    this.connect(des, '1', a);
    this.connect(des, '2', b);
  }
}

function pinMap(c: HsgComponent, pcb: boolean) {
  return pcb
    ? (c.pcb?.pads ?? []).map((p) => [p.padNumber, p.net] as const)
    : (c.schematic?.pins ?? []).map((p) => [p.pinNumber, p.net] as const);
}

export function checkComponents(before: HardwareSemanticGraph, after: HardwareSemanticGraph, scope: ChangeScope): string[] {
  const problems: string[] = [];
  const equal = (a: string[], b: string[]) => JSON.stringify(a.sort()) === JSON.stringify(b.sort());
  const expected = [...before.components.map((c) => c.designator), ...scope.additions.keys()];
  if (!equal(expected, after.components.map((c) => c.designator))) problems.push('Unexpected component set');
  for (const des of expected) {
    const old = before.componentsByDesignator[des];
    const now = after.componentsByDesignator[des];
    if (!now?.schematic || !now.pcb || !now.uniqueId || (old && old.uniqueId !== now.uniqueId)) {
      problems.push('Missing or changed identity: ' + des);
      continue;
    }
    if (!old) {
      if (scope.additions.get(des) !== now.lcscPart) problems.push('Unexpected new part: ' + des);
    } else {
      const candidates = scope.replacements.get(des);
      if (candidates ? !candidates.includes(now.lcscPart ?? '') :
          old.lcscPart !== now.lcscPart || old.value !== now.value || old.mpn !== now.mpn) {
        problems.push('Unexpected part: ' + des);
      }
      if (old.packageName !== now.packageName) problems.push('Changed package: ' + des);
      const p = scope.moved.get(des) ?? old.pcb;
      const q = now.pcb;
      if (!p || old.pcb?.layerId !== q.layerId || p.xMil !== q.xMil ||
          p.yMil !== q.yMil || (p.angle - q.angle) % 360 !== 0) problems.push('Unexpected placement: ' + des);
    }
    for (const pcb of [false, true]) {
      const intended = old
        ? pinMap(old, pcb).map(([n, net]) => [n, scope.pins.get(des + '.' + n) ?? net])
        : ['1', '2'].map((n) => [n, scope.pins.get(des + '.' + n)]);
      const actual = pinMap(now, pcb);
      if (!equal(intended.map((p) => JSON.stringify(p)), actual.map((p) => JSON.stringify(p)))) {
        problems.push('Unexpected ' + (pcb ? 'pad' : 'pin') + ' connections: ' + des);
      }
    }
  }
  for (const [key, net] of scope.pins) {
    const k = key.lastIndexOf('.');
    const c = after.componentsByDesignator[key.slice(0, k)];
    if (!c || ![true, false].every((pcb) => pinMap(c, pcb).some(([n, v]) => n === key.slice(k + 1) && v === net))) {
      problems.push('Unconfirmed connection: ' + key);
    }
  }
  return problems;
}

// Inspect the replayed PCB stream rather than the HSG alone. That also covers
// unnamed copper, arc tracks, blind via spans and locked primitives on target nets.
export function protectedGeometry(file: string, routes: ReadonlySet<string>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const parsed = parseStreamFile(file);
  const docs = parsed.documents.filter((d) => d.docType === 'PCB');
  if (parsed.parseErrors || docs.length !== 1) throw new Error('Cannot read PCB geometry');
  for (const { header, payload } of docs[0].records) {
    if (!payload) continue;
    const type = header.type;
    const net = String(payload.netName ?? '');
    if (['LINE', 'ARC', 'VIA'].includes(type)) {
      if (net && routes.has(net) && payload.locked === false &&
          (type === 'VIA' || [1, 2].includes(Number(payload.layerId)))) continue;
    } else if (type !== 'POLY' && type !== 'POUR' && type !== 'REGION') continue;
    const fields = Object.keys(payload).filter((k) => !['zIndex', 'specialColor'].includes(k)).sort();
    const signature = JSON.stringify([type, fields.map((k) => [k, payload[k]])]);
    if (!result.has(net)) result.set(net, []);
    result.get(net)!.push(signature);
  }
  for (const values of result.values()) values.sort();
  return result;
}

export function geometryDifferences(before: Map<string, string[]>, after: Map<string, string[]>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((net) =>
    JSON.stringify(before.get(net)) !== JSON.stringify(after.get(net))).map((net) => net || '<unnamed>');
}
