import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext', 'iframe', 'index.html');
const INDEX_HTML = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

function extractInlineScript(html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/i);
  assert.ok(match, 'iframe/index.html must contain an inline <script> block');
  return match[1];
}

function createFakeClock(startMs = 1_700_000_000_000) {
  let now = startMs;
  let nextId = 1;
  const timers = new Map();

  const flushMicrotasks = async (rounds = 40) => {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  };

  const api = {
    now: () => now,
    setTimeout: (fn, ms = 0, ...args) => {
      const id = nextId++;
      timers.set(id, {
        id,
        fn,
        args,
        at: now + Math.max(0, Number(ms) || 0),
        interval: null,
      });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: (fn, ms = 0, ...args) => {
      const step = Math.max(1, Number(ms) || 1);
      const id = nextId++;
      timers.set(id, {
        id,
        fn,
        args,
        at: now + step,
        interval: step,
      });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    activeCount: () => timers.size,
    flushMicrotasks,
    advanceBy: async (deltaMs) => {
      const target = now + deltaMs;
      let guard = 0;
      await flushMicrotasks();
      while (true) {
        if (++guard > 2000) {
          throw new Error('FakeClock exceeded max iterations while advancing timers');
        }
        let nextTimer = null;
        for (const t of timers.values()) {
          if (t.at <= target && (!nextTimer || t.at < nextTimer.at || (t.at === nextTimer.at && t.id < nextTimer.id))) {
            nextTimer = t;
          }
        }
        if (!nextTimer) break;
        now = nextTimer.at;
        if (nextTimer.interval === null) {
          timers.delete(nextTimer.id);
        } else {
          nextTimer.at = now + nextTimer.interval;
        }
        nextTimer.fn(...nextTimer.args);
        await flushMicrotasks();
      }
      now = target;
      await flushMicrotasks();
    },
  };
  return api;
}

class FakeClassList {
  constructor(initial = []) {
    this._set = new Set(initial.filter(Boolean));
  }
  add(...names) {
    for (const n of names) if (n) this._set.add(n);
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
  }
  contains(name) {
    return this._set.has(name);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) this._set.add(name);
    else this._set.delete(name);
    return Boolean(force);
  }
  setFromString(str) {
    this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
  }
  toString() {
    return Array.from(this._set).join(' ');
  }
}

function parseAttributes(rawAttrs) {
  const attrs = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(rawAttrs || ''))) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

class FakeElement {
  constructor(tag, attrs = {}, doc = null) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.doc = doc;
    this.attrs = { ...attrs };
    this.id = attrs.id || '';
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = v;
      }
    }
    this.classList = new FakeClassList((attrs.class || '').split(/\s+/));
    this.children = [];
    this.listeners = new Map();
    this._textContent = '';
    this._innerHTML = '';
    this.value = attrs.value ?? '';
    this.checked = 'checked' in attrs;
    this.disabled = 'disabled' in attrs;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.scrolledCount = 0;
  }

  get className() {
    return this.classList.toString();
  }
  set className(val) {
    this.classList.setFromString(val);
  }

  get textContent() {
    return this._textContent;
  }
  set textContent(val) {
    this._textContent = String(val ?? '');
    this._innerHTML = '';
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(val) {
    const html = String(val ?? '');
    this._innerHTML = html;
    this._textContent = html.replace(/<[^>]+>/g, '');
    if (this.doc && this.id) {
      this.doc.unregisterDynamicDescendants(this);
    }
    this.children = [];
    // Parse nested elements with id attributes (e.g. dynamically rendered retry/close buttons) and <option> tags
    if (this.tagName === 'SELECT') {
      const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let m;
      while ((m = optRe.exec(html))) {
        const attrs = parseAttributes(m[1]);
        const opt = new FakeElement('option', attrs, this.doc);
        opt.textContent = m[2].replace(/<[^>]+>/g, '');
        this.children.push(opt);
      }
      if (this.children.length > 0 && !this.children.some((o) => o.value === this.value)) {
        this.value = this.children[0].value;
      }
      return;
    }
    const idRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*\bid=["'][^"']+["'][^>]*)>/gi;
    let m;
    while ((m = idRe.exec(html))) {
      const tag = m[1];
      const attrs = parseAttributes(m[2]);
      const child = new FakeElement(tag, attrs, this.doc);
      const rest = html.slice(m.index + m[0].length);
      const closeIdx = rest.toLowerCase().indexOf(`</${tag.toLowerCase()}>`);
      if (closeIdx !== -1) {
        child._textContent = rest.slice(0, closeIdx).replace(/<[^>]+>/g, '');
      }
      this.children.push(child);
      if (this.doc && child.id) {
        this.doc.registerDynamic(child, this);
      }
    }
  }

  get options() {
    return this.children;
  }

  get selectedOptions() {
    const match = this.children.find((o) => o.value === this.value);
    return match ? [match] : [];
  }

  getAttribute(name) {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, val) {
    this.attrs[name] = String(val);
    if (name === 'id') this.id = String(val);
    if (name === 'class') this.className = String(val);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }

  appendChild(child) {
    this.children.push(child);
    if (child.id && this.doc) this.doc.registerDynamic(child, this);
    return child;
  }

  prepend(child) {
    this.children.unshift(child);
    if (child.id && this.doc) this.doc.registerDynamic(child, this);
  }

  scrollIntoView() {
    this.scrolledCount += 1;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  click() {
    if (this.disabled) return;
    for (const fn of this.listeners.get('click') || []) {
      fn({ target: this, currentTarget: this, preventDefault() {} });
    }
  }

  dispatch(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) {
      fn({ target: this, currentTarget: this, ...event });
    }
  }

  querySelectorAll() {
    return [];
  }
}

