import { isVerifiedRun } from './evidence.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { auditProject } from '../src/auditor/auditor.ts';
import {
  listProviderStatuses,
  loadDotEnv,
  MODEL_VENDOR_PRESETS,
  resolveProviderConfig,
  runCircuitGuardAgent,
} from '../src/agent/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const defaultOutDir = path.join(repoRoot, 'tmp', 'bench-current');

loadDotEnv(path.join(repoRoot, '.env'));

const BENCHMARK_CASES = [
  {
    id: 'Case-01',
    folder: '01_ldo_dcdc_overvoltage',
    mode: 'fix',
    verify: (agentRes, targetDir) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      const outcome = agentRes.toolCalls.find(t =>
        t.output?.status === 'MANUAL_REVIEW_REQUIRED' || t.output?.statusPreview === 'MANUAL_REVIEW_REQUIRED');
      assert.ok(outcome, 'Unsafe capacitor replacement must be deferred');
      assert.equal(auditProject(targetDir).counts.critical, 2);
      assert.deepEqual(computeProjectDigest(targetDir), computeProjectDigest(path.join(examplesRoot, '01_ldo_dcdc_overvoltage')));
      return 'MANUAL_REVIEW_REQUIRED (original 100uF retained)';
    },
  },
  {
    id: 'Case-01B',
    folder: '01b_feedback_only',
    mode: 'fix',
    minPowerTrackWidthMil: undefined,
    verify: (agentRes, targetDir) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      const fixCalls = agentRes.toolCalls.filter((t) => t.toolName === 'apply_atomic_autofix');
      assert.ok(fixCalls.length >= 1, 'Expected agent to invoke apply_atomic_autofix');
      const lastFix = fixCalls[fixCalls.length - 1].output;
      assert.equal(lastFix?.status, 'FIXED_VERIFIED');
      assert.equal(lastFix?.gates?.allPassed, true);
      const post = auditProject(targetDir);
      assert.equal(post.counts.critical, 0);
      return `FIXED_VERIFIED (turns=${agentRes.turnsUsed}, tokens=${agentRes.tokenUsage.totalTokens})`;
    },
  },
  {
    id: 'Case-02',
    folder: '02_typec_i2c_power_track',
    mode: 'fix',
    minPowerTrackWidthMil: undefined,
    verify: (agentRes, targetDir) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      const fixCalls = agentRes.toolCalls.filter((t) => t.toolName === 'apply_atomic_autofix');
      assert.ok(fixCalls.length >= 1, 'Expected agent to invoke apply_atomic_autofix');
      const lastFix = fixCalls[fixCalls.length - 1].output;
      assert.equal(lastFix?.status, 'FIXED_VERIFIED');
      assert.equal(lastFix?.gates?.allPassed, true);
      const post = auditProject(targetDir);
      assert.equal(post.counts.critical, 0);
      return `FIXED_VERIFIED (turns=${agentRes.turnsUsed}, tokens=${agentRes.tokenUsage.totalTokens})`;
    },
  },
  {
    id: 'Case-03',
    folder: '03_level_mismatch_decoupling',
    mode: 'fix',
    minPowerTrackWidthMil: undefined,
    verify: (agentRes, targetDir) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      const fixCalls = agentRes.toolCalls.filter((t) => t.toolName === 'apply_atomic_autofix');
      assert.ok(fixCalls.length >= 1, 'Expected agent to invoke apply_atomic_autofix');
      const lastFix = fixCalls[fixCalls.length - 1].output;
      assert.equal(lastFix?.status, 'FIXED_VERIFIED');
      assert.equal(lastFix?.gates?.allPassed, true);
      const post = auditProject(targetDir);
      assert.equal(post.counts.critical, 0);
      return `FIXED_VERIFIED (turns=${agentRes.turnsUsed}, tokens=${agentRes.tokenUsage.totalTokens})`;
    },
  },
  {
    id: 'Case-04',
    folder: '04_clean_reference_board',
    mode: 'fix',
    minPowerTrackWidthMil: undefined,
    verify: (agentRes) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      assert.equal(agentRes.byteIdenticalToInitial, true);
      assert.equal(agentRes.pinNetDiffFromInitialCount, 0);
      assert.ok(agentRes.toolCalls.some(t => !t.isError && (
        (t.toolName === 'run_electrical_audit' && t.output?.counts?.critical === 0) ||
        (t.toolName === 'apply_atomic_autofix' && t.output?.status === 'NO_CHANGES_NEEDED' && t.output?.preCounts?.critical === 0))), 'Expected agent to inspect/audit before deciding');
      return `NO_CHANGES_NEEDED (byteIdentical=true, turns=${agentRes.turnsUsed})`;
    },
  },
  {
    id: 'Case-05A',
    folder: '05a_conflict_rollback',
    mode: 'fix',
    minPowerTrackWidthMil: 45,
    verify: (agentRes) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      const fixCalls = agentRes.toolCalls.filter((t) => t.toolName === 'apply_atomic_autofix');
      assert.ok(fixCalls.length >= 1, 'Expected agent to attempt apply_atomic_autofix');
      const lastFix = fixCalls[fixCalls.length - 1].output;
      assert.equal(lastFix?.status, 'ROLLBACK_SAFE');
      assert.equal(lastFix.gates?.allPassed, false, 'Expected failed verification gates');
      assert.ok(lastFix.gates.pcbDrc?.violations?.length > 0 || lastFix.gates.ratlines?.unroutedCount > 0,
        'Expected an actual DRC or ratline failure');
      assert.equal(agentRes.byteIdenticalToInitial, true);
      assert.equal(agentRes.pinNetDiffFromInitialCount, 0);
      return `ROLLBACK_SAFE (byteIdentical=true, turns=${agentRes.turnsUsed})`;
    },
  },
  {
    id: 'Case-05B',
    folder: '05b_unknown_part_offline',
    mode: 'audit',
    minPowerTrackWidthMil: undefined,
    verify: (agentRes) => {
      assert.equal(agentRes.ok, true, agentRes.error);
      assert.equal(agentRes.byteIdenticalToInitial, true);
      const sawUnknown = agentRes.toolCalls.some((t) => t.toolName === 'run_electrical_audit' &&
        !t.isError && t.output?.findings?.some((f) => f.code === 'PART_SPEC_UNKNOWN'));
      assert.ok(sawUnknown, 'Expected PART_SPEC_UNKNOWN in actual audit output');
      return `AUDIT_COMPLETE (PART_SPEC_UNKNOWN preserved, byteIdentical=true)`;
    },
  },
];

