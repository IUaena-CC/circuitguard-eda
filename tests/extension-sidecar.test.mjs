import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  autoFixProject,
  startSidecarServer,
} from '../src/index.ts';
import { readZipEntries } from '../src/parser/zip-reader.ts';
import { buildEextPackage } from '../scripts/build-eext.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function copyDirSync(srcDir, dstDir) {
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

function sendMaskedWsText(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const hdr = Buffer.allocUnsafe(2 + 4);
  hdr[0] = 0x81; // FIN + text
  hdr[1] = 0x80 | payload.length;
  mask.copy(hdr, 2);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  socket.write(Buffer.concat([hdr, masked]));
}

function decodeServerWsTextFrames(buf) {
  const out = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    let len = buf[offset + 1] & 0x7f;
    let cursor = offset + 2;
    if (len === 126) {
      if (cursor + 2 > buf.length) break;
      len = buf.readUInt16BE(cursor);
      cursor += 2;
    }
    if (cursor + len > buf.length) break;
    const payload = buf.subarray(cursor, cursor + len);
    if (opcode === 0x1) out.push(payload.toString('utf8'));
    offset = cursor + len;
  }
  return out;
}

test('Pitfall #3: autoFixProject reuses open GUI session, flushes before snapshot, and restores cleanly without closing GUI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-gui-reuse-'));
  try {
    const case05a = path.join(REPO_ROOT, 'examples', '05a_conflict_rollback');
    copyDirSync(case05a, tmpDir);

    const calls = {
      openCount: 0,
      closeCount: 0,
      invocations: [],
    };
    const guiSid = 'gui-user-session-123';
    const progressStages = [];

    const mockRunner = {
      getExecutable: () => 'lceda-pro',
      doctor: () => ({ ok: true, value: { endpoint: 'mock', connected: true, bridgeVersion: '4.1.123', versionMatch: true } }),
      modeQuery: () => ({ ok: true, value: { mode: 'HALF_OFFLINE' } }),
      sessionList: () => ({
        ok: true,
        value: [
          {
            sessionId: guiSid,
            renderId: 1,
            status: 'active',
            headless: false,
            origin: 'user',
            path: tmpDir,
            title: 'Case05a GUI Window',
          },
        ],
      }),
      open: () => {
        calls.openCount++;
        return { ok: true, value: { sessionId: 'should-not-open', renderId: 2, path: tmpDir, headless: true } };
      },
      closeSession: () => {
        calls.closeCount++;
        return { ok: true, value: { sessionId: guiSid, status: 'closed' } };
      },
      formatValidate: () => ({
        ok: true,
        value: { ok: true, summary: { error: 0, warning: 0, info: 0, byCode: {} }, problems: [] },
      }),
      invoke: (sid, code) => {
        calls.invocations.push({ sid, snippet: code });
        if (!code.includes('beginCommandGroup') && code.includes('waitForPersistReady') && code.includes('sch_Document.save')) {
          // Simulate flushing unsaved comment edit to disk before snapshot if desired
          return { ok: true, value: true };
        }
        if (code.includes('beginCommandGroup')) {
          // Simulate a mutation touching pcb1.epcb2 on disk before failing Gate 3 DRC
          const pcbFile = path.join(tmpDir, 'pcb', 'pcb1.epcb2');
          fs.appendFileSync(pcbFile, '\n', 'utf8');
          calls.mutated = true;
          return { ok: true, value: { groupId: 'grp-1', routeStatus: { state: 'completed' } } };
        }
        if (code.includes('pcb_Drc.check')) {
          return {
            ok: true,
            value: {
              schItems: [],
              pcbPassed: false,
              pcbViolations: [{ name: 'Connection Error' }],
              unroutedCount: 2,
              repourOk: true,
            },
          };
        }
        return { ok: true, value: true };
      },
    };

    const res = await autoFixProject(tmpDir, {
      runner: mockRunner,
      autoReuseGuiSession: true,
      auditOptions: { minPowerTrackWidthMil: 45 },
      onProgress: (ev) => progressStages.push(ev.stage),
    });

    assert.equal(res.status, 'ROLLBACK_SAFE');
    assert.equal(res.sessionReused, true);
    assert.equal(res.reusedSessionId, guiSid);
    assert.equal(res.byteIdenticalToInitial, true);
    assert.equal(res.digestBefore, res.digestAfter);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    assert.equal(calls.mutated, true, 'The mock must actually modify the copied PCB before rollback');
    assert.equal(calls.openCount, 0, 'Must NOT open duplicate headless session when GUI session matches');
    assert.equal(calls.closeCount, 0, 'Must NEVER close user open GUI session');
    assert.ok(calls.invocations[0].snippet.includes('sch_Document.save'), 'First invocation must flush GUI edits before snapshot');
    assert.ok(calls.invocations.some((x) => x.snippet.includes('undoLastCommandGroup')), 'Must undo command group inside reused session');
    assert.ok(calls.invocations[calls.invocations.length - 1].snippet.includes('waitForReady'), 'Must refresh project readiness in reused session after restore');
    assert.deepEqual(progressStages, ['flushing_gui', 'snapshot_created', 'mutating_eda', 'running_five_gates', 'rolled_back']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Sidecar HTTP + RFC6455 WS server handles auth, origin guard, audit, quote, component lookup, and write locks', async () => {
  const prevEndpoint = process.env.JLC_OPEN_ENDPOINT;
  const prevAppId = process.env.JLC_OPEN_APP_ID;
  const prevAcc = process.env.JLC_OPEN_ACCESS_KEY;
  const prevSec = process.env.JLC_OPEN_SECRET_KEY;
  const prevGatewayKey = process.env.OPENROUTER_API_KEY;
  const prevGatewayBase = process.env.OPENROUTER_BASE_URL;
  const prevOpenAiKey = process.env.OPENAI_API_KEY;
  const prevOpenAiBase = process.env.OPENAI_BASE_URL;

  let releaseSlowLlm = null;
  let slowLlmEntered = null;
  const slowLlmEnteredPromise = new Promise((r) => { slowLlmEntered = r; });

  // Local mock JLC Open API + slow OpenAI LLM server
  const mockJlc = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url && req.url.startsWith('/slow-llm')) {
        slowLlmEntered?.();
        new Promise((r) => { releaseSlowLlm = r; }).then(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'chatcmpl-mock',
            model: 'gpt-4.1-mini',
            choices: [{ message: { role: 'assistant', content: 'Mock fix audit complete.\n```json\n{"finalStatus":"NO_CHANGES_NEEDED","detectedCodes":[],"byteIdentical":true}\n```' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/pcb/onlinePrice/get') {
        res.end(JSON.stringify({
          code: 200,
          success: true,
          data: { internetPayTotalMoney: 22, specialMoney: 20, taxMoney: 2, orderWeight: 0.01 },
        }));
      } else {
        res.end(JSON.stringify({
          code: 200,
          success: true,
          data: [
            {
              componentCode: 'C25804',
              componentModel: '0402WGF1002TCE',
              componentSpecification: '0402',
              stockNum: 99999,
              smtComponentPriceInfoVOList: [{ startNumber: 1, endNumber: -1, productPrice: 0.01 }],
            },
          ],
        }));
      }
    });
  });

  await new Promise((r) => mockJlc.listen(0, '127.0.0.1', r));
  const jlcPort = mockJlc.address().port;
  process.env.JLC_OPEN_ENDPOINT = `http://127.0.0.1:${jlcPort}`;
  process.env.JLC_OPEN_APP_ID = 'mock_app';
  process.env.JLC_OPEN_ACCESS_KEY = 'mock_ak';
  process.env.JLC_OPEN_SECRET_KEY = 'mock_sk';
  process.env.OPENROUTER_API_KEY = 'mock-gateway';
  process.env.OPENROUTER_BASE_URL = 'http://127.0.0.1:' + jlcPort + '/slow-llm';
  process.env.OPENAI_API_KEY = 'mock-openai-test-key';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${jlcPort}/slow-llm`;

  let gateDelayResolve;
  const fakeRunner = {
    getExecutable: () => 'lceda-pro',
    doctor: () => ({ ok: true, value: { endpoint: 'JLCEDAPro-mock', connected: true, bridgeVersion: '4.1.123', versionMatch: true } }),
    modeQuery: () => ({ ok: true, value: { mode: 'HALF_OFFLINE' } }),
    sessionList: () => ({ ok: true, value: [] }),
    open: () => ({ ok: true, value: { sessionId: 'lock-test-sid', renderId: 1, path: '', headless: true } }),
    closeSession: () => ({ ok: true, value: { sessionId: 'lock-test-sid', status: 'closed' } }),
    formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0, byCode: {} }, problems: [] } }),
    invoke: () => ({ ok: false, error: { code: 'MOCK_ABORT', message: 'simulated' } }),
  };

  const token = 'test-sidecar-token-xyz';
  const sidecar = await startSidecarServer({ port: 0, token, runner: fakeRunner, quiet: true });
  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-sidecar-fix-'));
  let wsSock = null;

  try {
    // 1. /api/health unauthenticated & authenticated
    const hUnauth = await (await fetch(`${sidecar.url}/api/health`)).json();
    assert.equal(hUnauth.authRequired, true);
    assert.equal(hUnauth.authenticated, false);

    const hAuthRaw = await (
      await fetch(`${sidecar.url}/api/health`, { headers: { 'X-CircuitGuard-Token': token } })
    ).text();
    assert.equal(/sk-[A-Za-z0-9]{16,}/.test(hAuthRaw), false, 'Health endpoint must never expose secret keys');
    const hAuth = JSON.parse(hAuthRaw);
    assert.equal(hAuth.authenticated, true);
    assert.equal(hAuth.providers.length, 16);
    assert.equal(hAuth.lceda.connected, true);

    // 2. Auth + origin enforcement
    const r401 = await fetch(`${sidecar.url}/api/sessions`);
    assert.equal(r401.status, 401);

    const r403 = await fetch(`${sidecar.url}/api/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(r403.status, 403);

    // 3. /api/preview
    const prevResp = await fetch(`${sidecar.url}/preview`);
    assert.equal(prevResp.status, 200);
    const prevHtml = await prevResp.text();
    assert.ok(prevHtml.includes('CircuitGuard AI') && prevHtml.includes('tab-agent') && prevHtml.includes('tab-gates'));
    assert.equal(/<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i.test(prevHtml), false);

    // 4. /api/audit + /api/plan-fix + /api/component-lookup + /api/quote on Case02
    const case02 = path.join(REPO_ROOT, 'examples', '02_typec_i2c_power_track');
    const auditRes = await (
      await fetch(`${sidecar.url}/api/audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
        body: JSON.stringify({ projectPath: case02 }),
      })
    ).json();
    assert.equal(auditRes.ok, true);
    assert.equal(auditRes.counts.critical, 3);
    assert.ok(auditRes.pcbCraftsmanship?.metrics?.grade);
    assert.ok(auditRes.findings[0].pcbMarkers.length > 0);

    const gerberBadResp = await fetch(`${sidecar.url}/api/gerber-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
      body: JSON.stringify({ projectPath: case02 }),
    });
    assert.equal(gerberBadResp.status, 400);

    const planRes = await (
      await fetch(`${sidecar.url}/api/plan-fix`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
        body: JSON.stringify({ projectPath: case02 }),
      })
    ).json();
    assert.equal(planRes.ok, true);
    assert.equal(planRes.plan.statusPreview, 'WILL_APPLY_AND_VERIFY');
    assert.equal(planRes.plan.plannedActions.length, 3);

    const compRes = await (
      await fetch(`${sidecar.url}/api/component-lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
        body: JSON.stringify({ projectPath: case02, designator: 'J1' }),
      })
    ).json();
    assert.equal(compRes.ok, true);
    assert.equal(compRes.component.designator, 'J1');
    assert.ok(compRes.relatedFindings.some((f) => f.code === 'TYPEC_MISSING_CC_PD'));

    const quoteRes = await (
      await fetch(`${sidecar.url}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
        body: JSON.stringify({ projectPath: case02, boardQty: 5 }),
      })
    ).json();
    assert.equal(quoteRes.ok, true);
    assert.equal(quoteRes.supplyChain.pcbQuote.internetPayTotalMoney, 22);

    // 5. Real RFC 6455 WebSocket handshake + ping/pong
    wsSock = net.connect(sidecar.port, '127.0.0.1');
    const wsKey = crypto.randomBytes(16).toString('base64');
    await new Promise((resolve, reject) => {
      let handshakeDone = false;
      const chunks = [];
      wsSock.on('error', reject);
      wsSock.on('data', (chunk) => {
        chunks.push(chunk);
        const all = Buffer.concat(chunks);
        const headerEnd = all.indexOf('\r\n\r\n');
        if (!handshakeDone && headerEnd !== -1) {
          handshakeDone = true;
          const hdrStr = all.subarray(0, headerEnd).toString('utf8');
          assert.ok(hdrStr.includes('101 Switching Protocols'));
          sendMaskedWsText(wsSock, JSON.stringify({ type: 'ping' }));
        } else if (handshakeDone && headerEnd !== -1) {
          const texts = decodeServerWsTextFrames(all.subarray(headerEnd + 4));
          if (texts.some((t) => t.includes('"pong"'))) {
            resolve();
          }
        }
      });
      wsSock.write(
        [
          `GET /ws?token=${encodeURIComponent(token)} HTTP/1.1`,
          `Host: 127.0.0.1:${sidecar.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ].join('\r\n'),
      );
    });

    // 6. Write lock check: concurrent /api/agent/chat (mode=fix) + /api/fix must return 409 Conflict
    copyDirSync(path.join(REPO_ROOT, 'examples', '04_clean_reference_board'), tmpCopy);
    const agentStartResp = await fetch(`${sidecar.url}/api/agent/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
      body: JSON.stringify({
        projectPath: tmpCopy,
        mode: 'fix',
        provider: 'openai', via: 'openrouter',
        prompt: 'Check board and finish cleanly.',
      }),
    });
    assert.equal(agentStartResp.status, 202);
    const agentStartJson = await agentStartResp.json();
    assert.equal(agentStartJson.via, 'openrouter');
    assert.equal(agentStartJson.model, 'openai/gpt-4.1-mini');
    await slowLlmEnteredPromise;

    const conflictResp = await fetch(`${sidecar.url}/api/fix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
      body: JSON.stringify({ projectPath: tmpCopy }),
    });
    assert.equal(conflictResp.status, 409);
    const copyConflict = await fetch(`${sidecar.url}/api/fix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
      body: JSON.stringify({ projectPath: case02, workingCopyDir: tmpCopy }),
    });
    assert.equal(copyConflict.status, 409);
    assert.deepEqual(fs.readdirSync(tmpCopy).filter((f) => f.endsWith('.eprj3')),
      fs.readdirSync(path.join(REPO_ROOT, 'examples', '04_clean_reference_board')).filter((f) => f.endsWith('.eprj3')));

    releaseSlowLlm?.();
    let finalJob = null;
    for (let i = 0; i < 40; i++) {
      const jr = await (
        await fetch(`${sidecar.url}/api/jobs/${agentStartJson.jobId}`, {
          headers: { 'X-CircuitGuard-Token': token },
        })
      ).json();
      if (jr.job.status !== 'running') {
        finalJob = jr.job;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(finalJob);
    assert.equal(finalJob.result.ok, true);
    assert.equal(finalJob.result.byteIdenticalToInitial, true);
    void gateDelayResolve;
  } finally {
    releaseSlowLlm?.();
    wsSock?.destroy();
    await sidecar.close();
    mockJlc.closeAllConnections?.();
    await new Promise((r) => mockJlc.close(r));
    fs.rmSync(tmpCopy, { recursive: true, force: true });
    if (prevEndpoint === undefined) delete process.env.JLC_OPEN_ENDPOINT;
    else process.env.JLC_OPEN_ENDPOINT = prevEndpoint;
    if (prevAppId === undefined) delete process.env.JLC_OPEN_APP_ID;
    else process.env.JLC_OPEN_APP_ID = prevAppId;
    if (prevAcc === undefined) delete process.env.JLC_OPEN_ACCESS_KEY;
    else process.env.JLC_OPEN_ACCESS_KEY = prevAcc;
    if (prevSec === undefined) delete process.env.JLC_OPEN_SECRET_KEY;
    else process.env.JLC_OPEN_SECRET_KEY = prevSec;
    if (prevGatewayKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prevGatewayKey;
    if (prevGatewayBase === undefined) delete process.env.OPENROUTER_BASE_URL;
    else process.env.OPENROUTER_BASE_URL = prevGatewayBase;
    if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAiKey;
    if (prevOpenAiBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prevOpenAiBase;
  }
});

test('Pitfall #1 & #2: Extension .eext builds cleanly, handles permissions/offline diagnostics, and drives canvas focus/highlight', async () => {
  const pkg = buildEextPackage();
  assert.ok(fs.existsSync(pkg.outPath));
  assert.equal(path.basename(pkg.outPath), 'circuitguard-eda-assistant-0.2.4.eext');
  assert.equal(pkg.version, '0.2.4');
  assert.match(pkg.uuid, /^[0-9a-f]{32}$/);

  const entries = readZipEntries(pkg.outPath);
  for (const name of ['extension.json', 'dist/index.js', 'iframe/index.html', 'images/logo.png', 'LICENSE']) {
    assert.ok(entries.has(name), `.eext missing ${name}`);
  }

  const manifestJson = JSON.parse(entries.get('extension.json').toString('utf8'));
  assert.equal(manifestJson.version, '0.2.4');
  assert.ok(manifestJson.headerMenus?.schematic);
  assert.equal(manifestJson.headerMenus?.sch, undefined, 'Must not define duplicate sch menu alongside schematic');

  const iframeHtml = entries.get('iframe/index.html').toString('utf8');
  assert.ok(iframeHtml.includes('non45SegmentCount'));
  assert.ok(iframeHtml.includes('res.configured === false'));

  // Load compiled dist/index.js in an isolated VM context with mocked JLCEDA `eda` namespace
  const distCode = entries.get('dist/index.js').toString('utf8');
  assert.equal(distCode.includes('v0.2.1'), false, 'dist/index.js must not contain stale v0.2.1 notice');
  assert.equal(distCode.includes('v0.2.3'), false, 'dist/index.js must not contain stale v0.2.3 notice');
  assert.ok(
    distCode.includes('请在扩展管理器重新导入 v0.2.4 扩展。'),
    'dist/index.js must contain updated v0.2.4 re-import notice',
  );
  const rpcHandlers = new Map();
  let rpcRegisterCount = 0;
  const published = [];
  const iframeCalls = [];
  const showIFrameCalls = [];
  const openedIframes = new Set();
  const editorCalls = [];
  const crossProbeCalls = [];
  let clientUrlBehavior = 'permission_error';

  const mockEda = {
    sys_MessageBus: {
      createPrivateMessageBus: () => {},
      rpcService: (topic, fn) => {
        rpcRegisterCount++;
        rpcHandlers.set(topic, fn);
      },
      publish: (topic, payload) => published.push({ topic, payload }),
    },
    sys_Storage: {
      getExtensionUserConfig: () => ({ sidecarUrl: 'http://127.0.0.1:18432', token: '' }),
      setExtensionUserConfig: async () => true,
    },
    sys_ClientUrl: {
      request: async () => {
        if (clientUrlBehavior === 'permission_error') {
          throw new Error('未启用扩展的外部交互权限');
        }
        if (clientUrlBehavior === 'network_error') {
          throw new Error('ECONNREFUSED 127.0.0.1:18432');
        }
        return {
          status: 200,
          text: async () => JSON.stringify({ ok: true, authRequired: false, authenticated: true }),
        };
      },
    },
    sys_WebSocket: {
      register: () => {},
      close: () => {},
    },
    sys_IFrame: {
      // Real JLCEDA Pro 4.1.123 returns Promise<false> (an async truthy Promise object if unawaited!)
      isIFrameAlreadyExist: async () => false,
      openIFrame: async (...args) => {
        iframeCalls.push(args);
        if (args[3]) openedIframes.add(args[3]);
        return true;
      },
      showIFrame: async (id) => {
        showIFrameCalls.push(id);
        return openedIframes.has(id);
      },
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ uuid: 'proj-1', friendlyName: 'Case02' }),
    },
    dmt_Schematic: {
      getAllSchematicPagesInfo: async () => [{ uuid: 'sch-page-1', name: 'Schematic1' }],
    },
    dmt_Pcb: {
      getAllPcbsInfo: async () => [{ uuid: 'pcb-doc-1', name: 'PCB1' }],
    },
    dmt_EditorControl: {
      openDocument: async (uuid) => `tab-${uuid}`,
      waitForDocumentReady: async () => true,
      activateDocument: async (tabId) => editorCalls.push(['activate', tabId]),
      zoomToRegion: async (...args) => {
        editorCalls.push(['zoomToRegion', ...args]);
        return true;
      },
      zoomToSelectedPrimitives: async (tabId) => {
        editorCalls.push(['zoomSelected', tabId]);
        return {};
      },
      removeIndicatorMarkers: async (tabId) => {
        editorCalls.push(['removeMarkers', tabId]);
        return true;
      },
      generateIndicatorMarkers: async (shapes, col, width, zoom, tabId) => {
        editorCalls.push(['generateMarkers', shapes.length, width, tabId]);
        return true;
      },
    },
    sch_SelectControl: {
      doCrossProbeSelect: (comps, _pins, nets, hl, sel) => {
        crossProbeCalls.push(['sch', comps, nets, hl, sel]);
        return true;
      },
    },
    pcb_SelectControl: {
      doCrossProbeSelect: async (comps, _pins, nets, hl, sel) => {
        crossProbeCalls.push(['pcb', comps, nets, hl, sel]);
        return true;
      },
    },
    pcb_Event: {
      addCrossProbeSelectEventListener: () => {},
      removeEventListener: () => {},
    },
    sch_Document: { save: async () => true },
    pcb_Document: { save: async () => true },
    sch_SourceDocument: { waitForPersistReady: async () => ({ ok: true }) },
  };

  const sandbox = { eda: mockEda, console };
  vm.createContext(sandbox);
  vm.runInContext(distCode, sandbox);

  const ext = sandbox.edaEsbuildExportName;
  ext.activate();
  assert.equal((await rpcHandlers.get('cg:getConfig')()).safeCopyMode, true);
  assert.ok(rpcHandlers.has('cg:probeSidecar'));
  assert.ok(rpcHandlers.has('cg:focusFinding'));
  assert.ok(rpcHandlers.has('cg:highlightFindings'));

  // Pitfall #1 classification verification
  const pDenied = await rpcHandlers.get('cg:probeSidecar')();
  assert.equal(pDenied.state, 'PERMISSION_DENIED');

  clientUrlBehavior = 'network_error';
  const pOffline = await rpcHandlers.get('cg:probeSidecar')();
  assert.equal(pOffline.state, 'SIDECAR_OFFLINE');

  clientUrlBehavior = 'ready';
  const pReady = await rpcHandlers.get('cg:probeSidecar')();
  assert.equal(pReady.state, 'READY');

  // Panel opening with non-blocking grayscaleMask=false + idempotent showIFrame & repeated menu re-eval guard
  const firstOpen = await ext.openAssistantPanel();
  assert.equal(firstOpen, true);
  assert.equal(iframeCalls.length, 1);
  assert.equal(showIFrameCalls.length, 1);
  assert.equal(iframeCalls[0][0], '/iframe/index.html');
  assert.equal(iframeCalls[0][4].grayscaleMask, false);
  assert.equal(iframeCalls[0][4].minimizeButton, true);
  assert.equal(iframeCalls[0][4].maximizeButton, true);

  // Second click shows existing panel without spawning duplicate openIFrame
  const secondOpen = await ext.openAssistantPanel();
  assert.equal(secondOpen, true);
  assert.equal(iframeCalls.length, 1);
  assert.equal(showIFrameCalls.length, 2);

  // Simulate JLCEDA Pro na() re-evaluating dist/index.js on a subsequent menu click
  const regsAfterFirstInit = rpcRegisterCount;
  vm.runInContext(distCode, sandbox);
  const thirdOpen = await sandbox.edaEsbuildExportName.openAssistantPanel();
  assert.equal(thirdOpen, true);
  assert.equal(iframeCalls.length, 1);
  assert.equal(rpcRegisterCount, regsAfterFirstInit, 'Repeated menu re-evaluation must not duplicate rpcService registrations');

  // Canvas focus fly-to + highlight markers
  const focusRes = await rpcHandlers.get('cg:focusFinding')({
    domain: 'pcb',
    designators: ['J1'],
    nets: ['VBUS'],
    pcbMarker: { xMil: 1200, yMil: -500, label: 'J1' },
  });
  assert.equal(focusRes.ok, true);
  assert.equal(focusRes.zoomedBy, 'region');
  assert.ok(crossProbeCalls.some((c) => c[0] === 'pcb' && c[1][0] === 'J1'));
  assert.ok(editorCalls.some((c) => c[0] === 'zoomToRegion' && c[1] === 720 && c[2] === 1680));
  assert.ok(editorCalls.some((c) => c[0] === 'generateMarkers' && c[1] === 1));
});

