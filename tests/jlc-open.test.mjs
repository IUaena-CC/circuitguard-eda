import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditProject } from '../src/auditor/auditor.ts';
import {
  buildJopAuthorizationHeader,
  buildJopStringToSign,
  inferBoardQuoteParamsFromHsg,
  JlcOpenClient,
  parseSmtParamTextAll,
  pickTierUnitPrice,
  resolveJlcOpenConfig,
  runSupplyChainCheck,
  signJopRequest,
} from '../src/jlc-open/index.ts';
import { buildHardwareSemanticGraph } from '../src/parser/hsg-builder.ts';
import { formatAuditReportHtml } from '../src/report/html-report.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesDir = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');

test('JOP HmacSHA256 authorization matches SignAuthorization.java byte-for-byte', () => {
  const payload = JSON.stringify({ componentCodeList: ['C17414', 'C25803'] });
  const timestamp = '1700000000';
  const nonce = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
  const secretKey = 'test-secret-key-utf8';

  const expectedS2S = `POST\n/smtOpenApi/smtComponent/selectComponentInfoByCodes\n${timestamp}\n${nonce}\n${payload}\n`;
  assert.equal(
    buildJopStringToSign('post', '/smtOpenApi/smtComponent/selectComponentInfoByCodes', timestamp, nonce, payload),
    expectedS2S,
  );

  const expectedSig = crypto
    .createHmac('sha256', Buffer.from(secretKey, 'utf8'))
    .update(Buffer.from(expectedS2S, 'utf8'))
    .digest('base64');
  assert.equal(signJopRequest(secretKey, expectedS2S), expectedSig);

  const auth = buildJopAuthorizationHeader({
    appId: 'app_123',
    accessKey: 'ak_456',
    secretKey,
    method: 'POST',
    pathAndQuery: '/smtOpenApi/smtComponent/selectComponentInfoByCodes',
    rawBody: payload,
    timestamp,
    nonce,
  });
  assert.equal(
    auth.header,
    `JOP appid="app_123",accesskey="ak_456",timestamp="${timestamp}",nonce="${nonce}",signature="${expectedSig}"`,
  );
});

