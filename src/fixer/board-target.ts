import fs from 'node:fs';
import path from 'node:path';
import { parseStreamFile, type Eprj3ProjectManifest } from '../parser/index.ts';

export type BoardTarget = { board: string; schematic: string; page: string; pcb: string };

function singleEntry(value: unknown, label: string): Record<string, unknown> {
  const entries = Object.entries(value ?? {});
  const [key, item] = entries[0] ?? [];
  if (entries.length !== 1 || !key || item?.uuid !== key) {
    throw new Error(`仅支持唯一板、唯一原理图、单图页和唯一 PCB。${label} 数量或 UUID 异常，请只读审查。`);
  }
  return item;
}

// The offline HSG currently joins by designator. Never infer an editable board by array order.
export function getBoardTarget(m: Eprj3ProjectManifest): BoardTarget {
  const profile = m.rawManifest.profile as Record<string, unknown>;
  if (fs.readdirSync(m.projectDir).filter((f) => /[.]eprj3$/i.test(f)).length !== 1) {
    throw new Error('工程目录中存在多份清单，请先隔离目标工程。');
  }
  const board = singleEntry(profile?.boards, '板');
  const sch = singleEntry(profile.schematics, '原理图');
  const page = singleEntry(profile.sheets, '图页');
  const pcb = singleEntry(profile.pcbs, 'PCB');
  if (sch.board !== board.uuid || pcb.board !== board.uuid || page.schematic_uuid !== sch.uuid) {
    throw new Error('板、原理图、图页或 PCB 关联不一致，请在 EDA 中确认。');
  }
  for (const [files, item, kind, subdir, ext] of [
    [m.schematicPages, page, 'SCH_PAGE', 'sch', '.esch2'],
    [m.pcbs, pcb, 'PCB', 'pcb', '.epcb2'],
  ] as const) {
    const root = path.join(m.projectDir, subdir);
    const paths = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((p) => p.toLowerCase().endsWith(ext));
    if (files.length !== 1 || files[0].uuid !== item.uuid || paths.length !== 1 ||
        fs.realpathSync.native(files[0].filePath) !== fs.realpathSync.native(path.join(root, paths[0]))) {
      throw new Error(kind + ' 源文件不唯一或与清单不一致。');
    }
    const stream = parseStreamFile(files[0].filePath);
    const docs = stream.documents.filter((d) => d.docType === kind);
    if (stream.parseErrors || docs.length !== 1 || docs[0].uuid !== item.uuid) {
      throw new Error(kind + ' 文件解析失败或文档 UUID 不匹配。');
    }
    const meta = docs[0].records.find((r) => r.header.type === 'META')?.payload;
    if (kind === 'SCH_PAGE' ? meta?.schematic !== sch.uuid : meta?.board !== board.uuid) {
      throw new Error(kind + ' 源文件中的关联与清单不符。');
    }
  }
  const folder = path.dirname(m.schematicPages[0].filePath);
  const cfg = fs.readdirSync(folder).filter((name) => name.toLowerCase().endsWith('.ecfg'));
  if (cfg.length !== 1) throw new Error('缺少唯一的原理图 .ecfg 关联文件，请先在 EDA 确认并保存。');
  const data = parseStreamFile(path.join(folder, cfg[0]));
  const docs = data.documents.filter((d) => d.docType === 'SCH');
  if (data.parseErrors || docs.length !== 1 || docs[0].uuid !== sch.uuid ||
      docs[0].records.find((r) => r.header.type === 'META')?.payload?.board !== board.uuid) {
    throw new Error('.ecfg 原理图关联不匹配，请人工复核。');
  }
  return { board: String(board.uuid), schematic: String(sch.uuid), page: String(page.uuid), pcb: String(pcb.uuid) };
}

// Embedded in the editor scripts before saving, mutating or verifying a live document.
export function liveBoardGuard(target: BoardTarget): string {
  return `
const expected = ${JSON.stringify(target)};
const onlyDocument = (items, uuid, label) => {
  if (!Array.isArray(items) || items.length !== 1 || items[0]?.uuid !== uuid)
    throw new Error('Ambiguous or mismatched live ' + label);
  return items[0];
};
const board = onlyDocument(await eda.dmt_Board.getAllBoardsInfo(), expected.board, 'board');
const sch = onlyDocument(await eda.dmt_Schematic.getAllSchematicsInfo(), expected.schematic, 'schematic');
const page = onlyDocument(sch.page, expected.page, 'schematic page');
const pcb = onlyDocument(await eda.dmt_Pcb.getAllPcbsInfo(), expected.pcb, 'PCB');
if (board.pcb?.uuid !== pcb.uuid || board.schematic?.uuid !== sch.uuid ||
    (sch.parentBoardName && sch.parentBoardName !== board.name) ||
    (page.parentSchematicUuid && page.parentSchematicUuid !== sch.uuid)) {
  throw new Error('Live board association does not match the project manifest');
}
const pcbUuid = pcb.uuid;
`;
}
