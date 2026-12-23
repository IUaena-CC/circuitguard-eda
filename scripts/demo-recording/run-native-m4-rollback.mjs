#!/usr/bin/env node
/**
 * CircuitGuard 0.2.5 (ae64a5b) — Scene 3 Real Recording Runner
 *
 * Sequentially executes:
 *   1. M4 live native PCB API measurement (Case-02 87/87, Case-03 98/98, <=0.0042 mm)
 *      with all local user paths sanitized before terminal display.
 *   2. Case-05A isolated-copy forced 45 mil power track width -> real Gate3/Gate4 failure
 *      -> ROLLBACK_SAFE with byte-identical SHA-256 restoration and Pin-Net diff = 0.
 *
 * Usage:
 *   node scripts/demo-recording/run-native-m4-rollback.mjs --out-dir tmp/record-ae64a5b/logs
 *   node scripts/demo-recording/run-native-m4-rollback.mjs --offline-preview --pause 0 --final-pause 0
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
const CASE05A_SRC = path.join(REPO_ROOT, 'examples', '05a_conflict_rollback');
const MEASURE_M4_SCRIPT = path.join(REPO_ROOT, 'scripts', 'measure-m4.mjs');
const ARCHIVED_M4_JSON = path.join(REPO_ROOT, 'benchmarks', 'quantitative', 'm4-result.json');

const { values: opts } = parseArgs({
  options: {
    'out-dir': { type: 'string', default: path.join('tmp', 'record-ae64a5b', 'logs') },
    'work-dir': { type: 'string', default: path.join('tmp', 'record-ae64a5b', 'work') },
    pause: { type: 'string', default: '2.0' },
    'final-pause': { type: 'string', default: '3.5' },
    'timeout-ms': { type: 'string', default: '240000' },
    'offline-preview': { type: 'boolean', default: false },
    'no-clear': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
  strict: true,
});

if (opts.help) {
  console.log(`Usage:
  node scripts/demo-recording/run-native-m4-rollback.mjs [options]

Options:
  --out-dir <dir>      Output directory for sanitized logs (default: tmp/record-ae64a5b/logs)
  --work-dir <dir>     Working directory for isolated copies (default: tmp/record-ae64a5b/work)
  --pause <sec>        Pause between sections (default: 2.0)
  --final-pause <sec>  Hold at end (default: 3.5)
  --timeout-ms <ms>    EDA timeout in ms (default: 240000)
  --offline-preview    Verify archived M4 JSON + Case-05A pre-audit without launching EDA
  --no-clear           Do not clear screen
`);
  process.exit(0);
}

const pauseSec = Number(opts.pause);
const finalPauseSec = Number(opts['final-pause']);
const timeoutMs = Number(opts['timeout-ms']);
const outDir = path.resolve(REPO_ROOT, opts['out-dir']);
const workRoot = path.resolve(REPO_ROOT, opts['work-dir']);
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(workRoot, { recursive: true });

const WIN_ABS_RE = /(?<![A-Za-z0-9_:/])[A-Za-z]:[\\/][^\s"'`<>|;,)\]}]+/g;
const POSIX_ABS_RE = /(?<![A-Za-z0-9_:/])\/(?:Users|home|tmp|var|opt|private|mnt)\/[^\s"'`<>|;,)\]}]+/gi;
const transcript = [];

function sanitize(input, extra = []) {
  let s = String(input ?? '');
  const roots = [
    ...extra,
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

function log(text = '', extra = []) {
  const clean = sanitize(text, extra);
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

async function main() {
  if (!opts['no-clear'] && process.stdout.isTTY) {
    process.stdout.write('\x1bc');
  }

  rule('=');
  log('  CircuitGuard 0.2.5  |  M4 原生 PCB 测量复验 + Case-05A 冲突安全回滚实录');
  log('  全程路径脱敏 · 串行执行不并发 · 零修改原始样例工程');
  rule('=');

  const receipt = {
    generatedAt: new Date().toISOString(),
    mode: opts['offline-preview'] ? 'offline-preview' : 'live-eda',
    m4: null,
    case05a: null,
  };

  // --- 1. M4 ---
  section('[1/2] M4 两板原生 PCB API 物理测量复验 (Case-02 & Case-03)');
  if (opts['offline-preview']) {
    const m4 = JSON.parse(fs.readFileSync(ARCHIVED_M4_JSON, 'utf8'));
    const c2 = m4.cases.find((c) => c.caseId === 'Case-02');
    const c3 = m4.cases.find((c) => c.caseId === 'Case-03');
    log(`  [OFFLINE-PREVIEW] 读取归档 benchmarks/quantitative/m4-result.json (editor=${c2.dumpMeta.editorVersion})`);
    log(`    Case-02: strictBoardParity=${c2.strictBoardParity}, lines=${c2.boardSummaryCheck.hsgTrackCount}/${c2.boardSummaryCheck.liveCopperLines}, maxError=${c2.maxErrorMm} mm`);
    log(`    Case-03: strictBoardParity=${c3.strictBoardParity}, lines=${c3.boardSummaryCheck.hsgTrackCount}/${c3.boardSummaryCheck.liveCopperLines}, maxError=${c3.maxErrorMm} mm`);
    receipt.m4 = {
      source: 'archived-offline-preview',
      ok: m4.ok,
      strictBoardParity: m4.strictBoardParity,
      case02: { hsg: c2.boardSummaryCheck.hsgTrackCount, live: c2.boardSummaryCheck.liveCopperLines, maxErrorMm: c2.maxErrorMm },
      case03: { hsg: c3.boardSummaryCheck.hsgTrackCount, live: c3.boardSummaryCheck.liveCopperLines, maxErrorMm: c3.maxErrorMm },
    };
  } else {
    const m4OutPath = path.join(outDir, 'm4-live.json');
    log('  执行命令: node scripts/measure-m4.mjs --out <OUT>/m4-live.json');
    const started = Date.now();
    const res = spawnSync(process.execPath, [MEASURE_M4_SCRIPT, '--out', m4OutPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
    });
    const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
    const outLines = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    for (const line of outLines) {
      log(`  ${line}`);
    }
    assert.equal(res.status, 0, `measure-m4.mjs failed with exit code ${res.status}`);
    const m4 = JSON.parse(fs.readFileSync(m4OutPath, 'utf8'));
    const c2 = m4.cases.find((c) => c.caseId === 'Case-02');
    const c3 = m4.cases.find((c) => c.caseId === 'Case-03');
    log(`  [M4 实测总结] ok=${m4.ok} (${elapsedSec}s) | Case-02 ${c2.boardSummaryCheck.hsgTrackCount}/${c2.boardSummaryCheck.liveCopperLines} (${c2.maxErrorMm} mm) | Case-03 ${c3.boardSummaryCheck.hsgTrackCount}/${c3.boardSummaryCheck.liveCopperLines} (${c3.maxErrorMm} mm)`);
    assert.equal(m4.ok, true, 'M4 live measurement must pass');
    receipt.m4 = {
      source: 'live-eda',
      ok: m4.ok,
      strictBoardParity: m4.strictBoardParity,
      durationSec: Number(elapsedSec),
      case02: { hsg: c2.boardSummaryCheck.hsgTrackCount, live: c2.boardSummaryCheck.liveCopperLines, maxErrorMm: c2.maxErrorMm },
      case03: { hsg: c3.boardSummaryCheck.hsgTrackCount, live: c3.boardSummaryCheck.liveCopperLines, maxErrorMm: c3.maxErrorMm },
    };
  }

  await sleep(pauseSec);

  // --- 2. Case-05A Rollback ---
  section('[2/2] Case-05A 强推 45 mil 电源线宽 -> 真实门禁拦截与字节级安全回滚');
  const origDigestBefore = computeProjectDigest(CASE05A_SRC);
  const pre05a = auditProject(CASE05A_SRC, { minPowerTrackWidthMil: 45 });
  log(`  原样例 SHA-256: ${origDigestBefore.rootSha256}`);
  log(`  45 mil 强约束预审: Critical=${pre05a.counts.critical} (${pre05a.findings.map((f) => f.code).join(', ')})`);

  if (opts['offline-preview']) {
    log('  [OFFLINE-PREVIEW] 已跳过实机 EDA 冲突回滚（请在本机桌面去除 --offline-preview 真实录制）。');
    receipt.case05a = {
      source: 'offline-preview',
      originalDigestBefore: origDigestBefore.rootSha256,
      preCounts: pre05a.counts,
    };
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const copyDir = path.join(workRoot, `case05a-copy-${stamp}`);
    copyProjectToEmptyDir(CASE05A_SRC, copyDir);
    const extra = [{ raw: copyDir, token: '<ISOLATED_CASE05A_COPY>' }];
    const copyDigestBefore = computeProjectDigest(copyDir);
    log(`  已创建隔离副本: <ISOLATED_CASE05A_COPY> (SHA-256=${copyDigestBefore.rootSha256.slice(0, 16)}...)`, extra);

    const runner = new LcedaRunner({ timeoutMs });
    const started = Date.now();
    const rb = await autoFixProject(copyDir, {
      runner,
      timeoutMs,
      auditOptions: { minPowerTrackWidthMil: 45 },
      onProgress: (ev) => {
        const s = ((Date.now() - started) / 1000).toFixed(1).padStart(5, ' ');
        log(`  [+${s}s] [${ev.stage}] ${ev.message}`, extra);
      },
    });

    const origDigestAfter = computeProjectDigest(CASE05A_SRC);
    const copyDigestAfter = computeProjectDigest(copyDir);
    const originalUnchanged = origDigestAfter.rootSha256 === origDigestBefore.rootSha256;
    const copyRestoredExact = copyDigestAfter.rootSha256 === copyDigestBefore.rootSha256;
    const drcViolations = rb.gates?.pcbDrc?.violations?.length ?? 0;
    const unrouted = rb.gates?.ratlines?.unroutedCount ?? 0;

    log('');
    log(`  [回滚结果] status=${rb.status}  |  duration=${(rb.durationMs / 1000).toFixed(2)}s`);
    log(`  [真实门禁拦截] Gate3 pcbDrc.passed=${rb.gates?.pcbDrc?.passed} (violations=${drcViolations}) | Gate4 ratlines.passed=${rb.gates?.ratlines?.passed} (unrouted=${unrouted})`);
    log(`  [原因] ${rb.rollbackReason ?? 'none'}`, extra);
    log(`  [字节一致性] byteIdenticalToInitial=${rb.byteIdenticalToInitial} | copyRestoredExact=${copyRestoredExact} | pinNetDiff=${rb.pinNetDiffFromInitialCount} | originalUnchanged=${originalUnchanged}`);

    fs.rmSync(copyDir, { recursive: true, force: true });

    assert.equal(originalUnchanged, true, 'Original Case-05A must remain unchanged');
    assert.equal(rb.status, 'ROLLBACK_SAFE', `Expected ROLLBACK_SAFE, got ${rb.status}`);
    assert.equal(rb.byteIdenticalToInitial, true, 'Expected byte-exact rollback');
    assert.equal(rb.pinNetDiffFromInitialCount, 0, 'Expected 0 pin-net diff after rollback');
    assert.ok(drcViolations > 0 || unrouted > 0, 'Expected real DRC violation or unrouted ratlines');

    receipt.case05a = {
      source: 'live-eda',
      status: rb.status,
      durationMs: rb.durationMs,
      drcViolations,
      unroutedCount: unrouted,
      rollbackReason: rb.rollbackReason ?? null,
      byteIdenticalToInitial: rb.byteIdenticalToInitial,
      copyRestoredExact,
      pinNetDiffFromInitialCount: rb.pinNetDiffFromInitialCount,
      originalUnchanged,
    };
  }

  rule('=');
  fs.writeFileSync(path.join(outDir, 'm4-rollback-proof.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'm4-rollback-proof.txt'), `${transcript.join('\n')}\n`, 'utf8');
  log('  已保存脱敏日志至 <OUT>: m4-rollback-proof.json, m4-rollback-proof.txt');
  await sleep(finalPauseSec);
}

await main();
