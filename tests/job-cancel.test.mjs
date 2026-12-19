import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { startSidecarServer } from '../src/server/sidecar.ts';
import {
  WORKER_CANCELLED_EXIT_CODE,
  WORKER_FRAME_PREFIX,
} from '../src/server/job-worker.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLEAN_BOARD = path.join(REPO_ROOT, 'examples', '04_clean_reference_board');
const WORKER_PATH = path.join(REPO_ROOT, 'src', 'server', 'job-worker.ts');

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

function saveEnv(keys) {
  const saved = new Map();
  for (const key of keys) {
    saved.set(key, process.env[key]);
  }
  return () => {
    for (const [key, val] of saved) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

function makeFakeRunner() {
  return {
    getExecutable: () => 'lceda-pro',
    doctor: () => ({
      ok: true,
      value: { endpoint: 'mock', connected: true, bridgeVersion: '4.1.123', versionMatch: true },
    }),
    modeQuery: () => ({ ok: true, value: { mode: 'HALF_OFFLINE' } }),
    sessionList: () => ({ ok: true, value: [] }),
    open: () => ({ ok: true, value: { sessionId: 'mock-sid', renderId: 1, path: '', headless: true } }),
    closeSession: () => ({ ok: true, value: { sessionId: 'mock-sid', status: 'closed' } }),
    formatValidate: () => ({
      ok: true,
      value: { ok: true, summary: { error: 0, warning: 0, info: 0, byCode: {} }, problems: [] },
    }),
    invoke: () => ({ ok: false, error: { code: 'MOCK_ABORT', message: 'simulated' } }),
  };
}

function mockCompletion(content, toolCalls) {
  return JSON.stringify({
    id: 'chatcmpl-cancel-test',
    model: 'gpt-4.1-mini',
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          ...(toolCalls ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

async function startMockLlm(handler) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      handler(req, res, bodyText ? JSON.parse(bodyText) : {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}

function spawnWorkerWithIpc(task, extraNodeArgs = []) {
  const child = spawn(process.execPath, [...extraNodeArgs, WORKER_PATH], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });

  const frames = [];
  const ipcMessages = [];
  let lineBuf = '';
  let stderr = '';

  const parseLine = (line) => {
    if (!line.startsWith(WORKER_FRAME_PREFIX)) return;
    frames.push(JSON.parse(line.slice(WORKER_FRAME_PREFIX.length)));
  };

  child.stdout.on('data', (chunk) => {
    lineBuf += chunk.toString('utf8');
    let nl = lineBuf.indexOf('\n');
    while (nl !== -1) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (line) parseLine(line);
      nl = lineBuf.indexOf('\n');
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  child.on('message', (msg) => {
    ipcMessages.push(msg);
  });

  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (lineBuf.trim()) parseLine(lineBuf.trim());
      resolve({ code, signal, stderr });
    });
  });

  child.stdin.end(`${JSON.stringify(task)}\n`);
  return { child, frames, ipcMessages, exited };
}

test('POST /api/jobs/:id/cancel enforces auth, origin, bad id, and 404', async (t) => {
  const token = 'cancel-auth-token';
  const sidecar = await startSidecarServer({
    port: 0,
    token,
    runner: makeFakeRunner(),
    quiet: true,
  });
  t.after(() => sidecar.close());

  const health = await (await fetch(`${sidecar.url}/api/health`)).json();
  assert.equal(health.version, '0.2.5');

  const unauth = await fetch(`${sidecar.url}/api/jobs/nonexistent/cancel`, { method: 'POST' });
  assert.equal(unauth.status, 401);

  const badOrigin = await fetch(`${sidecar.url}/api/jobs/nonexistent/cancel`, {
    method: 'POST',
    headers: {
      Origin: 'https://evil.example',
      'X-CircuitGuard-Token': token,
    },
  });
  assert.equal(badOrigin.status, 403);

  const badId = await fetch(`${sidecar.url}/api/jobs/%E0%A4%A/cancel`, {
    method: 'POST',
    headers: { 'X-CircuitGuard-Token': token },
  });
  assert.equal(badId.status, 400);

  const missing = await fetch(`${sidecar.url}/api/jobs/does-not-exist/cancel`, {
    method: 'POST',
    headers: { 'X-CircuitGuard-Token': token },
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
});

test('Read-only audit job streams real-time job.events and cancels cleanly without done/error', async (t) => {
  const restoreEnv = saveEnv(['OPENAI_API_KEY', 'OPENAI_BASE_URL']);
  const turn2Entered = createDeferred();
  const turn2Closed = createDeferred();
  const releaseTurn2 = createDeferred();
  let llmCalls = 0;

  const llm = await startMockLlm((req, res) => {
    llmCalls++;
    if (llmCalls === 1) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        mockCompletion('', [
          {
            id: 'tc_audit_1',
            type: 'function',
            function: {
              name: 'run_electrical_audit',
              arguments: JSON.stringify({ projectPath: CLEAN_BOARD }),
            },
          },
        ]),
      );
      return;
    }
    req.on('close', () => {
      if (!res.writableEnded) turn2Closed.resolve(true);
    });
    turn2Entered.resolve(true);
    releaseTurn2.promise.then(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          mockCompletion(
            'Should never arrive.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":[],"byteIdentical":true}\n```',
          ),
        );
      }
    });
  });

  process.env.OPENAI_API_KEY = 'mock-openai-test-key';
  process.env.OPENAI_BASE_URL = llm.baseUrl;

  const token = 'cancel-audit-token';
  const sidecar = await startSidecarServer({
    port: 0,
    token,
    runner: makeFakeRunner(),
    quiet: true,
  });

  t.after(async () => {
    releaseTurn2.resolve();
    await sidecar.close();
    await llm.close();
    restoreEnv();
  });

  const startResp = await fetch(`${sidecar.url}/api/agent/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CircuitGuard-Token': token },
    body: JSON.stringify({
      projectPath: CLEAN_BOARD,
      mode: 'audit',
      provider: 'openai',
      prompt: 'Perform read-only audit.',
    }),
  });
  assert.equal(startResp.status, 202);
  const started = await startResp.json();
  assert.equal(started.cancellable, true);
  assert.equal(started.mode, 'audit');

  await turn2Entered.promise;

  // Verify real-time GET job.events while still running
  const liveResp = await fetch(`${sidecar.url}/api/jobs/${started.jobId}`, {
    headers: { 'X-CircuitGuard-Token': token },
  });
  assert.equal(liveResp.status, 200);
  assert.equal(liveResp.headers.get('cache-control'), 'no-store');
  const liveJson = await liveResp.json();
  assert.equal(liveJson.job.status, 'running');
  assert.equal(liveJson.job.cancellable, true);
  const liveTypes = liveJson.job.events.map((e) => e.type);
  assert.ok(liveTypes.includes('job_started'), `expected job_started in ${liveTypes}`);
  assert.ok(liveTypes.includes('turn_start'), `expected turn_start in ${liveTypes}`);
  assert.ok(liveTypes.includes('assistant_message'), `expected assistant_message in ${liveTypes}`);
  assert.ok(liveTypes.includes('tool_start'), `expected tool_start in ${liveTypes}`);
  assert.ok(liveTypes.includes('tool_end'), `expected tool_end in ${liveTypes}`);

  // Cancel while LLM turn 2 is waiting
  const cancelResp = await fetch(`${sidecar.url}/api/jobs/${started.jobId}/cancel`, {
    method: 'POST',
    headers: { 'X-CircuitGuard-Token': token },
  });
  assert.equal(cancelResp.status, 200);
  assert.equal(cancelResp.headers.get('cache-control'), 'no-store');
  const cancelJson = await cancelResp.json();
  assert.equal(cancelJson.ok, true);
  assert.equal(cancelJson.status, 'cancelled');
  assert.equal(cancelJson.cancelled, true);
  assert.equal(cancelJson.alreadyCancelled, false);
  assert.equal(cancelJson.job.result, null);
  assert.equal(cancelJson.job.error, null);
  assert.ok(cancelJson.job.cancelRequestedAt);
  assert.ok(cancelJson.job.cancelledAt);

  // Confirm outbound HTTP request was aborted by worker exit
  assert.equal(await waitFor(() => turn2Closed.promise.then(() => true), 3000), true);

  // Repeat cancel is idempotent
  const repeatResp = await fetch(`${sidecar.url}/api/jobs/${started.jobId}/cancel`, {
    method: 'POST',
    headers: { 'X-CircuitGuard-Token': token },
  });
  assert.equal(repeatResp.status, 200);
  const repeatJson = await repeatResp.json();
  assert.equal(repeatJson.ok, true);
  assert.equal(repeatJson.status, 'cancelled');
  assert.equal(repeatJson.cancelled, true);
  assert.equal(repeatJson.alreadyCancelled, true);

  // Release delayed mock response and verify terminal state is untouched
  releaseTurn2.resolve();
  await new Promise((r) => setTimeout(r, 120));

  const finalJson = await (
    await fetch(`${sidecar.url}/api/jobs/${started.jobId}`, {
      headers: { 'X-CircuitGuard-Token': token },
    })
  ).json();
  assert.equal(finalJson.job.status, 'cancelled');
  assert.equal(finalJson.job.result, null);
  assert.equal(finalJson.job.error, null);
  const finalTypes = finalJson.job.events.map((e) => e.type);
  assert.equal(finalTypes.filter((x) => x === 'cancel_requested').length, 1);
  assert.equal(finalTypes.filter((x) => x === 'cancelled').length, 1);
  assert.equal(finalTypes.includes('done'), false);
  assert.equal(finalTypes.includes('error'), false);

  // SSE replay includes cancel_requested and cancelled and closes immediately
  const sseText = await (
    await fetch(`${sidecar.url}/api/jobs/${started.jobId}/stream`, {
      headers: { 'X-CircuitGuard-Token': token },
    })
  ).text();
  assert.ok(sseText.includes('"type":"cancel_requested"'));
  assert.ok(sseText.includes('"type":"cancelled"'));
});

test('Write jobs (agent_chat fix and auto_fix) refuse cancellation with 409 and preserve write locks', async (t) => {
  const restoreEnv = saveEnv(['OPENAI_API_KEY', 'OPENAI_BASE_URL']);
  const llmEntered = createDeferred();
  const releaseLlm = createDeferred();

  const llm = await startMockLlm((_req, res) => {
    llmEntered.resolve(true);
    releaseLlm.promise.then(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        mockCompletion(
          'Done.\n```json\n{"finalStatus":"NO_CHANGES_NEEDED","detectedCodes":[],"byteIdentical":true}\n```',
        ),
      );
    });
  });

  process.env.OPENAI_API_KEY = 'mock-openai-test-key';
  process.env.OPENAI_BASE_URL = llm.baseUrl;

  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cancel-fix-'));
  copyDirSync(CLEAN_BOARD, tmpCopy);

  const sidecar = await startSidecarServer({
    port: 0,
    runner: makeFakeRunner(),
    quiet: true,
  });

  t.after(async () => {
    releaseLlm.resolve();
    await sidecar.close();
    await llm.close();
    fs.rmSync(tmpCopy, { recursive: true, force: true });
    restoreEnv();
  });

  // 1. agent_chat mode=fix
  const fixAgentResp = await fetch(`${sidecar.url}/api/agent/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectPath: tmpCopy,
      mode: 'fix',
      provider: 'openai',
      prompt: 'Check cleanly.',
    }),
  });
  assert.equal(fixAgentResp.status, 202);
  const fixAgent = await fixAgentResp.json();
  assert.equal(fixAgent.cancellable, false);
  await llmEntered.promise;

  const cancelFixResp = await fetch(`${sidecar.url}/api/jobs/${fixAgent.jobId}/cancel`, {
    method: 'POST',
  });
  assert.equal(cancelFixResp.status, 409);
  const cancelFixJson = await cancelFixResp.json();
  assert.equal(cancelFixJson.ok, false);
  assert.equal(cancelFixJson.cancellable, false);
  assert.equal(cancelFixJson.cancelled, false);
  assert.equal(cancelFixJson.status, 'running');

  // Lock must still be held after rejected cancel
  const lockResp = await fetch(`${sidecar.url}/api/fix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectPath: tmpCopy }),
  });
  assert.equal(lockResp.status, 409);

  releaseLlm.resolve();
  const finishedAgent = await waitFor(async () => {
    const j = (await (await fetch(`${sidecar.url}/api/jobs/${fixAgent.jobId}`)).json()).job;
    return j.status !== 'running' ? j : null;
  });
  assert.equal(finishedAgent.status, 'completed');
  assert.equal(finishedAgent.result.ok, true);
  assert.equal(finishedAgent.result.byteIdenticalToInitial, true);
  assert.equal(finishedAgent.events.some((e) => e.type === 'cancel_requested' || e.type === 'cancelled'), false);

  // 2. auto_fix job refuses cancellation
  const autoFixResp = await fetch(`${sidecar.url}/api/fix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectPath: tmpCopy }),
  });
  assert.equal(autoFixResp.status, 202);
  const autoFix = await autoFixResp.json();
  assert.equal(autoFix.cancellable, false);

  const cancelAutoFix = await fetch(`${sidecar.url}/api/jobs/${autoFix.jobId}/cancel`, {
    method: 'POST',
  });
  assert.equal(cancelAutoFix.status, 409);
  const cancelAutoFixJson = await cancelAutoFix.json();
  assert.equal(cancelAutoFixJson.cancellable, false);
  assert.equal(cancelAutoFixJson.cancelled, false);

  const finishedAutoFix = await waitFor(async () => {
    const j = (await (await fetch(`${sidecar.url}/api/jobs/${autoFix.jobId}`)).json()).job;
    return j.status !== 'running' ? j : null;
  });
  assert.equal(finishedAutoFix.status, 'completed');
});

