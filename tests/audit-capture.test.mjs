import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditProject } from '../src/auditor/auditor.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { resolveEprj3Project } from '../src/parser/hsg-builder.ts';
import {
  applyCanvasMarkers,
  clearCanvasMarkers,
  exportVisualAuditReport,
} from '../src/report/audit-report.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const case01Dir = path.join(repoRoot, 'examples', '01_ldo_dcdc_overvoltage');
const case04Dir = path.join(repoRoot, 'examples', '04_clean_reference_board');

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-audit-capture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function toBase64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

async function runRemoteScript(code, eda) {
  class MockFileReader {
    readAsDataURL(blob) {
      queueMicrotask(() => {
        if (blob === null || blob === undefined) {
          this.onerror?.(new Error('empty blob'));
          return;
        }
        const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(String(blob), 'utf8');
        this.result = `data:image/png;base64,${buf.toString('base64')}`;
        this.onload?.();
      });
    }
  }
  const fn = new Function('eda', 'FileReader', `return (async () => {\n${code}\n})();`);
  return await fn(eda, MockFileReader);
}

function captureExportScript(projectDir, auditRes, options = {}) {
  let capturedCode = null;
  const outDir = options.outDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cg-extract-'));
  const runner = {
    open: () => ({ ok: true, value: { sessionId: 'extract-sid' } }),
    closeSession: () => ({ ok: true }),
    invoke: (_sid, code) => {
      capturedCode = code;
      return { ok: false, error: { code: 'CAPTURED_FOR_TEST', message: 'stop' } };
    },
  };
  assert.throws(
    () =>
      exportVisualAuditReport(runner, projectDir, auditRes, {
        ...options,
        outDir,
      }),
    /CAPTURED_FOR_TEST/,
  );
  if (!options.outDir) fs.rmSync(outDir, { recursive: true, force: true });
  assert.ok(typeof capturedCode === 'string' && capturedCode.length > 0);
  return capturedCode;
}

/**
 * Stateful headless EDA mock modeling 4.1.123's N-frame render lag on
 * `getCurrentRenderedAreaImage`: every visual state transition (zoom, marker
 * add, marker remove) queues `lagFrames` stale frames before the new image
 * becomes visible.
 */