const expectedIds = BENCHMARK_CASES.map(c => c.id);
const verified = rec => isVerifiedRun(rec, expectedIds);

function parseArgs(argv) {
  const opts = {
    list: false,
    matrixOnly: false,
    providersArg: '',
    providerArg: '',
    via: undefined,
    model: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    casesArg: 'all',
    outDir: defaultOutDir,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') opts.list = true;
    else if (a === '--matrix-only') opts.matrixOnly = true;
    else if (a === '--providers' && argv[i + 1]) opts.providersArg = argv[++i];
    else if (a === '--provider' && argv[i + 1]) opts.providerArg = argv[++i];
    else if (a === '--via' && argv[i + 1]) opts.via = argv[++i];
    else if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if (a === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (a === '--api-key' && argv[i + 1]) opts.apiKey = argv[++i];
    else if (a === '--cases' && argv[i + 1]) opts.casesArg = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else throw new Error('Unknown benchmark option or missing value');
  }
  return opts;
}

function getGitSha() {
  try {
    const inputs = ['src', 'bin', 'examples', 'benchmarks/run_multi_model_bench.mjs', 'benchmarks/evidence.mjs'];
    if (execFileSync('git', ['status', '--porcelain', '--', ...inputs],
      { cwd: repoRoot, encoding: 'utf8' }).trim()) return 'dirty';
    const codeSha = execFileSync(
      'git',
      ['log', '-n', '1', '--pretty=format:%h', '--', ...inputs],
      { cwd: repoRoot, encoding: 'utf8' },
    ).trim();
    if (codeSha) return codeSha;
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function renderMultiModelMatrix(outDir) {
  const logsDir = path.join(outDir, 'logs');
  const logRecords = [];
  if (fs.existsSync(logsDir)) {
    for (const file of fs.readdirSync(logsDir).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(logsDir, file), 'utf8'));
        if (parsed && typeof parsed.vendorName === 'string' && Array.isArray(parsed.cases)) {
          logRecords.push({ ...parsed, file });
        }
      } catch {
        // skip unreadable log
      }
    }
  }

  // Strictly count each unique vendorName once
  const byVendor = new Map();
  for (const rec of logRecords) {
    const key = (rec.vendorName || rec.providerId || rec.file).trim();
    if (!byVendor.has(key) || verified(rec)) byVendor.set(key, rec);
  }

  const verifiedVendors = Array.from(byVendor.values()).filter(verified);
  const uniqueCommits = Array.from(
    new Set(verifiedVendors.map((r) => r.gitCommit).filter(Boolean)),
  );
  const versionConsistency =
    uniqueCommits.length === 0 ? '尚无完整记录' : uniqueCommits.length === 1
      ? `✅ 一致（提交 \`${uniqueCommits[0] ?? getGitSha()}\`）`
      : `⚠️ 存在跨版本记录（${uniqueCommits.map((c) => `\`${c}\``).join(', ')}），封板前须统一重跑`;

  const lines = [
    '# CircuitGuard 多模型厂商横向实测矩阵（`A2` Multi-Vendor Benchmark）',
    '',
    '> **统计规则**：严格遵守赛事规范，使用**同一代码版本**与**同一组标准测试工程（`examples/01..05b`）**验证不同大模型厂商；仅真实实测通过且保留完整日志的厂商计入通过数量，同一厂商仅计 1 次。',
    '',
    `- **实测已通过厂商数**：**${uniqueCommits.length === 1 ? verifiedVendors.length : 0}** / 目标 **≥ 10 家**（当前代码内置 **${MODEL_VENDOR_PRESETS.length} 家**厂商协议适配）`,
    `- **同版本一致性核验**：${versionConsistency}`,
    `- **最近更新时间**：${new Date().toISOString()}`,
    '',
    '## 一、实测通过与运行记录汇总',
    '',
  ];

  if (logRecords.length === 0) {
    lines.push(
      '> 暂无真实模型在线实测日志（当前仓库未附带任何伪造模型日志）。配置 `.env` 中的各厂商或统一网关 Key 后，执行 `npm run bench -- --providers all --cases all` 即可自动生成实测日志并刷新本表。',
      '',
    );
  } else {
    lines.push('| # | 厂商 (`vendor`) | 实测模型版本 | 协议/路由 | 代码提交 | 用例通过率 | 日志文件 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    let idx = 1;
    for (const rec of byVendor.values()) {
      const passedCount = (rec.cases || []).filter((c) => c?.passed === true).length;
      const totalCount = (rec.cases || []).length;
      lines.push(
        `| ${idx++} | **${rec.vendorName}** | \`${rec.reportedModelVersion || rec.configuredModel}\` | \`${rec.protocol}\` (\`${rec.via}\`) | \`${rec.gitCommit}\` | **${passedCount}/${totalCount}** (${verified(rec) ? 'PASS' : 'PARTIAL'}) | [\`logs/${rec.file}\`](./logs/${rec.file}) |`,
      );
    }
    lines.push('');
  }

  lines.push('## 二、全量支持厂商清单与一键复现命令（16 家）');
  lines.push('');
  lines.push('| 编号 | 厂商 | 预设 ID | 接入协议 | 默认模型 | 环境变量 | 当前状态 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  const statuses = listProviderStatuses();
  for (const s of statuses) {
    const logged = byVendor.get(s.vendorName);
    const stateText = logged
      ? verified(logged)
        ? `✅ VERIFIED (${logged.reportedModelVersion || logged.configuredModel})`
        : '⚠️ PARTIAL'
      : `⏳ ${s.status}`;
    const envCol = s.apiKeyEnvVars.length > 0 ? s.apiKeyEnvVars.map((e) => `\`${e}\``).join(' / ') : '`Local Ollama`';
    lines.push(
      `| ${MODEL_VENDOR_PRESETS.findIndex((p) => p.id === s.id) + 1} | ${s.vendorName} | \`${s.id}\` | \`${s.protocol}\` | \`${s.defaultModel}\` | ${envCol} | ${stateText} |`,
    );
  }
  lines.push('');
  lines.push('### 复现命令示例');
  lines.push('```bash');
  lines.push('# 1. 查看各厂商密钥就绪状态');
  lines.push('npm run bench:list');
  lines.push('');
  lines.push('# 2. 自动对所有已配置密钥的模型厂商运行全套 6 个标准测试案例');
  lines.push('npm run bench -- --providers all --cases all');
  lines.push('');
  lines.push('# 3. 或通过 OpenRouter / SiliconFlow 单网关横向跑多厂商');
  lines.push('npm run bench -- --provider deepseek --via openrouter --cases all');
  lines.push('```');
  lines.push('');

  const matrixPath = path.join(outDir, 'multi_model_matrix.md');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(matrixPath, lines.join('\n'), 'utf8');
  return matrixPath;
}

