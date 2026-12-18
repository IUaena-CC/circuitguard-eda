import { LcedaRunner } from '../src/bridge/lceda-runner.ts';
import { getBoardTarget, liveBoardGuard } from '../src/fixer/board-target.ts';
import { ChangeScope, checkComponents, protectedGeometry, geometryDifferences } from '../src/fixer/change-scope.ts';
import { runFiveGateVerification } from '../src/fixer/verifier.ts';
import { auditProject, resolveEprj3Project } from '../src/index.ts';
import { matchCapacitor, verifyCapacitorReplacement } from '../src/specs/capacitor-match.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { autoFixProject, computeProjectDigest } from '../src/index.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';
import { getToolByName } from '../src/tools/registry.ts';

const root = path.resolve(import.meta.dirname, '..');
const clean = path.join(root, 'examples', '04_clean_reference_board');
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-isolate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function cli(args) {
  const result = spawnSync(process.execPath, ['bin/circuitguard.mjs', ...args, '--json'],
    { cwd: root, encoding: 'utf8' });
  return { status: result.status, data: JSON.parse(result.stdout) };
}

test('Working copies preserve existing files and refuse overlapping paths', async (t) => {
  const base = sandbox(t);
  const src = path.join(base, 'board');
  fs.cpSync(clean, src, { recursive: true });
  const dst = path.join(base, 'dst');
  fs.mkdirSync(dst);
  fs.writeFileSync(path.join(dst, 'note.txt'), 'keep');
  const before = computeProjectDigest(base);
  for (const workingCopyDir of [src, base, path.join(src, 'nested', 'board'), dst, ' ']) {
    await assert.rejects(getToolByName('apply_atomic_autofix').execute({ projectPath: src, workingCopyDir }));
    assert.deepEqual(computeProjectDigest(base), before);
  }
  for (const target of [path.join(base, 'new'), fs.mkdtempSync(path.join(base, 'empty-'))]) {
    copyProjectToEmptyDir(src, target);
    assert.deepEqual(computeProjectDigest(target), computeProjectDigest(src));
  }
});

test('Junction or symlink aliases of the source cannot receive copies', (t) => {
  const base = sandbox(t);
  const src = path.join(base, 'src');
  const alias = path.join(base, 'alias');
  fs.mkdirSync(src);
  fs.symlinkSync(src, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => copyProjectToEmptyDir(src, path.join(alias, 'copy')), /non-overlapping/);
  assert.deepEqual(fs.readdirSync(src), []);
});

test('Dry-run and false flags cannot create copies or trigger live fixes', (t) => {
  const dst = path.join(sandbox(t), 'new');
  for (const [cmd, flag] of [['fix', '--apply'], ['run', '--fix'], ['agent', '--fix']]) {
    const res = cli([cmd, clean, flag, '--dry-run', '--copy-to', dst]);
    assert.equal(res.status, 0);
    assert.equal(res.data.dryRun, true);
  }
  assert.equal(cli(['fix', clean, '--apply=false', '--copy-to', dst]).data.dryRun, true);
  for (const opt of ['--copy-to', '--copy-to=', '--apply=typo']) {
    assert.equal(cli(['fix', clean, '--apply', opt]).status, 1);
  }
  assert.equal(fs.existsSync(dst), false);
});

test('Refuse an unrelated session before save, and stop on a failed flush', async (t) => {
  const src = sandbox(t);
  fs.cpSync(clean, src, { recursive: true });
  let invokes = 0;
  const runner = {
    sessionList: () => ({ ok: true, value: [
      { sessionId: 'other', path: path.join(src, 'other.eprj3'), status: 'alive' },
      { sessionId: 'right', path: src, status: 'alive' },
    ] }),
    invoke: () => { invokes++; return { ok: false }; },
  };
  await assert.rejects(autoFixProject(src, { runner, reuseSessionId: 'other' }), /does not match/);
  assert.equal(invokes, 0);
  await assert.rejects(autoFixProject(src, { runner, reuseSessionId: 'right' }), /confirm EDA save/);
  assert.equal(invokes, 1);
});