test('JlcOpenClient + runSupplyChainCheck integrate PCB quote, BOM stock classification, paramTextAll, and HTML report', async (t) => {
  const secretKey = 'mock-secret-xyz';
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const authHeader = String(req.headers.authorization ?? '');
      assert.match(authHeader, /^JOP appid="mockApp",accesskey="mockAk",timestamp="\d+",nonce="[A-Za-z0-9]{32}",signature="[^"]+"$/);

      const mTs = /timestamp="(\d+)"/.exec(authHeader);
      const mNonce = /nonce="([A-Za-z0-9]+)"/.exec(authHeader);
      const mSig = /signature="([^"]+)"/.exec(authHeader);
      const s2s = buildJopStringToSign('POST', req.url || '/', mTs[1], mNonce[1], rawBody);
      assert.equal(mSig[1], signJopRequest(secretKey, s2s));

      res.setHeader('Content-Type', 'application/json');
      res.setHeader('J-Trace-ID', 'trace-unit-test-001');

      if (req.url === '/pcb/onlinePrice/get') {
        const parsed = JSON.parse(rawBody);
        assert.ok(parsed.orderTechnical.stencilLength >= 1);
        assert.ok(parsed.orderTechnical.stencilWidth >= 1);
        res.end(
          JSON.stringify({
            success: true,
            code: 200,
            message: null,
            data: {
              internetPayTotalMoney: 20.0,
              projectMoney: 20.0,
              orderWeight: 0.25,
              servicePriceList: [],
            },
          }),
        );
        return;
      }

      if (req.url === '/smtOpenApi/smtComponent/selectComponentInfoByCodes') {
        const parsed = JSON.parse(rawBody);
        const list = parsed.componentCodeList || [];
        const items = list.map((code, idx) => ({
          componentId: 1000 + idx,
          componentCode: code,
          componentName: code === 'C25803' ? '100kΩ ±1% 125mW 厚膜电阻' : `MockPart-${code}`,
          componentType: '贴片器件',
          componentModel: `M-${code}`,
          componentSpecification: '0603',
          componentBrand: 'UNI-ROYAL',
          stockNum: idx === 0 ? 0 : idx === 1 ? 25 : 50000,
          paramTextAll:
            idx === 0
              ? '阻值:10kΩ,最大工作电压:150v,工作温度范围:-55℃~+155℃,功率:1/8w'
              : '额定电压:25V,容值:10uF',
          smtComponentPriceInfoVOList: [
            { componentCode: code, startNumber: 1, endNumber: 100, productPrice: 0.05 },
            { componentCode: code, startNumber: 101, endNumber: -1, productPrice: 0.02 },
          ],
        }));
        res.end(JSON.stringify({ code: 200, successful: true, message: null, data: items }));
        return;
      }

      if (req.url === '/smtOpenApi/order/selectComponentInfo') {
        const parsed = JSON.parse(rawBody);
        const isPageInfo = parsed.queryString === 'pageinfo';
        res.end(
          JSON.stringify({
            success: true,
            code: 200,
            message: null,
            data: isPageInfo
              ? {
                  pages: 3,
                  total: 42,
                  pageNum: 1,
                  pageSize: 20,
                  list: [{ componentCode: 'C25804', componentSpecification: '0603', componentModel: '0603WAF1002T5E' }],
                }
              : {
                  totalPages: 1,
                  totalRows: 1,
                  pageNum: 1,
                  pageSize: 20,
                  data: [{ componentCode: 'C17414', componentSpecification: '0805', componentModel: '0805W8F1002T5E' }],
                },
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ code: 404, message: 'Not Found' }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cfg = resolveJlcOpenConfig({
    JLC_OPEN_APP_ID: 'mockApp',
    JLC_OPEN_ACCESS_KEY: 'mockAk',
    JLC_OPEN_SECRET_KEY: secretKey,
    JLC_OPEN_ENDPOINT: `${baseUrl}/`,
  });
  assert.ok(cfg);
  assert.equal(cfg.endpoint, baseUrl);

  const client = new JlcOpenClient(cfg);
  const searchRes = await client.searchSmtComponents('10k', 1, 20);
  assert.equal(searchRes.totalRows, 1);
  assert.equal(searchRes.data[0].componentCode, 'C17414');

  const pageInfoRes = await client.searchSmtComponents('pageinfo', 1, 20);
  assert.equal(pageInfoRes.totalPages, 3);
  assert.equal(pageInfoRes.totalRows, 42);
  assert.equal(pageInfoRes.data[0].componentCode, 'C25804');

  const hsg01 = buildHardwareSemanticGraph(path.join(examplesDir, '01_ldo_dcdc_overvoltage'));
  const inferred = inferBoardQuoteParamsFromHsg(hsg01);
  assert.equal(inferred.stencilLayer, 2);
  assert.ok(inferred.stencilLength >= 1 && inferred.stencilWidth >= 1);

  const report = await runSupplyChainCheck(hsg01, { client, boardQty: 5 });
  assert.equal(report.pcbQuote?.internetPayTotalMoney, 20.0);
  assert.ok(report.bomSummary.uniqueLcscCodes > 0);
  assert.equal(report.bomSummary.outOfStock.length, 1);
  assert.ok(report.bomSummary.estimatedBomTotalPriceCny !== null && report.bomSummary.estimatedBomTotalPriceCny > 0);

  const parsedParam = parseSmtParamTextAll('阻值:10kΩ,最大工作电压:150v,工作温度范围:-55℃~+155℃,功率:1/8w');
  assert.equal(parsedParam.resistanceOhms, 10000);
  assert.equal(parsedParam.maxVoltageV, 150);
  assert.equal(parsedParam.powerRating, '1/8w');

  assert.equal(
    pickTierUnitPrice(
      [
        { componentCode: 'C1', startNumber: 1, endNumber: 50, productPrice: 0.1 },
        { componentCode: 'C1', startNumber: 51, endNumber: -1, productPrice: 0.04 },
      ],
      80,
    ),
    0.04,
  );

  const audit = auditProject(path.join(examplesDir, '01_ldo_dcdc_overvoltage'));
  const html = formatAuditReportHtml(audit, { supplyChain: report });
  assert.ok(html.includes('嘉立创开放平台供应链与打样实时估价'));
  assert.ok(html.includes('¥20.00'));
  assert.ok(!/https?:\/\/[^\s"'<>]*(?:cdn|unpkg|jsdelivr|googleapis)/i.test(html));
});

test('CLI quote degrades gracefully when JLC_OPEN_* env vars are absent', (t) => {
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-no-env-'));
  t.after(() => fs.rmSync(emptyCwd, { recursive: true, force: true }));

  const cleanEnv = { ...process.env };
  delete cleanEnv.JLC_OPEN_APP_ID;
  delete cleanEnv.JLC_OPEN_ACCESS_KEY;
  delete cleanEnv.JLC_OPEN_SECRET_KEY;

  const out = execFileSync(
    process.execPath,
    [cliBin, 'quote', path.join(examplesDir, '01_ldo_dcdc_overvoltage'), '--json'],
    { cwd: emptyCwd, env: cleanEnv, encoding: 'utf8' },
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.configured, false);
  assert.deepEqual(parsed.requiredEnvVars, ['JLC_OPEN_APP_ID', 'JLC_OPEN_ACCESS_KEY', 'JLC_OPEN_SECRET_KEY']);
});

test('JlcOpenClient rejects explicit success=false even when code=200 & parseSmtParamTextAll avoids Vf/Vgs false positives', async (t) => {
  // 1. Strict envelope failure handling
  const srv = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 200, success: false, message: '参数校验失败', data: null }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => {
    srv.closeAllConnections?.();
    srv.close();
  });
  const port = srv.address().port;
  const client = new JlcOpenClient({
    appId: 'a',
    accessKey: 'b',
    secretKey: 'c',
    endpoint: `http://127.0.0.1:${port}`,
  });
  await assert.rejects(
    () => client.post('/pcb/onlinePrice/get', {}),
    /参数校验失败/,
  );

  // 2. Strict voltage parameter extraction (zero Vf / Vth hallucination)
  const diodeParams = parseSmtParamTextAll('正向压降(Vf):1.2V,栅极阈值电压:1.5V,工作温度范围:-40℃~+125℃');
  assert.equal(diodeParams.maxVoltageV, null);

  const mosParams = parseSmtParamTextAll('漏源电压(Vdss):30V,栅极阈值电压:1.5V');
  assert.equal(mosParams.maxVoltageV, 30);
});

test('standalone circuitguard-mcp loads .env from cwd without corrupting stdio framing', async () => {
  const mcpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-mcp-dotenv-'));

  const mockSrv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/smtOpenApi/smtComponent/selectComponentInfoByCodes') {
        res.end(JSON.stringify({ code: 200, successful: true, data: [] }));
      } else {
        res.end(JSON.stringify({ code: 200, success: true, data: { internetPayTotalMoney: 15 } }));
      }
    });
  });
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));

  const port = mockSrv.address().port;
  fs.writeFileSync(
    path.join(mcpDir, '.env'),
    `JLC_OPEN_APP_ID=mcpApp\nJLC_OPEN_ACCESS_KEY=mcpAk\nJLC_OPEN_SECRET_KEY=mcpSk\nJLC_OPEN_ENDPOINT=http://127.0.0.1:${port}\n`,
    'utf8',
  );

  const mcpBin = path.join(repoRoot, 'bin', 'circuitguard-mcp.mjs');
  const cleanEnv = { ...process.env };
  delete cleanEnv.JLC_OPEN_APP_ID;
  delete cleanEnv.JLC_OPEN_ACCESS_KEY;
  delete cleanEnv.JLC_OPEN_SECRET_KEY;
  delete cleanEnv.JLC_OPEN_ENDPOINT;

  const child = spawn(process.execPath, [mcpBin], {
    cwd: mcpDir,
    env: cleanEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stderrLog = [];
  child.stderr.on('data', (d) => stderrLog.push(d.toString('utf8')));

  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resFn = pending.get(msg.id);
      if (resFn) {
        pending.delete(msg.id);
        resFn(msg);
      }
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 10_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'circuitguard-mcp');

    const call = await rpc(2, 'tools/call', {
      name: 'query_lcsc_specs',
      arguments: {
        projectPath: path.join(examplesDir, '01_ldo_dcdc_overvoltage'),
        useJlcOpenApi: true,
        includePcbQuote: true,
      },
    });
    assert.equal(call.result.isError, false, `MCP tool failed: ${JSON.stringify(call)} stderr=${stderrLog.join('')}`);
    const body = JSON.parse(call.result.content[0].text);
    assert.equal(body.jlcOpenSupplyChain.pcbQuote.internetPayTotalMoney, 15);
  } finally {
    const exited = new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000);
    });
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    await exited;
    mockSrv.closeAllConnections?.();
    mockSrv.close();
    try { fs.rmSync(mcpDir, { recursive: true, force: true }); } catch {}
  }
});