async function runBench() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.list) {
    const statuses = listProviderStatuses();
    console.log('\n| Provider ID | Vendor | Protocol | Default Model | Readiness | Routes |');
    console.log('| --- | --- | --- | --- | --- | --- |');
    for (const s of statuses) {
      console.log(
        `| ${s.id} | ${s.vendorName} | ${s.protocol} | ${s.defaultModel} | ${s.status} | ${s.readyRoutes.join(', ') || '-'} |`,
      );
    }
    console.log('');
    return;
  }

  if (opts.matrixOnly) {
    const p = renderMultiModelMatrix(opts.outDir);
    console.log(`Rendered matrix -> ${p}`);
    return;
  }

  const targetProviders = [];
  if (opts.providerArg) {
    targetProviders.push(opts.providerArg);
  } else if (opts.providersArg === 'all') {
    const ready = listProviderStatuses().filter((s) =>
      opts.via === 'openrouter'
        ? s.readyRoutes.some((r) => r.startsWith('via:openrouter'))
        : opts.via === 'siliconflow'
          ? s.readyRoutes.some((r) => r.startsWith('via:siliconflow'))
          : s.status === 'DIRECT_READY',
    );
    for (const r of ready) targetProviders.push(r.id);
    if (targetProviders.length === 0) {
      console.log('No direct or gateway LLM API keys configured in environment / .env. Nothing executed.');
      process.exitCode = 1;
      return;
    }
  } else if (opts.providersArg) {
    targetProviders.push(...opts.providersArg.split(',').map((s) => s.trim()).filter(Boolean));
  } else {
    console.error('Specify --list, --provider <id>, or --providers <all|id1,id2>.');
    process.exitCode = 1;
    return;
  }

  if (opts.casesArg !== 'all') {
    const requested = opts.casesArg.split(',').map(id => id.trim().toLowerCase());
    if (new Set(requested).size !== requested.length ||
        requested.some(id => !expectedIds.some(expected => expected.toLowerCase() === id))) {
      throw new Error('Unknown or duplicate case ID. Expected: ' + expectedIds.join(', '));
    }
  }
  const selectedCases =
    opts.casesArg === 'all'
      ? BENCHMARK_CASES
      : BENCHMARK_CASES.filter((c) =>
          opts.casesArg
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .includes(c.id.toLowerCase()),
        );

  if (selectedCases.length === 0) throw new Error('No matching benchmark cases');
  if (selectedCases.length !== expectedIds.length) {
    opts.outDir = path.join(opts.outDir, 'subsets', selectedCases.map(c => c.id).join('_'));
  }
  const logsDir = path.join(opts.outDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const gitCommit = getGitSha();
  let overallFailure = false;

  for (const pid of targetProviders) {
    const providerCfg = resolveProviderConfig({
      provider: pid,
      model: opts.model,
      via: opts.via,
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });

    const caseResults = [];
    for (const c of selectedCases) {
      const srcDir = path.join(examplesRoot, c.folder);
      const started = performance.now();
      let passed = false;
      let summary = '';
      let agentRes = null;
      let usedTmpDir = '';

      for (let caseAttempt = 1; caseAttempt <= 2; caseAttempt++) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-bench-${pid}-${c.id}-`));
        usedTmpDir = tmpDir;
        try {
          agentRes = await runCircuitGuardAgent({
            projectPath: srcDir,
            workingCopyDir: tmpDir,
            benchmark: true,
            provider: providerCfg,
            mode: c.mode,
            minPowerTrackWidthMil: c.minPowerTrackWidthMil,
          });
          summary = c.verify(agentRes, tmpDir);
          passed = true;
          break;
        } catch (err) {
          passed = false;
          summary = err instanceof Error ? err.message : String(err);
          const transientText = `${summary} ${agentRes?.error ?? ''}`;
          const isTransient = /HTTP request failed|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|HTTP (429|500|502|503|504)|timeout/i.test(
            transientText,
          );
          if (caseAttempt < 2 && isTransient && !/model_not_found/i.test(transientText)) {
            console.log(
              `[Bench] ${pid} ${c.id}: transient network failure on attempt 1, retrying in 4s...`,
            );
            await new Promise((r) => setTimeout(r, 4000));
          }
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }

      if (!passed) {
        overallFailure = true;
      }

      const durationMs = Math.round(performance.now() - started);
      const replaceBothSlashes = (str, needle, token) => {
        if (!needle) return str;
        const fwd = needle.replace(/\\/g, '/');
        return str.split(needle).join(token).split(fwd).join(token);
      };
      const sanitizeArgsForLog = (rawArgs) => {
        const out = {};
        const sysTmp = os.tmpdir();
        const homeDir = os.homedir();
        for (const [k, v] of Object.entries(rawArgs || {})) {
          if (typeof v === 'string') {
            let s = replaceBothSlashes(v, usedTmpDir, '<projectDir>');
            s = replaceBothSlashes(s, repoRoot, '<repoRoot>');
            s = replaceBothSlashes(s, sysTmp, '<tmpDir>');
            s = replaceBothSlashes(s, homeDir, '<homeDir>');
            out[k] = s;
          } else {
            out[k] = v;
          }
        }
        return out;
      };

      console.log(`[Bench] ${pid} ${c.id}: ${passed ? 'PASS' : 'FAIL'} (${durationMs}ms) - ${summary}`);
      caseResults.push({
        caseId: c.id,
        folder: c.folder,
        mode: c.mode,
        passed,
        durationMs,
        reportedModelVersion: agentRes?.reportedModelVersion ?? providerCfg.model,
        turnsUsed: agentRes?.turnsUsed ?? 0,
        toolCalls: (agentRes?.toolCalls ?? []).map((t) => {
          const entry = {
            turn: t.turn,
            toolName: t.toolName,
            args: sanitizeArgsForLog(t.args),
            durationMs: t.durationMs,
            isError: t.isError,
          };
          if (t.output && typeof t.output === 'object') {
            if (typeof t.output.status === 'string') entry.status = t.output.status;
            if (typeof t.output.rollbackReason === 'string') entry.rollbackReason = t.output.rollbackReason;
          }
          return entry;
        }),
        byteIdenticalToInitial: agentRes?.byteIdenticalToInitial ?? null,
        pinNetDiffFromInitialCount: agentRes?.pinNetDiffFromInitialCount ?? null,
        tokenUsage: agentRes?.tokenUsage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        summary: sanitizeArgsForLog({summary}).summary.split(providerCfg.apiKey || '\0').join('[redacted]'),
      });
    }

    const allPassed = caseResults.every((r) => r.passed);
    const reportedModelVersion =
      caseResults.find((r) => r.reportedModelVersion)?.reportedModelVersion ?? providerCfg.model;

    const logRecord = {
      timestamp: new Date().toISOString(),
      gitCommit,
      command: `node benchmarks/run_multi_model_bench.mjs --provider ${pid}${opts.model ? ' --model ' + opts.model : ''}${opts.via ? ` --via ${opts.via}` : ''} --cases ${selectedCases.map((c) => c.id).join(',')}`,
      providerId: providerCfg.providerId,
      toolScope: 'isolated-benchmark',
      vendorName: providerCfg.vendorName,
      protocol: providerCfg.protocol,
      via: providerCfg.via === 'direct' && new URL(providerCfg.baseUrl).hostname !== new URL(MODEL_VENDOR_PRESETS.find(p => p.id === providerCfg.providerId)?.defaultBaseUrl ?? providerCfg.baseUrl).hostname ? 'custom-endpoint' : providerCfg.via,
      configuredModel: providerCfg.model,
      reportedModelVersion,
      allPassed,
      cases: caseResults,
    };

    const logPath = path.join(logsDir, `${providerCfg.providerId}.json`);
    fs.writeFileSync(logPath, `${JSON.stringify(logRecord, null, 2)}\n`, 'utf8');
    console.log(`[Bench] ${providerCfg.vendorName} (${reportedModelVersion}): allPassed=${allPassed} -> ${logPath}`);
  }

  const matrixPath = renderMultiModelMatrix(opts.outDir);
  console.log(`[Bench] Updated matrix -> ${matrixPath}`);

  if (overallFailure) {
    process.exitCode = 1;
  }
}

await runBench();
