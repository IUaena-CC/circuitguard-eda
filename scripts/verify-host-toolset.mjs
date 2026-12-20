#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditProject } from '../src/auditor/auditor.ts';
import { computeProjectDigest, createProjectSnapshot } from '../src/fixer/snapshot.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_CASE_DIR = path.join(REPO_ROOT, 'examples', '01b_feedback_only');
const MCP_BIN = path.join(REPO_ROOT, 'bin', 'circuitguard-mcp.mjs');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const OWNER_SENTINEL_FILE = '.cg-owner-sentinel';
const OWNER_SENTINEL_MARKER = 'circuitguard-verify-host-toolset';
const TEMP_DIR_PREFIX = 'cg-host-toolset-';
const RETRYABLE_RM_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
const RM_RETRY_DELAYS_MS = [150, 300, 600, 1000];

export const EXPECTED_MCP_TOOLS = [
  'check_eda_environment',
  'inspect_project_hsg',
  'query_lcsc_specs',
  'extract_datasheet_constraints',
  'run_electrical_audit',
  'highlight_eda_markers',
  'clear_eda_markers',
  'export_visual_audit_report',
  'plan_auto_fixes',
  'apply_atomic_autofix',
  'verify_five_gates',
  'diff_project_netlists',
];

function printUsage() {
  console.log(`Usage: node scripts/verify-host-toolset.mjs [options]

Spawns bin/circuitguard-mcp.mjs over real stdio MCP JSON-RPC, enumerates all
12 tools, and invokes every tool against isolated temporary copies of a safe
project (default: examples/01b_feedback_only) without modifying the source case.

Tool errors (JSON-RPC error, isError=true, embedded error objects, disconnected
EDA, failed gates, or non-FIXED_VERIFIED autofix status) are never counted as pass.

Options:
  --case <dir>             Source .eprj3 project directory (default: examples/01b_feedback_only)
  --framing <mode>         Stdio framing: jsonl | content-length (default: jsonl)
  --protocol <version>     MCP protocolVersion (default: 2024-11-05)
  --offline-timeout <ms>   Per-call timeout for offline tools (default: 30000)
  --live-timeout <ms>      Per-call timeout for live EDA tools (default: 180000)
  --force-live             Invoke remaining live EDA tools even if check_eda_environment times out
  --tmp-base <dir>         Base directory for isolated ASCII temp workspace (default: os.tmpdir or repo tmp fallback)
  --out <file>             Write structured JSON report to <file>
  --keep-tmp               Keep isolated temp directory for inspection
  -h, --help               Show this help text
`);
}

function parsePositiveIntArg(raw, flagName) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${flagName} value`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flagName} value`);
  }
  return n;
}

function parseArgs(argv) {
  const opts = {
    caseDir: DEFAULT_CASE_DIR,
    framing: 'jsonl',
    protocolVersion: '2024-11-05',
    offlineTimeoutMs: 30_000,
    liveTimeoutMs: 180_000,
    forceLive: false,
    tmpBase: null,
    outFile: null,
    keepTmp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--case' && argv[i + 1]) {
      opts.caseDir = path.resolve(argv[++i]);
    } else if (arg === '--framing' && argv[i + 1]) {
      const mode = argv[++i].toLowerCase();
      if (mode !== 'jsonl' && mode !== 'content-length') {
        throw new Error(`Unsupported --framing mode: ${mode} (expected jsonl or content-length)`);
      }
      opts.framing = mode;
    } else if (arg === '--protocol' && argv[i + 1]) {
      opts.protocolVersion = argv[++i];
    } else if (arg === '--offline-timeout' && argv[i + 1]) {
      opts.offlineTimeoutMs = parsePositiveIntArg(argv[++i], '--offline-timeout');
    } else if (arg === '--live-timeout' && argv[i + 1]) {
      opts.liveTimeoutMs = parsePositiveIntArg(argv[++i], '--live-timeout');
    } else if (arg === '--force-live') {
      opts.forceLive = true;
    } else if (arg === '--tmp-base' && argv[i + 1]) {
      opts.tmpBase = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outFile = path.resolve(argv[++i]);
    } else if (arg === '--keep-tmp') {
      opts.keepTmp = true;
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }

  return opts;
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && typeof child.pid === 'number') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
      return;
    } catch {
      // fall back to child.kill()
    }
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
}