function createLaggingEdaMock(opts = {}) {
  const lagFrames = opts.lagFrames ?? 1;
  const timers = [];
  const calls = {
    openDocument: [],
    activateDocument: [],
    zoomToAllPrimitives: [],
    removeIndicatorMarkers: [],
    generateIndicatorMarkers: [],
    getCurrentRenderedAreaImage: [],
  };

  const tabState = {
    'tab-sch': {
      currentFrame: 'SCH_BLANK_GRID_50754',
      pendingFrames: [],
      markers: [],
    },
    'tab-pcb': {
      currentFrame: 'PCB_PARTIAL_INITIAL',
      pendingFrames: [],
      markers: [],
    },
  };

  function enqueueTransition(tabId, nextFrame) {
    const st = tabState[tabId];
    st.pendingFrames = [];
    for (let i = 0; i < lagFrames; i++) {
      st.pendingFrames.push(st.currentFrame);
    }
    st.pendingFrames.push(nextFrame);
    st.currentFrame = nextFrame;
  }

  let unstableCounter = 0;

  const eda = {
    sys_Timer: {
      setTimeoutTimer: (_id, ms, cb) => {
        timers.push(ms);
        queueMicrotask(cb);
      },
    },
    dmt_Project: {
      getReadyState: async () => true,
      getCurrentProjectInfo: async () => ({ uuid: 'proj-1' }),
      waitForReady: async () => true,
    },
    dmt_Schematic: {
      getAllSchematicPagesInfo: async () => opts.pages ?? [{ uuid: 'page-1' }],
    },
    dmt_Pcb: {
      getAllPcbsInfo: async () => opts.pcbs ?? [{ uuid: 'pcb-1' }],
    },
    dmt_EditorControl: {
      openDocument: async (uuid) => {
        calls.openDocument.push(uuid);
        if (uuid === 'page-1') return 'tab-sch';
        if (uuid === 'pcb-1') return 'tab-pcb';
        return null;
      },
      waitForDocumentReady: async (tabId) => {
        if (opts.readyResult && tabId in opts.readyResult) return opts.readyResult[tabId];
        return true;
      },
      activateDocument: async (tabId) => {
        calls.activateDocument.push(tabId);
        return true;
      },
      zoomToAllPrimitives: async (tabId) => {
        calls.zoomToAllPrimitives.push(tabId);
        if (opts.zoomResult && tabId in opts.zoomResult) return opts.zoomResult[tabId];
        enqueueTransition(tabId, tabId === 'tab-sch' ? 'SCH_BASE_130829' : 'PCB_BASE_129195');
        return { minX: 0, minY: 0, maxX: 1000, maxY: 600 };
      },
      removeIndicatorMarkers: async (tabId) => {
        calls.removeIndicatorMarkers.push(tabId);
        if (opts.removeResult && tabId in opts.removeResult) return opts.removeResult[tabId];
        const hadMarkers = tabState[tabId].markers.length > 0;
        tabState[tabId].markers = [];
        if (hadMarkers) {
          enqueueTransition(tabId, tabId === 'tab-sch' ? 'SCH_BASE_130829' : 'PCB_BASE_129195');
        }
        return true;
      },
      generateIndicatorMarkers: async (shapes, color, lineWidth, zoom, tabId) => {
        calls.generateIndicatorMarkers.push({ shapes, color, lineWidth, zoom, tabId });
        if (opts.generateResult && tabId in opts.generateResult) return opts.generateResult[tabId];
        tabState[tabId].markers = shapes;
        if (!opts.freezeFrameOnMarkers?.[tabId]) {
          const next =
            tabId === 'tab-sch'
              ? `SCH_MARKED_${shapes.length}_146297`
              : `PCB_MARKED_${shapes.length}_144568`;
          enqueueTransition(tabId, next);
        }
        return true;
      },
      getCurrentRenderedAreaImage: async (tabId) => {
        calls.getCurrentRenderedAreaImage.push(tabId);
        if (opts.nullImageOn?.[tabId]) return null;
        if (opts.unstableAfterMarkers?.[tabId] && tabState[tabId].markers.length > 0) {
          return Buffer.from(`UNSTABLE_${tabId}_${++unstableCounter}`, 'utf8');
        }
        const st = tabState[tabId];
        const frame = st.pendingFrames.length > 0 ? st.pendingFrames.shift() : st.currentFrame;
        return Buffer.from(frame, 'utf8');
      },
    },
  };

  return { eda, calls, timers, tabState };
}

