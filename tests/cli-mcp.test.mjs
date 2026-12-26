import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { enrichProjectOnlineViaCli } from '../src/specs/spec-cache.ts';
import { copyFixtureDir } from './helpers/copy-fixture-dir.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesDir = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');
const mcpBin = path.join(repoRoot, 'bin', 'circuitguard-mcp.mjs');

function runCli(args) {
  return execFileSync(process.execPath, [cliBin, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
}

test('CLI inspect -> enrich <hsg.json> executes M1+M2 pipeline accurately', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cli-m1m2-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const hsgPath = path.join(tmpDir, 'hsg.json');
  const inspectOut = JSON.parse(
    runCli(['inspect', path.join(examplesDir, '04_clean_reference_board'), '--out', hsgPath, '--json']),
  );
  assert.equal(inspectOut.summary.componentCount, 25);
  assert.equal(inspectOut.summary.netCount, 19);
  assert.ok(fs.existsSync(hsgPath));

  const enrichOut = JSON.parse(runCli(['enrich', hsgPath, '--json']));
  assert.equal(enrichOut.totalCount, 25);
  assert.equal(enrichOut.knownCount, 25);
  assert.equal(enrichOut.unknownCount, 0);

  // Also verify enrich <hsg.json> --datasheet <pdf> upgrades UNKNOWN IC and returns layoutGuidelines
  const hsg05bPath = path.join(tmpDir, 'hsg05b.json');
  runCli(['inspect', path.join(examplesDir, '05b_unknown_part_offline'), '--out', hsg05bPath, '--json']);
  const cStream = zlib.deflateSync(
    Buffer.from(
      'BT\n/F1 10 Tf\n72 720 Td\n(CUSTOM_ASIC_X1 Operating Voltage: 3.0V to 3.6V) Tj T*\n(PCB Layout Guidelines: keep decoupling capacitor within 2 mm of VDD and GND pin.) Tj\nET\n',
      'latin1',
    ),
  );
  const pdfPath = path.join(tmpDir, 'custom_asic.pdf');
  fs.writeFileSync(
    pdfPath,
    Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter /FlateDecode /Length ${cStream.length} >>\nstream\n`,
        'latin1',
      ),
      cStream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]),
  );
  const enrichPdfJson = JSON.parse(
    runCli(['enrich', hsg05bPath, '--datasheet', pdfPath, '--part', 'CUSTOM_ASIC_X1', '--json']),
  );
  const asic = enrichPdfJson.components.find((c) => c.mpn === 'CUSTOM_ASIC_X1' || c.designator === 'U1');
  assert.equal(asic?.specStatus, 'KNOWN', 'enrich <hsg.json> --datasheet <pdf> must upgrade CUSTOM_ASIC_X1 to KNOWN');
  assert.equal(enrichPdfJson.layoutGuidelines?.status, 'ok');
});

test('CLI doctor, audit, fix dry-run, run Case-04, and run Case-05B work without mutating examples/', () => {
  const doctorOut = JSON.parse(runCli(['doctor', '--json']));
  assert.ok(typeof doctorOut.executable === 'string' && doctorOut.executable.length > 0);
  assert.equal(doctorOut.doctor?.connected, true);

  const digest02Before = computeProjectDigest(path.join(examplesDir, '02_typec_i2c_power_track')).rootSha256;
  const audit01 = JSON.parse(runCli(['audit', path.join(examplesDir, '01_ldo_dcdc_overvoltage'), '--json']));
  assert.equal(audit01.counts.critical, 2);

  const fixPlan02 = JSON.parse(runCli(['fix', path.join(examplesDir, '02_typec_i2c_power_track'), '--json']));
  assert.equal(fixPlan02.dryRun, true);
  assert.equal(fixPlan02.wouldModifyFiles, true);
  assert.equal(fixPlan02.plannedActions.length, 3);
  const digest02After = computeProjectDigest(path.join(examplesDir, '02_typec_i2c_power_track')).rootSha256;
  assert.equal(digest02After, digest02Before, 'Dry-run fix must never modify benchmark directory');

  const run04 = JSON.parse(runCli(['run', path.join(examplesDir, '04_clean_reference_board'), '--fix', '--json']));
  assert.equal(run04.status, 'NO_CHANGES_NEEDED');
  assert.equal(run04.byteIdenticalToInitial, true);
  assert.equal(run04.pinNetDiffFromInitialCount, 0);

  const run05b = JSON.parse(runCli(['run', path.join(examplesDir, '05b_unknown_part_offline'), '--audit', '--json']));
  assert.equal(run05b.counts.critical, 0);
  assert.ok(run05b.findings.some((f) => f.code === 'PART_SPEC_UNKNOWN'));
});

test('CLI --export-report before <project> does not swallow target path and enrichProjectOnlineViaCli populates otherProperty', async (t) => {
  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-online-m2-'));
  const defaultReportDir = path.join(repoRoot, 'circuitguard-reports', path.basename(tmpCopy));
  t.after(() => {
    fs.rmSync(tmpCopy, { recursive: true, force: true });
    fs.rmSync(defaultReportDir, { recursive: true, force: true });
    const parentReports = path.join(repoRoot, 'circuitguard-reports');
    if (fs.existsSync(parentReports) && fs.readdirSync(parentReports).length === 0) {
      fs.rmSync(parentReports, { recursive: true, force: true });
    }
  });
  copyFixtureDir(path.join(examplesDir, '04_clean_reference_board'), tmpCopy);

  // 1. --export-report before <project>
  const auditOut = JSON.parse(runCli(['audit', '--export-report', tmpCopy, '--json']));
  assert.equal(auditOut.counts.critical, 0);
  assert.ok(auditOut.visualReport?.markdownPath && fs.existsSync(auditOut.visualReport.markdownPath));

  // 2. Online LIB_Device enrichment populates nested otherProperty metadata
  const onlineRes = await enrichProjectOnlineViaCli(tmpCopy, { saveToCache: true });
  assert.ok(onlineRes.fetchedCount >= 10, `Expected >= 10 LCSC lookups, got ${onlineRes.fetchedCount}`);
  assert.equal(onlineRes.cache.lcscMetadata['C15850']?.mpn, 'CL21A106KAYNNNE');
  assert.equal(onlineRes.cache.lcscMetadata['C15850']?.packageName, '0805');
  assert.equal(onlineRes.cache.lcscMetadata['C15850']?.partClass, 'Basic Part');
  assert.equal(onlineRes.cache.lcscMetadata['C15850']?.ratedVoltageV, 25);
});

test('circuitguard-mcp JSONL stdio exposes all 12 tools and handles live tool calls', async () => {
  const child = spawn(process.execPath, [mcpBin], {
    cwd: repoRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const stderrChunks = [];
  child.stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));

  const pending = new Map();
  let rxBuf = '';
  child.stdout.on('data', (chunk) => {
    rxBuf += chunk.toString('utf8');
    let nl;
    while ((nl = rxBuf.indexOf('\n')) !== -1) {
      const line = rxBuf.slice(0, nl).trim();
      rxBuf = rxBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout for ${method}`)), 15_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const initResp = await rpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'circuitguard-test-client', version: '1.0.0' },
    });
    assert.equal(initResp.result.serverInfo.name, 'circuitguard-mcp');
    assert.equal(initResp.result.protocolVersion, '2024-11-05');

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);

    const listResp = await rpc(2, 'tools/list');
    const expectedTools = [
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
    assert.equal(listResp.result.tools.length, 12);
    assert.deepEqual(
      listResp.result.tools.map((t) => t.name),
      expectedTools,
    );

    const inspectCall = await rpc(3, 'tools/call', {
      name: 'inspect_project_hsg',
      arguments: { projectPath: path.join(examplesDir, '04_clean_reference_board') },
    });
    assert.equal(inspectCall.result.isError, false);
    const inspectData = JSON.parse(inspectCall.result.content[0].text);
    assert.equal(inspectData.summary.componentCount, 25);

    const extractCall = await rpc(4, 'tools/call', {
      name: 'extract_datasheet_constraints',
      arguments: {
        datasheetText: 'Part Number: TPS5430 Buck Regulator. Input Voltage: 5.5V to 36V. VREF = 1.221V.',
      },
    });
    const extractData = JSON.parse(extractCall.result.content[0].text);
    assert.equal(extractData.extracted.kind, 'regulator_adj');
    assert.equal(extractData.extracted.vrefV, 1.221);

    const planCall = await rpc(5, 'tools/call', {
      name: 'plan_auto_fixes',
      arguments: { projectPath: path.join(examplesDir, '01_ldo_dcdc_overvoltage') },
    });
    const planData = JSON.parse(planCall.result.content[0].text);
    assert.equal(planData.dryRun, true);
    assert.equal(planData.statusPreview, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(planData.wouldModifyFiles, false);
    assert.equal(planData.plannedActions.length, 0);
    assert.deepEqual(planData.manualOrInfoFindings.map((f) => f.code).sort(),
      ['CAP_DERATING_VIOLATION', 'PWR_FB_OVER_VOLTAGE']);

    const diffCall = await rpc(6, 'tools/call', {
      name: 'diff_project_netlists',
      arguments: {
        projectPathA: path.join(examplesDir, '04_clean_reference_board'),
        projectPathB: path.join(examplesDir, '04_clean_reference_board'),
      },
    });
    const diffData = JSON.parse(diffCall.result.content[0].text);
    assert.equal(diffData.byteIdentical, true);
    assert.equal(diffData.pinNetDiffCount, 0);

    const unknownTool = await rpc(7, 'tools/call', {
      name: 'nonexistent_tool',
      arguments: {},
    });
    assert.equal(unknownTool.error?.code, -32602);
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.once('close', resolve));
  }
  assert.equal(stderrChunks.join(''), '', 'MCP server should emit zero stderr noise on clean session');
});