test('Case-01 keeps C1 at 100uF when none of the candidates are equivalent', async (t) => {
  const src = sandbox(t);
  fs.cpSync(path.join(root, 'examples', '01_ldo_dcdc_overvoltage'), src, { recursive: true });
  const before = computeProjectDigest(src);
  const result = await autoFixProject(src, { runner: {} });
  assert.equal(result.status, 'MANUAL_REVIEW_REQUIRED');
  assert.equal(result.gates, null);
  assert.equal(result.appliedFixes.length, 0);
  assert.match(result.manualReviewReasons.join(' '), /C1.*100uF.*1206/);
  assert.equal(result.postAudit.counts.critical, 2);
  const fb = result.postAudit.findings.find((f) => f.code === 'PWR_FB_OVER_VOLTAGE');
  assert.equal(fb.remediation.suggestedAction.idealRTopOhms, 21150);
  assert.match(fb.remediation.summary, /21150Ω/);
  assert.doesNotMatch(fb.remediation.summary, /45[.]3k/);
  assert.deepEqual(computeProjectDigest(src), before);
});

test('Capacitor matching rejects changed capacitance, package, ID, part and inadequate voltage', () => {
  const prior = { designator: 'C3', uniqueId: 'u3', packageName: '0805', capacitanceFarads: 10e-6 };
  const next = { ...prior, lcscPart: 'C15850', ratedVoltageV: 25 };
  assert.equal(matchCapacitor(prior, 25)?.id, next.lcscPart);
  assert.equal(matchCapacitor(prior, 26), undefined);
  assert.equal(matchCapacitor({ ...prior, capacitanceFarads: null }, 25), undefined);
  assert.equal(verifyCapacitorReplacement(prior, next, 25), true);
  for (const change of [{ uniqueId: 'changed' }, { capacitanceFarads: 4.7e-6 }, { packageName: '1206' },
    { lcscPart: 'C29823' }, { ratedVoltageV: 6.3 }]) {
    assert.equal(verifyCapacitorReplacement(prior, { ...next, ...change }, 25), false);
  }
});

test('Multi-board, multi-page and ambiguous disk targets block both planner and writer', async (t) => {
  for (const kind of ['boards', 'sheets', 'pcbs', 'schematics', 'unlinked', 'cfg', 'duplicateManifest', 'misbound']) {
    const dir = sandbox(t);
    fs.cpSync(path.join(root, 'examples', '02_typec_i2c_power_track'), dir, { recursive: true });
    const m = resolveEprj3Project(dir);
    const profile = m.rawManifest.profile;
    const cfg = path.join(dir, 'sch', 'Schematic1', 'schematic1.ecfg');
    if (kind === 'unlinked') Object.values(profile.schematics)[0].board = '';
    else if (kind === 'cfg') fs.unlinkSync(cfg);
    else if (kind === 'duplicateManifest') fs.copyFileSync(m.eprj3Path, path.join(dir, 'another.eprj3'));
    else if (kind === 'misbound') {
      fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(Object.keys(profile.boards)[0], 'wrong-board'));
    } else profile[kind].extra = { ...Object.values(profile[kind])[0], uuid: 'extra' };
    fs.writeFileSync(m.eprj3Path, JSON.stringify(m.rawManifest));
    const before = computeProjectDigest(dir);
    const plan = await getToolByName('plan_auto_fixes').execute({ projectPath: dir });
    assert.equal(plan.statusPreview, 'MANUAL_REVIEW_REQUIRED', kind);
    assert.equal(plan.wouldModifyFiles, false);
    assert.ok(plan.manualReviewReasons.length);
    assert.deepEqual(plan.plannedActions, []);
    const res = await autoFixProject(dir, { runner: {}, autoReuseGuiSession: true });
    assert.equal(res.status, 'MANUAL_REVIEW_REQUIRED', kind);
    assert.equal(res.gates, null);
    assert.deepEqual(computeProjectDigest(dir), before);
  }
});

