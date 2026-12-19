import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { startSidecarServer } from '../src/index.ts';

const fakeRunner = {
  getExecutable: () => 'lceda-pro',
  doctor: () => ({ ok: true, value: { endpoint: 'mock', connected: true, bridgeVersion: '4.1.123', versionMatch: true } }),
  modeQuery: () => ({ ok: true, value: { mode: 'HALF_OFFLINE' } }),
  sessionList: () => ({ ok: true, value: [] }),
};

function rawRequest(port, headers, pathName = '/api/health') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function wsUpgrade(port, headers) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        'GET /ws HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      sock.write(lines.join('\r\n'));
    });
    sock.once('data', (d) => {
      resolve(d.toString('utf8').split('\r\n')[0]);
      sock.destroy();
    });
    sock.on('error', reject);
  });
}

test('non-loopback bind requires explicit token', async () => {
  await assert.rejects(() => startSidecarServer({ host: '0.0.0.0', port: 0, runner: fakeRunner, quiet: true }), /token/i);
});

test('opaque origins are rejected without token; no-Origin local flow still works', async () => {
  const sc = await startSidecarServer({ port: 0, runner: fakeRunner, quiet: true });
  try {
    const noOrigin = await rawRequest(sc.port, { Host: `127.0.0.1:${sc.port}` });
    assert.equal(JSON.parse(noOrigin.body).authenticated, true);

    const preview = await rawRequest(sc.port, { Origin: `http://127.0.0.1:${sc.port}` });
    assert.equal(JSON.parse(preview.body).authenticated, true);

    for (const origin of ['null', 'file://', 'app://x', 'capacitor://localhost', 'chrome-extension://abc', 'vscode-webview://abc']) {
      const r = await rawRequest(sc.port, { Origin: origin });
      const j = JSON.parse(r.body);
      assert.equal(j.authenticated, false, origin);
      assert.equal(j.authRequired, true, origin);
      assert.equal(j.lceda, undefined, origin);
      assert.equal(j.providers, undefined, origin);
      const api = await rawRequest(sc.port, { Origin: origin }, '/api/jobs/x');
      assert.equal(api.status, 401, origin);
      assert.match(await wsUpgrade(sc.port, { Origin: origin }), /401/, origin);
    }
  } finally {
    await sc.close();
  }
});

test('opaque origin with matching token is allowed; wrong token is not', async () => {
  const sc = await startSidecarServer({ port: 0, token: 'secret-t', runner: fakeRunner, quiet: true });
  try {
    const ok = await rawRequest(sc.port, { Origin: 'null', 'X-CircuitGuard-Token': 'secret-t' });
    assert.equal(JSON.parse(ok.body).authenticated, true);
    const bad = await rawRequest(sc.port, { Origin: 'null', 'X-CircuitGuard-Token': 'nope' });
    assert.equal(JSON.parse(bad.body).authenticated, false);
    assert.match(await wsUpgrade(sc.port, { Origin: 'null', 'X-CircuitGuard-Token': 'secret-t' }), /101/);
  } finally {
    await sc.close();
  }
});

test('untrusted Host header (DNS rebinding) is rejected; OPTIONS preserved', async () => {
  const sc = await startSidecarServer({ port: 0, runner: fakeRunner, quiet: true });
  try {
    const evil = await rawRequest(sc.port, { Host: `evil.example:${sc.port}` });
    assert.equal(evil.status, 403);
    const wrongPort = await rawRequest(sc.port, { Host: 'localhost:1' });
    assert.equal(wrongPort.status, 403);
    const localhost = await rawRequest(sc.port, { Host: `localhost:${sc.port}` });
    assert.equal(localhost.status, 200);
    const v6 = await rawRequest(sc.port, { Host: `[::1]:${sc.port}` });
    assert.equal(v6.status, 200);
    const opt = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: sc.port, path: '/api/fix', method: 'OPTIONS', headers: { Origin: 'https://pro.lceda.cn' } },
        (res) => { res.resume(); resolve(res.statusCode); },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(opt, 204);
  } finally {
    await sc.close();
  }
});
