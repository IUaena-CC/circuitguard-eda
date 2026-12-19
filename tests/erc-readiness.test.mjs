import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getBoardTarget } from '../src/fixer/board-target.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { runFiveGateVerification } from '../src/fixer/verifier.ts';
import { resolveEprj3Project } from '../src/parser/hsg-builder.ts';
import { executeVerifyFiveGates } from '../src/tools/registry.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const case01bSrc = path.join(repoRoot, 'examples', '01b_feedback_only');
const cleanSrc = path.join(repoRoot, 'examples', '04_clean_reference_board');

function makeTempDir(t, prefix = 'cg-erc-ready-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true });
}

function normPath(p) {
  let resolved = path.resolve(p);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // Allow comparing paths after isolated temp directory cleanup.
  }
  const norm = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function captureRemoteCode(projectDir) {
  let remoteCode = '';
  runFiveGateVerification(
    {
      formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
      invoke: (_sid, code) => {
        remoteCode = code;
        return {
          ok: true,
          value: {
            schItems: [],
            repourOk: true,
            repourError: null,
            pcbPassed: true,
            pcbViolations: [],
            unroutedCount: 0,
          },
        };
      },
    },
    'capture-sid',
    projectDir,
  );
  assert.ok(remoteCode.length > 0, 'Expected runFiveGateVerification to emit remoteCode');
  return remoteCode;
}

function createEdaMock(target, overrides = {}) {
  const calls = [];
  const pcb = { uuid: target.pcb };
  const sch = {
    uuid: target.schematic,
    page: [{ uuid: target.page, parentSchematicUuid: target.schematic }],
  };
  const board = { uuid: target.board, schematic: sch, pcb };
  const defaultProject = { uuid: 'proj-isolated-1' };

  const eda = {
    sys_Timer: {
      setTimeoutTimer: (_id, _ms, cb) => {
        cb();
      },
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => {
        calls.push('getCurrentProjectInfo');
        return overrides.getCurrentProjectInfo
          ? overrides.getCurrentProjectInfo(calls.filter((c) => c === 'getCurrentProjectInfo').length)
          : defaultProject;
      },
      waitForReady: async (uuid, timeoutMs) => {
        calls.push(['waitForReady', uuid, timeoutMs]);
        return overrides.waitForReady ? overrides.waitForReady(uuid, timeoutMs) : true;
      },
    },
    dmt_Board: {
      getAllBoardsInfo: async () => overrides.boards ?? [board],
    },
    dmt_Schematic: {
      getAllSchematicsInfo: async () => overrides.schematics ?? [sch],
      getAllSchematicPagesInfo: async () =>
        overrides.allPages ?? [{ uuid: target.page, parentSchematicUuid: target.schematic }],
    },
    dmt_Pcb: {
      getAllPcbsInfo: async () => overrides.pcbs ?? [pcb],
    },
    dmt_EditorControl: {
      openDocument: async (uuid) => {
        calls.push(['openDocument', uuid]);
        if (overrides.openDocument) return overrides.openDocument(uuid);
        return uuid === target.page ? 'tab-sch-1' : 'tab-pcb-1';
      },
      waitForDocumentReady: async (tabId, timeoutMs) => {
        calls.push(['waitForDocumentReady', tabId, timeoutMs]);
        if (overrides.waitForDocumentReady) return overrides.waitForDocumentReady(tabId, timeoutMs);
        return true;
      },
      activateDocument: async (tabId) => {
        calls.push(['activateDocument', tabId]);
        if (overrides.activateDocument) return overrides.activateDocument(tabId);
        return true;
      },
    },
    sch_Document: {
      waitForAllDocsConsistent: async (opts) => {
        calls.push(['waitForAllDocsConsistent', opts]);
        return overrides.waitForAllDocsConsistent ?? { ok: true };
      },
    },
    sch_Drc: {
      check: async (...args) => {
        calls.push(['sch_Drc.check', ...args]);
        return 'schItems' in overrides ? overrides.schItems : [];
      },
    },
    pcb_PrimitivePour: {
      rebuildAllCopperRegions: async () => {
        calls.push('rebuildAllCopperRegions');
        return 'pours' in overrides ? overrides.pours : [];
      },
    },
    pcb_Drc: {
      check: async (...args) => {
        calls.push(['pcb_Drc.check', ...args]);
        return args[2] === false ? true : [];
      },
    },
    pcb_Document: {
      getRatlines: async (opts) => {
        calls.push(['getRatlines', opts]);
        return overrides.ratlines ?? { total: 0, items: [], hasMore: false };
      },
    },
  };

  return { eda, calls };
}

