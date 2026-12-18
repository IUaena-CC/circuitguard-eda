import fs from 'node:fs';
import path from 'node:path';
import { LcedaRunner } from '../src/bridge/lceda-runner.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const EXPECTED_PROJECTS = [
  '01_ldo_dcdc_overvoltage',
  '01b_feedback_only',
  '01c_symbol_mismatch',
  '02_typec_i2c_power_track',
  '03_level_mismatch_decoupling',
  '04_clean_reference_board',
  '05a_conflict_rollback',
  '05b_unknown_part_offline',
];

const TARGET_EXTENSIONS = ['.esch2', '.epcb2', '.epan2'];
const EXT_ORDER = new Map(TARGET_EXTENSIONS.map((ext, idx) => [ext, idx]));
const DEFAULT_SAMPLE_LIMIT = 5;

function parseArgs(argv) {
  let examplesDir = path.join(REPO_ROOT, 'examples');
  let outFile = null;
  let executable = null;
  let sampleLimit = DEFAULT_SAMPLE_LIMIT;
  let maxProblems = undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--examples' && argv[i + 1]) {
      examplesDir = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outFile = path.resolve(argv[++i]);
    } else if (arg === '--executable' && argv[i + 1]) {
      executable = argv[++i];
    } else if (arg === '--sample-limit' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 0) sampleLimit = parsed;
    } else if (arg === '--max-problems' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed > 0) maxProblems = parsed;
    }
  }

  return { examplesDir, outFile, executable, sampleLimit, maxProblems };
}

function toPosixRelative(baseDir, targetPath) {
  return path.relative(baseDir, targetPath).replace(/\\/g, '/');
}

function walkTargetFiles(dir) {
  const found = [];
  const stack = [dir];

  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (EXT_ORDER.has(ext)) {
          found.push({ fullPath, ext });
        }
      }
    }
  }

  found.sort((a, b) => {
    const extDiff = (EXT_ORDER.get(a.ext) ?? 99) - (EXT_ORDER.get(b.ext) ?? 99);
    if (extDiff !== 0) return extDiff;
    return toPosixRelative(dir, a.fullPath).localeCompare(toPosixRelative(dir, b.fullPath));
  });

  return found;
}

function buildFailureReason(res, topOk, nestedOk, hasErrorCount, summary) {
  if (res?.error) return res.error;
  if (!topOk) {
    return {
      code: 'TOP_OK_FALSE',
      message: `formatValidate top-level ok is not true (got ${JSON.stringify(res?.ok)})`,
    };
  }
  if (!res?.value || typeof res.value !== 'object') {
    return {
      code: 'MISSING_VALUE',
      message: 'formatValidate response is missing value object',
    };
  }
  if (!nestedOk) {
    return {
      code: 'NESTED_OK_FALSE',
      message: `formatValidate nested value.ok is not true (got ${JSON.stringify(res.value.ok)})`,
    };
  }
  if (!hasErrorCount) {
    return {
      code: 'MISSING_SUMMARY_ERROR',
      message: `formatValidate response is missing numeric value.summary.error (got ${JSON.stringify(summary?.error)})`,
    };
  }
  if (summary.error !== 0) {
    return {
      code: 'SUMMARY_ERROR_NONZERO',
      message: `formatValidate reported summary.error=${summary.error}`,
    };
  }
  return null;
}

function extractFailureSamples(res, passed, sampleLimit, failureReason) {
  if (passed || sampleLimit <= 0) return [];
  const problems = Array.isArray(res?.value?.problems) ? res.value.problems : [];
  const errorProblems = problems.filter((p) => {
    if (!p || typeof p !== 'object') return false;
    const severity = String(p.severity ?? p.level ?? '').toLowerCase();
    return severity === 'error';
  });
  if (errorProblems.length > 0) {
    return errorProblems.slice(0, sampleLimit);
  }
  const nonWarningProblems = problems.filter((p) => {
    if (!p || typeof p !== 'object') return true;
    const severity = String(p.severity ?? p.level ?? '').toLowerCase();
    return severity !== 'warning' && severity !== 'info';
  });
  if (nonWarningProblems.length > 0) {
    return nonWarningProblems.slice(0, sampleLimit);
  }
  if (failureReason) {
    return [failureReason];
  }
  if (problems.length > 0) {
    return problems.slice(0, sampleLimit);
  }
  return [];
}

