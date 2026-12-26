import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditProject,
  autoFixProject,
  LcedaRunner,
} from '../src/index.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const assetsDir = path.join(repoRoot, 'docs', 'assets');

const CASES = [
  { id: 'case01b', folder: '01b_feedback_only' },
  { id: 'case02', folder: '02_typec_i2c_power_track' },
  { id: 'case03', folder: '03_level_mismatch_decoupling' },
];

fs.mkdirSync(assetsDir, { recursive: true });
const runner = new LcedaRunner({ timeoutMs: 240_000 });
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function verifyPng(filePath) {
  assert.ok(fs.existsSync(filePath), `Missing PNG: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 15 * 1024, `PNG too small (${buf.length} bytes — possibly blank): ${filePath}`);
  assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `Invalid PNG header: ${filePath}`);
  return buf.length;
}

function collectShapes(auditRes, domain) {
  const seen = new Set();
  const shapes = [];
  for (const f of auditRes.findings) {
    if (f.severity === 'info') continue;
    if (domain === 'sch') {
      for (const m of f.schematicMarkers) {
        const key = `${Math.round(m.x)}:${Math.round(m.y)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.x, y: m.y, r: 75 });
      }
    } else {
      for (const m of f.pcbMarkers) {
        const key = `${Math.round(m.xMil)}:${Math.round(m.yMil)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.xMil, y: m.yMil, r: 95 });
      }
      // Fallback to affected components' PCB coordinates when finding is schematic-only
      if (f.pcbMarkers.length === 0) {
        for (const des of f.components) {
          const pcbComp = auditRes.hsg.componentsByDesignator[des]?.pcb;
          if (!pcbComp) continue;
          const key = `${Math.round(pcbComp.xMil)}:${Math.round(pcbComp.yMil)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          shapes.push({ type: 'circle', x: pcbComp.xMil, y: pcbComp.yMil, r: 95 });
        }
      }
    }
  }
  return shapes;
}

async function captureCanvasPairOnce(projDir, auditRes, withMarkers) {
  const schShapes = withMarkers ? collectShapes(auditRes, 'sch') : [];
  const pcbShapes = withMarkers ? collectShapes(auditRes, 'pcb') : [];

  const openRes = runner.open(projDir, true);
  if (!openRes.ok || !openRes.value?.sessionId) {
    throw new Error(`Failed to open session: ${JSON.stringify(openRes.error)}`);
  }
  const sid = openRes.value.sessionId;
  try {
    const remoteCode = `
const schShapes = ${JSON.stringify(schShapes)};
const pcbShapes = ${JSON.stringify(pcbShapes)};
const withMarkers = ${JSON.stringify(withMarkers)};
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('sc-' + Math.random(), ms, r));

let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 30000);
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || !projInfo.uuid) {
  throw new Error('Timed out waiting for project to finish loading in session');
}

const blobToBase64 = async (blob) => {
  if (!blob) return null;
  return await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : '');
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
};

let schB64 = null;
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (pages && pages.length > 0) {
  const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
  if (schTab) {
    await eda.dmt_EditorControl.waitForDocumentReady(schTab, 60000);
    await eda.dmt_EditorControl.activateDocument(schTab);
    await eda.dmt_EditorControl.zoomToAllPrimitives(schTab);
    await sleep(1200);
    await eda.dmt_EditorControl.zoomToAllPrimitives(schTab);
    await sleep(600);
    if (withMarkers && schShapes.length > 0) {
      await eda.dmt_EditorControl.generateIndicatorMarkers(
        schShapes,
        { r: 255, g: 45, b: 45, alpha: 1 },
        4,
        false,
        schTab,
      );
      await sleep(1200);
    }
    const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
    schB64 = await blobToBase64(img);
    if (withMarkers) {
      await eda.dmt_EditorControl.removeIndicatorMarkers(schTab);
    }
  }
}

let pcbB64 = null;
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (pcbs && pcbs.length > 0) {
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  if (pcbTab) {
    await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
    await eda.dmt_EditorControl.activateDocument(pcbTab);
    await eda.pcb_Document.zoomToBoardOutline();
    await sleep(1200);
    if (withMarkers && pcbShapes.length > 0) {
      await eda.dmt_EditorControl.generateIndicatorMarkers(
        pcbShapes,
        { r: 255, g: 45, b: 45, alpha: 1 },
        10,
        false,
        pcbTab,
      );
      await sleep(1200);
    }
    const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
    pcbB64 = await blobToBase64(img);
    if (withMarkers) {
      await eda.dmt_EditorControl.removeIndicatorMarkers(pcbTab);
    }
  }
}

return { schB64, pcbB64, schMarkerCount: schShapes.length, pcbMarkerCount: pcbShapes.length };
`;
    const inv = runner.invoke(sid, remoteCode, 180_000);
    if (!inv.ok || !inv.value) {
      throw new Error(`Visual capture invoke failed: ${JSON.stringify(inv.error)}`);
    }
    return inv.value;
  } finally {
    runner.closeSession(sid, true);
  }
}