async function execRemote(code, eda) {
  const fn = new Function('eda', `return (async () => {\n${code}\n})();`);
  return await fn(eda);
}

test('executeVerifyFiveGates isolates Case01B away from open GUI session, cleans up copy, and keeps gates strict', async (t) => {
  const sourceDir = makeTempDir(t, 'cg-case01b-src-');
  copyDir(case01bSrc, sourceDir);
  const sourceManifest = resolveEprj3Project(sourceDir);
  const sourceDigestBefore = computeProjectDigest(sourceDir).rootSha256;

  const guiSid = 'ed9b1fd1-gui-case01b';
  const verifySid = 'cli-verify-isolated-1';
  const openedPaths = [];
  const validatedFiles = [];
  const closedSessions = [];
  let activeVerifySession = null;

  const runner = {
    sessionList: () => ({
      ok: true,
      value: [
        {
          sessionId: guiSid,
          renderId: 1,
          status: 'active',
          headless: false,
          origin: 'user',
          path: sourceManifest.eprj3Path.replace(/\\/g, '/'),
          title: 'Case01B GUI',
        },
        ...(activeVerifySession ? [activeVerifySession] : []),
      ],
    }),
    open: (targetPath, headless) => {
      openedPaths.push({ targetPath, headless });
      activeVerifySession = {
        sessionId: verifySid,
        renderId: 2,
        status: 'active',
        headless: true,
        origin: 'cli',
        path: targetPath,
        title: 'Isolated Verify',
      };
      return { ok: true, value: { sessionId: verifySid, renderId: 2, path: targetPath, headless: true } };
    },
    formatValidate: (filePath) => {
      validatedFiles.push(filePath);
      return { ok: true, value: { ok: true, summary: { error: 0 } } };
    },
    invoke: (sid, code) => {
      assert.equal(sid, verifySid, 'Must never invoke ERC/DRC against the user GUI session');
      assert.match(code, /getAllSchematicPagesInfo/);
      return {
        ok: true,
        value: {
          schItems: [],
          repourOk: true,
          repourError: null,
          pcbPassed: true,
          pcbViolations: [],
          unroutedCount: 0,
        },
      };
    },
    closeSession: (sid, destroy) => {
      closedSessions.push([sid, destroy]);
      activeVerifySession = null;
      return { ok: true, value: { sessionId: sid, status: 'closed' } };
    },
  };

  const out = await executeVerifyFiveGates({ projectPath: sourceDir }, runner);
  assert.equal(out.projectDir, sourceDir);
  assert.deepEqual(out.verificationContext, {
    isolatedCopy: true,
    sourceOpenSessionCount: 1,
  });

  // Never opened or validated the original directory
  assert.equal(openedPaths.length, 1);
  assert.equal(openedPaths[0].headless, true);
  const copyDirPath = path.dirname(openedPaths[0].targetPath);
  assert.notEqual(normPath(copyDirPath), normPath(sourceDir));
  assert.ok(validatedFiles.length > 0);
  for (const file of validatedFiles) {
    assert.ok(
      normPath(file).startsWith(normPath(copyDirPath) + '/'),
      `Expected formatValidate on isolated copy, got ${file}`,
    );
  }

  // Cleaned up isolated session + temp dir without touching the GUI session
  assert.deepEqual(closedSessions, [[verifySid, true]]);
  assert.equal(fs.existsSync(copyDirPath), false, 'Isolated temp copy must be deleted after close');

  // Original project stays byte-identical and gates remain strict (Case01B has 1 critical overvoltage)
  assert.equal(computeProjectDigest(sourceDir).rootSha256, sourceDigestBefore);
  assert.equal(out.gates.schErc.passed, true);
  assert.equal(out.gates.pcbDrc.passed, true);
  assert.equal(out.gates.ratlines.passed, true);
  assert.equal(out.gates.netlistAndSemantic.passed, false);
  assert.equal(out.gates.netlistAndSemantic.remainingCriticalCount, 1);
  assert.equal(out.gates.allPassed, false);
});