test('circuitguard-mcp also supports LSP Content-Length framing', async () => {
  const child = spawn(process.execPath, [mcpBin], {
    cwd: repoRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const frames = [];
  let buf = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const hdrEnd = buf.indexOf('\r\n\r\n');
      if (hdrEnd === -1) break;
      const hdr = buf.subarray(0, hdrEnd).toString('ascii');
      const m = hdr.match(/Content-Length:\s*(\d+)/i);
      if (!m) break;
      const len = Number(m[1]);
      if (buf.length < hdrEnd + 4 + len) break;
      const body = buf.subarray(hdrEnd + 4, hdrEnd + 4 + len).toString('utf8');
      buf = buf.subarray(hdrEnd + 4 + len);
      frames.push(JSON.parse(body));
    }
  });

  const sendFramed = (obj) => {
    const json = JSON.stringify(obj);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
  };

  try {
    sendFramed({
      jsonrpc: '2.0',
      id: 10,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'lsp-framer', version: '1.0' } },
    });
    sendFramed({ jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} });

    const deadline = Date.now() + 10_000;
    while (frames.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(frames.length, 2);
    assert.equal(frames[0].result.protocolVersion, '2025-03-26');
    assert.equal(frames[1].result.tools.length, 12);
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.once('close', resolve));
  }
});