test('Live board guard rejects a swapped PCB, a detached board and extra live pages', async () => {
  const target = getBoardTarget(resolveEprj3Project(clean));
  const run = new Function('eda', 'return (async () => {' + liveBoardGuard(target) + 'return pcbUuid;})();');
  const pcb = { uuid: target.pcb };
  const sch = { uuid: target.schematic, page: [{ uuid: target.page }] };
  const board = { uuid: target.board, schematic: sch, pcb };
  const eda = {
    dmt_Board: { getAllBoardsInfo: () => [board] },
    dmt_Schematic: { getAllSchematicsInfo: () => [sch] },
    dmt_Pcb: { getAllPcbsInfo: () => [pcb] },
  };
  assert.equal(await run(eda), target.pcb);
  board.pcb = { uuid: 'wrong' };
  await assert.rejects(run(eda), /association/);
  board.pcb = pcb;
  board.schematic = undefined;
  await assert.rejects(run(eda), /association/);
  board.schematic = sch;
  sch.page.push({ uuid: 'extra' });
  await assert.rejects(run(eda), /schematic page/);
});

test('Route scope protects unrelated tracks, vias, locked copper, pad nets and placement', (t) => {
  const dir = path.join(root, 'examples', '03_level_mismatch_decoupling');
  const file = resolveEprj3Project(dir).pcbs[0].filePath;
  const hsg = auditProject(dir).hsg;
  assert.equal(hsg.componentsByDesignator.Q1.pcb.pads.length, 3);
  const scope = new ChangeScope();
  const clone = structuredClone(hsg);
  const q = clone.componentsByDesignator.Q1.pcb;
  q.angle -= 360;
  assert.deepEqual(checkComponents(hsg, clone, scope), []);
  q.pads[0].net = 'OTHER';
  q.xMil += 1;
  assert.match(checkComponents(hsg, clone, scope).join(' '), /placement.*pad/);
  const output = path.join(sandbox(t), 'drift.epcb2');
  for (const type of ['VIA', 'LINE']) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const i = lines.findIndex(l => l.startsWith('{"type":"' + type + '"') && l.includes('"netName":"VDD_3V3"'));
    assert.ok(i >= 0);
    const [head, value] = lines[i].split('||');
    const fields = JSON.parse(value.split('|')[0]);
    const key = type === 'VIA' ? 'centerX' : 'endX';
    const write = () => {
      lines[i] = head + '||' + JSON.stringify(fields) + '|';
      fs.writeFileSync(output, lines.join('\n'));
    };
    fields[key] += 1;
    write();
    const routes = new Set(['GND']);
    const diff = () => geometryDifferences(protectedGeometry(file, routes), protectedGeometry(output, routes));
    assert.deepEqual(diff(), ['VDD_3V3']);
    routes.add('VDD_3V3');
    assert.deepEqual(diff(), []);
    fields.locked = true;
    write();
    const locked = protectedGeometry(output, routes);
    fields[key] += 1;
    write();
    assert.deepEqual(geometryDifferences(locked, protectedGeometry(output, routes)), ['VDD_3V3']);
  }
});

test('A missing gate result or failed repour cannot yield a verification pass', () => {
  const complete = { schItems: [], pcbPassed: true, pcbViolations: [], repourOk: true, unroutedCount: 0 };
  const verify = change => runFiveGateVerification({
    formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
    invoke: (_sid, code) => {
      assert.ok(!code.includes('netlistComparison(pcbUuid, pcbUuid)'));
      return { ok: true, value: { ...complete, ...change } };
    },
  }, 'test', clean);
  assert.equal(verify({}).gates.allPassed, true);
  for (const key of ['schItems', 'pcbPassed', 'pcbViolations', 'unroutedCount']) {
    assert.throws(() => verify({ [key]: undefined }), /Missing or inconsistent/);
  }
  assert.equal(verify({ repourOk: undefined }).gates.allPassed, false);
});

