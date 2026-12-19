import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SRC_PATH = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext', 'src', 'index.js');
const IFRAME_PATH = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext', 'iframe', 'index.html');

function loadBundle() {
  const srcCode = fs.readFileSync(SRC_PATH, 'utf8');
  const exportNames = [];
  const transformed = srcCode.replace(
    /^export\s+(async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm,
    (_m, asyncKw, fnName) => {
      exportNames.push(fnName);
      return `${asyncKw || ''}function ${fnName}(`;
    },
  );
  assert.ok(exportNames.length > 0, 'No exported functions found in extension src/index.js');
  return [
    'var edaEsbuildExportName = (function () {',
    '"use strict";',
    transformed,
    `return { ${exportNames.join(', ')} };`,
    '})();',
    '',
  ].join('\n');
}

function createFakeTimer() {
  const pending = new Map();
  const scheduled = [];
  const cleared = [];
  return {
    pending,
    scheduled,
    cleared,
    api: {
      setTimeoutTimer: (id, ms, cb) => {
        scheduled.push({ id, ms });
        pending.set(id, cb);
      },
      clearTimeoutTimer: (id) => {
        cleared.push(id);
        pending.delete(id);
      },
    },
    async flush(id) {
      const cb = pending.get(id);
      if (!cb) return;
      pending.delete(id);
      await cb();
    },
  };
}

function createMockEda(overrides = {}) {
  const rpcHandlers = new Map();
  const rpcCounts = new Map();
  const published = [];
  const notices = [];
  const wsClosed = [];
  const crossProbeCalls = [];
  const mouseCalls = [];
  const removeCalls = [];
  const iframeLog = [];
  const timer = createFakeTimer();
  const config = {
    sidecarUrl: 'http://127.0.0.1:18432',
    token: '',
    autoSyncSelection: true,
  };

  const mock = {
    rpcHandlers,
    rpcCounts,
    published,
    notices,
    wsClosed,
    crossProbeCalls,
    mouseCalls,
    removeCalls,
    iframeLog,
    timer,
    config,
    eda: {
      sys_Message: {
        showToastMessage: (msg) => notices.push(msg),
      },
      sys_MessageBus: {
        createPrivateMessageBus: () => {},
        rpcService: (topic, fn) => {
          rpcCounts.set(topic, (rpcCounts.get(topic) || 0) + 1);
          rpcHandlers.set(topic, fn);
        },
        publish: (topic, payload) => published.push({ topic, payload }),
      },
      sys_Storage: {
        getExtensionUserConfig: () => ({ ...config }),
        setExtensionUserConfig: async (_k, next) => {
          Object.assign(config, next);
          return true;
        },
      },
      sys_ClientUrl: {
        request: async () => ({ status: 200, text: async () => JSON.stringify({ ok: true }) }),
      },
      sys_WebSocket: {
        register: () => {},
        close: (id) => wsClosed.push(id),
      },
      sys_Timer: timer.api,
      sys_IFrame: {
        showIFrame: async () => false,
        openIFrame: async (...args) => {
          iframeLog.push(['open', ...args]);
          return true;
        },
        closeIFrame: async (id) => {
          iframeLog.push(['close', id]);
          return true;
        },
      },
      dmt_Project: {
        getCurrentProjectInfo: async () => ({ uuid: 'p1', friendlyName: 'Demo' }),
      },
      dmt_Schematic: {
        getAllSchematicPagesInfo: async () => [{ uuid: 's1', name: 'Sch1' }],
      },
      dmt_Pcb: {
        getAllPcbsInfo: async () => [{ uuid: 'b1', name: 'Pcb1' }],
      },
      dmt_EditorControl: {
        openDocument: async (uuid) => `tab-${uuid}`,
        waitForDocumentReady: async () => true,
        activateDocument: async () => true,
        zoomToSelectedPrimitives: async () => true,
      },
      pcb_SelectControl: {
        getAllSelectedPrimitives: async () => [],
      },
      pcb_Event: {
        addCrossProbeSelectEventListener: (id, cb) => {
          crossProbeCalls.push({ id, cb });
        },
        addMouseEventListener: (id, type, cb, onlyOnce) => {
          mouseCalls.push({ id, type, cb, onlyOnce });
        },
        removeEventListener: (id) => {
          removeCalls.push(id);
        },
      },
      ...overrides,
    },
  };
  return mock;
}

function createSandbox(eda) {
  const sandbox = { eda, console, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  return sandbox;
}

test('Static bundle compatibility: exports and v0.2.5 notice intact', () => {
  const bundle = loadBundle();
  assert.equal(bundle.includes('v0.2.1'), false);
  assert.equal(bundle.includes('v0.2.3'), false);
  assert.ok(bundle.includes('请在扩展管理器重新导入 v0.2.5 扩展。'));

  const mock = createMockEda();
  const sandbox = createSandbox(mock.eda);
  vm.runInContext(bundle, sandbox);
  const ext = sandbox.edaEsbuildExportName;
  for (const name of [
    'classifyExternalError',
    'ensureInitialized',
    'activate',
    'deactivate',
    'openAssistantPanel',
    'quickAuditHighlight',
    'clearCanvasHighlights',
    'showAbout',
  ]) {
    assert.equal(typeof ext[name], 'function', `Missing export ${name}`);
  }
});

test('Sync init idempotency: stale __CG_EXT_RPC_READY__, bus swap, re-eval, and deactivate', () => {
  const bundle = loadBundle();
  const mock1 = createMockEda();
  const sandbox = createSandbox(mock1.eda);
  sandbox.__CG_EXT_RPC_READY__ = true; // Leftover flag from older version

  vm.runInContext(bundle, sandbox);
  sandbox.edaEsbuildExportName.activate();
  assert.equal(sandbox.__CG_EXT_RPC_READY__, true);
  assert.equal(mock1.rpcHandlers.size, 10);
  assert.equal(mock1.rpcCounts.get('cg:getConfig'), 1);

  // Re-evaluate on same messageBus -> zero duplicate registrations
  vm.runInContext(bundle, sandbox);
  sandbox.edaEsbuildExportName.ensureInitialized();
  assert.equal(mock1.rpcCounts.get('cg:getConfig'), 1);

  // Swap sys_MessageBus -> re-registers cleanly
  const mock2 = createMockEda();
  mock1.eda.sys_MessageBus = mock2.eda.sys_MessageBus;
  sandbox.edaEsbuildExportName.ensureInitialized();
  assert.equal(mock2.rpcHandlers.size, 10);
  assert.equal(mock2.rpcCounts.get('cg:probeSidecar'), 1);

  // deactivate resets ready flag and allows clean re-activation
  sandbox.edaEsbuildExportName.deactivate();
  assert.equal(sandbox.__CG_EXT_RPC_READY__, false);
  sandbox.edaEsbuildExportName.activate();
  assert.equal(sandbox.__CG_EXT_RPC_READY__, true);
  assert.equal(mock2.rpcCounts.get('cg:probeSidecar'), 2);
});

test('Sync rpcService partial failure does not poison ready state and retry registers only missing topics', () => {
  const bundle = loadBundle();
  let failOnce = true;
  const mock = createMockEda();
  const origRpcService = mock.eda.sys_MessageBus.rpcService;
  mock.eda.sys_MessageBus.rpcService = (topic, fn) => {
    if (topic === 'cg:probeSidecar' && failOnce) {
      failOnce = false;
      mock.rpcCounts.set(topic, (mock.rpcCounts.get(topic) || 0) + 1);
      throw new Error('bus temporarily unavailable');
    }
    return origRpcService(topic, fn);
  };

  const sandbox = createSandbox(mock.eda);
  vm.runInContext(bundle, sandbox);
  const ext = sandbox.edaEsbuildExportName;

  assert.throws(() => ext.activate(), /bus temporarily unavailable/);
  assert.equal(sandbox.__CG_EXT_RPC_READY__, false);
  assert.equal(mock.rpcHandlers.has('cg:getConfig'), true);
  assert.equal(mock.rpcHandlers.has('cg:probeSidecar'), false);

  ext.ensureInitialized();
  assert.equal(sandbox.__CG_EXT_RPC_READY__, true);
  assert.equal(mock.rpcHandlers.size, 10);
  assert.equal(mock.rpcCounts.get('cg:getConfig'), 1);
  assert.equal(mock.rpcCounts.get('cg:probeSidecar'), 2);
});

test('Panel close-and-reopen recovers via closeIFrame + retry and deduplicates concurrent opens', async () => {
  const bundle = loadBundle();
  let openAttempt = 0;
  const mock = createMockEda();
  mock.eda.sys_IFrame = {
    showIFrame: async () => {
      if (openAttempt === 0) return false;
      throw new Error('stale iframe handle');
    },
    openIFrame: async (...args) => {
      openAttempt += 1;
      mock.iframeLog.push(['open', openAttempt, args[3]]);
      if (openAttempt === 1) return false;
      if (openAttempt === 3) throw new Error('already registered');
      return true;
    },
    closeIFrame: async (id) => {
      mock.iframeLog.push(['close', id]);
      return true;
    },
  };

  const sandbox = createSandbox(mock.eda);
  vm.runInContext(bundle, sandbox);
  const ext = sandbox.edaEsbuildExportName;

  assert.equal(await ext.openAssistantPanel(), true);
  assert.equal(openAttempt, 2);
  assert.equal(mock.notices.length, 0);

  assert.equal(await ext.openAssistantPanel(), true);
  assert.equal(openAttempt, 4);
  assert.equal(mock.notices.length, 0);

  let releaseOpen;
  let concurrentOpens = 0;
  mock.eda.sys_IFrame.showIFrame = async () => false;
  mock.eda.sys_IFrame.openIFrame = () =>
    new Promise((resolve) => {
      concurrentOpens += 1;
      releaseOpen = () => resolve(true);
    });
  const pA = ext.openAssistantPanel();
  const pB = ext.openAssistantPanel();
  await new Promise((r) => setImmediate(r));
  assert.equal(concurrentOpens, 1);
  releaseOpen();
  assert.deepEqual(await Promise.all([pA, pB]), [true, true]);

  mock.eda.sys_IFrame = {
    showIFrame: async () => false,
    openIFrame: async () => false,
  };
  assert.equal(await ext.openAssistantPanel(), false);
  assert.ok(mock.notices.some((m) => m.includes('v0.2.5')));
});

test('PCB normal click debounces via eda.sys_Timer, ignores mousemove, reads selected designators, and honors autoSyncSelection', async () => {
  const bundle = loadBundle();
  let selectedPrims = [{ getState_Designator: () => 'U3' }];
  let selectQueryCount = 0;
  const mock = createMockEda({
    pcb_SelectControl: {
      getAllSelectedPrimitives: async () => {
        selectQueryCount += 1;
        return selectedPrims;
      },
    },
  });

  const sandbox = createSandbox(mock.eda);
  vm.runInContext(bundle, sandbox);
  const ext = sandbox.edaEsbuildExportName;
  ext.activate();

  // Exact addMouseEventListener signature
  assert.equal(mock.mouseCalls.length, 1);
  assert.equal(mock.mouseCalls[0].id, 'cg_pcb_mouse');
  assert.equal(mock.mouseCalls[0].type, 'all');
  assert.equal(mock.mouseCalls[0].onlyOnce, false);
  const mouseCb = mock.mouseCalls[0].cb;

  // High-frequency non-click events never schedule timer or query selection
  for (let i = 0; i < 30; i += 1) {
    mouseCb('mousemove', [{ getState_Designator: () => 'R1' }]);
  }
  mouseCb('hover', [{ getState_Designator: () => 'R1' }]);
  mouseCb('wheel', []);
  mouseCb('mousedown', [{ getState_Designator: () => 'R1' }]);
  assert.equal(mock.timer.scheduled.length, 0);
  assert.equal(selectQueryCount, 0);

  // Rapid clicks within debounce window collapse to a single query for latest selection
  selectedPrims = [{ getState_Designator: () => 'C2' }];
  mouseCb('selected', [{ getState_Designator: () => 'U1' }]);
  mouseCb('mouseup', [{ getState_Designator: () => 'C2' }]);
  assert.equal(mock.timer.scheduled.length, 2);
  assert.equal(mock.timer.cleared.includes('cg_pcb_select_debounce'), true);
  assert.equal(selectQueryCount, 0);

  await mock.timer.flush('cg_pcb_select_debounce');
  assert.equal(selectQueryCount, 1);
  assert.equal(mock.published.length, 1);
  assert.equal(mock.published[0].topic, 'cg:canvas_selected');
  assert.deepEqual([...mock.published[0].payload.designators], ['C2']);
  assert.doesNotThrow(() => JSON.stringify(mock.published[0].payload));

  // Empty selection publishes nothing
  selectedPrims = [];
  mouseCb('selected', []);
  await mock.timer.flush('cg_pcb_select_debounce');
  assert.equal(selectQueryCount, 2);
  assert.equal(mock.published.length, 1);

  // Fallback to hit primitives array when getAllSelectedPrimitives rejects
  mock.eda.pcb_SelectControl.getAllSelectedPrimitives = async () => {
    throw new Error('select API unavailable');
  };
  mouseCb('selected', [{ getState_Designator: () => 'J1' }]);
  await mock.timer.flush('cg_pcb_select_debounce');
  assert.equal(mock.published.length, 2);
  assert.deepEqual([...mock.published[1].payload.designators], ['J1']);

  // Disabling autoSyncSelection suppresses timer, query, and publish
  mock.config.autoSyncSelection = false;
  const scheduledBefore = mock.timer.scheduled.length;
  mouseCb('selected', [{ getState_Designator: () => 'U3' }]);
  assert.equal(mock.timer.scheduled.length, scheduledBefore);
  assert.equal(mock.published.length, 2);

  // deactivate cleans up listeners and timer; retained callback & late timer do not leak
  mock.config.autoSyncSelection = true;
  mouseCb('selected', [{ getState_Designator: () => 'U3' }]);
  const staleTimerCb = mock.timer.pending.get('cg_pcb_select_debounce');
  assert.ok(staleTimerCb);
  ext.deactivate();
  assert.equal(mock.removeCalls.includes('cg_cross_probe'), true);
  assert.equal(mock.removeCalls.includes('cg_pcb_mouse'), true);
  assert.equal(mock.timer.pending.size, 0);
  await staleTimerCb();
  mouseCb('selected', [{ getState_Designator: () => 'U3' }]);
  assert.equal(mock.published.length, 2);
});

test('PCB cross-probe listener attaches lazily, resolves real designators, deduplicates, and avoids leaks', async () => {
  const bundle = loadBundle();
  const compMap = new Map([
    ['pid_u1', { getState_PrimitiveId: () => 'pid_u1', getState_Designator: () => 'U1' }],
    ['pid_c2', { getState_PrimitiveId: () => 'pid_c2', getState_Designator: () => 'C2' }],
  ]);

  const mock = createMockEda({
    pcb_Event: undefined,
    pcb_PrimitiveComponent: {
      get: async (id) => compMap.get(id) || null,
      getAll: async () => Array.from(compMap.values()),
    },
  });

  const sandbox = createSandbox(mock.eda);
  vm.runInContext(bundle, sandbox);
  const ext = sandbox.edaEsbuildExportName;

  // Cold start without pcb_Event still initializes RPC cleanly
  ext.activate();
  assert.equal(sandbox.__CG_EXT_RPC_READY__, true);

  // Later pcb_Event becomes available
  mock.eda.pcb_Event = {
    addCrossProbeSelectEventListener: (id, cb) => mock.crossProbeCalls.push({ id, cb }),
    addMouseEventListener: (id, type, cb, onlyOnce) => mock.mouseCalls.push({ id, type, cb, onlyOnce }),
    removeEventListener: (id) => mock.removeCalls.push(id),
  };
  await mock.rpcHandlers.get('cg:getEditorContext')();
  assert.equal(mock.crossProbeCalls.length, 1);
  assert.equal(mock.mouseCalls.length, 1);

  // Re-eval does not duplicate registrations
  vm.runInContext(bundle, sandbox);
  sandbox.edaEsbuildExportName.ensureInitialized();
  assert.equal(mock.crossProbeCalls.length, 1);
  assert.equal(mock.mouseCalls.length, 1);

  const cb = mock.crossProbeCalls[0].cb;
  const circular = { getState_Designator: () => 'U3' };
  circular.self = circular;
  await cb({ components: [circular, 'pid_c2', 'C2', 'unknown'], nets: ['VBUS', 'GND'] });
  assert.equal(mock.published.length, 1);
  assert.deepEqual([...mock.published[0].payload.designators], ['U3', 'C2']);
  assert.deepEqual([...mock.published[0].payload.nets], ['VBUS', 'GND']);
  assert.doesNotThrow(() => JSON.stringify(mock.published[0].payload));

  // Switching pcb_Event removes old listeners and makes old callback inert
  const oldRemoved = [];
  const oldEvent = mock.eda.pcb_Event;
  oldEvent.removeEventListener = (id) => oldRemoved.push(id);
  mock.eda.pcb_Event = {
    addCrossProbeSelectEventListener: (id, fn) => mock.crossProbeCalls.push({ id, cb: fn }),
    addMouseEventListener: (id, type, fn, onlyOnce) => mock.mouseCalls.push({ id, type, cb: fn, onlyOnce }),
    removeEventListener: (id) => mock.removeCalls.push(id),
  };
  await mock.rpcHandlers.get('cg:focusFinding')({ domain: 'pcb', designators: ['U1'] });
  assert.deepEqual(oldRemoved, ['cg_cross_probe', 'cg_pcb_mouse']);
  await cb({ components: ['pid_u1'], nets: [] });
  assert.equal(mock.published.length, 1);
});

test('iframe ignores cg:canvas_selected when autoSyncSelection is disabled and queries when enabled', async () => {
  const html = fs.readFileSync(IFRAME_PATH, 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/i);
  assert.ok(scriptMatch, 'iframe inline script not found');

  async function runIframeScenario(autoSyncSelection) {
    const subscribers = new Map();
    const rpcCalls = [];
    const elements = new Map();
    const makeEl = (id) => {
      if (!elements.has(id)) {
        elements.set(id, {
          id,
          value: id === 'cfg-url' ? 'http://127.0.0.1:18432' : '',
          checked: false,
          textContent: '',
          innerHTML: '',
          disabled: false,
          selectedOptions: [],
          classList: {
            add: () => {},
            remove: () => {},
            toggle: () => {},
          },
          addEventListener: () => {},
          prepend: () => {},
          appendChild: () => {},
          querySelectorAll: () => [],
        });
      }
      return elements.get(id);
    };

    const eda = {
      sys_MessageBus: {
        subscribe: (topic, fn) => subscribers.set(topic, fn),
        rpcCall: async (topic, payload) => {
          rpcCalls.push({ topic, payload });
          if (topic === 'cg:getConfig') {
            return {
              sidecarUrl: 'http://127.0.0.1:18432',
              token: '',
              safeCopyMode: true,
              autoSyncSelection,
            };
          }
          if (topic === 'cg:probeSidecar') {
            return { state: 'READY', health: { lceda: { connected: true, mode: 'HALF_OFFLINE' }, providers: [] } };
          }
          if (topic === 'cg:getEditorContext') {
            return {
              currentProject: { friendlyName: 'Demo' },
              sessions: [{ sessionId: 's1', origin: 'user', title: 'Demo', projectDir: '/tmp/demo' }],
              demoProjects: [],
              matchedSession: { sessionId: 's1', projectDir: '/tmp/demo' },
            };
          }
          if (topic === 'cg:sidecarFetch') {
            return { ok: true, status: 200, data: { ok: false, error: 'mocked' } };
          }
          return { ok: true };
        },
      },
    };

    const projectSelect = makeEl('project-select');
    projectSelect.value = '/tmp/demo';
    projectSelect.selectedOptions = [{ getAttribute: () => 's1' }];

    const sandbox = {
      eda,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      window: { location: { origin: 'http://127.0.0.1:18432' } },
      document: {
        getElementById: (id) => makeEl(id),
        querySelectorAll: () => [],
        createElement: () => makeEl(`dyn-${elements.size}`),
      },
      localStorage: { getItem: () => null, setItem: () => {} },
      alert: () => {},
    };
    sandbox.window.parent = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(scriptMatch[1], sandbox);

    // Wait for async iframe startup (getConfig -> probeSidecar -> getEditorContext)
    await new Promise((r) => setTimeout(r, 20));
    const sub = subscribers.get('cg:canvas_selected');
    assert.equal(typeof sub, 'function', 'iframe must subscribe to cg:canvas_selected');

    sub({ designators: ['U3'], nets: [] });
    await new Promise((r) => setTimeout(r, 20));
    return rpcCalls.filter((c) => c.topic === 'cg:sidecarFetch' && c.payload?.path === '/api/component-lookup');
  }

  const disabledLookups = await runIframeScenario(false);
  assert.equal(disabledLookups.length, 0);

  const enabledLookups = await runIframeScenario(true);
  assert.equal(enabledLookups.length, 1);
  assert.equal(enabledLookups[0].payload.body.designator, 'U3');
});

test('showIFrame true requires a live panel acknowledgement when supported', async () => {
  for (const alive of [true, false]) {
    const mock = createMockEda();
    const bus = mock.eda.sys_MessageBus;
    let handler, cancelled = 0;
    bus.subscribe = (topic, cb) => { assert.equal(topic, 'cg:panel_ack'); handler = cb; return { cancel: () => cancelled++ }; };
    bus.publish = (topic, payload) => { if (topic === 'cg:panel_probe' && alive) handler({ nonce: payload.nonce }); };
    mock.eda.sys_IFrame.showIFrame = async () => true;
    const sandbox = createSandbox(mock.eda);
    vm.runInContext(loadBundle(), sandbox);
    const pending = sandbox.edaEsbuildExportName.openAssistantPanel();
    await new Promise(r => setImmediate(r));
    if (!alive) {
      const timerId = [...mock.timer.pending.keys()].find(id => id.startsWith('cg_panel_probe_'));
      assert.ok(timerId);
      await mock.timer.flush(timerId);
    }
    assert.equal(await pending, true);
    assert.equal(cancelled, 1);
    assert.equal(mock.iframeLog.filter(x => x[0] === 'open').length, alive ? 0 : 1);
  }
});