test('CLI quote --html exports self-contained HTML supply-chain & audit report', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cli-quote-html-'));
  const mockSrv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/pcb/onlinePrice/get') {
        res.end(JSON.stringify({ code: 200, success: true, data: { internetPayTotalMoney: 26.5 } }));
      } else {
        res.end(
          JSON.stringify({
            code: 200,
            successful: true,
            data: [
              {
                componentCode: 'C25804',
                componentModel: '10K-0603',
                componentSpecification: '0603',
                stockNum: 8800,
                smtComponentPriceInfoVOList: [{ componentCode: 'C25804', startNumber: 1, endNumber: -1, productPrice: 0.01 }],
              },
            ],
          }),
        );
      }
    });
  });
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
  t.after(() => {
    mockSrv.closeAllConnections?.();
    mockSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const htmlOut = path.join(tmpDir, 'quote_case02.html');
  const out = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cliBin, 'quote', path.join(examplesDir, '02_typec_i2c_power_track'), '--qty', '5', '--html', htmlOut, '--json'],
      {
        cwd: tmpDir,
        env: {
          ...process.env,
          JLC_OPEN_APP_ID: 'cliApp',
          JLC_OPEN_ACCESS_KEY: 'cliAk',
          JLC_OPEN_SECRET_KEY: 'cliSk',
          JLC_OPEN_ENDPOINT: `http://127.0.0.1:${mockSrv.address().port}`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (d) => stdout.push(d.toString('utf8')));
    child.stderr.on('data', (d) => stderr.push(d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`CLI quote exited ${code}: ${stderr.join('')}`));
      else resolve(stdout.join(''));
    });
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.pcbQuote?.internetPayTotalMoney, 26.5);
  assert.equal(parsed.htmlReportPath, htmlOut);
  assert.ok(fs.existsSync(htmlOut));
  const html = fs.readFileSync(htmlOut, 'utf8');
  assert.ok(html.includes('¥26.50'));
  assert.ok(html.includes('嘉立创开放平台供应链与打样实时估价'));
});