function createFakeDocument(html) {
  const byId = new Map();
  const dynamicOwners = new Map();
  const allElements = [];

  const doc = {
    registerDynamic(el, owner) {
      byId.set(el.id, el);
      if (!dynamicOwners.has(owner)) dynamicOwners.set(owner, []);
      dynamicOwners.get(owner).push(el.id);
    },
    unregisterDynamicDescendants(owner) {
      const ids = dynamicOwners.get(owner);
      if (!ids) return;
      for (const id of ids) byId.delete(id);
      dynamicOwners.delete(owner);
    },
    createElement(tag) {
      return new FakeElement(tag, {}, doc);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelectorAll(selector) {
      if (selector === '.tab-btn') {
        return allElements.filter((e) => e.classList.contains('tab-btn'));
      }
      if (selector === '.tab-pane') {
        return allElements.filter((e) => e.classList.contains('tab-pane'));
      }
      if (selector === '.filter-chip[data-sev]') {
        return allElements.filter((e) => e.classList.contains('filter-chip') && e.getAttribute('data-sev') !== null);
      }
      if (selector === '.quick-prompt') {
        return allElements.filter((e) => e.classList.contains('quick-prompt'));
      }
      return [];
    },
  };

  const bodyMatch = html.match(/<body>([\s\S]*?)<script>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : html;
  const tagRe = /<(div|header|section|nav|main|button|select|option|input|textarea|span|strong|tbody|article)\b([^>]*)>/gi;
  let m;
  let currentSelect = null;
  while ((m = tagRe.exec(bodyHtml))) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttributes(m[2]);
    const el = new FakeElement(tag, attrs, doc);
    allElements.push(el);
    if (el.id) byId.set(el.id, el);
    if (tag === 'select') {
      currentSelect = el;
    } else if (tag === 'option' && currentSelect) {
      currentSelect.children.push(el);
      if ('selected' in attrs || !currentSelect.value) {
        currentSelect.value = el.value;
      }
    }
  }
  return doc;
}

function createPanelHarness(options = {}) {
  const clock = createFakeClock();
  const doc = createFakeDocument(INDEX_HTML);
  const windowListeners = new Map();
  const alerts = [];
  const storage = new Map();
  const scriptCode = extractInlineScript(INDEX_HTML);

  const windowObj = {
    location: { origin: options.origin || 'http://127.0.0.1:18432' },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatchEvent: (type, ev = {}) => {
      for (const fn of windowListeners.get(type) || []) fn(ev);
    },
    parent: null,
  };
  if (options.eda) {
    windowObj.eda = options.eda;
  }

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.closed = false;
      options.onWebSocket?.(this);
    }
    close() {
      this.closed = true;
    }
  }

  const sandbox = {
    window: windowObj,
    document: doc,
    console,
    alert: (msg) => alerts.push(String(msg)),
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    fetch: options.fetch || (async () => { throw new Error('Unexpected fetch in test'); }),
    WebSocket: options.WebSocket || FakeWebSocket,
    AbortController: globalThis.AbortController,
    URL,
    Date: class extends Date {
      constructor(...args) {
        if (args.length === 0) super(clock.now());
        else super(...args);
      }
      static now() {
        return clock.now();
      }
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  };
  if (options.eda) {
    sandbox.eda = options.eda;
  }
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  const runScript = () => vm.runInContext(scriptCode, ctx, { filename: 'iframe/index.html' });
  runScript();

  return {
    clock,
    doc,
    window: windowObj,
    alerts,
    storage,
    sandbox,
    runScript,
    el: (id) => doc.getElementById(id),
    activeTab: () =>
      doc
        .querySelectorAll('.tab-pane')
        .find((p) => p.classList.contains('active'))
        ?.id || '',
    chatMessages: () => doc.getElementById('chat-feed').children.map((c) => ({ cls: c.className, text: c.textContent })),
    timelineLines: () => doc.getElementById('gate-timeline').innerHTML,
  };
}

function createMockBus(rpcImpl) {
  const subscribers = new Map();
  const subscribeCalls = [];
  const cancelCalls = [];

  const bus = {
    rpcCall: (topic, payload) => rpcImpl(topic, payload),
    subscribe: (topic, fn) => {
      subscribeCalls.push(topic);
      if (!subscribers.has(topic)) subscribers.set(topic, []);
      subscribers.get(topic).push(fn);
      return {
        cancel: () => {
          cancelCalls.push(topic);
          const list = subscribers.get(topic) || [];
          const idx = list.indexOf(fn);
          if (idx !== -1) list.splice(idx, 1);
        },
      };
    },
    publish: (topic, payload) => {
      for (const fn of [...(subscribers.get(topic) || [])]) {
        fn(payload);
      }
    },
    subscribeCalls,
    cancelCalls,
    subscriberCount: (topic) => (subscribers.get(topic) || []).length,
  };
  return bus;
}

function makeReadyHealth() {
  return {
    ok: true,
    authRequired: false,
    authenticated: true,
    lceda: { connected: true, mode: 'HALF_OFFLINE' },
    recommendedProvider: 'openai',
    providers: [
      { id: 'openai', vendorName: 'OpenAI', status: 'DIRECT_READY', via: 'direct', defaultModel: 'gpt-4.1-mini' },
    ],
  };
}

function makeEditorContext() {
  return {
    currentProject: { friendlyName: 'DemoBoard' },
    sessions: [
      { sessionId: 'sid-1', origin: 'user', title: 'DemoBoard', projectDir: 'C:/demo/board' },
    ],
    demoProjects: [],
    matchedSession: { sessionId: 'sid-1', projectDir: 'C:/demo/board' },
  };
}