test('executeVerifyFiveGates detects GUI session via symlink/junction alias', async (t) => {
  const base = makeTempDir(t, 'cg-erc-alias-');
  const sourceDir = path.join(base, 'case01b');
  copyDir(case01bSrc, sourceDir);
  const aliasDir = path.join(base, 'alias');
  fs.symlinkSync(sourceDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');

  let activeVerify = null;
  let closed = [];
  const runner = {
    sessionList: () => ({
      ok: true,
      value: [
        {
          sessionId: 'gui-alias-sid',
          renderId: 1,
          status: 'active',
          headless: false,
          origin: 'user',
          path: aliasDir,
          title: 'Alias GUI',
        },
        ...(activeVerify ? [activeVerify] : []),
      ],
    }),
    open: (targetPath) => {
      activeVerify = {
        sessionId: 'verify-alias-sid',
        renderId: 2,
        status: 'alive',
        headless: true,
        origin: 'cli',
        path: targetPath,
        title: 'Verify',
      };
      return { ok: true, value: { sessionId: 'verify-alias-sid', renderId: 2, path: targetPath, headless: true } };
    },
    formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
    invoke: () => ({
      ok: true,
      value: { schItems: [], repourOk: true, pcbPassed: true, pcbViolations: [], unroutedCount: 0 },
    }),
    closeSession: (sid, destroy) => {
      closed.push([sid, destroy]);
      activeVerify = null;
      return { ok: true };
    },
  };

  const out = await executeVerifyFiveGates({ projectPath: sourceDir }, runner);
  assert.equal(out.verificationContext.sourceOpenSessionCount, 1);
  assert.deepEqual(closed, [['verify-alias-sid', true]]);
});

test('executeVerifyFiveGates refuses ambiguous multi-board source before inspecting sessions or copying', async (t) => {
  const multiDir = makeTempDir(t, 'cg-erc-multi-');
  copyDir(case01bSrc, multiDir);
  const manifest = resolveEprj3Project(multiDir);
  manifest.rawManifest.profile.boards.extra = {
    ...Object.values(manifest.rawManifest.profile.boards)[0],
    uuid: 'extra',
  };
  fs.writeFileSync(manifest.eprj3Path, JSON.stringify(manifest.rawManifest));
  let touchedRunner = false;
  await assert.rejects(
    executeVerifyFiveGates(
      { projectPath: multiDir },
      { sessionList: () => { touchedRunner = true; return { ok: true, value: [] }; } },
    ),
    /唯一板/,
  );
  assert.equal(touchedRunner, false);
});

test('executeVerifyFiveGates fails closed on bad sessions, refuses to close GUI sessions, and handles cleanup failures', async (t) => {
  const sourceDir = makeTempDir(t, 'cg-erc-failclosed-');
  copyDir(cleanSrc, sourceDir);
  const sourceManifest = resolveEprj3Project(sourceDir);
  const before = computeProjectDigest(sourceDir).rootSha256;

  // 1. sessionList fails before open
  let opened = 0;
  await assert.rejects(
    executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({ ok: false, error: { code: 'BRIDGE_DOWN', message: 'offline' } }),
        open: () => { opened++; return { ok: false }; },
      },
    ),
    /Failed to inspect EDA sessions/,
  );
  assert.equal(opened, 0);

  // 2. open fails while source is open in GUI -> reports active session count, never calls closeSession
  let closed = [];
  await assert.rejects(
    executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({
          ok: true,
          value: [
            { sessionId: 'gui-1', renderId: 1, status: 'active', headless: false, origin: 'user', path: sourceDir, title: 'GUI' },
          ],
        }),
        open: () => ({ ok: false, error: { code: 'PROJECT_NOT_READY', message: 'timed out' } }),
        closeSession: (...args) => { closed.push(args); return { ok: true }; },
      },
    ),
    /source project is open in 1 active EDA session.*PROJECT_NOT_READY/,
  );
  assert.deepEqual(closed, []);

  // 3. open returns pre-existing GUI sessionId -> refuses without closing GUI session and preserves copy
  closed = [];
  let preExistingCopy = '';
  let preExistingErr;
  try {
    await executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({
          ok: true,
          value: [
            { sessionId: 'gui-1', renderId: 1, status: 'active', headless: false, origin: 'user', path: sourceDir, title: 'GUI' },
          ],
        }),
        open: (p) => {
          preExistingCopy = path.dirname(p);
          return { ok: true, value: { sessionId: 'gui-1', renderId: 1, path: sourceDir, headless: false } };
        },
        closeSession: (...args) => { closed.push(args); return { ok: true }; },
      },
    );
  } catch (err) {
    preExistingErr = err;
  }
  assert.ok(preExistingErr);
  assert.match(preExistingErr.message, /refused pre-existing EDA session gui-1/);
  assert.match(preExistingErr.message, /Preserved isolated verification copy/);
  assert.deepEqual(closed, []);
  assert.equal(fs.existsSync(preExistingCopy), true);
  fs.rmSync(preExistingCopy, { recursive: true, force: true });

  // 4. post-open sessionList reports origin:'user' -> refuses without closing it and preserves copy
  closed = [];
  let listCalls = 0;
  let userCopy = '';
  let userErr;
  try {
    await executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => {
          listCalls++;
          if (listCalls === 1) return { ok: true, value: [] };
          return {
            ok: true,
            value: [
              { sessionId: 'sneaky-user', renderId: 3, status: 'active', headless: false, origin: 'user', path: sourceDir, title: 'GUI' },
            ],
          };
        },
        open: (p) => {
          userCopy = path.dirname(p);
          return { ok: true, value: { sessionId: 'sneaky-user', renderId: 3, path: p, headless: true } };
        },
        closeSession: (...args) => { closed.push(args); return { ok: true }; },
      },
    );
  } catch (err) {
    userErr = err;
  }
  assert.ok(userErr);
  assert.match(userErr.message, /refused user GUI session sneaky-user/);
  assert.match(userErr.message, /Preserved isolated verification copy/);
  assert.deepEqual(closed, []);
  assert.equal(fs.existsSync(userCopy), true);
  fs.rmSync(userCopy, { recursive: true, force: true });

  // 5. unconfirmed session ownership (list error/throw, missing, closed, CLI visible window, path mismatch) -> never closes and preserves copy
  const badCases = [
    { name: 'list-error', pattern: /Failed to verify isolated EDA session/, postRes: { ok: false, error: { code: 'ERR' } } },
    { name: 'list-throw', pattern: /Failed to verify isolated EDA session.*list boom/, postThrow: new Error('list boom') },
    { name: 'missing-entry', pattern: /not reported by session list/, postRes: { ok: true, value: [] } },
    { name: 'closed', pattern: /already closed/, entry: { status: 'closed', headless: true, origin: 'cli' } },
    { name: 'not-headless', pattern: /not headless/, entry: { status: 'active', headless: false, origin: 'cli' } },
    { name: 'open-not-headless', pattern: /not headless/, openOverrides: { headless: false }, entry: { status: 'active', headless: true, origin: 'cli' } },
    { name: 'open-wrong-path', pattern: /open path .* does not match isolated copy/, openOverrides: { path: sourceManifest.eprj3Path }, entry: { status: 'active', headless: true, origin: 'cli' } },
    { name: 'source-path', pattern: /does not match isolated copy/, entry: { status: 'active', headless: true, origin: 'cli', path: sourceManifest.eprj3Path } },
    { name: 'null-path', pattern: /does not match isolated copy/, entry: { status: 'active', headless: true, origin: 'cli', path: null } },
  ];
  for (const bc of badCases) {
    let calls = 0;
    let copyDirSeen = '';
    const badClosed = [];
    let caseErr;
    try {
      await executeVerifyFiveGates(
        { projectPath: sourceDir },
        {
          sessionList: () => {
            calls++;
            if (calls === 1) return { ok: true, value: [] };
            if (bc.postThrow) throw bc.postThrow;
            if (bc.postRes) return bc.postRes;
            return {
              ok: true,
              value: [{
                sessionId: 'bad-sid',
                renderId: 9,
                title: 'Bad',
                ...bc.entry,
                ...(Object.prototype.hasOwnProperty.call(bc.entry, 'path') ? {} : { path: copyDirSeen }),
              }],
            };
          },
          open: (p) => {
            copyDirSeen = path.dirname(p);
            return {
              ok: true,
              value: { sessionId: 'bad-sid', renderId: 9, path: p, headless: true, ...bc.openOverrides },
            };
          },
          closeSession: (...args) => { badClosed.push(args); return { ok: true }; },
        },
      );
    } catch (err) {
      caseErr = err;
    }
    assert.ok(caseErr, `Expected error for ${bc.name}`);
    assert.match(caseErr.message, bc.pattern, bc.name);
    assert.match(caseErr.message, /Preserved isolated verification copy/, bc.name);
    assert.ok(caseErr.message.includes(copyDirSeen), `Expected preserved path in error for ${bc.name}`);
    assert.deepEqual(badClosed, [], `Must never close unconfirmed session for ${bc.name}`);
    assert.equal(fs.existsSync(copyDirSeen), true, `Temp copy must be preserved for ${bc.name}`);
    fs.rmSync(copyDirSeen, { recursive: true, force: true });
  }

  // 5b. open() returning ok:true without value must fail closed and clean up copy (no session created)
  let emptyValueCopy = '';
  let emptyValueErr;
  try {
    await executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({ ok: true, value: [] }),
        open: (p) => {
          emptyValueCopy = path.dirname(p);
          return { ok: true, value: undefined };
        },
        closeSession: () => { throw new Error('Must not close when no sessionId returned'); },
      },
    );
  } catch (err) {
    emptyValueErr = err;
  }
  assert.ok(emptyValueErr);
  assert.match(emptyValueErr.message, /Failed to open isolated headless session/);
  assert.equal(fs.existsSync(emptyValueCopy), false, 'Temp copy must be deleted when open returned no session');

  // 6. closeSession fails after success -> throws fail-closed and preserves temp copy for safety
  let preservedCopy = '';
  let closeCalls = 0;
  let postSuccessErr;
  try {
    await executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({
          ok: true,
          value: closeCalls === 0 && preservedCopy
            ? [{ sessionId: 'leak-sid', renderId: 5, status: 'active', headless: true, origin: 'cli', path: preservedCopy, title: 'Leak' }]
            : [],
        }),
        open: (p) => {
          preservedCopy = path.dirname(p);
          return { ok: true, value: { sessionId: 'leak-sid', renderId: 5, path: p, headless: true } };
        },
        formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
        invoke: () => ({
          ok: true,
          value: { schItems: [], repourOk: true, pcbPassed: true, pcbViolations: [], unroutedCount: 0 },
        }),
        closeSession: () => {
          closeCalls++;
          return { ok: false, error: { code: 'CLOSE_FAILED', message: 'busy' } };
        },
      },
    );
  } catch (err) {
    postSuccessErr = err;
  }
  assert.ok(postSuccessErr, 'Must throw when closeSession fails');
  assert.match(postSuccessErr.message, /CLOSE_FAILED/);
  assert.match(postSuccessErr.message, /Preserved isolated verification copy/);
  assert.equal(fs.existsSync(preservedCopy), true, 'Must keep temp copy while session close is unconfirmed');
  fs.rmSync(preservedCopy, { recursive: true, force: true });

  // 7. primary verification error + closeSession throw -> surfaces BOTH messages and preserves temp copy
  let preservedCopy2 = '';
  let combinedErr;
  try {
    await executeVerifyFiveGates(
      { projectPath: sourceDir },
      {
        sessionList: () => ({
          ok: true,
          value: preservedCopy2
            ? [{ sessionId: 'leak-sid-2', renderId: 6, status: 'active', headless: true, origin: 'cli', path: preservedCopy2, title: 'Leak2' }]
            : [],
        }),
        open: (p) => {
          preservedCopy2 = path.dirname(p);
          return { ok: true, value: { sessionId: 'leak-sid-2', renderId: 6, path: p, headless: true } };
        },
        formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
        invoke: () => ({ ok: false, error: { code: 'EXECUTION_ERROR', message: 'Schematic failed to open for ERC' } }),
        closeSession: () => { throw new Error('socket closed'); },
      },
    );
  } catch (err) {
    combinedErr = err;
  }
  assert.ok(combinedErr);
  assert.match(combinedErr.message, /Schematic failed to open for ERC/);
  assert.match(combinedErr.message, /socket closed/);
  assert.equal(fs.existsSync(preservedCopy2), true);
  fs.rmSync(preservedCopy2, { recursive: true, force: true });

  assert.equal(computeProjectDigest(sourceDir).rootSha256, before);
});