async function captureCanvasPair(projDir, auditRes, withMarkers) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await captureCanvasPairOnce(projDir, auditRes, withMarkers);
    } catch (err) {
      lastErr = err;
      console.log(`[Showcase] capture attempt ${attempt} failed (${err.message}), cooling down 3s...`);
      await sleepMs(3000);
    }
  }
  throw lastErr;
}

for (const c of CASES) {
  const srcDir = path.join(examplesRoot, c.folder);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `cg-assets-${c.id}-`));
  const preProj = path.join(tmpRoot, 'pre_proj');
  const fixProj = path.join(tmpRoot, 'fix_proj');

  try {
    copyProjectToEmptyDir(srcDir, preProj);
    console.log(`[Showcase] ${c.id}: capturing BEFORE highlight screenshots...`);
    const preAudit = auditProject(preProj);
    const preCap = await captureCanvasPair(preProj, preAudit, true);
    assert.ok(preCap.schB64 && preCap.pcbB64, `${c.id} missing BEFORE base64 PNG`);

    const beforeSchDst = path.join(assetsDir, `${c.id}_before_sch.png`);
    const beforePcbDst = path.join(assetsDir, `${c.id}_before_pcb.png`);
    fs.writeFileSync(beforeSchDst, Buffer.from(preCap.schB64, 'base64'));
    fs.writeFileSync(beforePcbDst, Buffer.from(preCap.pcbB64, 'base64'));

    await sleepMs(3000);

    let fixRes = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      fs.rmSync(fixProj, { recursive: true, force: true });
      copyProjectToEmptyDir(srcDir, fixProj);
      console.log(`[Showcase] ${c.id}: running autoFixProject attempt ${attempt}...`);
      fixRes = await autoFixProject(fixProj, { runner });
      if (fixRes.status === 'FIXED_VERIFIED') break;
      if (
        attempt < 2 &&
        String(fixRes.rollbackReason || '').includes('Timed out waiting for project to finish loading in session')
      ) {
        console.log(`[Showcase] ${c.id}: transient load timeout during autofix, cooling down 3s...`);
        await sleepMs(3000);
        continue;
      }
      break;
    }
    assert.equal(fixRes?.status, 'FIXED_VERIFIED', `${c.id} autofix failed: ${fixRes?.rollbackReason}`);
    assert.equal(fixRes?.gates?.allPassed, true, `${c.id} gates did not all pass`);

    await sleepMs(3000);

    console.log(`[Showcase] ${c.id}: capturing AFTER fixed screenshots...`);
    const postCap = await captureCanvasPair(fixProj, fixRes.postAudit, false);
    assert.ok(postCap.schB64 && postCap.pcbB64, `${c.id} missing AFTER base64 PNG`);

    const afterSchDst = path.join(assetsDir, `${c.id}_after_sch.png`);
    const afterPcbDst = path.join(assetsDir, `${c.id}_after_pcb.png`);
    fs.writeFileSync(afterSchDst, Buffer.from(postCap.schB64, 'base64'));
    fs.writeFileSync(afterPcbDst, Buffer.from(postCap.pcbB64, 'base64'));

    const sizes = {
      beforeSch: verifyPng(beforeSchDst),
      beforePcb: verifyPng(beforePcbDst),
      afterSch: verifyPng(afterSchDst),
      afterPcb: verifyPng(afterPcbDst),
    };
    console.log(
      `[Showcase] ${c.id} OK: markers(sch=${preCap.schMarkerCount}, pcb=${preCap.pcbMarkerCount}) | PNG sizes(B)=${JSON.stringify(sizes)}`,
    );

    await sleepMs(3000);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

console.log('[Showcase] All 12 crisp Before/After PNGs captured cleanly into docs/assets/.');
