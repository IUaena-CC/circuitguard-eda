#!/usr/bin/env node
/**
 * CircuitGuard 0.2.5 (ae64a5b) — Scene 2 Real Recording Runner
 *
 * Proves the 89387b4 bounded native routing retry mechanism via:
 *   Part A: Real source excerpt from src/fixer/auto-fixer.ts (exact line numbers)
 *   Part B: Real offline execution of the 4 bounded-routing regression tests in tests/write-safety.test.mjs
 *   Part C: Real isolated-copy Case-03 transactional autoFixProject + 5-gate verification in JLCEDA Pro
 *           (never modifies examples/03_level_mismatch_decoupling; truthfully reports retry observability)
 *
 * Usage:
 *   node scripts/demo-recording/run-case03-proof.mjs --out-dir tmp/record-ae64a5b/logs --pause 2.0
 *   node scripts/demo-recording/run-case03-proof.mjs --offline-preview --out-dir tmp/record-ae64a5b/logs --pause 0
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { auditProject, autoFixProject, computeProjectDigest, LcedaRunner } from '../../src/index.ts';
import { copyProjectToEmptyDir } from '../../src/fixer/working-copy.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CASE03_SRC = path.join(REPO_ROOT, 'examples', '03_level_mismatch_decoupling');
const AUTO_FIXER_TS = path.join(REPO_ROOT, 'src', 'fixer', 'auto-fixer.ts');

const { values: opts } = parseArgs({
  options: {
    'out-dir': { type: 'string', default: path.join('tmp', 'record-ae64a5b', 'logs') },
    'work-dir': { type: 'string', default: path.join('tmp', 'record-ae64a5b', 'work') },
    pause: { type: 'string', default: '2.0' },
    'final-pause': { type: 'string', default: '3.5' },
    'timeout-ms': { type: 'string', default: '240000' },
    'offline-preview': { type: 'boolean', default: false },
    'keep-copy': { type: 'boolean', default: false },
    'no-clear': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
  strict: true,
});

if (opts.help) {
  console.log(`Usage:
  node scripts/demo-recording/run-case03-proof.mjs [options]

Options:
  --out-dir <dir>      Directory for sanitized JSON/text receipt (default: tmp/record-ae64a5b/logs)
  --work-dir <dir>     Parent directory for isolated Case-03 copy (default: tmp/record-ae64a5b/work)
  --pause <sec>        Pause between sections for video readability (default: 2.0)
  --final-pause <sec>  Final hold duration before exit (default: 3.5)
  --timeout-ms <ms>    EDA runner timeout in ms (default: 240000)
  --offline-preview    Run Parts A + B + Case-03 pre-audit only (no live EDA launch)
  --keep-copy          Keep isolated Case-03 working copy after completion
  --no-clear           Do not clear screen at start
`);
  process.exit(0);
}

const pauseSec = Number(opts.pause);
const finalPauseSec = Number(opts['final-pause']);
const timeoutMs = Number(opts['timeout-ms']);
assert.ok(Number.isFinite(pauseSec) && pauseSec >= 0, 'Invalid --pause');
assert.ok(Number.isFinite(finalPauseSec) && finalPauseSec >= 0, 'Invalid --final-pause');
assert.ok(Number.isFinite(timeoutMs) && timeoutMs >= 30_000, 'Invalid --timeout-ms');

const outDir = path.resolve(REPO_ROOT, opts['out-dir']);
const workRoot = path.resolve(REPO_ROOT, opts['work-dir']);
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(workRoot, { recursive: true });

const WIN_ABS_RE = /(?<![A-Za-z0-9_:/])[A-Za-z]:[\\/][^\s"'`<>|;,)\]}]+/g;
const POSIX_ABS_RE = /(?<![A-Za-z0-9_:/])\/(?:Users|home|tmp|var|opt|private|mnt)\/[^\s"'`<>|;,)\]}]+/gi;

const transcript = [];

function sanitize(input, extraPairs = []) {
  let s = String(input ?? '');
  const roots = [
    ...extraPairs,
    { raw: outDir, token: '<OUT>' },
    { raw: workRoot, token: '<WORK>' },
    { raw: REPO_ROOT, token: '<REPO>' },
    { raw: os.tmpdir(), token: '<SYS_TMP>' },
    { raw: os.homedir(), token: '<USER_HOME>' },
  ].sort((a, b) => String(b.raw).length - String(a.raw).length);

  for (const { raw, token } of roots) {
    if (!raw) continue;
    const resolved = path.resolve(raw);
    for (const v of new Set([raw, resolved, resolved.replace(/\\/g, '/'), resolved.replace(/\//g, '\\')])) {
      if (v) s = s.split(v).join(token);
    }
  }
  return s.replace(WIN_ABS_RE, '<ABS_PATH>').replace(POSIX_ABS_RE, '<ABS_PATH>');
}

function log(text = '', extraPairs = []) {
  const clean = sanitize(text, extraPairs);
  transcript.push(clean);
  console.log(clean);
}

function rule(ch = '=', width = 96) {
  log(ch.repeat(width));
}

function section(title) {
  log('');
  rule('=');
  log(`  ${title}`);
  rule('-');
}

function sleep(sec) {
  if (sec <= 0) return Promise.resolve();
  return new Promise((r) => setTimeout(r, Math.round(sec * 1000)));
}

function getHeadShort() {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short=7', 'HEAD'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : 'unpacked/worktree';
}

function extractBoundedRoutingSource() {
  const raw = fs.readFileSync(AUTO_FIXER_TS, 'utf8');
  const lines = raw.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => l.includes('const perPassLimitMs ='));
  const endIdx = lines.findIndex((l, idx) => idx > startIdx && l.includes('// Ensure any power track rule width'));
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Could not locate bounded routing block in src/fixer/auto-fixer.ts');

  const keyMarkers = [
    { label: 'budget', pattern: /perPassLimitMs|totalRouteBudgetMs|invokeReserveMs/ },
    { label: 'clearRouteNets', pattern: /const clearRouteNets|plan\.routeNets|getState_PrimitiveLock\(\) === false/ },
    { label: 'cancelGuard', pattern: /cancelAutoJob|ROUTING_STOP_UNCONFIRMED/ },
    { label: 'ratlineSettle', pattern: /const hasRemainingRatlines|getRatlines\(\{ limit: 200 \}\)|waitMs\(300\)/ },
    { label: 'boundedRetry', pattern: /await clearRouteNets\(\);|routeStatus = await runRoutingPass\(\);|if \(\(await hasRemainingRatlines\(\)\)/ },
  ];

  const excerpt = [];
  for (let i = startIdx; i < endIdx; i++) {
    const lineNo = i + 1;
    const text = lines[i];
    if (
      keyMarkers.some((m) => m.pattern.test(text)) ||
      (lineNo >= endIdx - 14 && lineNo <= endIdx)
    ) {
      excerpt.push({ lineNo, text });
    }
  }
  return {
    file: 'src/fixer/auto-fixer.ts',
    startLine: startIdx + 1,
    endLine: endIdx,
    excerpt,
  };
}

function runBoundedUnitTests() {
  const args = ['--test', '--test-name-pattern', 'Bounded routing retry', 'tests/write-safety.test.mjs'];
  const started = Date.now();
  const res = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  const okLines = combined
    .split(/\r?\n/)
    .filter((l) => /^\s*(?:ok|not ok|#\s*(?:tests|pass|fail|skipped))/i.test(l) || /Bounded routing retry/i.test(l));
  return {
    command: `node ${args.join(' ')}`,
    exitCode: res.status ?? 1,
    passed: res.status === 0,
    durationMs,
    highlights: okLines,
  };
}

async function main() {
  if (!opts['no-clear'] && process.stdout.isTTY) {
    process.stdout.write('\x1bc');
  }

  const head = getHeadShort();
  rule('=');
  log(`  CircuitGuard 0.2.5  |  Case-03 隔离副本五门禁修复与有界补布实证  |  Node ${process.version}  |  HEAD ${head}`);
  log('  原则: 零修改原样例 examples/03_level_mismatch_decoupling · 如实汇报本轮日志与补布可观测边界');
  rule('=');

  // --- Part A: Source Proof ---
  section('[1/3] 89387b4 有界原生布线重试源码核验 (src/fixer/auto-fixer.ts)');
  const srcProof = extractBoundedRoutingSource();
  log(`  文件: ${srcProof.file} (L${srcProof.startLine}–L${srcProof.endLine})`);
  log('  关键约束: 共享超时预算 totalRouteBudgetMs · 仅清理授权 routeNets 未锁定铜线 · 300ms 飞线稳定复核 · 至多单次有界补布 · 超时 cancelAutoJob 确认');
  log('');
  for (const row of srcProof.excerpt) {
    log(`  L${String(row.lineNo).padStart(4, ' ')} | ${row.text}`);
  }
  await sleep(pauseSec);

  // --- Part B: 4 Offline Bounded-Routing Tests ---
  section('[2/3] 4 项有界补布状态机离线回归实跑 (tests/write-safety.test.mjs)');
  log('  执行命令: node --test --test-name-pattern "Bounded routing retry" tests/write-safety.test.mjs');
  const unitProof = runBoundedUnitTests();
  for (const line of unitProof.highlights) {
    log(`  ${line}`);
  }
  log(`  [结果] exitCode=${unitProof.exitCode}, passed=${unitProof.passed}, duration=${unitProof.durationMs}ms`);
  assert.equal(unitProof.passed, true, 'Bounded routing retry offline unit tests failed');
  await sleep(pauseSec);

  // --- Part C: Case-03 Isolated Copy Pre-Audit + Live Five-Gate Fix ---
  section('[3/3] Case-03 (03_level_mismatch_decoupling) 隔离副本五门禁实机修复');

  const origDigestBefore = computeProjectDigest(CASE03_SRC);
  log(`  原样例 SHA-256 (修复前): ${origDigestBefore.rootSha256}`);

  const preAuditOrig = auditProject(CASE03_SRC);
  log(`  修复前语义审查: Critical=${preAuditOrig.counts.critical}, Warning=${preAuditOrig.counts.warning}, Info=${preAuditOrig.counts.info}`);
  for (const f of preAuditOrig.findings) {
    log(`    - [${f.severity.toUpperCase()}] ${f.id} ${f.code}: ${f.title}`);
  }
  assert.equal(preAuditOrig.counts.critical, 3, 'Expected 3 critical defects in Case-03');

  const receipt = {
    generatedAt: new Date().toISOString(),
    repoHead: head,
    nodeVersion: process.version,
    mode: opts['offline-preview'] ? 'offline-preview' : 'live-eda',
    sourceProof: {
      file: srcProof.file,
      startLine: srcProof.startLine,
      endLine: srcProof.endLine,
    },
    boundedRoutingUnitTests: {
      command: unitProof.command,
      passed: unitProof.passed,
      durationMs: unitProof.durationMs,
    },
    case03: {
      sourceDir: 'examples/03_level_mismatch_decoupling',
      originalDigestBefore: origDigestBefore.rootSha256,
      originalDigestAfter: null,
      originalUnchanged: null,
      preCounts: preAuditOrig.counts,
      preCodes: preAuditOrig.findings.map((f) => f.code),
      liveResult: null,
      boundedRetryObservabilityNote:
        'Unmodified ae64a5b AutoFixResult does not emit an internal routing pass counter (1 vs 2). Real execution verifies FIXED_VERIFIED + ratlines=0 + clean geometry; if Pass 1 converged with 0 ratlines without triggering retry, subtitles and narration MUST state that honestly and never fabricate a retry event.',
    },
  };

  if (opts['offline-preview']) {
    log('');
    log('  [OFFLINE-PREVIEW] 已跳过实机 EDA 写图与五门禁（请在本机桌面去除 --offline-preview 真实录制）。');
    receipt.case03.originalDigestAfter = computeProjectDigest(CASE03_SRC).rootSha256;
    receipt.case03.originalUnchanged = receipt.case03.originalDigestAfter === origDigestBefore.rootSha256;
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const copyDir = path.join(workRoot, `case03-copy-${stamp}`);
    copyProjectToEmptyDir(CASE03_SRC, copyDir);
    const extraPairs = [{ raw: copyDir, token: '<ISOLATED_CASE03_COPY>' }];
    log(`  已创建隔离副本: <ISOLATED_CASE03_COPY> (绝不触碰原样例)`, extraPairs);

    const progressEvents = [];
    const runner = new LcedaRunner({ timeoutMs });
    log('  启动真实事务修复 autoFixProject(...)，单实例串行执行，不并发启动 EDA...');

    const fixStart = Date.now();
    const res = await autoFixProject(copyDir, {
      runner,
      timeoutMs,
      onProgress: (ev) => {
        const elapsedSec = ((Date.now() - fixStart) / 1000).toFixed(1).padStart(5, ' ');
        progressEvents.push({
          elapsedSec: Number(elapsedSec),
          stage: ev.stage,
          message: sanitize(ev.message, extraPairs),
          timestamp: ev.timestamp,
        });
        log(`  [+${elapsedSec}s] [${ev.stage}] ${ev.message}`, extraPairs);
      },
    });

    const origDigestAfter = computeProjectDigest(CASE03_SRC);
    const originalUnchanged = origDigestAfter.rootSha256 === origDigestBefore.rootSha256;

    log('');
    log(`  [事务结果] status=${res.status}  |  duration=${(res.durationMs / 1000).toFixed(2)}s`);
    log(`  [缺陷变化] Critical ${res.preAudit.counts.critical} -> ${res.postAudit.counts.critical}  |  已执行修复 ${res.appliedFixes.length} 项:`);
    for (const fx of res.appliedFixes) {
      log(`    * ${fx.code}: ${fx.summary}`, extraPairs);
    }

    if (res.gates) {
      const g = res.gates;
      log(`  [五重门禁总结果] allPassed=${g.allPassed}`);
      log(`    Gate 1 formatValidate   : passed=${g.formatValidate.passed} (${g.formatValidate.details.map((d) => `${d.file}:err=${d.errors}`).join(', ')})`);
      log(`    Gate 2 schErc           : passed=${g.schErc.passed} (errors=${g.schErc.errorCount}, warnings=${g.schErc.warningCount})`);
      log(`    Gate 3 pcbDrc + repour  : passed=${g.pcbDrc.passed} (repourOk=${g.pcbDrc.repourOk}, violations=${g.pcbDrc.violations.length})`);
      log(`    Gate 4 ratlines         : passed=${g.ratlines.passed} (unroutedCount=${g.ratlines.unroutedCount})`);
      log(`    Gate 5 netlist+semantic : passed=${g.netlistAndSemantic.passed} (remainingCritical=${g.netlistAndSemantic.remainingCriticalCount}, crossDomainDiff=${g.netlistAndSemantic.crossDomainDiffCount})`);
      log(`    变更范围保护            : routeNets=[${(g.netlistAndSemantic.routeNets ?? []).join(', ')}], unexpectedGeometry=${(g.netlistAndSemantic.unexpectedGeometry ?? []).length}, unexpectedChanges=${(g.netlistAndSemantic.unexpectedChanges ?? []).length}`);
    }
    if (res.rollbackReason) {
      log(`  [回滚说明] ${res.rollbackReason}`, extraPairs);
    }

    log(`  [原样例完整性] SHA-256 修复前=${origDigestBefore.rootSha256.slice(0, 16)}...  修复后=${origDigestAfter.rootSha256.slice(0, 16)}...  未改动=${originalUnchanged}`);
    log('  [有界补布如实口径] 引擎按 ae64a5b 原版运行（AutoFixResult 不单独输出内部轮次 1/2）；本轮实机以五门禁全过且 ratlines=0 收敛。');
    log('                     源码 L1055–L1145 + 上方 4/4 离线回归证明单次有界补布与护栏；若本轮首轮即 0 飞线无需重试，字幕如实说明绝不夸大。');

    receipt.case03.originalDigestAfter = origDigestAfter.rootSha256;
    receipt.case03.originalUnchanged = originalUnchanged;
    receipt.case03.liveResult = {
      status: res.status,
      durationMs: res.durationMs,
      digestBeforeCopy: res.digestBefore,
      digestAfterCopy: res.digestAfter,
      byteIdenticalToInitialCopy: res.byteIdenticalToInitial,
      pinNetDiffFromInitialCount: res.pinNetDiffFromInitialCount,
      postCounts: res.postAudit.counts,
      appliedFixes: res.appliedFixes.map((x) => ({ code: x.code, action: x.action, summary: x.summary })),
      gates: res.gates,
      rollbackReason: res.rollbackReason ?? null,
      progressEvents,
    };

    if (!opts['keep-copy']) {
      fs.rmSync(copyDir, { recursive: true, force: true });
    }

    assert.equal(originalUnchanged, true, 'Original examples/03_level_mismatch_decoupling MUST remain byte-identical');
    assert.equal(res.status, 'FIXED_VERIFIED', `Expected Case-03 FIXED_VERIFIED, got ${res.status}: ${res.rollbackReason ?? ''}`);
    assert.equal(res.gates?.allPassed, true, 'Expected all 5 gates to pass on Case-03');
    assert.equal(res.gates?.ratlines.unroutedCount, 0, 'Expected 0 unrouted ratlines on Case-03');
  }

  rule('=');
  const jsonPath = path.join(outDir, 'case03-proof.json');
  const txtPath = path.join(outDir, 'case03-proof.txt');
  fs.writeFileSync(jsonPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  fs.writeFileSync(txtPath, `${transcript.join('\n')}\n`, 'utf8');
  log(`  已保存脱敏实证日志至 <OUT>: case03-proof.json, case03-proof.txt`);
  await sleep(finalPauseSec);
}

await main();