class StdioMcpClient {
  constructor(child, framing) {
    this.child = child;
    this.framing = framing;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrChunks = [];
    this.closed = false;
    this.exitInfo = null;
    this.rxBuf = Buffer.alloc(0);

    child.stderr.on('data', (chunk) => {
      this.stderrChunks.push(chunk.toString('utf8'));
    });

    child.stdout.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      this.rxBuf = Buffer.concat([this.rxBuf, buf]);
      this.drain();
    });

    child.on('error', (err) => {
      this.rejectAll(new Error(`MCP process error: ${err.message}`));
    });

    child.on('close', (code, signal) => {
      this.closed = true;
      this.exitInfo = { code, signal };
      this.rejectAll(new Error(`MCP process exited prematurely (code=${String(code)}, signal=${String(signal)})`));
    });
  }

  rejectAll(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  dispatchMessage(rawJson) {
    let msg;
    try {
      msg = JSON.parse(rawJson);
    } catch (err) {
      this.rejectAll(new Error(`Invalid JSON frame from MCP server: ${err.message}`));
      return;
    }
    if (msg && Object.prototype.hasOwnProperty.call(msg, 'id') && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  }

  drain() {
    if (this.framing === 'content-length') {
      while (true) {
        let headerEnd = this.rxBuf.indexOf('\r\n\r\n');
        let delimLen = 4;
        if (headerEnd === -1) {
          headerEnd = this.rxBuf.indexOf('\n\n');
          delimLen = 2;
        }
        if (headerEnd === -1) break;
        const header = this.rxBuf.subarray(0, headerEnd).toString('ascii');
        const match = header.match(/Content-Length\s*:\s*(\d+)/i);
        if (!match) {
          this.rejectAll(new Error(`Malformed Content-Length header: ${header}`));
          this.rxBuf = this.rxBuf.subarray(headerEnd + delimLen);
          break;
        }
        const contentLen = Number(match[1]);
        const bodyStart = headerEnd + delimLen;
        if (this.rxBuf.length < bodyStart + contentLen) break;
        const body = this.rxBuf.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        this.rxBuf = this.rxBuf.subarray(bodyStart + contentLen);
        this.dispatchMessage(body);
      }
      return;
    }

    while (true) {
      const nlIdx = this.rxBuf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = this.rxBuf.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
      this.rxBuf = this.rxBuf.subarray(nlIdx + 1);
      if (line.length > 0) this.dispatchMessage(line);
    }
  }

  writeRaw(payload) {
    const json = JSON.stringify(payload);
    if (this.framing === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      this.child.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      this.child.stdin.write(`${json}\n`);
    }
  }

  notify(method, params = {}) {
    if (this.closed) throw new Error(`Cannot send notification ${method}: MCP process is closed`);
    this.writeRaw({ jsonrpc: '2.0', method, params });
  }

  request(method, params = {}, timeoutMs = 30_000) {
    if (this.closed) {
      return Promise.reject(new Error(`Cannot send request ${method}: MCP process is closed`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeoutError(`MCP timeout after ${timeoutMs}ms for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.writeRaw({ jsonrpc: '2.0', id, method, params });
    });
  }

  getStderr() {
    return this.stderrChunks.join('');
  }

  async forceClose() {
    if (this.closed) return this.exitInfo;
    await new Promise((resolve) => {
      const fallback = setTimeout(resolve, 4_000);
      this.child.once('close', () => {
        clearTimeout(fallback);
        resolve();
      });
      killProcessTree(this.child);
    });
    return this.exitInfo;
  }

  async close() {
    if (this.closed) return this.exitInfo;
    await new Promise((resolve) => {
      const killer = setTimeout(() => {
        if (!this.closed) {
          killProcessTree(this.child);
        }
      }, 3_000);
      this.child.once('close', () => {
        clearTimeout(killer);
        resolve();
      });
      try {
        this.child.stdin.end();
      } catch {
        clearTimeout(killer);
        resolve();
      }
    });
    return this.exitInfo;
  }
}

function isInsideDir(parentDir, targetPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isAsciiPath(targetPath) {
  return /^[\x00-\x7f]*$/.test(targetPath);
}

function canonicalizePathSafe(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function sameCanonicalPath(a, b) {
  const ca = canonicalizePathSafe(a);
  const cb = canonicalizePathSafe(b);
  return process.platform === 'win32' ? ca.toLowerCase() === cb.toLowerCase() : ca === cb;
}

function splitTrailingEol(text) {
  if (text.endsWith('\r\n')) return { body: text.slice(0, -2), eol: 'CRLF' };
  if (text.endsWith('\n')) return { body: text.slice(0, -1), eol: 'LF' };
  if (text.endsWith('\r')) return { body: text.slice(0, -1), eol: 'CR' };
  return { body: text, eol: 'NONE' };
}

function decodeStrictUtf8(buf) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
}

function isRootEprj3File(relPath) {
  return !relPath.includes('/') && !relPath.includes('\\') && relPath.toLowerCase().endsWith('.eprj3');
}

function inspectModifiedFileDiff(relPath, beforeBuf, afterBuf, beforeSha, afterSha) {
  if (!isRootEprj3File(relPath)) {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      reason: `unexpected modification to non-root-.eprj3 file: ${relPath}`,
    };
  }

  let beforeText;
  let afterText;
  try {
    beforeText = decodeStrictUtf8(beforeBuf);
    afterText = decodeStrictUtf8(afterBuf);
  } catch (err) {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      reason: `invalid UTF-8 in .eprj3 file: ${summarizeError(err)}`,
    };
  }

  const beforeParts = splitTrailingEol(beforeText);
  const afterParts = splitTrailingEol(afterText);
  if (beforeParts.eol === 'CR' || afterParts.eol === 'CR') {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      beforeTrailingEol: beforeParts.eol,
      afterTrailingEol: afterParts.eol,
      reason: `unsupported bare CR trailing newline (${beforeParts.eol} -> ${afterParts.eol})`,
    };
  }

  if (beforeParts.body !== afterParts.body) {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      beforeTrailingEol: beforeParts.eol,
      afterTrailingEol: afterParts.eol,
      reason: `content body changed beyond trailing newline (${beforeParts.eol} -> ${afterParts.eol})`,
    };
  }

  let beforeJson;
  let afterJson;
  try {
    beforeJson = JSON.parse(beforeText);
    afterJson = JSON.parse(afterText);
  } catch (err) {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      beforeTrailingEol: beforeParts.eol,
      afterTrailingEol: afterParts.eol,
      reason: `.eprj3 is not valid JSON: ${summarizeError(err)}`,
    };
  }

  try {
    assert.deepStrictEqual(beforeJson, afterJson);
  } catch (err) {
    return {
      relPath,
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      allowed: false,
      classification: 'UNEXPECTED_DIFF',
      beforeTrailingEol: beforeParts.eol,
      afterTrailingEol: afterParts.eol,
      reason: `.eprj3 JSON mismatch: ${summarizeError(err)}`,
    };
  }

  return {
    relPath,
    beforeSha256: beforeSha,
    afterSha256: afterSha,
    allowed: true,
    classification: 'NATIVE_EDA_SERIALIZATION_METADATA',
    beforeTrailingEol: beforeParts.eol,
    afterTrailingEol: afterParts.eol,
    reason: `native EDA serialization metadata: only trailing newline changed (${beforeParts.eol} -> ${afterParts.eol}); body bytes and parsed JSON are identical`,
  };
}

export function classifyProjectSnapshotDiff(beforeSnap, afterSnap) {
  const beforeDigest = beforeSnap.digest.rootSha256;
  const afterDigest = afterSnap.digest.rootSha256;
  if (beforeDigest === afterDigest) {
    return {
      beforeDigest,
      afterDigest,
      byteIdentical: true,
      classification: 'UNCHANGED',
      allowed: true,
      addedFiles: [],
      removedFiles: [],
      modifiedFiles: [],
      summary: 'UNCHANGED (byte-identical)',
    };
  }

  const beforeKeys = new Set(beforeSnap.files.keys());
  const afterKeys = new Set(afterSnap.files.keys());
  const addedFiles = [...afterKeys].filter((k) => !beforeKeys.has(k)).sort();
  const removedFiles = [...beforeKeys].filter((k) => !afterKeys.has(k)).sort();
  const modifiedFiles = [];

  for (const relPath of [...beforeKeys].filter((k) => afterKeys.has(k)).sort()) {
    const beforeSha = beforeSnap.digest.fileDigests[relPath];
    const afterSha = afterSnap.digest.fileDigests[relPath];
    const beforeBuf = beforeSnap.files.get(relPath);
    const afterBuf = afterSnap.files.get(relPath);
    if (beforeSha !== afterSha || !beforeBuf.equals(afterBuf)) {
      modifiedFiles.push(inspectModifiedFileDiff(relPath, beforeBuf, afterBuf, beforeSha, afterSha));
    }
  }

  const allAllowed =
    addedFiles.length === 0 &&
    removedFiles.length === 0 &&
    modifiedFiles.every((entry) => entry.allowed);

  const classification =
    addedFiles.length === 0 && removedFiles.length === 0 && modifiedFiles.length === 0
      ? 'UNCHANGED'
      : allAllowed
        ? 'NATIVE_EDA_SERIALIZATION_METADATA'
        : 'UNEXPECTED_DIFF';

  const parts = [];
  if (addedFiles.length > 0) parts.push(`added=[${addedFiles.join(', ')}]`);
  if (removedFiles.length > 0) parts.push(`removed=[${removedFiles.join(', ')}]`);
  for (const m of modifiedFiles) {
    parts.push(`${m.relPath}: ${m.reason}`);
  }

  return {
    beforeDigest,
    afterDigest,
    byteIdentical: false,
    classification,
    allowed: allAllowed,
    addedFiles,
    removedFiles,
    modifiedFiles,
    summary: parts.length > 0 ? parts.join('; ') : `${classification} (digest drift ${beforeDigest} -> ${afterDigest})`,
  };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearReadOnlyInsideOwnedDir(ownedRoot, currentDir = ownedRoot) {
  if (!fs.existsSync(currentDir)) return;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    if (!isInsideDir(ownedRoot, fullPath)) continue;
    const lstat = fs.lstatSync(fullPath);
    if (lstat.isSymbolicLink()) continue;
    try {
      fs.chmodSync(fullPath, lstat.mode | 0o200);
    } catch {
      // ignore chmod failures; real rmSync error is captured below
    }
    if (lstat.isDirectory()) {
      clearReadOnlyInsideOwnedDir(ownedRoot, fullPath);
    }
  }
}

export function createIsolatedTempRoot(explicitBase = null) {
  const repoTmp = path.join(REPO_ROOT, 'tmp');
  const osTmp = os.tmpdir();
  const candidates = explicitBase
    ? [{ dir: explicitBase, label: 'cli:--tmp-base' }]
    : isAsciiPath(osTmp)
      ? [
          { dir: osTmp, label: 'os.tmpdir' },
          { dir: repoTmp, label: 'repo:tmp' },
        ]
      : isAsciiPath(repoTmp)
        ? [
            { dir: repoTmp, label: 'repo:tmp' },
            { dir: osTmp, label: 'os.tmpdir' },
          ]
        : [
            { dir: osTmp, label: 'os.tmpdir' },
            { dir: repoTmp, label: 'repo:tmp' },
          ];

  const failures = [];
  for (const candidate of candidates) {
    let createdBase = false;
    let resolvedBase = path.resolve(candidate.dir);
    let tmpRoot = null;
    try {
      if (!fs.existsSync(resolvedBase)) {
        fs.mkdirSync(resolvedBase, { recursive: true });
        createdBase = true;
      }
      const canonicalBase = fs.realpathSync.native(resolvedBase);
      tmpRoot = fs.mkdtempSync(path.join(canonicalBase, TEMP_DIR_PREFIX));
      const canonicalPath = fs.realpathSync.native(tmpRoot);
      const token = crypto.randomUUID();
      fs.writeFileSync(
        path.join(canonicalPath, OWNER_SENTINEL_FILE),
        `${JSON.stringify({
          marker: OWNER_SENTINEL_MARKER,
          token,
          pid: process.pid,
          createdAt: new Date().toISOString(),
        })}\n`,
        'utf8',
      );
      const canaryDir = path.join(canonicalPath, '.cg-rm-canary');
      fs.mkdirSync(canaryDir);
      fs.rmSync(canaryDir, { recursive: true, force: true });

      return {
        tmpRoot: canonicalPath,
        canonicalPath,
        canonicalBase,
        baseLabel: candidate.label,
        baseIsAscii: isAsciiPath(canonicalBase),
        createdBase,
        createdBasePath: createdBase ? resolvedBase : null,
        token,
        createdByUs: true,
        fallbackNotes: failures,
      };
    } catch (err) {
      failures.push(`${candidate.label} (${resolvedBase}): ${summarizeError(err)}`);
      if (tmpRoot && fs.existsSync(tmpRoot)) {
        try {
          const sentinelPath = path.join(tmpRoot, OWNER_SENTINEL_FILE);
          if (fs.existsSync(sentinelPath)) {
            const parsed = JSON.parse(fs.readFileSync(sentinelPath, 'utf8'));
            if (parsed?.marker === OWNER_SENTINEL_MARKER && parsed?.pid === process.pid) {
              fs.rmSync(tmpRoot, { recursive: true, force: true });
            }
          }
        } catch {
          // leave reported in failures
        }
      }
      if (createdBase && fs.existsSync(resolvedBase)) {
        try {
          if (fs.readdirSync(resolvedBase).length === 0) fs.rmdirSync(resolvedBase);
        } catch {
          // ignore
        }
      }
    }
  }

  throw new Error(`Failed to create isolated temp directory: ${failures.join(' | ')}`);
}

export async function removeOwnedTempDir(ownership, forbiddenDirs = []) {
  if (!ownership || ownership.createdByUs !== true || !ownership.canonicalPath || !ownership.token) {
    return { ok: false, error: 'Refused cleanup: missing verified temp-dir ownership metadata' };
  }

  const target = ownership.canonicalPath;
  if (!fs.existsSync(target)) {
    return { ok: true, removed: false, attempts: 0, error: null };
  }

  const lstat = fs.lstatSync(target);
  if (!lstat.isDirectory() || lstat.isSymbolicLink()) {
    return { ok: false, error: `Refused cleanup: target is not a real directory: ${target}` };
  }

  const canonicalNow = fs.realpathSync.native(target);
  if (!sameCanonicalPath(canonicalNow, target)) {
    return { ok: false, error: `Refused cleanup: canonical path changed (${target} -> ${canonicalNow})` };
  }
  if (!path.basename(canonicalNow).startsWith(TEMP_DIR_PREFIX)) {
    return { ok: false, error: `Refused cleanup: unexpected temp directory prefix: ${canonicalNow}` };
  }
  if (!isInsideDir(ownership.canonicalBase, canonicalNow)) {
    return { ok: false, error: `Refused cleanup: target escaped base dir (${ownership.canonicalBase}): ${canonicalNow}` };
  }
  for (const forbidden of [REPO_ROOT, ownership.canonicalBase, ...forbiddenDirs]) {
    if (forbidden && sameCanonicalPath(canonicalNow, forbidden)) {
      return { ok: false, error: `Refused cleanup: target matches protected directory: ${forbidden}` };
    }
  }

  const sentinelPath = path.join(canonicalNow, OWNER_SENTINEL_FILE);
  if (!fs.existsSync(sentinelPath)) {
    return { ok: false, error: `Refused cleanup: owner sentinel missing in ${canonicalNow}` };
  }
  let sentinel;
  try {
    sentinel = JSON.parse(fs.readFileSync(sentinelPath, 'utf8'));
  } catch (err) {
    return { ok: false, error: `Refused cleanup: unreadable owner sentinel in ${canonicalNow}: ${summarizeError(err)}` };
  }
  if (sentinel?.marker !== OWNER_SENTINEL_MARKER || sentinel?.token !== ownership.token) {
    return { ok: false, error: `Refused cleanup: owner sentinel mismatch in ${canonicalNow}` };
  }

  let lastErr = null;
  const maxAttempts = RM_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.rmSync(canonicalNow, { recursive: true, force: true });
      if (ownership.createdBase && ownership.createdBasePath && fs.existsSync(ownership.createdBasePath)) {
        try {
          if (fs.readdirSync(ownership.createdBasePath).length === 0) {
            fs.rmdirSync(ownership.createdBasePath);
          }
        } catch {
          // leave createdBase if another process placed files in it
        }
      }
      return { ok: true, removed: true, attempts: attempt, error: null };
    } catch (err) {
      lastErr = err;
      const code = err && typeof err === 'object' ? String(err.code ?? '') : '';
      if (!RETRYABLE_RM_CODES.has(code) || attempt === maxAttempts) break;
      if (code === 'EPERM' || code === 'EACCES') {
        try {
          clearReadOnlyInsideOwnedDir(canonicalNow);
        } catch {
          // keep original rmSync error as source of truth
        }
      }
      await sleepMs(RM_RETRY_DELAYS_MS[attempt - 1]);
    }
  }

  const code = lastErr && typeof lastErr === 'object' && lastErr.code ? `${lastErr.code}: ` : '';
  const hint = !ownership.baseIsAscii
    ? ' (non-ASCII temp base path detected; try --tmp-base <ascii-dir>)'
    : '';
  return {
    ok: false,
    removed: false,
    attempts: maxAttempts,
    error: `Failed to remove owned temp root ${canonicalNow} after retries: ${code}${summarizeError(lastErr)}${hint}`,
  };
}

function hasEprj3File(dirPath) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return false;
  return fs.readdirSync(dirPath).some((name) => name.toLowerCase().endsWith('.eprj3'));
}

function assertNonEmptyFile(filePath, label) {
  assert.ok(typeof filePath === 'string' && filePath.length > 0, `${label} path missing`);
  assert.ok(fs.existsSync(filePath), `${label} does not exist: ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(stat.isFile() && stat.size > 0, `${label} is empty: ${filePath}`);
}

function assertPngFile(filePath, label) {
  assertNonEmptyFile(filePath, label);
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(PNG_MAGIC.length);
    const bytesRead = fs.readSync(fd, header, 0, PNG_MAGIC.length, 0);
    assert.equal(bytesRead, PNG_MAGIC.length, `${label} shorter than PNG header`);
    assert.ok(header.equals(PNG_MAGIC), `${label} does not have a valid PNG signature`);
  } finally {
    fs.closeSync(fd);
  }
}

function countExpectedUniqueMarkers(findings, domain) {
  const seen = new Set();
  for (const f of findings) {
    if (!f || f.severity === 'info') continue;
    const markers = domain === 'sch' ? f.schematicMarkers : f.pcbMarkers;
    if (!Array.isArray(markers)) continue;
    for (const m of markers) {
      const x = domain === 'sch' ? m.x : m.xMil;
      const y = domain === 'sch' ? m.y : m.yMil;
      seen.add(`${Math.round(x)}:${Math.round(y)}`);
    }
  }
  return seen.size;
}

function hasEmbeddedError(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (typeof data.error === 'string' && data.error.trim()) return data.error.trim();
  if (data.error && typeof data.error === 'object') return JSON.stringify(data.error);
  if (data.ok === false) return `ok=false payload: ${JSON.stringify(data)}`;
  return null;
}

function unwrapToolCallResponse(resp, toolName) {
  if (!resp || typeof resp !== 'object') {
    throw new Error(`${toolName}: empty or invalid JSON-RPC response`);
  }
  if (resp.error) {
    throw new Error(`${toolName}: JSON-RPC error ${resp.error.code}: ${resp.error.message}`);
  }
  const result = resp.result;
  if (!result || typeof result !== 'object') {
    throw new Error(`${toolName}: missing result object`);
  }
  if (result.isError === true) {
    const rawText = result.content?.[0]?.text ?? '';
    throw new Error(`${toolName}: tool returned isError=true: ${String(rawText).trim()}`);
  }
  assert.ok(Array.isArray(result.content) && result.content.length > 0, `${toolName}: missing content array`);
  const first = result.content[0];
  assert.equal(first?.type, 'text', `${toolName}: expected text content block`);
  assert.equal(typeof first?.text, 'string', `${toolName}: expected JSON text string`);

  let data;
  try {
    data = JSON.parse(first.text);
  } catch (err) {
    throw new Error(`${toolName}: response text is not valid JSON: ${err.message}`);
  }
  const embedded = hasEmbeddedError(data);
  if (embedded) {
    throw new Error(`${toolName}: embedded error payload: ${embedded}`);
  }
  return data;
}

function summarizeError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, ' ').trim();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  if (!fs.existsSync(opts.caseDir) || !fs.statSync(opts.caseDir).isDirectory()) {
    throw new Error(`Case directory not found: ${opts.caseDir}`);
  }
  if (!fs.existsSync(MCP_BIN)) {
    throw new Error(`MCP entrypoint not found: ${MCP_BIN}`);
  }

  const caseName = path.basename(opts.caseDir);
  const isCase01B = caseName === '01b_feedback_only';
  const originalDigestBefore = computeProjectDigest(opts.caseDir).rootSha256;

  const tempOwnership = createIsolatedTempRoot(opts.tmpBase);
  const tmpRoot = tempOwnership.tmpRoot;
  const mcpCwd = path.join(tmpRoot, 'mcp-cwd');
  const sourceCopy = path.join(tmpRoot, 'source-copy');
  const visualCopy = path.join(tmpRoot, 'visual-copy');
  const extractCopy = path.join(tmpRoot, 'extract-copy');
  const fixWorkDir = path.join(tmpRoot, 'fix-copy');
  const reportOutDir = path.join(tmpRoot, 'visual-report');
  const hsgOutPath = path.join(tmpRoot, 'hsg.json');

  fs.mkdirSync(mcpCwd, { recursive: true });
  copyProjectToEmptyDir(opts.caseDir, sourceCopy);
  copyProjectToEmptyDir(opts.caseDir, visualCopy);
  copyProjectToEmptyDir(opts.caseDir, extractCopy);

  const sourceCopyDigestBefore = computeProjectDigest(sourceCopy).rootSha256;
  assert.equal(sourceCopyDigestBefore, originalDigestBefore, 'Initial pristine sourceCopy digest mismatch');
  const visualCopyInitialSnap = createProjectSnapshot(visualCopy);
  assert.equal(visualCopyInitialSnap.digest.rootSha256, originalDigestBefore, 'Initial visualCopy digest mismatch');

  const spawnClient = () => {
    const child = spawn(process.execPath, [MCP_BIN], {
      cwd: mcpCwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return new StdioMcpClient(child, opts.framing);
  };

  let client = spawnClient();
  const stderrLog = [];
  let envTimedOut = false;

  const handshakeClient = async (activeClient) => {
    const initResp = await activeClient.request(
      'initialize',
      {
        protocolVersion: opts.protocolVersion,
        capabilities: {},
        clientInfo: { name: 'circuitguard-verify-host-toolset', version: '1.0.0' },
      },
      opts.offlineTimeoutMs,
    );
    if (initResp.error) {
      throw new Error(`initialize failed: ${initResp.error.code}: ${initResp.error.message}`);
    }
    assert.equal(initResp.result?.serverInfo?.name, 'circuitguard-mcp', 'Unexpected serverInfo.name');
    assert.ok(initResp.result?.capabilities?.tools, 'Server did not advertise tools capability');
    activeClient.notify('notifications/initialized', {});
    return initResp.result;
  };

  const restartClient = async () => {
    stderrLog.push(client.getStderr());
    await client.forceClose();
    client = spawnClient();
    await handshakeClient(client);
  };

  const report = {
    timestamp: new Date().toISOString(),
    node: process.version,
    mcpEntry: path.relative(REPO_ROOT, MCP_BIN).replace(/\\/g, '/'),
    framing: opts.framing,
    requestedProtocolVersion: opts.protocolVersion,
    caseDir: opts.caseDir,
    caseName,
    tempWorkspace: {
      baseLabel: tempOwnership.baseLabel,
      baseIsAscii: tempOwnership.baseIsAscii,
      fallbackNotes: tempOwnership.fallbackNotes,
      kept: opts.keepTmp,
      path: opts.keepTmp ? tmpRoot : null,
    },
    handshake: null,
    toolsList: null,
    results: [],
    integrity: {
      originalDigestBefore,
      originalDigestAfter: null,
      originalUnchanged: false,
      sourceCopyDigestBefore,
      sourceCopyDigestAfter: null,
      sourceCopyUnchanged: false,
      visualCopy: {
        initialDigest: visualCopyInitialSnap.digest.rootSha256,
        finalDigest: null,
        overallClassification: null,
        overallAllowed: false,
        overallSummary: null,
        addedFiles: [],
        removedFiles: [],
        modifiedFiles: [],
        steps: [],
      },
    },
    stderr: '',
    exitInfo: null,
    cleanupError: null,
    passedCount: 0,
    failedCount: 0,
    blockedCount: 0,
    all12Passed: false,
  };

  let edaConnected = false;
  let inspectSucceeded = false;
  let expectedAuditCounts = null;
  let expectedSchMarkers = 0;
  let expectedPcbMarkers = 0;
  let expectedHasPcb = false;
  let fixSucceeded = false;

  try {
    const initResult = await handshakeClient(client);
    report.handshake = {
      ok: true,
      serverInfo: initResult.serverInfo,
      protocolVersion: initResult.protocolVersion,
    };

    const listResp = await client.request('tools/list', {}, opts.offlineTimeoutMs);
    if (listResp.error) {
      throw new Error(`tools/list failed: ${listResp.error.code}: ${listResp.error.message}`);
    }
    const listedTools = listResp.result?.tools;
    assert.ok(Array.isArray(listedTools), 'tools/list did not return a tools array');
    const listedNames = listedTools.map((t) => t?.name);
    const uniqueNames = new Set(listedNames);
    assert.equal(listedTools.length, 12, `Expected 12 MCP tools, got ${listedTools.length}`);
    assert.equal(uniqueNames.size, 12, 'tools/list returned duplicate tool names');
    for (const tool of listedTools) {
      assert.equal(typeof tool.description, 'string', `Tool ${tool.name} missing description`);
      assert.ok(tool.description.trim().length > 0, `Tool ${tool.name} has empty description`);
      assert.equal(tool.inputSchema?.type, 'object', `Tool ${tool.name} inputSchema.type is not object`);
    }
    const missing = EXPECTED_MCP_TOOLS.filter((name) => !uniqueNames.has(name));
    const extra = listedNames.filter((name) => !EXPECTED_MCP_TOOLS.includes(name));
    assert.deepEqual(missing, [], `Missing expected MCP tools: ${missing.join(', ')}`);
    assert.deepEqual(extra, [], `Unexpected extra MCP tools: ${extra.join(', ')}`);

    report.toolsList = {
      ok: true,
      count: listedTools.length,
      names: listedNames,
    };

    const recordBlocked = (name, category, reason) => {
      report.results.push({
        name,
        category,
        status: 'BLOCKED',
        ok: false,
        durationMs: 0,
        detail: reason,
      });
    };

    const callTool = async (name, args, timeoutMs, validator, meta = {}) => {
      const started = performance.now();
      const trackVisual = meta.trackVisualCopy === true;
      let visualBeforeSnap = null;
      let toolOk = false;
      let timedOut = false;
      let detail = '';
      let note = undefined;

      try {
        if (trackVisual) {
          visualBeforeSnap = createProjectSnapshot(visualCopy);
        }
        if (client.closed) {
          await restartClient();
        }
        const resp = await client.request('tools/call', { name, arguments: args }, timeoutMs);
        const data = unwrapToolCallResponse(resp, name);
        const summary = await validator(data);
        toolOk = true;
        detail = summary.detail;
        note = summary.note;
      } catch (err) {
        timedOut = err instanceof TimeoutError;
        detail = summarizeError(err);
        if (timedOut) {
          // LcedaRunner uses synchronous execFileSync; a timed-out call leaves the MCP
          // event loop blocked, so recycle our spawned server before the next call.
          await restartClient().catch((restartErr) => {
            stderrLog.push(`[verify-host-toolset] restart failed: ${summarizeError(restartErr)}\n`);
          });
        }
      }

      let visualCopyDiff = null;
      if (trackVisual && visualBeforeSnap) {
        try {
          const visualAfterSnap = createProjectSnapshot(visualCopy);
          visualCopyDiff = classifyProjectSnapshotDiff(visualBeforeSnap, visualAfterSnap);
        } catch (snapErr) {
          visualCopyDiff = {
            beforeDigest: visualBeforeSnap.digest.rootSha256,
            afterDigest: null,
            byteIdentical: false,
            classification: 'UNEXPECTED_DIFF',
            allowed: false,
            addedFiles: [],
            removedFiles: [],
            modifiedFiles: [],
            summary: `failed to snapshot visualCopy after ${name}: ${summarizeError(snapErr)}`,
          };
        }
        report.integrity.visualCopy.steps.push({
          tool: name,
          ...visualCopyDiff,
        });

        if (!visualCopyDiff.allowed) {
          const diffMsg = `visualCopy unexpected diff: ${visualCopyDiff.summary}`;
          if (toolOk) {
            toolOk = false;
            detail = `${detail}; ${diffMsg}`;
          } else {
            detail = `${detail}; ${diffMsg}`;
          }
        } else if (visualCopyDiff.classification === 'NATIVE_EDA_SERIALIZATION_METADATA') {
          const metaMsg = `visualCopy: ${visualCopyDiff.summary}`;
          note = note ? `${note}; ${metaMsg}` : metaMsg;
        }
      }

      report.results.push({
        name,
        category: meta.category ?? 'offline',
        status: toolOk ? 'PASS' : 'FAIL',
        ok: toolOk,
        durationMs: Math.round(performance.now() - started),
        detail,
        ...(note ? { note } : {}),
        ...(visualCopyDiff ? { visualCopyDiff } : {}),
      });
      return { ok: toolOk, timedOut };
    };

    // Phase 1: pure offline tools first so a hung EDA CLI never blocks offline checks.
    await callTool(
      'inspect_project_hsg',
      { projectPath: sourceCopy, outPath: hsgOutPath },
      opts.offlineTimeoutMs,
      (data) => {
        assert.ok(data.summary?.componentCount > 0, 'componentCount must be > 0');
        assert.ok(data.summary?.netCount > 0, 'netCount must be > 0');
        assert.equal(data.components?.length, data.summary.componentCount, 'components length mismatch');
        assert.equal(data.nets?.length, data.summary.netCount, 'nets length mismatch');
        assertNonEmptyFile(data.savedOutPath, 'saved HSG JSON');
        assert.ok(isInsideDir(tmpRoot, data.savedOutPath), 'HSG output escaped temp dir');
        expectedHasPcb =
          (Array.isArray(data.boardOutlines) && data.boardOutlines.length > 0) ||
          data.nets.some((n) => n.pcbPadCount > 0 || n.pcbTrackCount > 0);
        inspectSucceeded = true;
        return {
          detail: `components=${data.summary.componentCount}, nets=${data.summary.netCount}, hasPcb=${expectedHasPcb}`,
        };
      },
    );

    await callTool(
      'query_lcsc_specs',
      { projectPath: sourceCopy, online: false, saveCache: false },
      opts.offlineTimeoutMs,
      (data) => {
        assert.ok(data.totalCount > 0, 'totalCount must be > 0');
        assert.equal(data.totalCount, data.knownCount + data.unknownCount, 'known+unknown != total');
        assert.ok(data.knownCount > 0, 'Expected at least one KNOWN component');
        assert.equal(data.components?.length, data.totalCount, 'components length mismatch');
        return {
          detail: `total=${data.totalCount}, known=${data.knownCount}, unknown=${data.unknownCount}`,
        };
      },
    );

    await callTool(
      'extract_datasheet_constraints',
      {
        datasheetText:
          'Part Number: TPS5430 Buck Regulator. Input Voltage: 5.5V to 36V. VREF = 1.221V. PCB Layout Guidelines: keep input decoupling capacitor close to VIN and GND pins.',
        partKey: 'CG_HOST_CHECK_TPS5430',
        projectPath: extractCopy,
      },
      opts.offlineTimeoutMs,
      (data) => {
        assert.equal(data.extracted?.kind, 'regulator_adj', 'Unexpected extracted kind');
        assert.equal(data.extracted?.vrefV, 1.221, 'Unexpected extracted vrefV');
        assert.equal(data.extracted?.vinMaxV, 36, 'Unexpected extracted vinMaxV');
        assert.equal(data.layoutGuidelines?.status, 'ok', 'Expected layoutGuidelines status=ok');
        assertNonEmptyFile(data.savedCachePath, 'saved circuitguard.specs.json');
        assert.ok(isInsideDir(extractCopy, data.savedCachePath), 'spec cache escaped extractCopy');
        return {
          detail: `kind=${data.extracted.kind}, vrefV=${data.extracted.vrefV}, layoutGuidelines=${data.layoutGuidelines.status}`,
        };
      },
    );

    await callTool(
      'run_electrical_audit',
      { projectPath: sourceCopy },
      opts.offlineTimeoutMs,
      (data) => {
        assert.ok(data.counts && Number.isFinite(data.counts.critical), 'Missing counts.critical');
        assert.ok(Number.isFinite(data.counts.warning), 'Missing counts.warning');
        assert.ok(Number.isFinite(data.counts.info), 'Missing counts.info');
        assert.ok(Array.isArray(data.findings), 'findings must be an array');
        if (isCase01B) {
          assert.ok(data.counts.critical >= 1, `Case01B expected critical >= 1, got ${data.counts.critical}`);
          assert.ok(
            data.findings.some((f) => f.code === 'PWR_FB_OVER_VOLTAGE'),
            'Case01B expected PWR_FB_OVER_VOLTAGE finding before fix',
          );
        }
        expectedAuditCounts = data.counts;
        expectedSchMarkers = countExpectedUniqueMarkers(data.findings, 'sch');
        expectedPcbMarkers = countExpectedUniqueMarkers(data.findings, 'pcb');
        return {
          detail: `critical=${data.counts.critical}, warning=${data.counts.warning}, info=${data.counts.info}, schMarkers=${expectedSchMarkers}, pcbMarkers=${expectedPcbMarkers}`,
        };
      },
    );

    await callTool(
      'plan_auto_fixes',
      { projectPath: sourceCopy },
      opts.offlineTimeoutMs,
      (data) => {
        assert.equal(data.dryRun, true, 'plan_auto_fixes must be dryRun=true');
        assert.ok(Array.isArray(data.plannedActions), 'plannedActions must be an array');
        assert.ok(Array.isArray(data.manualOrInfoFindings), 'manualOrInfoFindings must be an array');
        assert.equal(typeof data.statusPreview, 'string', 'Missing statusPreview');
        if (isCase01B) {
          assert.equal(data.statusPreview, 'WILL_APPLY_AND_VERIFY', `Unexpected statusPreview: ${data.statusPreview}`);
          assert.equal(data.wouldModifyFiles, true, 'Case01B expected wouldModifyFiles=true');
          assert.ok(data.plannedActions.length >= 1, 'Case01B expected plannedActions >= 1');
          assert.deepEqual(data.manualReviewReasons, [], 'Case01B expected no manualReviewReasons');
        }
        assert.equal(
          computeProjectDigest(sourceCopy).rootSha256,
          sourceCopyDigestBefore,
          'plan_auto_fixes mutated sourceCopy',
        );
        return {
          detail: `statusPreview=${data.statusPreview}, wouldModify=${data.wouldModifyFiles}, plannedActions=${data.plannedActions.length}`,
        };
      },
    );

    // Phase 2: EDA environment probe + live EDA tools.
    const envRes = await callTool(
      'check_eda_environment',
      {},
      Math.min(opts.offlineTimeoutMs, opts.liveTimeoutMs),
      (data) => {
        assert.ok(typeof data.executable === 'string' && data.executable.length > 0, 'Missing executable path');
        assert.ok(
          data.doctor && typeof data.doctor === 'object' && data.doctor.connected === true,
          `EDA bridge not connected: ${JSON.stringify(data.doctor)}`,
        );
        assert.ok(
          data.mode && typeof data.mode === 'object' && typeof data.mode.mode === 'string',
          `Invalid EDA mode response: ${JSON.stringify(data.mode)}`,
        );
        assert.ok(Array.isArray(data.activeSessions), 'activeSessions must be an array');
        assert.equal(data.activeSessionCount, data.activeSessions.length, 'activeSessionCount mismatch');
        edaConnected = true;
        return {
          detail: `connected=true, mode=${data.mode.mode}, activeSessions=${data.activeSessionCount}, executable=${data.executable}`,
        };
      },
      { category: 'live-eda' },
    );
    envTimedOut = envRes.timedOut;

    if (envTimedOut && !opts.forceLive) {
      const blockedReason =
        'Blocked: check_eda_environment timed out (lceda-pro CLI hung in this environment); skipped to avoid spawning additional hung CLI processes. Re-run on live EDA host or pass --force-live.';
      for (const toolName of [
        'highlight_eda_markers',
        'clear_eda_markers',
        'export_visual_audit_report',
        'apply_atomic_autofix',
        'verify_five_gates',
      ]) {
        recordBlocked(toolName, 'live-eda', blockedReason);
      }
    } else {
      const highlightDomain = !inspectSucceeded || expectedHasPcb ? 'both' : 'sch';
      await callTool(
        'highlight_eda_markers',
        { projectPath: visualCopy, domain: highlightDomain, headless: true },
        opts.liveTimeoutMs,
        (data) => {
          assert.ok(typeof data.sessionId === 'string' && data.sessionId.length > 0, 'Missing sessionId');
          assert.equal(data.schOk, true, `Schematic highlight failed: schOk=${String(data.schOk)}`);
          assert.equal(data.pcbOk, true, `PCB highlight failed: pcbOk=${String(data.pcbOk)}`);
          if (expectedAuditCounts !== null) {
            assert.equal(
              data.schHighlighted,
              expectedSchMarkers,
              `schHighlighted=${String(data.schHighlighted)}, expected=${expectedSchMarkers}`,
            );
            assert.equal(
              data.pcbHighlighted,
              expectedPcbMarkers,
              `pcbHighlighted=${String(data.pcbHighlighted)}, expected=${expectedPcbMarkers}`,
            );
          }
          if (isCase01B && (expectedSchMarkers > 0 || expectedPcbMarkers > 0)) {
            assert.ok(
              data.schHighlighted > 0 || data.pcbHighlighted > 0,
              'Case01B expected at least one highlighted marker',
            );
          }
          return {
            detail: `sch=${data.schHighlighted} (ok=${data.schOk}), pcb=${data.pcbHighlighted} (ok=${data.pcbOk}), reused=${Boolean(data.reusedExistingSession)}`,
          };
        },
        { category: 'live-eda', trackVisualCopy: true },
      );

      await callTool(
        'clear_eda_markers',
        { projectPath: visualCopy },
        opts.liveTimeoutMs,
        (data) => {
          assert.equal(
            edaConnected,
            true,
            'EDA bridge not connected; clear_eda_markers silently returns empty no-op when sessionList fails',
          );
          assert.ok(Array.isArray(data.clearedSessions), 'clearedSessions must be an array');
          assert.equal(data.schCleared, true, `schCleared=${String(data.schCleared)}`);
          assert.equal(data.pcbCleared, true, `pcbCleared=${String(data.pcbCleared)}`);
          const note =
            data.clearedSessions.length === 0
              ? 'No active matching session remained open after highlight_eda_markers closed its temporary headless session; verified clean no-op without touching user GUI windows.'
              : `Cleared active session(s): ${data.clearedSessions.join(', ')}`;
          return {
            detail: `clearedSessions=${data.clearedSessions.length}, schCleared=${data.schCleared}, pcbCleared=${data.pcbCleared}`,
            note,
          };
        },
        { category: 'live-eda', trackVisualCopy: true },
      );

      await callTool(
        'export_visual_audit_report',
        { projectPath: visualCopy, outDir: reportOutDir },
        opts.liveTimeoutMs,
        (data) => {
          assertNonEmptyFile(data.markdownPath, 'audit_report.md');
          assertNonEmptyFile(data.htmlPath, 'audit_report.html');
          assertNonEmptyFile(data.jsonPath, 'audit_report.json');
          assert.ok(isInsideDir(reportOutDir, data.markdownPath), 'markdownPath escaped reportOutDir');
          assert.ok(isInsideDir(reportOutDir, data.htmlPath), 'htmlPath escaped reportOutDir');
          assert.ok(isInsideDir(reportOutDir, data.jsonPath), 'jsonPath escaped reportOutDir');
          assertPngFile(data.schematicPngPath, 'schematic PNG');
          assert.ok(isInsideDir(reportOutDir, data.schematicPngPath), 'schematicPngPath escaped reportOutDir');
          if (expectedHasPcb || data.pcbPngPath) {
            assertPngFile(data.pcbPngPath, 'PCB PNG');
            assert.ok(isInsideDir(reportOutDir, data.pcbPngPath), 'pcbPngPath escaped reportOutDir');
          }
          if (expectedAuditCounts !== null) {
            assert.deepEqual(data.counts, expectedAuditCounts, 'Report counts differ from run_electrical_audit');
            assert.equal(
              data.schematicMarkersHighlighted,
              expectedSchMarkers,
              `schematicMarkersHighlighted=${String(data.schematicMarkersHighlighted)}, expected=${expectedSchMarkers}`,
            );
            assert.equal(
              data.pcbMarkersHighlighted,
              expectedPcbMarkers,
              `pcbMarkersHighlighted=${String(data.pcbMarkersHighlighted)}, expected=${expectedPcbMarkers}`,
            );
          }
          return {
            detail: `md/html/json OK, schPng=OK, pcbPng=${data.pcbPngPath ? 'OK' : 'null'}, schMarkers=${data.schematicMarkersHighlighted}, pcbMarkers=${data.pcbMarkersHighlighted}`,
          };
        },
        { category: 'live-eda', trackVisualCopy: true },
      );

      assert.equal(
        computeProjectDigest(sourceCopy).rootSha256,
        sourceCopyDigestBefore,
        'sourceCopy mutated before apply_atomic_autofix (visual tools must use isolated visualCopy)',
      );

      await callTool(
        'apply_atomic_autofix',
        { projectPath: sourceCopy, workingCopyDir: fixWorkDir },
        opts.liveTimeoutMs,
        (data) => {
          assert.equal(
            computeProjectDigest(sourceCopy).rootSha256,
            sourceCopyDigestBefore,
            'apply_atomic_autofix mutated sourceCopy despite workingCopyDir',
          );
          if (isCase01B) {
            assert.equal(
              data.status,
              'FIXED_VERIFIED',
              `Expected FIXED_VERIFIED, got ${String(data.status)} (rollbackReason=${String(data.rollbackReason)})`,
            );
          } else {
            assert.ok(
              data.status === 'FIXED_VERIFIED' || data.status === 'NO_CHANGES_NEEDED',
              `Unexpected autofix status: ${String(data.status)} (rollbackReason=${String(data.rollbackReason)})`,
            );
          }
          assert.equal(data.pinNetDiffFromInitialCount, 0, 'pinNetDiffFromInitialCount must be 0');
          assert.equal(data.postCounts?.critical, 0, `Expected postCounts.critical=0, got ${String(data.postCounts?.critical)}`);

          if (data.status === 'FIXED_VERIFIED') {
            assert.equal(data.gates?.allPassed, true, 'gates.allPassed must be true');
            assert.equal(data.gates?.formatValidate?.passed, true, 'formatValidate gate failed');
            assert.equal(data.gates?.schErc?.passed, true, 'schErc gate failed');
            assert.equal(data.gates?.pcbDrc?.passed, true, 'pcbDrc gate failed');
            assert.equal(data.gates?.pcbDrc?.repourOk, true, 'pcbDrc.repourOk must be true');
            assert.equal(data.gates?.ratlines?.passed, true, 'ratlines gate failed');
            assert.equal(data.gates?.ratlines?.unroutedCount, 0, 'ratlines.unroutedCount must be 0');
            assert.equal(data.gates?.netlistAndSemantic?.passed, true, 'netlistAndSemantic gate failed');
            assert.equal(data.gates?.netlistAndSemantic?.crossDomainDiffCount, 0, 'crossDomainDiffCount must be 0');
            assert.deepEqual(data.gates?.netlistAndSemantic?.unexpectedGeometry ?? [], [], 'unexpectedGeometry not empty');
            assert.deepEqual(data.gates?.netlistAndSemantic?.unexpectedChanges ?? [], [], 'unexpectedChanges not empty');
          }

          if (isCase01B) {
            assert.deepEqual(data.gates?.netlistAndSemantic?.routeNets, [], 'Case01B routeNets must stay empty');
            const after = auditProject(fixWorkDir);
            assert.equal(after.hsg.componentsByDesignator.C1?.lcscPart, 'C29823', 'Case01B must preserve C1=C29823');
            const vdd = after.rails.VDD_MCU?.voltageV;
            assert.ok(typeof vdd === 'number' && Math.abs(vdd - 3.3) <= 0.066, `Case01B VDD_MCU out of 3.3V±2%: ${String(vdd)}`);
          }

          fixSucceeded = data.status === 'FIXED_VERIFIED';
          return {
            detail: `status=${data.status}, gates.allPassed=${String(data.gates?.allPassed)}, critical=${data.preCounts?.critical}->${data.postCounts?.critical}, pinNetDiff=${data.pinNetDiffFromInitialCount}`,
          };
        },
        { category: 'live-eda' },
      );

      const verifyTarget = hasEprj3File(fixWorkDir) ? fixWorkDir : sourceCopy;
      await callTool(
        'verify_five_gates',
        { projectPath: verifyTarget },
        opts.liveTimeoutMs,
        (data) => {
          assert.equal(data.verificationContext?.isolatedCopy, true, 'verify_five_gates must use isolatedCopy=true');
          assert.equal(data.gates?.allPassed, true, 'verify_five_gates gates.allPassed must be true');
          assert.equal(data.gates?.formatValidate?.passed, true, 'formatValidate failed');
          assert.equal(data.gates?.schErc?.passed, true, 'schErc failed');
          assert.equal(data.gates?.pcbDrc?.passed, true, 'pcbDrc failed');
          assert.equal(data.gates?.pcbDrc?.repourOk, true, 'pcbDrc.repourOk must be true');
          assert.equal(data.gates?.ratlines?.passed, true, 'ratlines failed');
          assert.equal(data.gates?.ratlines?.unroutedCount, 0, 'unroutedCount must be 0');
          assert.equal(data.gates?.netlistAndSemantic?.passed, true, 'netlistAndSemantic failed');
          assert.equal(data.postCounts?.critical, 0, `Expected postCounts.critical=0, got ${String(data.postCounts?.critical)}`);
          assert.equal(
            computeProjectDigest(sourceCopy).rootSha256,
            sourceCopyDigestBefore,
            'verify_five_gates mutated pristine sourceCopy',
          );
          return {
            detail: `target=${path.basename(verifyTarget)}, isolatedCopy=true, allPassed=true, postCritical=${data.postCounts.critical}`,
          };
        },
        { category: 'live-eda' },
      );
    }

    // Phase 3: netlist/tree diff (compares fixed copy when autofix succeeded, else source copies).
    const diffTargetB = fixSucceeded ? fixWorkDir : sourceCopy;
    await callTool(
      'diff_project_netlists',
      { projectPathA: sourceCopy, projectPathB: diffTargetB },
      opts.offlineTimeoutMs,
      (data) => {
        assert.match(String(data.digestA ?? ''), /^[0-9a-f]{64}$/, 'Invalid digestA');
        assert.match(String(data.digestB ?? ''), /^[0-9a-f]{64}$/, 'Invalid digestB');
        assert.equal(data.digestA, sourceCopyDigestBefore, 'sourceCopy digestA drifted');
        assert.equal(data.pinNetDiffCount, 0, `Expected pinNetDiffCount=0, got ${String(data.pinNetDiffCount)}`);
        if (fixSucceeded) {
          assert.equal(data.byteIdentical, false, 'Fixed copy should differ in bytes from pre-fix copy');
        } else {
          assert.equal(data.byteIdentical, true, 'Identical source copies must report byteIdentical=true');
        }
        return {
          detail: `targetB=${path.basename(diffTargetB)}, byteIdentical=${data.byteIdentical}, pinNetDiffCount=${data.pinNetDiffCount}`,
        };
      },
    );
  } finally {
    report.exitInfo = await client.close();
    stderrLog.push(client.getStderr());
    report.stderr = stderrLog.join('');

    try {
      report.integrity.originalDigestAfter = computeProjectDigest(opts.caseDir).rootSha256;
      report.integrity.originalUnchanged = report.integrity.originalDigestAfter === originalDigestBefore;
    } catch (err) {
      report.integrity.originalUnchanged = false;
      report.cleanupError = `Failed to re-hash source case: ${summarizeError(err)}`;
    }

    try {
      report.integrity.sourceCopyDigestAfter = computeProjectDigest(sourceCopy).rootSha256;
      report.integrity.sourceCopyUnchanged = report.integrity.sourceCopyDigestAfter === sourceCopyDigestBefore;
    } catch (err) {
      report.integrity.sourceCopyUnchanged = false;
      report.cleanupError = [report.cleanupError, `Failed to re-hash sourceCopy: ${summarizeError(err)}`]
        .filter(Boolean)
        .join('; ');
    }

    try {
      const visualCopyFinalSnap = createProjectSnapshot(visualCopy);
      const overallDiff = classifyProjectSnapshotDiff(visualCopyInitialSnap, visualCopyFinalSnap);
      report.integrity.visualCopy.finalDigest = overallDiff.afterDigest;
      report.integrity.visualCopy.overallClassification = overallDiff.classification;
      report.integrity.visualCopy.overallAllowed = overallDiff.allowed;
      report.integrity.visualCopy.overallSummary = overallDiff.summary;
      report.integrity.visualCopy.addedFiles = overallDiff.addedFiles;
      report.integrity.visualCopy.removedFiles = overallDiff.removedFiles;
      report.integrity.visualCopy.modifiedFiles = overallDiff.modifiedFiles;
    } catch (err) {
      report.integrity.visualCopy.overallClassification = 'UNEXPECTED_DIFF';
      report.integrity.visualCopy.overallAllowed = false;
      report.integrity.visualCopy.overallSummary = `Failed to re-snapshot visualCopy: ${summarizeError(err)}`;
      report.cleanupError = [report.cleanupError, report.integrity.visualCopy.overallSummary]
        .filter(Boolean)
        .join('; ');
    }

    if (!opts.keepTmp) {
      const cleanup = await removeOwnedTempDir(tempOwnership, [opts.caseDir]);
      if (!cleanup.ok && cleanup.error) {
        report.cleanupError = [report.cleanupError, cleanup.error].filter(Boolean).join('; ');
      }
    }
  }

  report.passedCount = report.results.filter((r) => r.ok).length;
  report.blockedCount = report.results.filter((r) => r.status === 'BLOCKED').length;
  report.failedCount = EXPECTED_MCP_TOOLS.length - report.passedCount;
  report.all12Passed =
    Boolean(report.handshake?.ok) &&
    Boolean(report.toolsList?.ok) &&
    report.results.length === EXPECTED_MCP_TOOLS.length &&
    report.passedCount === EXPECTED_MCP_TOOLS.length &&
    report.integrity.originalUnchanged &&
    report.integrity.sourceCopyUnchanged &&
    report.integrity.visualCopy.overallAllowed &&
    report.stderr.trim() === '';

  console.log(`CircuitGuard MCP Host Toolset Verification`);
  console.log(`- Entry: ${report.mcpEntry} (framing=${report.framing}, protocol=${report.handshake?.protocolVersion ?? 'FAILED'})`);
  console.log(`- Tools listed: ${report.toolsList?.count ?? 0}/12`);
  console.log(`- Case: ${report.caseName} (${report.caseDir})`);
  console.log(`- Temp base: ${tempOwnership.baseLabel} (ascii=${tempOwnership.baseIsAscii})`);
  console.log(`- Original unchanged: ${report.integrity.originalUnchanged} | Pristine sourceCopy unchanged: ${report.integrity.sourceCopyUnchanged}`);
  console.log(`- Visual copy: ${report.integrity.visualCopy.overallClassification} (allowed=${report.integrity.visualCopy.overallAllowed}) — ${report.integrity.visualCopy.overallSummary}`);
  console.log(`- Stderr length: ${report.stderr.length} chars`);
  if (opts.keepTmp) {
    console.log(`- Kept temp dir: ${tmpRoot}`);
  }
  console.log('');
  console.log('| # | Tool | Category | Result | Duration | Detail |');
  console.log('| --- | --- | --- | --- | --- | --- |');
  EXPECTED_MCP_TOOLS.forEach((name, idx) => {
    const r = report.results.find((item) => item.name === name);
    if (!r) {
      console.log(`| ${idx + 1} | \`${name}\` | - | FAIL | 0ms | Not executed |`);
      return;
    }
    const detail = r.note ? `${r.detail} (${r.note})` : r.detail;
    const statusLabel = r.status ?? (r.ok ? 'PASS' : 'FAIL');
    console.log(`| ${idx + 1} | \`${name}\` | ${r.category} | ${statusLabel} | ${r.durationMs}ms | ${detail} |`);
  });
  console.log('');
  console.log(`Summary: ${report.passedCount}/12 PASS, ${report.failedCount}/12 NOT_PASS (blocked=${report.blockedCount}), all12Passed=${report.all12Passed}`);
  if (report.stderr.trim()) {
    console.log(`MCP stderr: ${report.stderr.trim()}`);
  }
  if (report.cleanupError) {
    console.log(`Cleanup warnings: ${report.cleanupError}`);
  }

  if (opts.outFile) {
    fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
    fs.writeFileSync(opts.outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`Saved JSON report: ${opts.outFile}`);
  }

  if (!report.all12Passed) {
    process.exitCode = 1;
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  const self = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isDirectEntry()) {
  main().catch((err) => {
    console.error(`[verify-host-toolset] fatal: ${summarizeError(err)}`);
    process.exitCode = 1;
  });
}