test('Cancel vs completion race never produces contradictory terminal state', async (t) => {
  const restoreEnv = saveEnv(['OPENAI_API_KEY', 'OPENAI_BASE_URL']);
  let gate = createDeferred();
  let entered = createDeferred();

  const llm = await startMockLlm((_req, res) => {
    const myGate = gate;
    entered.resolve(true);
    myGate.promise.then(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          mockCompletion(
            'Audit complete.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":[],"byteIdentical":true}\n```',
          ),
        );
      }
    });
  });

  process.env.OPENAI_API_KEY = 'mock-openai-test-key';
  process.env.OPENAI_BASE_URL = llm.baseUrl;

  const sidecar = await startSidecarServer({
    port: 0,
    runner: makeFakeRunner(),
    quiet: true,
  });

  t.after(async () => {
    gate.resolve();
    await sidecar.close();
    await llm.close();
    restoreEnv();
  });

  // 1. Cancel after completion returns 409 and preserves completed result
  gate.resolve();
  const doneStart = await (
    await fetch(`${sidecar.url}/api/agent/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectPath: CLEAN_BOARD,
        mode: 'audit',
        provider: 'openai',
        prompt: 'Finish quickly.',
      }),
    })
  ).json();
  const doneJob = await waitFor(async () => {
    const j = (await (await fetch(`${sidecar.url}/api/jobs/${doneStart.jobId}`)).json()).job;
    return j.status !== 'running' ? j : null;
  });
  assert.equal(doneJob.status, 'completed');

  const lateCancel = await fetch(`${sidecar.url}/api/jobs/${doneStart.jobId}/cancel`, {
    method: 'POST',
  });
  assert.equal(lateCancel.status, 409);
  const lateCancelJson = await lateCancel.json();
  assert.equal(lateCancelJson.status, 'completed');
  assert.equal(lateCancelJson.cancelled, false);
  assert.equal(lateCancelJson.job.result.ok, true);
  assert.equal(lateCancelJson.job.events.some((e) => e.type === 'cancelled'), false);

  // 2. Simultaneous release + cancel across multiple rounds stays strictly consistent
  for (let i = 0; i < 6; i++) {
    gate = createDeferred();
    entered = createDeferred();
    const start = await (
      await fetch(`${sidecar.url}/api/agent/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectPath: CLEAN_BOARD,
          mode: 'audit',
          provider: 'openai',
          prompt: `Race round ${i}`,
        }),
      })
    ).json();
    await entered.promise;

    const cancelPromise = fetch(`${sidecar.url}/api/jobs/${start.jobId}/cancel`, {
      method: 'POST',
    });
    gate.resolve();
    const cancelResp = await cancelPromise;
    const cancelBody = await cancelResp.json();
    assert.ok(cancelResp.status === 200 || cancelResp.status === 409, `unexpected status ${cancelResp.status}`);

    const finalJob = await waitFor(async () => {
      const j = (await (await fetch(`${sidecar.url}/api/jobs/${start.jobId}`)).json()).job;
      return j.status !== 'running' ? j : null;
    });
    const types = finalJob.events.map((e) => e.type);
    if (finalJob.status === 'cancelled') {
      assert.equal(cancelResp.status, 200);
      assert.equal(cancelBody.cancelled, true);
      assert.equal(types.filter((x) => x === 'cancelled').length, 1);
      assert.equal(types.includes('done'), false);
      assert.equal(types.includes('error'), false);
      assert.equal(finalJob.result, null);
    } else {
      assert.equal(finalJob.status, 'completed');
      assert.equal(cancelResp.status, 409);
      assert.equal(cancelBody.cancelled, false);
      assert.equal(types.filter((x) => x === 'done').length, 1);
      assert.equal(types.includes('cancelled'), false);
      assert.equal(finalJob.result.ok, true);
    }
  }
});