test('Sidecar non-blocking subprocess worker executes POST /api/fix and streams fix_progress events', async () => {
  const sidecar = await startSidecarServer({ port: 0, quiet: true });
  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-worker-clean-'));
  try {
    copyDirSync(path.join(REPO_ROOT, 'examples', '04_clean_reference_board'), tmpCopy);
    const startRes = await fetch(`${sidecar.url}/api/fix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: tmpCopy }),
    });
    assert.equal(startRes.status, 202);
    const { jobId } = await startRes.json();
    assert.ok(jobId);

    // Sidecar HTTP preview remains immediately responsive while worker runs
    const previewRes = await fetch(`${sidecar.url}/preview`);
    assert.equal(previewRes.status, 200);

    let finalJob = null;
    for (let i = 0; i < 60; i++) {
      const jr = await (await fetch(`${sidecar.url}/api/jobs/${jobId}`)).json();
      if (jr.job.status !== 'running') {
        finalJob = jr.job;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(finalJob, 'Worker job did not finish in time');
    assert.equal(finalJob.status, 'completed');
    assert.equal(finalJob.result.status, 'NO_CHANGES_NEEDED');
    assert.equal(finalJob.result.byteIdenticalToInitial, true);
    const stages = finalJob.events.map((e) => e.stage || e.type);
    assert.ok(stages.includes('snapshot_created'));
    assert.ok(stages.includes('completed'));
  } finally {
    await sidecar.close();
    fs.rmSync(tmpCopy, { recursive: true, force: true });
  }
});