test('The fixture generator does not delete unrelated EDA projects or documents', () => {
  const generator = fs.readFileSync(path.join(root, 'scripts', 'build-benchmarks', 'generate_cases.mjs'), 'utf8');
  assert.doesNotMatch(generator, /delete(Project|Board|Schematic|Pcb)\(|\.REMOVE\b|rmSync\(/);
});

test('An unfinished routing job cannot commit even with a successful transport', async (t) => {
  const dir = sandbox(t);
  fs.cpSync(path.join(root, 'examples', '05a_conflict_rollback'), dir, { recursive: true });
  const before = computeProjectDigest(dir);
  let closed = false;
  let script = '';
  const runner = {
    open: () => ({ ok: true, value: { sessionId: 'test' } }),
    closeSession: () => { closed = true; return { ok: true }; },
    invoke: (_sid, code) => {
      script = code;
      fs.appendFileSync(resolveEprj3Project(dir).pcbs[0].filePath, '\n');
      return { ok: true, value: { groupId: 'g', routeStatus: { state: 'running' } } };
    },
  };
  const res = await autoFixProject(dir, { runner });
  assert.equal(res.status, 'ROLLBACK_SAFE');
  assert.equal(closed, true);
  assert.match(res.rollbackReason, /Routing completion not confirmed/);
  assert.deepEqual(res.appliedFixes, []);
  assert.deepEqual(computeProjectDigest(dir), before);
  assert.doesNotMatch(script, /deleteBoard|deleteSchematic|deletePcb|\.REMOVE\b/);
  // Run the same embedded routing loop with a stalled job and a renderer that
  // returns unrelated and locked tracks despite the requested net filter.
  const start = script.indexOf('let routeStatus = null;');
  const end = script.indexOf('if (!(await eda.pcb_Document.commitCommandGroup');
  assert.ok(start > 0 && end > start);
  const route = new Function('eda', 'plan', 'sleep',
    'return (async () => {' + script.slice(start, end) + '})();');
  const removed = [];
  const segment = (id, net, locked) => ({
    getState_PrimitiveId: () => id, getState_Net: () => net,
    getState_PrimitiveLock: () => locked, getState_Layer: () => 1,
  });
  let cancelled = false;
  let jobOptions;
  const eda = {
    pcb_PrimitiveLine: {
      getAll: () => [segment('a', 'VBUS', false), segment('b', 'VBUS', true), segment('c', 'GND', false)],
      delete: ids => { removed.push(...ids); return true; },
    },
    pcb_PrimitiveVia: { getAll: () => [] },
    pcb_Document: {
      startAutoRouting: options => { jobOptions = options; return { jobId: 'job' }; },
      getAutoJobStatus: () => ({ state: cancelled ? 'cancelled' : 'running' }),
      cancelAutoJob: id => { assert.equal(id, 'job'); cancelled = true; },
    },
  };
  await assert.rejects(route(eda, { routeNets: ['VBUS'], pcbRuleOps: [] }, async () => {}), /deadline/);
  assert.equal(cancelled, true);
  assert.deepEqual(removed, ['a']);
  assert.equal(jobOptions.existingPrimitiveMode, 'keep');
  assert.deepEqual(jobOptions.RoutingNets, ['VBUS']);
  jobOptions = undefined;
  await route(eda, { routeNets: [], pcbRuleOps: [] }, async () => {});
  assert.equal(jobOptions, undefined);
});

test('Headless startup waits for readiness and cleans up failed sessions only', () => {
  const runner = new LcedaRunner({ executable: process.execPath });
  const closed = [];
  runner.execCli = () => ({ ok: true, value: { sessionId: 'own' } });
  runner.closeSession = (...args) => closed.push(args);
  let probes = 0;
  runner.invoke = (sid, code) => {
    assert.equal(sid, 'own');
    assert.match(code, /waitForReady/);
    return { ok: true, value: ++probes === 2 };
  };
  assert.equal(runner.open(clean, true).ok, true);
  assert.equal(probes, 2);
  assert.deepEqual(closed, []);
  runner.invoke = () => ({ ok: false, error: { code: 'EXECUTION_ERROR' } });
  assert.equal(runner.open(clean, true).error.code, 'PROJECT_NOT_READY');
  assert.deepEqual(closed, [['own', true]]);
  assert.equal(runner.open(clean, false).ok, true);
  assert.equal(closed.length, 1);
});