test('Worker ignores cancel in fix mode and defers cancel until EDA session tool closes', async (t) => {
  const restoreEnv = saveEnv(['OPENAI_API_KEY', 'OPENAI_BASE_URL']);
  let llmCalls = 0;
  const llm = await startMockLlm((_req, res) => {
    llmCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (llmCalls === 1) {
      res.end(
        mockCompletion('', [
          {
            id: 'tc_eda_1',
            type: 'function',
            function: {
              name: 'verify_five_gates',
              arguments: JSON.stringify({ projectPath: CLEAN_BOARD }),
            },
          },
        ]),
      );
      return;
    }
    res.end(
      mockCompletion(
        'Done.\n```json\n{"finalStatus":"AUDIT_COMPLETE","detectedCodes":[],"byteIdentical":true}\n```',
      ),
    );
  });

  process.env.OPENAI_API_KEY = 'mock-openai-test-key';
  process.env.OPENAI_BASE_URL = llm.baseUrl;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-worker-cancel-'));
  const eventLog = path.join(tmpDir, 'lifecycle.log');
  const hookPath = path.join(tmpDir, 'eda-hook.mjs');
  const registryUrl = new URL('../src/tools/registry.ts', import.meta.url).href;

  fs.writeFileSync(
    hookPath,
    [
      "import fs from 'node:fs';",
      `import { getToolByName } from ${JSON.stringify(registryUrl)};`,
      `const logFile = ${JSON.stringify(eventLog)};`,
      'const tool = getToolByName("verify_five_gates");',
      'tool.execute = async () => {',
      '  fs.appendFileSync(logFile, "open\\n");',
      '  await new Promise((r) => setTimeout(r, 250));',
      '  fs.appendFileSync(logFile, "closeSession\\n");',
      '  return { ok: true, mocked: true };',
      '};',
    ].join('\n'),
    'utf8',
  );

  t.after(async () => {
    await llm.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    restoreEnv();
  });

  // 1. Audit worker defers cancel while verify_five_gates (EDA session tool) is running
  const auditWorker = spawnWorkerWithIpc(
    {
      kind: 'agent_chat',
      sourceDir: CLEAN_BOARD,
      mode: 'audit',
      prompt: 'Run gate verify.',
      providerId: 'openai',
    },
    ['--import', pathToFileURL(hookPath).href],
  );

  await waitFor(() => fs.existsSync(eventLog) && fs.readFileSync(eventLog, 'utf8').includes('open'));
  auditWorker.child.send({ type: 'cancel' });

  const auditExit = await auditWorker.exited;
  assert.equal(auditExit.code, WORKER_CANCELLED_EXIT_CODE, `stderr: ${auditExit.stderr}`);
  assert.ok(
    auditWorker.ipcMessages.some((m) => m.type === 'cancel_deferred' && m.activeTool === 'verify_five_gates'),
    `expected cancel_deferred IPC notice, got ${JSON.stringify(auditWorker.ipcMessages)}`,
  );
  const logLines = fs.readFileSync(eventLog, 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(logLines, ['open', 'closeSession']);
  const frameTypes = auditWorker.frames.map((f) => (f.type === 'event' ? f.event.type : f.type));
  assert.ok(frameTypes.includes('cancel_deferred'));
  assert.ok(frameTypes.includes('tool_end'));
  assert.ok(frameTypes.includes('cancelled'));
  assert.equal(frameTypes.includes('done'), false);
  assert.equal(llmCalls, 1, 'Worker must stop before issuing a second LLM turn after EDA cleanup');

  // 2. Fix-mode worker ignores cancel IPC (defense in depth)
  const fixCopy = path.join(tmpDir, 'fix-board');
  copyDirSync(CLEAN_BOARD, fixCopy);
  const fixWorker = spawnWorkerWithIpc({
    kind: 'agent_chat',
    sourceDir: fixCopy,
    mode: 'fix',
    prompt: 'Finish cleanly.',
    providerId: 'openai',
  });
  fixWorker.child.send({ type: 'cancel' });
  const fixExit = await fixWorker.exited;
  assert.equal(fixExit.code, 0, `stderr: ${fixExit.stderr}`);
  const resultFrame = fixWorker.frames.find((f) => f.type === 'result');
  assert.ok(resultFrame);
  assert.equal(resultFrame.result.ok, true);
  assert.equal(resultFrame.result.byteIdenticalToInitial, true);
  assert.equal(fixWorker.frames.some((f) => f.type === 'cancelled'), false);
});