test('1-frame and 2-frame render lag are discarded so SCH and PCB capture stable annotated frames and clean up in finally', async (t) => {
  const audit01 = auditProject(case01Dir);
  const digestBefore = computeProjectDigest(case01Dir).rootSha256;
  const code = captureExportScript(case01Dir, audit01, {
    keepMarkers: false,
    captureScreenshots: true,
  });

  // Never calls document-mutating APIs inside visual export
  assert.doesNotMatch(code, /\.save\(|deleteBoard|deleteSchematic|deletePcb|replace\(|overwrite/);

  for (const lagFrames of [1, 2]) {
    const mock = createLaggingEdaMock({ lagFrames });
    const res = await runRemoteScript(code, mock.eda);

    assert.equal(res.schOk, true);
    assert.equal(res.schHighlighted, 5);
    assert.equal(res.schPngBase64, toBase64('SCH_MARKED_5_146297'));
    assert.equal(res.pcbOk, true);
    assert.equal(res.pcbHighlighted, 5);
    assert.equal(res.pcbPngBase64, toBase64('PCB_MARKED_5_144568'));

    // Original generateIndicatorMarkers parameters preserved
    assert.equal(mock.calls.generateIndicatorMarkers.length, 2);
    const [schCall, pcbCall] = mock.calls.generateIndicatorMarkers;
    assert.equal(schCall.shapes.length, 5);
    assert.equal(schCall.lineWidth, 3);
    assert.equal(schCall.zoom, false);
    assert.equal(schCall.tabId, 'tab-sch');
    assert.equal(pcbCall.shapes.length, 5);
    assert.equal(pcbCall.lineWidth, 8);
    assert.equal(pcbCall.zoom, false);
    assert.equal(pcbCall.tabId, 'tab-pcb');

    // Timing protocol: 500ms after activateDocument, 450ms between frames
    assert.ok(mock.timers.filter((ms) => ms === 500).length === 2);
    assert.ok(mock.timers.filter((ms) => ms === 450).length >= 12);

    // Pre-clear before zoom + finally cleanup after capture when keepMarkers=false
    assert.deepEqual(
      mock.calls.removeIndicatorMarkers,
      ['tab-sch', 'tab-sch', 'tab-pcb', 'tab-pcb'],
    );
    assert.deepEqual(mock.tabState['tab-sch'].markers, []);
    assert.deepEqual(mock.tabState['tab-pcb'].markers, []);

    if (lagFrames === 1) {
      const outDir = path.join(makeSandbox(t), 'report');
      let closed = [];
      const runner = {
        open: () => ({ ok: true, value: { sessionId: 'tmp-sid' } }),
        closeSession: (sid, destroy) => {
          closed.push([sid, destroy]);
          return { ok: true };
        },
        invoke: () => ({ ok: true, value: res }),
      };
      const out = exportVisualAuditReport(runner, case01Dir, audit01, {
        outDir,
        keepMarkers: false,
        captureScreenshots: true,
      });
      assert.equal(out.schematicMarkersHighlighted, 5);
      assert.equal(out.pcbMarkersHighlighted, 5);
      assert.equal(fs.readFileSync(out.schematicPngPath, 'utf8'), 'SCH_MARKED_5_146297');
      assert.equal(fs.readFileSync(out.pcbPngPath, 'utf8'), 'PCB_MARKED_5_144568');
      assert.ok(fs.existsSync(out.markdownPath));
      assert.ok(fs.existsSync(out.htmlPath));
      assert.ok(fs.existsSync(out.jsonPath));
      assert.deepEqual(closed, [['tmp-sid', true]]);
    }
  }

  assert.equal(computeProjectDigest(case01Dir).rootSha256, digestBefore);
});

test('Fails loudly when annotated canvas stays identical to baseline or never stabilizes, while still cleaning up markers', async () => {
  const audit01 = auditProject(case01Dir);
  const code = captureExportScript(case01Dir, audit01, {
    keepMarkers: false,
    captureScreenshots: true,
  });

  // Case A: generateIndicatorMarkers returns true, PNG is non-empty, but content never changes from baseline
  const frozenSch = createLaggingEdaMock({ freezeFrameOnMarkers: { 'tab-sch': true } });
  await assert.rejects(
    runRemoteScript(code, frozenSch.eda),
    /identical to unmarked baseline/,
  );
  // Pre-clear + finally cleanup on SCH even though capture threw
  assert.deepEqual(frozenSch.calls.removeIndicatorMarkers, ['tab-sch', 'tab-sch']);
  assert.deepEqual(frozenSch.tabState['tab-sch'].markers, []);

  // Case B: PCB stays identical to baseline after SCH succeeds
  const frozenPcb = createLaggingEdaMock({ freezeFrameOnMarkers: { 'tab-pcb': true } });
  await assert.rejects(
    runRemoteScript(code, frozenPcb.eda),
    /pcb annotated screenshot stayed identical to unmarked baseline/,
  );
  assert.deepEqual(
    frozenPcb.calls.removeIndicatorMarkers,
    ['tab-sch', 'tab-sch', 'tab-pcb', 'tab-pcb'],
  );
  assert.deepEqual(frozenPcb.tabState['tab-pcb'].markers, []);

  // Case C: frames keep changing and never stabilize across two consecutive captures
  const unstable = createLaggingEdaMock({ unstableAfterMarkers: { 'tab-sch': true } });
  await assert.rejects(
    runRemoteScript(code, unstable.eda),
    /did not stabilize/,
  );
  assert.deepEqual(unstable.calls.removeIndicatorMarkers, ['tab-sch', 'tab-sch']);
});

test('Zero-marker project (Case-04) still discards warmup frame, captures stable baseline, and skips marker generation', async () => {
  const audit04 = auditProject(case04Dir);
  assert.equal(audit04.counts.critical, 0);
  assert.equal(audit04.counts.warning, 0);

  const code = captureExportScript(case04Dir, audit04, {
    keepMarkers: false,
    captureScreenshots: true,
  });
  const mock = createLaggingEdaMock({ lagFrames: 1 });
  const res = await runRemoteScript(code, mock.eda);

  assert.equal(res.schOk, true);
  assert.equal(res.schHighlighted, 0);
  assert.equal(res.schPngBase64, toBase64('SCH_BASE_130829'));
  assert.equal(res.pcbOk, true);
  assert.equal(res.pcbHighlighted, 0);
  assert.equal(res.pcbPngBase64, toBase64('PCB_BASE_129195'));
  assert.equal(mock.calls.generateIndicatorMarkers.length, 0);
  // Only pre-clear before zoom; no redundant post-cleanup when no markers were drawn
  assert.deepEqual(mock.calls.removeIndicatorMarkers, ['tab-sch', 'tab-pcb']);
});

test('keepMarkers=true preserves canvas markers and captureScreenshots=false skips image capture', async (t) => {
  const audit01 = auditProject(case01Dir);

  // keepMarkers=true with screenshots
  const keepCode = captureExportScript(case01Dir, audit01, {
    keepMarkers: true,
    captureScreenshots: true,
  });
  const keepMock = createLaggingEdaMock({ lagFrames: 1 });
  const keepRes = await runRemoteScript(keepCode, keepMock.eda);
  assert.equal(keepRes.schOk, true);
  assert.equal(keepRes.pcbOk, true);
  // Only pre-clear before zoom; markers kept on both tabs after capture
  assert.deepEqual(keepMock.calls.removeIndicatorMarkers, ['tab-sch', 'tab-pcb']);
  assert.equal(keepMock.tabState['tab-sch'].markers.length, 5);
  assert.equal(keepMock.tabState['tab-pcb'].markers.length, 5);

  // captureScreenshots=false with keepMarkers=false
  const noShotCode = captureExportScript(case01Dir, audit01, {
    keepMarkers: false,
    captureScreenshots: false,
  });
  const noShotMock = createLaggingEdaMock({ lagFrames: 1 });
  const noShotRes = await runRemoteScript(noShotCode, noShotMock.eda);
  assert.equal(noShotRes.schOk, true);
  assert.equal(noShotRes.schHighlighted, 5);
  assert.equal(noShotRes.schPngBase64, null);
  assert.equal(noShotRes.pcbOk, true);
  assert.equal(noShotRes.pcbHighlighted, 5);
  assert.equal(noShotRes.pcbPngBase64, null);
  assert.equal(noShotMock.calls.getCurrentRenderedAreaImage.length, 0);
  assert.deepEqual(
    noShotMock.calls.removeIndicatorMarkers,
    ['tab-sch', 'tab-sch', 'tab-pcb', 'tab-pcb'],
  );

  // End-to-end exportVisualAuditReport with captureScreenshots=false writes reports without PNGs
  const outDir = path.join(makeSandbox(t), 'no-shot');
  const out = exportVisualAuditReport(
    {
      open: () => ({ ok: true, value: { sessionId: 'no-shot-sid' } }),
      closeSession: () => ({ ok: true }),
      invoke: () => ({ ok: true, value: noShotRes }),
    },
    case01Dir,
    audit01,
    { outDir, keepMarkers: false, captureScreenshots: false },
  );
  assert.equal(out.schematicPngPath, null);
  assert.equal(out.pcbPngPath, null);
  assert.equal(fs.existsSync(path.join(outDir, 'schematic_annotated.png')), false);
  assert.equal(fs.existsSync(path.join(outDir, 'pcb_annotated.png')), false);
  assert.ok(fs.existsSync(out.markdownPath));
  assert.ok(fs.existsSync(out.htmlPath));
  assert.ok(fs.existsSync(out.jsonPath));
});

test('Marker generation failure, empty screenshot, and document readiness failure fail loudly with cleanup', async (t) => {
  const audit01 = auditProject(case01Dir);
  const code = captureExportScript(case01Dir, audit01, {
    keepMarkers: false,
    captureScreenshots: true,
  });

  // generateIndicatorMarkers returns false -> fails loudly + finally cleanup runs
  const genFail = createLaggingEdaMock({ generateResult: { 'tab-sch': false } });
  await assert.rejects(runRemoteScript(code, genFail.eda), /generateIndicatorMarkers failed on sch/);
  assert.deepEqual(genFail.calls.removeIndicatorMarkers, ['tab-sch', 'tab-sch']);

  // getCurrentRenderedAreaImage returns null -> fails loudly
  const nullImg = createLaggingEdaMock({ nullImageOn: { 'tab-pcb': true } });
  await assert.rejects(runRemoteScript(code, nullImg.eda), /non-empty screenshot/);

  // waitForDocumentReady returns false -> fails loudly
  const notReady = createLaggingEdaMock({ readyResult: { 'tab-sch': false } });
  await assert.rejects(runRemoteScript(code, notReady.eda), /document ready/);

  // Node-side exportVisualAuditReport rejects invalid/empty payloads and still closes ownSessionId
  const outDir = path.join(makeSandbox(t), 'fail-check');
  for (const badValue of [
    { schOk: false, schHighlighted: 0, schPngBase64: toBase64('a'), pcbOk: true, pcbHighlighted: 5, pcbPngBase64: toBase64('b') },
    { schOk: true, schHighlighted: 5, schPngBase64: '', pcbOk: true, pcbHighlighted: 5, pcbPngBase64: toBase64('b') },
    { schOk: true, schHighlighted: 5, schPngBase64: toBase64('a'), pcbOk: true, pcbHighlighted: 3, pcbPngBase64: toBase64('b') },
  ]) {
    let closed = [];
    const runner = {
      open: () => ({ ok: true, value: { sessionId: 'own-fail-sid' } }),
      closeSession: (sid, destroy) => {
        closed.push([sid, destroy]);
        return { ok: true };
      },
      invoke: () => ({ ok: true, value: badValue }),
    };
    assert.throws(() =>
      exportVisualAuditReport(runner, case01Dir, audit01, {
        outDir,
        keepMarkers: false,
        captureScreenshots: true,
      }),
    );
    assert.deepEqual(closed, [['own-fail-sid', true]]);
  }
});

test('User sessions are reused safely without closing, mismatched sessions are rejected, and clearCanvasMarkers does not hide errors', (t) => {
  const audit01 = auditProject(case01Dir);
  const manifest = resolveEprj3Project(case01Dir);
  const outDir = path.join(makeSandbox(t), 'reuse');

  let opened = 0;
  let closed = 0;
  const userRunner = {
    sessionList: () => ({
      ok: true,
      value: [
        { sessionId: 'user-sid', status: 'alive', origin: 'user', path: case01Dir },
        { sessionId: 'other-sid', status: 'alive', origin: 'user', path: case04Dir },
      ],
    }),
    open: () => {
      opened++;
      return { ok: true, value: { sessionId: 'unexpected' } };
    },
    closeSession: () => {
      closed++;
      return { ok: true };
    },
    invoke: (sid) => {
      assert.equal(sid, 'user-sid');
      return {
        ok: true,
        value: {
          schOk: true,
          schHighlighted: 5,
          schPngBase64: toBase64('SCH_MARKED_5'),
          pcbOk: true,
          pcbHighlighted: 5,
          pcbPngBase64: toBase64('PCB_MARKED_5'),
        },
      };
    },
  };

  // Reuses existing user session matched by projectDir and never opens or closes it
  const out = exportVisualAuditReport(userRunner, case01Dir, audit01, { outDir });
  assert.equal(out.schematicMarkersHighlighted, 5);
  assert.equal(opened, 0);
  assert.equal(closed, 0);

  // Rejects an explicit sessionId belonging to another project without invoking or closing
  assert.throws(
    () =>
      exportVisualAuditReport(userRunner, case01Dir, audit01, {
        outDir,
        sessionId: 'other-sid',
      }),
    /does not match project/,
  );
  assert.throws(
    () =>
      applyCanvasMarkers(audit01, userRunner, {
        sessionId: 'other-sid',
      }),
    /does not match project/,
  );
  assert.equal(closed, 0);

  // clearCanvasMarkers fails accurately when invoke fails
  const failClear = clearCanvasMarkers(
    manifest.projectDir,
    {
      sessionList: () => ({
        ok: true,
        value: [{ sessionId: 'user-sid', status: 'alive', origin: 'user', path: manifest.eprj3Path }],
      }),
      invoke: () => ({ ok: false, error: { code: 'EXECUTION_ERROR', message: 'boom' } }),
    },
  );
  assert.deepEqual(failClear, { clearedSessions: [], schCleared: false, pcbCleared: false });
});