test('Static panel HTML preserves preview invariants and has no external CDN refs', () => {
  assert.ok(INDEX_HTML.includes('CircuitGuard AI'));
  assert.ok(INDEX_HTML.includes('tab-agent'));
  assert.ok(INDEX_HTML.includes('tab-gates'));
  assert.ok(INDEX_HTML.includes('non45SegmentCount'));
  assert.ok(INDEX_HTML.includes('res.configured === false'));
  assert.ok(INDEX_HTML.includes('agent-progress-card'));
  assert.ok(INDEX_HTML.includes('btn-cancel-agent'));
  assert.ok(INDEX_HTML.includes('fix-progress-card'));
  assert.equal(/<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i.test(INDEX_HTML), false);
});

test('Cold start cg:getConfig hang retries finitely, shows timeout banner, and recovers on manual retry', async () => {
  let getConfigCalls = 0;
  let hostReady = false;
  const bus = createMockBus(async (topic) => {
    if (topic === 'cg:getConfig') {
      getConfigCalls++;
      if (!hostReady) return await new Promise(() => {}); // hang forever
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') {
      return { state: 'READY', health: makeReadyHealth() };
    }
    if (topic === 'cg:getEditorContext') {
      return makeEditorContext();
    }
    if (topic === 'cg:connectWs') return { ok: true };
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  // Attempt 1 (4s) + backoff (0.8s) + Attempt 2 (4s) + backoff (1.6s) + Attempt 3 (4s) = 14.4s
  await ui.clock.advanceBy(15_000);
  assert.equal(getConfigCalls, 3, 'Should perform finite retries (3 total attempts) when cg:getConfig hangs');
  assert.equal(ui.el('conn-text').textContent, '配置超时');
  assert.equal(ui.el('diag-banner').classList.contains('hidden'), false);
  assert.ok(ui.el('diag-banner').innerHTML.includes('读取扩展配置超时'));
  const retryBtn = ui.el('btn-retry-probe');
  assert.ok(retryBtn, 'Timeout banner must expose manual retry button');

  // Extra idle time must NOT trigger infinite retries
  await ui.clock.advanceBy(30_000);
  assert.equal(getConfigCalls, 3);

  // Host recovers -> manual retry completes startup cleanly
  hostReady = true;
  retryBtn.click();
  await ui.clock.advanceBy(50);
  assert.equal(getConfigCalls, 4);
  assert.equal(ui.el('conn-text').textContent, '引擎+EDA就绪');
  assert.equal(ui.el('diag-banner').classList.contains('hidden'), true);
  assert.equal(ui.el('project-select').value, 'C:/demo/board');
});

test('Hung probeSidecar times out finitely, manual refresh cancels stale retry, and hung getEditorContext surfaces warning', async () => {
  let probeCalls = 0;
  let probeMode = 'hang';
  let ctxCalls = 0;
  let ctxMode = 'hang';
  const bus = createMockBus(async (topic) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') {
      probeCalls++;
      if (probeMode === 'hang') return await new Promise(() => {});
      return { state: 'READY', health: makeReadyHealth() };
    }
    if (topic === 'cg:getEditorContext') {
      ctxCalls++;
      if (ctxMode === 'hang') return await new Promise(() => {});
      return makeEditorContext();
    }
    if (topic === 'cg:connectWs') return { ok: true };
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  // Exhaust 3 probe attempts: 8s + 0.8s + 8s + 1.6s + 8s = 26.4s
  await ui.clock.advanceBy(27_000);
  assert.equal(probeCalls, 3);
  assert.equal(ui.el('conn-text').textContent, '检测超时');
  assert.ok(ui.el('diag-banner').innerHTML.includes('检测 Sidecar 连接超时'));

  // Start another refresh while hung, then immediately click manual refresh once probe recovers
  ui.el('btn-retry-probe').click();
  await ui.clock.advanceBy(100);
  assert.equal(probeCalls, 4);
  probeMode = 'ready';
  ui.el('btn-refresh-ctx').click();
  // Context hangs for 2 attempts: 8s + 0.8s + 8s = 16.8s
  await ui.clock.advanceBy(17_500);
  assert.equal(probeCalls, 5);
  assert.equal(ui.el('conn-text').textContent, '引擎+EDA就绪');
  assert.equal(ctxCalls, 2);
  assert.ok(ui.el('diag-banner').innerHTML.includes('刷新工程列表失败'));
  assert.ok(ui.el('project-select').innerHTML.includes('获取工程列表超时'));

  // Recover context on manual retry
  ctxMode = 'ready';
  ui.el('btn-retry-probe').click();
  await ui.clock.advanceBy(50);
  assert.equal(ui.el('project-select').value, 'C:/demo/board');
  assert.equal(ui.el('diag-banner').classList.contains('hidden'), true);
});

test('MessageBus subscriptions do not duplicate on re-evaluation and cancel cleanly on pagehide', async () => {
  let lookupCalls = 0;
  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') {
      return { state: 'READY', health: makeReadyHealth() };
    }
    if (topic === 'cg:getEditorContext') {
      return makeEditorContext();
    }
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch' && payload?.path === '/api/component-lookup') {
      lookupCalls++;
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          component: { designator: payload.body.designator, mpn: 'LM1117', packageName: 'SOT-223', lcscPart: 'C6186' },
          spec: { specStatus: 'VERIFIED', ratedVoltageV: 15 },
          liveSmt: { stockNum: 5000, componentModel: 'LM1117-3.3', paramTextAll: '3.3V' },
          connectedNets: ['VIN', '3V3'],
        },
      };
    }
    throw new Error(`Unexpected RPC: ${topic} ${JSON.stringify(payload)}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);
  assert.deepEqual(bus.subscribeCalls, ['cg:ws_event', 'cg:canvas_selected', 'cg:ui_command', 'cg:panel_probe']);

  // Re-evaluate inline script in same window context
  ui.runScript();
  await ui.clock.advanceBy(50);
  assert.equal(bus.subscribeCalls.length, 4, 'Must not register duplicate MessageBus subscriptions');
  assert.equal(bus.subscriberCount('cg:canvas_selected'), 1);

  // Switch away to AI tab and fire canvas_selected once
  ui.doc.querySelectorAll('.tab-btn').find((b) => b.getAttribute('data-tab') === 'agent').click();
  assert.equal(ui.activeTab(), 'tab-agent');

  bus.publish('cg:canvas_selected', { designators: ['U1'] });
  await ui.clock.advanceBy(50);
  assert.equal(lookupCalls, 2, 'cg:canvas_selected with LCSC part must run local then live SMT lookup');
  assert.equal(ui.activeTab(), 'tab-audit', 'cg:canvas_selected must switch back to audit tab');
  assert.equal(ui.el('comp-inspector').classList.contains('hidden'), false);
  assert.ok(ui.el('comp-inspector').innerHTML.includes('U1'));
  assert.ok(ui.el('comp-live-smt').textContent.includes('5000'));
  assert.ok(ui.el('comp-inspector').scrolledCount >= 1);

  // Unload cancels all 3 subscriptions
  ui.window.dispatchEvent('pagehide', { persisted: false });
  assert.deepEqual(bus.cancelCalls.sort(), ['cg:canvas_selected', 'cg:panel_probe', 'cg:ui_command', 'cg:ws_event']);
  assert.equal(bus.subscriberCount('cg:canvas_selected'), 0);
});

test('cg:canvas_selected guards against stale responses, respects autoSyncSelection, and handles missing projectPath', async () => {
  const resolvers = {};
  let autoSync = true;
  let hasProject = false;
  const lookupDesignators = [];

  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: autoSync };
    }
    if (topic === 'cg:probeSidecar') {
      return { state: 'READY', health: makeReadyHealth() };
    }
    if (topic === 'cg:getEditorContext') {
      return hasProject ? makeEditorContext() : { currentProject: null, sessions: [], demoProjects: [], matchedSession: null };
    }
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch' && payload?.path === '/api/component-lookup') {
      const des = payload.body.designator;
      lookupDesignators.push(des);
      return await new Promise((resolve) => {
        resolvers[des] = resolve;
      });
    }
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);

  // Missing projectPath still switches back to audit and displays guidance
  ui.doc.querySelectorAll('.tab-btn').find((b) => b.getAttribute('data-tab') === 'quote').click();
  bus.publish('cg:canvas_selected', { designators: ['C3'] });
  await ui.clock.advanceBy(20);
  assert.equal(ui.activeTab(), 'tab-audit');
  assert.ok(ui.el('comp-inspector').innerHTML.includes('C3'));
  assert.ok(ui.el('comp-inspector').innerHTML.includes('工程路径'));

  // Populate project path and verify stale race: R1 resolves AFTER U2
  hasProject = true;
  ui.el('btn-refresh-ctx').click();
  await ui.clock.advanceBy(50);
  bus.publish('cg:canvas_selected', { designators: ['R1'] });
  bus.publish('cg:canvas_selected', { designators: ['U2'] });
  await ui.clock.advanceBy(10);
  assert.deepEqual(lookupDesignators, ['R1', 'U2']);

  resolvers.U2({
    ok: true,
    status: 200,
    data: { ok: true, component: { designator: 'U2', mpn: 'ESP32' }, spec: { specStatus: 'VERIFIED' }, connectedNets: [] },
  });
  await ui.clock.advanceBy(10);
  assert.ok(ui.el('comp-inspector').innerHTML.includes('ESP32'));

  resolvers.R1({
    ok: true,
    status: 200,
    data: { ok: true, component: { designator: 'R1', mpn: 'OLD-RESISTOR' }, spec: { specStatus: 'VERIFIED' }, connectedNets: [] },
  });
  await ui.clock.advanceBy(10);
  assert.ok(ui.el('comp-inspector').innerHTML.includes('ESP32'), 'Stale R1 response must not overwrite U2');
  assert.equal(ui.el('comp-inspector').innerHTML.includes('OLD-RESISTOR'), false);
});

test('cg:canvas_selected does not switch tab or query when autoSyncSelection is disabled', async () => {
  let lookupCalls = 0;
  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: false };
    }
    if (topic === 'cg:probeSidecar') return { state: 'READY', health: makeReadyHealth() };
    if (topic === 'cg:getEditorContext') return makeEditorContext();
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch' && payload?.path === '/api/component-lookup') {
      lookupCalls++;
      return { ok: true, status: 200, data: { ok: false } };
    }
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);
  ui.doc.querySelectorAll('.tab-btn').find((b) => b.getAttribute('data-tab') === 'agent').click();
  bus.publish('cg:canvas_selected', { designators: ['U1'] });
  await ui.clock.advanceBy(50);
  assert.equal(ui.activeTab(), 'tab-agent');
  assert.equal(lookupCalls, 0);
});

test('Read-only AI audit shows elapsed time, tool calls, long-wait hint, incremental deduped polling, and cancels safely', async () => {
  const jobId = 'job-audit-12345678';
  let jobStatus = 'running';
  let jobEvents = [];
  let cancelCalls = 0;
  let rejectFirstCancel = true;

  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') return { state: 'READY', health: makeReadyHealth() };
    if (topic === 'cg:getEditorContext') return makeEditorContext();
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch') {
      if (payload.path === '/api/agent/chat') {
        return {
          ok: true,
          status: 202,
          data: { ok: true, jobId, provider: 'openai', model: 'gpt-4.1-mini', mode: 'audit' },
        };
      }
      if (payload.path === `/api/jobs/${jobId}`) {
        return {
          ok: true,
          status: 200,
          data: { ok: true, job: { id: jobId, status: jobStatus, events: jobEvents.slice(), result: null, error: null } },
        };
      }
      if (payload.path === `/api/jobs/${jobId}/cancel` && payload.method === 'POST') {
        cancelCalls++;
        if (rejectFirstCancel) {
          rejectFirstCancel = false;
          return { ok: false, status: 503, data: { ok: false, error: '临时忙，请重试' } };
        }
        jobStatus = 'cancelled';
        jobEvents.push({ type: 'cancelled', timestamp: '2026-12-19T10:00:20.000Z' });
        return { ok: true, status: 200, data: { ok: true, status: 'cancelled' } };
      }
    }
    throw new Error(`Unexpected RPC: ${topic} ${JSON.stringify(payload)}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);

  ui.el('agent-mode').value = 'audit';
  ui.el('agent-prompt').value = '全面只读审计';
  ui.el('btn-send-agent').click();
  await ui.clock.advanceBy(10);

  assert.equal(ui.el('agent-progress-card').classList.contains('hidden'), false);
  assert.equal(ui.el('btn-cancel-agent').classList.contains('hidden'), false);
  assert.equal(ui.el('btn-cancel-agent').disabled, false);
  assert.equal(ui.el('agent-prog-safe-note').classList.contains('hidden'), true);
  assert.equal(ui.el('btn-send-agent').disabled, true);

  // Elapsed time advances and long-wait hint appears after 15s idle
  await ui.clock.advanceBy(16_000);
  assert.ok(ui.el('agent-prog-elapsed').textContent.includes('16s'));
  assert.equal(ui.el('agent-prog-wait').classList.contains('hidden'), false);
  assert.ok(ui.el('agent-prog-wait').textContent.includes('取消审计'));

  // WS delivers ev0, then polling returns [ev0, ev1] -> ev0 must NOT duplicate; wait hint resets
  const ev0 = { type: 'tool_start', turn: 1, toolName: 'run_electrical_audit', args: { projectPath: '.' }, timestamp: '2026-12-19T10:00:16.000Z' };
  const ev1 = { type: 'tool_end', turn: 1, toolName: 'run_electrical_audit', durationMs: 42, isError: false, timestamp: '2026-12-19T10:00:16.100Z' };
  jobEvents = [ev0, ev1];
  bus.publish('cg:ws_event', { type: 'job_event', jobId, event: ev0 });
  await ui.clock.advanceBy(1_300);

  const toolStartMsgs = ui.chatMessages().filter((m) => m.text.includes('调用 run_electrical_audit'));
  const toolEndMsgs = ui.chatMessages().filter((m) => m.text.includes('run_electrical_audit (42 ms)'));
  assert.equal(toolStartMsgs.length, 1, 'WS + poll overlap must not duplicate tool_start');
  assert.equal(toolEndMsgs.length, 1, 'Incremental poll must render new tool_end once');
  assert.equal(ui.el('agent-prog-wait').classList.contains('hidden'), true, 'Activity must clear long-wait hint');
  assert.ok(ui.el('agent-prog-tools').innerHTML.includes('run_electrical_audit 42ms'));

  // Next poll adds ev2 -> prior events must remain un-duplicated
  jobEvents.push({ type: 'turn_start', turn: 2, maxTurns: 8, timestamp: '2026-12-19T10:00:18.000Z' });
  await ui.clock.advanceBy(1_300);
  assert.ok(ui.el('agent-prog-phase').textContent.includes('第 2/8 轮思考中'));
  assert.equal(ui.chatMessages().filter((m) => m.text.includes('调用 run_electrical_audit')).length, 1);

  // First cancel fails -> honest error + cancel button re-enabled
  ui.el('btn-cancel-agent').click();
  await ui.clock.advanceBy(50);
  assert.equal(cancelCalls, 1);
  assert.ok(ui.el('agent-prog-phase').textContent.includes('临时忙'));
  assert.equal(ui.el('btn-cancel-agent').disabled, false);

  // Second cancel succeeds -> job completes as cancelled cleanly
  ui.el('btn-cancel-agent').click();
  await ui.clock.advanceBy(50);
  assert.equal(cancelCalls, 2);
  assert.equal(ui.el('agent-prog-badge').textContent, '已取消');
  assert.equal(ui.el('btn-cancel-agent').classList.contains('hidden'), true);
  assert.equal(ui.el('btn-send-agent').disabled, false);
  assert.ok(ui.chatMessages().some((m) => m.text.includes('只读审计已取消')));
});