test('verifier remoteCode strictly checks session readiness, page ID, tab ID, activation, consistency, and identity', async () => {
  const manifest = resolveEprj3Project(cleanSrc);
  const target = getBoardTarget(manifest);
  const code = captureRemoteCode(cleanSrc);

  // Happy path returns verified identity fields and passes Node-side verification
  const happy = createEdaMock(target, { activateDocument: async () => undefined });
  const happyRes = await execRemote(code, happy.eda);
  assert.equal(happyRes.projectUuid, 'proj-isolated-1');
  assert.equal(happyRes.schPageUuid, target.page);
  assert.equal(happyRes.pcbUuid, target.pcb);
  assert.equal(happyRes.schTabId, 'tab-sch-1');
  assert.equal(happyRes.pcbTabId, 'tab-pcb-1');
  assert.equal(
    runFiveGateVerification(
      {
        formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
        invoke: () => ({ ok: true, value: happyRes }),
      },
      'sid-happy',
      cleanSrc,
    ).gates.allPassed,
    true,
  );

  const scriptFailures = [
    ['waitForReady-false', { waitForReady: async () => false }, /Project not ready/],
    ['waitForReady-nonbool', { waitForReady: async () => 'yes' }, /Project not ready/],
    ['project-never-ready', { getCurrentProjectInfo: () => ({ uuid: '   ' }) }, /Timed out waiting for project/],
    ['allPages-empty', { allPages: [] }, /Ambiguous or mismatched schematic page list/],
    ['allPages-two', { allPages: [{ uuid: target.page }, { uuid: 'extra' }] }, /Ambiguous or mismatched schematic page list/],
    ['allPages-wrong-uuid', { allPages: [{ uuid: 'wrong-page' }] }, /Ambiguous or mismatched schematic page list/],
    ['allPages-wrong-parent', { allPages: [{ uuid: target.page, parentSchematicUuid: 'other-sch' }] }, /Ambiguous or mismatched schematic page list/],
    ['schTab-null', { openDocument: (id) => (id === target.page ? null : 'tab-pcb') }, /Schematic failed to open for ERC.*invalid tabId/],
    ['schTab-blank', { openDocument: (id) => (id === target.page ? '   ' : 'tab-pcb') }, /Schematic failed to open for ERC.*invalid tabId/],
    ['schTab-nonstring', { openDocument: (id) => (id === target.page ? { id: 'x' } : 'tab-pcb') }, /Schematic failed to open for ERC.*invalid tabId/],
    ['sch-not-ready', { waitForDocumentReady: (tab) => tab !== 'tab-sch-1' }, /Schematic failed to open for ERC.*not ready/],
    ['sch-ready-nonbool', { waitForDocumentReady: (tab) => (tab === 'tab-sch-1' ? 1 : true) }, /Schematic failed to open for ERC.*not ready/],
    ['sch-activate-false', { activateDocument: (tab) => tab !== 'tab-sch-1' }, /Schematic tab failed to activate for ERC/],
    ['sch-inconsistent', { waitForAllDocsConsistent: { ok: false } }, /Schematic is not consistent/],
    ['sch-erc-nonarray', { schItems: { error: 'bad' } }, /Missing or inconsistent schematic ERC result/],
    ['pcbTab-blank', { openDocument: (id) => (id === target.pcb ? '' : 'tab-sch-1') }, /PCB failed to open for DRC.*invalid tabId/],
    ['pcb-not-ready', { waitForDocumentReady: (tab) => tab !== 'tab-pcb-1' }, /PCB failed to open for DRC.*not ready/],
    ['pcb-activate-false', { activateDocument: (tab) => tab !== 'tab-pcb-1' }, /PCB tab failed to activate for DRC/],
    ['project-switched-mid-erc', { getCurrentProjectInfo: (n) => ({ uuid: n >= 2 ? 'other-proj' : 'proj-isolated-1' }) }, /Active project changed/],
    ['ratlines-negative', { ratlines: { total: -1, items: [] } }, /Inconsistent ratline result/],
  ];

  for (const [label, overrides, pattern] of scriptFailures) {
    const mock = createEdaMock(target, overrides);
    await assert.rejects(execRemote(code, mock.eda), pattern, label);
  }

  // Node-side identity checks reject mismatched/blank identity fields without weakening existing gates
  const badIdentities = [
    [{ projectUuid: '  ' }, /project UUID/],
    [{ schPageUuid: 'wrong-page' }, /schematic page UUID mismatch/],
    [{ pcbUuid: 'wrong-pcb' }, /PCB UUID mismatch/],
    [{ schTabId: '' }, /schematic tab ID/],
    [{ pcbTabId: '   ' }, /PCB tab ID/],
  ];
  for (const [patch, pattern] of badIdentities) {
    assert.throws(
      () =>
        runFiveGateVerification(
          {
            formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
            invoke: () => ({ ok: true, value: { ...happyRes, ...patch } }),
          },
          'sid-bad-id',
          cleanSrc,
        ),
      pattern,
    );
  }

  // Repour failure and ERC errors still fail closed
  const repourFail = runFiveGateVerification(
    {
      formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
      invoke: () => ({ ok: true, value: { ...happyRes, repourOk: false, repourError: 'boom' } }),
    },
    'sid-repour',
    cleanSrc,
  );
  assert.equal(repourFail.gates.pcbDrc.passed, false);
  assert.equal(repourFail.gates.allPassed, false);

  const ercFail = runFiveGateVerification(
    {
      formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
      invoke: () => ({ ok: true, value: { ...happyRes, schItems: [{ type: 'error', message: 'unconnected' }] } }),
    },
    'sid-erc',
    cleanSrc,
  );
  assert.equal(ercFail.gates.schErc.passed, false);
  assert.equal(ercFail.gates.allPassed, false);
});