function main() {
  const { examplesDir, outFile, executable, sampleLimit, maxProblems } = parseArgs(
    process.argv.slice(2),
  );

  const missingProjects = [];
  const missingFiles = [];
  const manifestIssues = [];
  const targets = [];
  let presentProjects = 0;

  for (const project of EXPECTED_PROJECTS) {
    const projectDir = path.join(examplesDir, project);
    if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
      missingProjects.push(toPosixRelative(REPO_ROOT, projectDir));
      continue;
    }

    presentProjects++;

    const rootEntries = fs.readdirSync(projectDir, { withFileTypes: true });
    const manifests = rootEntries
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.eprj3')
      .map((entry) => toPosixRelative(REPO_ROOT, path.join(projectDir, entry.name)))
      .sort((a, b) => a.localeCompare(b));

    if (manifests.length === 0) {
      manifestIssues.push({
        project,
        code: 'MISSING_EPRJ3_MANIFEST',
        count: 0,
        manifests,
        message: `Missing .eprj3 manifest in ${toPosixRelative(REPO_ROOT, projectDir)}`,
      });
    } else if (manifests.length > 1) {
      manifestIssues.push({
        project,
        code: 'MULTIPLE_EPRJ3_MANIFESTS',
        count: manifests.length,
        manifests,
        message: `Expected exactly 1 .eprj3 manifest in ${toPosixRelative(REPO_ROOT, projectDir)}, found ${manifests.length}`,
      });
    }

    const projectFiles = walkTargetFiles(projectDir);
    const presentExts = new Set(projectFiles.map((item) => item.ext));

    for (const ext of TARGET_EXTENSIONS) {
      if (!presentExts.has(ext)) {
        missingFiles.push({
          project,
          ext,
          message: `Missing ${ext} file in ${toPosixRelative(REPO_ROOT, projectDir)}`,
        });
      }
    }

    for (const item of projectFiles) {
      targets.push({
        project,
        ext: item.ext,
        fullPath: item.fullPath,
        relPath: toPosixRelative(REPO_ROOT, item.fullPath),
      });
    }
  }

  const runner = targets.length > 0 ? new LcedaRunner(executable ? { executable } : {}) : null;
  const validateOptions = { lenient: false };
  if (maxProblems !== undefined) {
    validateOptions.maxProblems = maxProblems;
  }

  const files = [];

  for (const target of targets) {
    let res;
    try {
      res = runner.formatValidate(target.fullPath, validateOptions);
    } catch (err) {
      res = {
        ok: false,
        error: {
          code: 'VALIDATE_EXCEPTION',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }

    const topOk = res?.ok === true;
    const nestedOk = res?.value?.ok === true;
    const summary = res?.value?.summary;
    const hasErrorCount = typeof summary?.error === 'number' && Number.isFinite(summary.error);
    const passed = topOk && nestedOk && hasErrorCount && summary.error === 0;
    const failureReason = passed
      ? null
      : buildFailureReason(res, topOk, nestedOk, hasErrorCount, summary);
    const errors = hasErrorCount ? summary.error : null;
    const warnings =
      typeof summary?.warning === 'number' && Number.isFinite(summary.warning)
        ? summary.warning
        : null;
    const info =
      typeof summary?.info === 'number' && Number.isFinite(summary.info) ? summary.info : null;
    const byCode = summary?.byCode && typeof summary.byCode === 'object' ? summary.byCode : {};
    const failureSamples = extractFailureSamples(res, passed, sampleLimit, failureReason);

    files.push({
      project: target.project,
      file: target.relPath,
      ext: target.ext,
      topOk,
      nestedOk,
      ok: passed,
      errors,
      warnings,
      info,
      byCode,
      error: res?.error ?? failureReason,
      failureSamples,
    });
  }

  const passedFiles = files.filter((f) => f.ok).length;
  const failedFiles = files.length - passedFiles;
  const totalErrors = files.reduce(
    (sum, f) => sum + (typeof f.errors === 'number' ? f.errors : 0),
    0,
  );
  const totalWarnings = files.reduce(
    (sum, f) => sum + (typeof f.warnings === 'number' ? f.warnings : 0),
    0,
  );
  const totalInfo = files.reduce(
    (sum, f) => sum + (typeof f.info === 'number' ? f.info : 0),
    0,
  );

  const allPassed =
    missingProjects.length === 0 &&
    missingFiles.length === 0 &&
    manifestIssues.length === 0 &&
    presentProjects === EXPECTED_PROJECTS.length &&
    files.length > 0 &&
    failedFiles === 0;

  const report = {
    strict: true,
    cliExecutable: runner ? runner.getExecutable() : null,
    examplesDir: toPosixRelative(REPO_ROOT, examplesDir) || '.',
    expectedProjects: EXPECTED_PROJECTS.length,
    checkedProjects: presentProjects,
    checkedFiles: files.length,
    passed: allPassed,
    missingProjects,
    missingFiles,
    manifestIssues,
    totals: {
      files: files.length,
      passedFiles,
      failedFiles,
      errors: totalErrors,
      warnings: totalWarnings,
      info: totalInfo,
    },
    files,
  };

  const jsonText = JSON.stringify(report, null, 2);
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${jsonText}\n`, 'utf8');
  }
  console.log(jsonText);

  if (!allPassed) {
    process.exitCode = 1;
  }
}

main();