test('Write tasks (agent fix mode and one-click fix) never show misleading cancel button', async () => {
  const fixAgentJobId = 'job-agent-fix-1';
  const oneClickJobId = 'job-oneclick-fix-1';
  let cancelCalled = false;
  let agentStatus = 'running';
  let fixStatus = 'running';
  let fixEvents = [];

  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') return { state: 'READY', health: makeReadyHealth() };
    if (topic === 'cg:getEditorContext') return makeEditorContext();
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch') {
      if (payload.path.endsWith('/cancel')) {
        cancelCalled = true;
        return { ok: false, status: 400, data: { ok: false } };
      }
      if (payload.path === '/api/agent/chat') {
        return { ok: true, status: 202, data: { ok: true, jobId: fixAgentJobId, provider: 'openai', model: 'gpt-4.1-mini', mode: 'fix' } };
      }
      if (payload.path === `/api/jobs/${fixAgentJobId}`) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            job: {
              id: fixAgentJobId,
              status: agentStatus,
              events: [],
              result: agentStatus === 'completed' ? { ok: true, turnsUsed: 1, byteIdenticalToInitial: true, finalResponse: 'OK', parsedVerdict: { finalStatus: 'NO_CHANGES_NEEDED' }, tokenUsage: { totalTokens: 10 } } : null,
            },
          },
        };
      }
      if (payload.path === '/api/fix') {
        return { ok: true, status: 202, data: { ok: true, jobId: oneClickJobId } };
      }
      if (payload.path === `/api/jobs/${oneClickJobId}`) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            job: {
              id: oneClickJobId,
              status: fixStatus,
              events: fixEvents.slice(),
              result: fixStatus === 'completed' ? { status: 'NO_CHANGES_NEEDED', byteIdenticalToInitial: true, projectDir: 'C:/tmp/copy' } : null,
            },
          },
        };
      }
      if (payload.path === '/api/audit') {
        return {
          ok: true,
          status: 200,
          data: { ok: true, counts: { critical: 0, warning: 0, info: 0 }, auditDurationMs: 5, findings: [], rails: {}, enrichedComponents: [] },
        };
      }
    }
    throw new Error(`Unexpected RPC: ${topic} ${JSON.stringify(payload)}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);

  // Agent fix mode
  ui.el('agent-mode').value = 'fix';
  ui.el('agent-prompt').value = '事务修图';
  ui.el('btn-send-agent').click();
  await ui.clock.advanceBy(16_000);

  assert.equal(ui.el('btn-cancel-agent').classList.contains('hidden'), true, 'Write agent must hide cancel button');
  assert.equal(ui.el('btn-cancel-agent').disabled, true);
  assert.equal(ui.el('agent-prog-safe-note').classList.contains('hidden'), false);
  assert.ok(ui.el('agent-prog-wait').textContent.includes('请勿强行中断'));

  agentStatus = 'completed';
  await ui.clock.advanceBy(1_300);
  assert.equal(ui.el('agent-prog-badge').textContent, '已完成');

  // One-click fix with duplicate WS + poll fix_progress event
  ui.el('btn-apply-fix').click();
  await ui.clock.advanceBy(10);
  assert.equal(ui.activeTab(), 'tab-gates');
  assert.equal(ui.el('fix-progress-card').classList.contains('hidden'), false);
  const fp = { type: 'fix_progress', stage: 'snapshot_created', message: '已创建 SHA-256 快照', timestamp: '2026-12-19T10:01:00.000Z' };
  fixEvents = [fp];
  bus.publish('cg:ws_event', { type: 'job_event', jobId: oneClickJobId, event: fp });
  await ui.clock.advanceBy(16_000);
  assert.equal(ui.el('fix-prog-wait').classList.contains('hidden'), false);
  assert.equal(ui.el('fix-prog-phase').textContent, '已创建 SHA-256 快照');
  const snapshotOccurrences = ui.timelineLines().split('已创建 SHA-256 快照').length - 1;
  assert.equal(snapshotOccurrences, 1, 'Duplicate WS + poll fix_progress must appear once in timeline');

  fixStatus = 'completed';
  await ui.clock.advanceBy(1_300);
  assert.equal(ui.el('fix-prog-badge').textContent, 'NO_CHANGES_NEEDED');
  assert.equal(cancelCalled, false, 'Write tasks must never invoke /cancel');
});

test('Preview mode (!hasEda) stays compatible with localStorage, fetch, and empty responses', async () => {
  const fetchCalls = [];
  const ui = createPanelHarness({
    origin: 'http://127.0.0.1:19999',
    fetch: async (url, init = {}) => {
      fetchCalls.push(`${init.method || 'GET'} ${url}`);
      if (url.endsWith('/api/health')) {
        return { ok: true, status: 200, text: async () => JSON.stringify(makeReadyHealth()) };
      }
      if (url.endsWith('/api/sessions')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              sessions: [{ sessionId: 's-preview', origin: 'user', title: 'PreviewBoard', projectDir: 'C:/preview' }],
              demoProjects: [],
            }),
        };
      }
      if (url.endsWith('/api/agent/chat')) {
        return {
          ok: true,
          status: 202,
          text: async () => JSON.stringify({ ok: true, jobId: 'prev-job-1', provider: 'openai', model: 'gpt-4.1-mini', mode: 'audit' }),
        };
      }
      if (url.endsWith('/api/jobs/prev-job-1/cancel')) {
        return { ok: true, status: 204, text: async () => '' };
      }
      if (url.endsWith('/api/jobs/prev-job-1')) {
        const cancelled = fetchCalls.some((c) => c.startsWith('POST ') && c.endsWith('/cancel'));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, job: { id: 'prev-job-1', status: cancelled ? 'cancelled' : 'running', events: [] } }),
        };
      }
      return { ok: true, status: 204, text: async () => '' };
    },
  });

  await ui.clock.advanceBy(50);
  assert.ok(fetchCalls.includes('GET http://127.0.0.1:19999/api/health'));
  assert.ok(fetchCalls.includes('GET http://127.0.0.1:19999/api/sessions'));
  assert.equal(ui.el('conn-text').textContent, '引擎+EDA就绪');
  assert.ok(ui.el('mode-subtitle').textContent.includes('本地预览模式'));
  assert.equal(ui.el('project-select').value, 'C:/preview');

  // Empty 204 body from /cancel must not throw JSON parse errors in preview mode
  ui.el('agent-mode').value = 'audit';
  ui.el('agent-prompt').value = '预览取消测试';
  ui.el('btn-send-agent').click();
  await ui.clock.advanceBy(20);
  ui.el('btn-cancel-agent').click();
  await ui.clock.advanceBy(50);
  assert.ok(fetchCalls.includes('POST http://127.0.0.1:19999/api/jobs/prev-job-1/cancel'));
  assert.equal(ui.el('agent-prog-badge').textContent, '已取消');
  assert.equal(ui.alerts.length, 0);
});

test('Two-phase inspectComponent keeps local card on SMT timeout, guards close/project-switch/race, and escapes external text', async () => {
  const calls = [];
  const liveResolvers = {};
  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') return { state: 'READY', health: makeReadyHealth() };
    if (topic === 'cg:getEditorContext') {
      return {
        currentProject: { friendlyName: 'BoardA' },
        sessions: [
          { sessionId: 's-a', origin: 'user', title: 'BoardA', projectDir: 'C:/demo/boardA' },
          { sessionId: 's-b', origin: 'user', title: 'BoardB', projectDir: 'C:/demo/boardB' },
        ],
        demoProjects: [],
        matchedSession: { sessionId: 's-a', projectDir: 'C:/demo/boardA' },
      };
    }
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch' && payload?.path === '/api/component-lookup') {
      const { designator, includeLiveSmt, projectPath } = payload.body;
      calls.push({ designator, includeLiveSmt, projectPath });
      if (!includeLiveSmt) {
        if (designator === 'U7') {
          return { ok: true, status: 200, data: { ok: true, component: { designator: 'U7', mpn: 'RES', lcscPart: '' }, spec: { specStatus: 'UNKNOWN' }, connectedNets: [] } };
        }
        const lcscMap = { U3: 'C12345', U4: 'C22222', U5: 'C33333', U6: 'C44444' };
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            component: {
              designator,
              mpn: designator === 'U3' ? '<img src=x onerror=alert(1)>' : `MPN-${designator}`,
              packageName: 'QFN-16',
              lcscPart: lcscMap[designator] || 'C11111',
            },
            spec: { specStatus: 'VERIFIED', ratedVoltageV: designator === 'U3' ? '16<b>' : 5 },
            connectedNets: ['VCC'],
          },
        };
      }
      if (designator === 'U3') return await new Promise(() => {}); // hangs > 10s
      return await new Promise((resolve) => {
        liveResolvers[designator] = resolve;
      });
    }
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);

  // 1) U3: local card renders immediately with escaping; SMT timeout preserves local card & fly buttons
  bus.publish('cg:canvas_selected', { designators: ['U3'] });
  await ui.clock.advanceBy(20);
  const localHtmlBeforeTimeout = ui.el('comp-inspector').innerHTML;
  assert.ok(localHtmlBeforeTimeout.includes('U3'));
  assert.ok(localHtmlBeforeTimeout.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(localHtmlBeforeTimeout.includes('<img'), false);
  assert.ok(localHtmlBeforeTimeout.includes('&lt;b&gt;'));
  assert.equal(ui.el('comp-live-smt').textContent, 'SMT 实时库存：查询中...');
  assert.ok(ui.el('btn-comp-fly-pcb'));
  assert.ok(ui.el('btn-comp-fly-sch'));
  assert.deepEqual(calls.slice(0, 2).map((c) => [c.designator, c.includeLiveSmt]), [['U3', false], ['U3', true]]);

  await ui.clock.advanceBy(10_500);
  assert.equal(ui.el('comp-inspector').innerHTML, localHtmlBeforeTimeout, 'SMT timeout must only update #comp-live-smt node');
  assert.equal(ui.el('comp-live-smt').textContent, 'SMT 实时库存：暂不可用');
  assert.ok(ui.el('btn-comp-fly-pcb'));

  // 2) Close while live SMT in flight -> late response must not reopen or mutate
  bus.publish('cg:canvas_selected', { designators: ['U4'] });
  await ui.clock.advanceBy(20);
  const u4Node = ui.el('comp-live-smt');
  ui.el('btn-close-comp').click();
  liveResolvers.U4({ ok: true, status: 200, data: { ok: true, liveSmt: { stockNum: 99, componentModel: 'U4-LIVE' } } });
  await ui.clock.advanceBy(20);
  assert.equal(ui.el('comp-inspector').classList.contains('hidden'), true);
  assert.equal(u4Node.textContent, 'SMT 实时库存：查询中...');

  // 3) Switch project while live SMT in flight -> clears inspector and ignores late response
  bus.publish('cg:canvas_selected', { designators: ['U5'] });
  await ui.clock.advanceBy(20);
  const u5Node = ui.el('comp-live-smt');
  ui.el('project-select').value = 'C:/demo/boardB';
  ui.el('project-select').dispatch('change');
  assert.equal(ui.el('comp-inspector').classList.contains('hidden'), true);
  liveResolvers.U5({ ok: true, status: 200, data: { ok: true, liveSmt: { stockNum: 77, componentModel: 'U5-STALE' } } });
  await ui.clock.advanceBy(20);
  assert.equal(ui.el('comp-inspector').classList.contains('hidden'), true);
  assert.equal(u5Node.textContent, 'SMT 实时库存：查询中...');

  // 4) Live SMT payload with HTML tags renders safely via textContent (no innerHTML injection)
  bus.publish('cg:canvas_selected', { designators: ['U6'] });
  await ui.clock.advanceBy(20);
  const u6Node = ui.el('comp-live-smt');
  liveResolvers.U6({ ok: true, status: 200, data: { ok: true, liveSmt: { stockNum: 120, componentModel: '<script>x</script>', paramTextAll: '10uF' } } });
  await ui.clock.advanceBy(20);
  assert.equal(u6Node.innerHTML, '');
  assert.equal(u6Node.textContent, 'SMT 实时库存: 120 · <script>x</script> · 10uF');

  // 5) Missing LCSC part skips phase-2 live SMT request
  const beforeU7 = calls.length;
  bus.publish('cg:canvas_selected', { designators: ['U7'] });
  await ui.clock.advanceBy(20);
  assert.equal(calls.length, beforeU7 + 1);
  assert.equal(calls[calls.length - 1].includeLiveSmt, false);
  assert.equal(ui.el('comp-live-smt').textContent, 'SMT 实时库存：未标注有效立创编号');
});

test('AI final response cleans Markdown noise into plain text without innerHTML injection', async () => {
  const jobId = 'job-md-clean-1';
  const messyMarkdown = [
    '### 风险汇总',
    '',
    '**Critical**: 发现 `PART_SPEC_UNKNOWN` 与耐压风险（估算 `2 * 3`）。',
    '- `C1` 耐压不足',
    '* 建议更换为 16V',
    '',
    '| 位号 | 风险 | 建议 |',
    '| --- | :---: | ---: |',
    '| C1 | 过压 | 换 16V |',
    '',
    '---',
    '<script>alert(1)</script>',
    '```json',
    '{"finalStatus":"AUDIT_COMPLETE","detectedCodes":["CAP_VOLTAGE"],"byteIdentical":true}',
    '```',
  ].join('\n');

  const bus = createMockBus(async (topic, payload) => {
    if (topic === 'cg:getConfig') {
      return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    }
    if (topic === 'cg:probeSidecar') return { state: 'READY', health: makeReadyHealth() };
    if (topic === 'cg:getEditorContext') return makeEditorContext();
    if (topic === 'cg:connectWs') return { ok: true };
    if (topic === 'cg:sidecarFetch') {
      if (payload.path === '/api/agent/chat') {
        return { ok: true, status: 202, data: { ok: true, jobId, provider: 'zhipu', model: 'glm', mode: 'audit' } };
      }
      if (payload.path === `/api/jobs/${jobId}`) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            job: {
              id: jobId,
              status: 'completed',
              events: [],
              result: {
                ok: true,
                turnsUsed: 1,
                byteIdenticalToInitial: true,
                finalResponse: messyMarkdown,
                parsedVerdict: { finalStatus: 'AUDIT_COMPLETE' },
                tokenUsage: { totalTokens: 50 },
              },
            },
          },
        };
      }
    }
    throw new Error(`Unexpected RPC: ${topic}`);
  });

  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);
  ui.el('agent-mode').value = 'audit';
  ui.el('agent-prompt').value = '审查';
  ui.el('btn-send-agent').click();
  await ui.clock.advanceBy(100);

  const aiEl = ui.doc.getElementById('chat-feed').children.find((c) => c.className === 'msg ai');
  assert.ok(aiEl, 'Expected AI message element');
  assert.equal(aiEl.innerHTML, '', 'AI message must use textContent (no innerHTML injection)');
  assert.equal(aiEl.textContent.includes('**'), false);
  assert.equal(aiEl.textContent.includes('###'), false);
  assert.equal(aiEl.textContent.includes('```'), false);
  assert.equal(aiEl.textContent.includes('---'), false);
  assert.equal(aiEl.textContent.includes(':---:'), false);
  assert.ok(aiEl.textContent.includes('风险汇总'));
  assert.ok(aiEl.textContent.includes('Critical: 发现 PART_SPEC_UNKNOWN 与耐压风险（估算 2 * 3）。'));
  assert.ok(aiEl.textContent.includes('• C1 耐压不足'));
  assert.ok(aiEl.textContent.includes('• 建议更换为 16V'));
  assert.ok(aiEl.textContent.includes('位号 | 风险 | 建议'));
  assert.ok(aiEl.textContent.includes('C1 | 过压 | 换 16V'));
  assert.ok(aiEl.textContent.includes('<script>alert(1)</script>'));
});

test('All providers not ready: shows no-model hint, blocks agent/quick send without network, keeps config dropdown, recovers on ready', async () => {
  let ready = false;
  const rpcs = [];
  const bus = createMockBus(async (topic, payload) => {
    rpcs.push(topic === 'cg:sidecarFetch' ? payload.path : topic);
    if (topic === 'cg:getConfig') return { sidecarUrl: 'http://127.0.0.1:18432', token: '', safeCopyMode: true, autoSyncSelection: true };
    if (topic === 'cg:probeSidecar') {
      const h = makeReadyHealth();
      if (!ready) h.providers = [{ id: 'openai', vendorName: 'OpenAI', status: 'NOT_CONFIGURED', via: 'direct' }];
      return { state: 'READY', health: h };
    }
    if (topic === 'cg:getEditorContext') return makeEditorContext();
    if (topic === 'cg:connectWs') return { ok: true };
    throw new Error(`Unexpected RPC: ${topic} ${JSON.stringify(payload)}`);
  });
  const ui = createPanelHarness({ eda: { sys_MessageBus: bus } });
  await ui.clock.advanceBy(50);

  const msg = '未配置可用模型，请在本机 .env 配置并重启 Sidecar / 刷新';
  assert.ok(ui.el('agent-llm-hint').textContent.includes(msg));
  assert.ok(!ui.el('agent-provider').innerHTML.includes('OpenAI (direct)'));
  assert.ok(ui.el('cfg-provider').innerHTML.includes('OpenAI'), 'config dropdown still allows saving preference');
  assert.equal(ui.el('btn-send-agent').disabled, true);

  const before = rpcs.length;
  ui.el('agent-prompt').value = '审计';
  ui.el('btn-send-agent').click();
  await ui.clock.advanceBy(50);
  assert.ok(!rpcs.slice(before).includes('/api/agent/chat'), 'no agent request sent');

  ready = true;
  ui.el('btn-refresh-ctx').click();
  await ui.clock.advanceBy(50);
  assert.equal(ui.el('agent-llm-hint').classList.contains('hidden'), true);
  assert.equal(ui.el('agent-provider').disabled, false);
  assert.equal(ui.el('btn-send-agent').disabled, false);
  assert.ok(ui.el('agent-provider').innerHTML.includes('OpenAI'));
});
