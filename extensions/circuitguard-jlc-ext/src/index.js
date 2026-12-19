/* CircuitGuard JLCEDA Pro Extension Host Entry (wrapped to IIFE edaEsbuildExportName by scripts/build-eext.mjs) */

const IFRAME_ID = 'circuitguard_assistant_panel';
const IFRAME_PATH = '/iframe/index.html';
const WS_ID = 'cg_sidecar_ws';
const CONFIG_STORAGE_KEY = 'circuitguard_user_config_v1';

const DEFAULT_CONFIG = {
  sidecarUrl: 'http://127.0.0.1:18432',
  token: '',
  provider: '',
  safeCopyMode: true,
  autoSyncSelection: true,
};

const PCB_CROSS_PROBE_ID = 'cg_cross_probe';
const PCB_MOUSE_ID = 'cg_pcb_mouse';
const PCB_SELECT_TIMER_ID = 'cg_pcb_select_debounce';
const PCB_SELECT_DEBOUNCE_MS = 120;
const HOST_STATE_KEY = '__CG_EXT_HOST_STATE__';
const PANEL_OPTIONS = {
  title: 'CircuitGuard AI 防烧板助手',
  minimizeButton: true,
  maximizeButton: true,
  minimizeStyle: 'collapsed',
  grayscaleMask: false,
};

let initialized = false;
const fallbackHostState = createHostState();

function createHostState() {
  return {
    ready: false,
    messageBus: null,
    registeredTopics: new Set(),
    openPanelPromise: null,
    pcbListenerApi: null,
    pcbCrossProbeRegistered: false,
    pcbMouseRegistered: false,
    pcbListenerToken: 0,
    selectSeq: 0,
  };
}

function getHostState() {
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  if (!g) return fallbackHostState;
  const existing = g[HOST_STATE_KEY];
  if (existing && typeof existing === 'object' && existing.registeredTopics instanceof Set) {
    return existing;
  }
  const fresh = createHostState();
  g[HOST_STATE_KEY] = fresh;
  return fresh;
}

function setReady(state, value) {
  initialized = value;
  state.ready = value;
  if (typeof globalThis !== 'undefined') {
    globalThis.__CG_EXT_RPC_READY__ = value;
  }
}

function getEda() {
  if (typeof eda !== 'undefined' && eda) return eda;
  if (typeof globalThis !== 'undefined' && globalThis.eda) return globalThis.eda;
  throw new Error('JLCEDA Pro global `eda` API context is unavailable.');
}

function showNotice(api, msg) {
  try {
    if (api.sys_Message && typeof api.sys_Message.showToastMessage === 'function') {
      api.sys_Message.showToastMessage(msg);
      return;
    }
  } catch {
    // fallback below
  }
  try {
    if (api.sys_ToastMessage && typeof api.sys_ToastMessage.showMessage === 'function') {
      api.sys_ToastMessage.showMessage(msg);
    }
  } catch {
    // ignore UI notification error
  }
}

export function classifyExternalError(err) {
  const msg = String((err && err.message) || err || '');
  const lower = msg.toLowerCase();
  if (
    msg.includes('外部交互') ||
    lower.includes('external interaction') ||
    lower.includes('permission') ||
    lower.includes('not allowed') ||
    lower.includes('denied') ||
    lower.includes('forbidden by extension')
  ) {
    return {
      state: 'PERMISSION_DENIED',
      message: msg,
      guide: [
        '1. 点击嘉立创 EDA 顶部「设置」→「扩展」→「扩展管理器」',
        '2. 找到「CircuitGuard AI 防烧板助手」',
        '3. 勾选开启「允许外部交互权限」后点击小窗内「重新检测」',
      ],
    };
  }
  return {
    state: 'SIDECAR_OFFLINE',
    message: msg,
    startCommand: 'node bin/circuitguard.mjs serve  (或双击根目录 start-circuitguard-sidecar.cmd)',
  };
}

function readStoredConfig(api) {
  try {
    if (api.sys_Storage && typeof api.sys_Storage.getExtensionUserConfig === 'function') {
      const saved = api.sys_Storage.getExtensionUserConfig(CONFIG_STORAGE_KEY);
      if (saved && typeof saved === 'object') {
        return { ...DEFAULT_CONFIG, ...saved, safeCopyMode: saved.safeCopyMode !== false };
      }
    }
  } catch {
    // ignore storage read error
  }
  return { ...DEFAULT_CONFIG };
}

async function writeStoredConfig(api, nextPatch) {
  const merged = { ...readStoredConfig(api), ...(nextPatch || {}) };
  try {
    if (api.sys_Storage && typeof api.sys_Storage.setExtensionUserConfig === 'function') {
      await api.sys_Storage.setExtensionUserConfig(CONFIG_STORAGE_KEY, merged);
    }
  } catch {
    // ignore storage write error
  }
  return merged;
}

function normalizeUrlBase(url) {
  return String(url || DEFAULT_CONFIG.sidecarUrl).trim().replace(/\/+$/, '');
}

function toWsUrl(httpUrl, token) {
  const base = normalizeUrlBase(httpUrl).replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const qs = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${base}/ws${qs}`;
}

async function sidecarHttpRequest(api, cfg, reqPath, method = 'GET', bodyObj = undefined) {
  if (!api.sys_ClientUrl || typeof api.sys_ClientUrl.request !== 'function') {
    throw new Error('缺少外部交互权限：sys_ClientUrl.request 不可用，请在扩展管理器勾选「允许外部交互权限」。');
  }
  const url = `${normalizeUrlBase(cfg.sidecarUrl)}${reqPath}`;
  const headers = {};
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (cfg.token) {
    headers['X-CircuitGuard-Token'] = cfg.token;
  }
  const data = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
  const resp = await api.sys_ClientUrl.request(url, method, data, { headers });
  const text = typeof resp.text === 'function' ? await resp.text() : String(resp || '');
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { ok: false, error: text || `HTTP ${resp.status}` };
  }
  return { status: resp.status ?? 200, ok: resp.status ? resp.status >= 200 && resp.status < 300 : true, data: parsed };
}

async function probeSidecar(api) {
  const cfg = readStoredConfig(api);
  try {
    const res = await sidecarHttpRequest(api, cfg, '/api/health', 'GET');
    if (res.data && res.data.authRequired && !res.data.authenticated) {
      return {
        state: 'AUTH_MISMATCH',
        sidecarUrl: normalizeUrlBase(cfg.sidecarUrl),
        message: '本地 Sidecar 已启用 Token 访问校验，当前插件 Token 不匹配。请在设置中填入一致的 Token。',
      };
    }
    return {
      state: 'READY',
      sidecarUrl: normalizeUrlBase(cfg.sidecarUrl),
      health: res.data,
    };
  } catch (err) {
    return {
      ...classifyExternalError(err),
      sidecarUrl: normalizeUrlBase(cfg.sidecarUrl),
    };
  }
}

function connectSidecarWs(api) {
  const cfg = readStoredConfig(api);
  if (!api.sys_WebSocket || typeof api.sys_WebSocket.register !== 'function') {
    return { ok: false, ...classifyExternalError('sys_WebSocket.register unavailable') };
  }
  try {
    try {
      api.sys_WebSocket.close(WS_ID);
    } catch {
      // ignore if not active
    }
    const wsUrl = toWsUrl(cfg.sidecarUrl, cfg.token);
    api.sys_WebSocket.register(
      WS_ID,
      wsUrl,
      (event) => {
        try {
          const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          api.sys_MessageBus.publish('cg:ws_event', payload);
        } catch {
          api.sys_MessageBus.publish('cg:ws_event', { raw: event.data });
        }
      },
      () => {
        api.sys_MessageBus.publish('cg:ws_status', { connected: true, wsUrl });
      },
    );
    return { ok: true, wsUrl };
  } catch (err) {
    return { ok: false, ...classifyExternalError(err) };
  }
}

async function collectEditorContext(api) {
  const cfg = readStoredConfig(api);
  let currentProject = null;
  let schPages = [];
  let pcbDocs = [];

  try {
    currentProject = (await api.dmt_Project.getCurrentProjectInfo()) || null;
  } catch {
    currentProject = null;
  }
  try {
    schPages = (await api.dmt_Schematic.getAllSchematicPagesInfo()) || [];
  } catch {
    schPages = [];
  }
  try {
    pcbDocs = (await api.dmt_Pcb.getAllPcbsInfo()) || [];
  } catch {
    pcbDocs = [];
  }

  let sessions = [];
  let demoProjects = [];
  try {
    const res = await sidecarHttpRequest(api, cfg, '/api/sessions', 'GET');
    if (res.ok && res.data) {
      sessions = Array.isArray(res.data.sessions) ? res.data.sessions.filter(s => s.headless !== true) : [];
      demoProjects = Array.isArray(res.data.demoProjects) ? res.data.demoProjects : [];
    }
  } catch {
    // ignore if offline
  }

  let matchedSession = null;
  if (sessions.length > 0) {
    const pname = currentProject && (currentProject.friendlyName || currentProject.name);
    matchedSession =
      sessions.find((s) => s.origin === 'user' && pname && s.title && String(s.title).includes(String(pname))) ||
      sessions.find((s) => s.origin === 'user' && s.projectDir) ||
      sessions.find((s) => s.projectDir) ||
      null;
  }

  return {
    currentProject,
    schPages,
    pcbDocs,
    sessions,
    demoProjects,
    matchedSession,
  };
}

async function focusFindingOnCanvas(api, payload) {
  const domain = payload && payload.domain === 'pcb' ? 'pcb' : 'sch';
  const designators = Array.isArray(payload?.designators) ? payload.designators.filter(Boolean) : [];
  const nets = Array.isArray(payload?.nets) ? payload.nets.filter(Boolean) : [];
  const col = { r: 255, g: 59, b: 92, alpha: 1 };

  if (domain === 'sch') {
    const pages = (await api.dmt_Schematic.getAllSchematicPagesInfo()) || [];
    if (pages.length !== 1) return { ok: false, error: '自动定位需要唯一原理图页' };
    const tabId = await api.dmt_EditorControl.openDocument(pages[0].uuid);
    if (tabId) {
      try {
        await api.dmt_EditorControl.waitForDocumentReady(tabId, 15000);
        await api.dmt_EditorControl.activateDocument(tabId);
      } catch {
        // best-effort focus
      }
    }
    try {
      api.sch_SelectControl.doCrossProbeSelect(
        designators.length ? designators : undefined,
        undefined,
        nets.length ? nets : undefined,
        true,
        true,
      );
    } catch {
      // ignore if cross-probe unavailable
    }

    const schMarker = payload?.schMarker;
    if (schMarker && Number.isFinite(Number(schMarker.x)) && Number.isFinite(Number(schMarker.y))) {
      const x = Number(schMarker.x);
      const y = Number(schMarker.y);
      try {
        await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
        await api.dmt_EditorControl.generateIndicatorMarkers(
          [{ type: 'circle', x, y, r: 42 }],
          col,
          4,
          false,
          tabId,
        );
      } catch {
        // ignore marker failure
      }
      await api.dmt_EditorControl.zoomToRegion(x - 280, x + 280, y - 220, y + 220, tabId);
      return { ok: true, domain: 'sch', zoomedBy: 'region', x, y };
    }

    await api.dmt_EditorControl.zoomToSelectedPrimitives(tabId);
    return { ok: true, domain: 'sch', zoomedBy: 'selection' };
  }

  const pcbs = (await api.dmt_Pcb.getAllPcbsInfo()) || [];
  if (pcbs.length !== 1) return { ok: false, error: '自动定位需要唯一 PCB 文档' };
  const tabId = await api.dmt_EditorControl.openDocument(pcbs[0].uuid);
  if (tabId) {
    try {
      await api.dmt_EditorControl.waitForDocumentReady(tabId, 15000);
      await api.dmt_EditorControl.activateDocument(tabId);
    } catch {
      // best-effort focus
    }
  }
  try {
    await api.pcb_SelectControl.doCrossProbeSelect(
      designators.length ? designators : undefined,
      undefined,
      nets.length ? nets : undefined,
      true,
      true,
    );
  } catch {
    // ignore
  }

  const pcbMarker = payload?.pcbMarker;
  if (pcbMarker && Number.isFinite(Number(pcbMarker.xMil)) && Number.isFinite(Number(pcbMarker.yMil))) {
    const x = Number(pcbMarker.xMil);
    const y = Number(pcbMarker.yMil);
    try {
      await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
      await api.dmt_EditorControl.generateIndicatorMarkers(
        [{ type: 'circle', x, y, r: 75 }],
        col,
        8,
        false,
        tabId,
      );
    } catch {
      // ignore
    }
    await api.dmt_EditorControl.zoomToRegion(x - 480, x + 480, y - 360, y + 360, tabId);
    return { ok: true, domain: 'pcb', zoomedBy: 'region', xMil: x, yMil: y };
  }

  await api.dmt_EditorControl.zoomToSelectedPrimitives(tabId);
  return { ok: true, domain: 'pcb', zoomedBy: 'selection' };
}

function dedupeMarkerShapes(findings, domain) {
  const seen = new Set();
  const shapes = [];
  for (const f of findings || []) {
    if (!f || f.severity === 'info') continue;
    if (domain === 'sch') {
      for (const m of f.schematicMarkers || []) {
        const key = `${Math.round(m.x)}:${Math.round(m.y)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.x, y: m.y, r: 35 });
      }
    } else {
      for (const m of f.pcbMarkers || []) {
        const key = `${Math.round(m.xMil)}:${Math.round(m.yMil)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.xMil, y: m.yMil, r: 65 });
      }
    }
  }
  return shapes;
}

async function highlightAllFindings(api, payload) {
  const findings = Array.isArray(payload?.findings) ? payload.findings : [];
  const hasCritical = findings.some((f) => f.severity === 'critical');
  const col = hasCritical ? { r: 255, g: 45, b: 45, alpha: 1 } : { r: 255, g: 153, b: 0, alpha: 1 };
  let schCount = 0;
  let pcbCount = 0;

  const schShapes = dedupeMarkerShapes(findings, 'sch');
  try {
    const pages = (await api.dmt_Schematic.getAllSchematicPagesInfo()) || [];
    if (pages.length === 1) {
      const tabId = await api.dmt_EditorControl.openDocument(pages[0].uuid);
      await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
      if (schShapes.length > 0) {
        await api.dmt_EditorControl.generateIndicatorMarkers(schShapes, col, 3, false, tabId);
        schCount = schShapes.length;
      }
    }
  } catch {
    // ignore if schematic closed
  }

  const pcbShapes = dedupeMarkerShapes(findings, 'pcb');
  try {
    const pcbs = (await api.dmt_Pcb.getAllPcbsInfo()) || [];
    if (pcbs.length === 1) {
      const tabId = await api.dmt_EditorControl.openDocument(pcbs[0].uuid);
      await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
      if (pcbShapes.length > 0) {
        await api.dmt_EditorControl.generateIndicatorMarkers(pcbShapes, col, 8, false, tabId);
        pcbCount = pcbShapes.length;
      }
    }
  } catch {
    // ignore if PCB closed
  }

  return { ok: true, schCount, pcbCount };
}

async function clearAllHighlights(api) {
  try {
    const pages = (await api.dmt_Schematic.getAllSchematicPagesInfo()) || [];
    for (const p of pages) {
      const tabId = await api.dmt_EditorControl.openDocument(p.uuid);
      await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
    }
  } catch {
    // ignore
  }
  try {
    const pcbs = (await api.dmt_Pcb.getAllPcbsInfo()) || [];
    for (const b of pcbs) {
      const tabId = await api.dmt_EditorControl.openDocument(b.uuid);
      await api.dmt_EditorControl.removeIndicatorMarkers(tabId);
    }
  } catch {
    // ignore
  }
  return { ok: true };
}

function extractDesignators(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    let des = '';
    if (typeof item === 'string') des = item.trim();
    else if (item && typeof item === 'object') {
      try {
        des = typeof item.getState_Designator === 'function'
          ? String(item.getState_Designator() || '').trim()
          : typeof item.designator === 'string' ? item.designator.trim() : '';
      } catch { des = ''; }
    }
    if (des && !seen.has(des)) { seen.add(des); out.push(des); }
  }
  return out;
}

async function resolveCrossProbeDesignators(api, rawComps) {
  if (!Array.isArray(rawComps) || rawComps.length === 0) return [];
  const pcApi = api.pcb_PrimitiveComponent;
  if (!pcApi) return extractDesignators(rawComps);
  let allComps = null;
  const resolved = [];
  for (const item of rawComps) {
    if (item && typeof item === 'object') { resolved.push(item); continue; }
    if (typeof item !== 'string') continue;
    const key = item.trim();
    if (!key) continue;
    if (!allComps && typeof pcApi.get === 'function') {
      try {
        const comp = await pcApi.get(key);
        if (extractDesignators([comp]).length > 0) { resolved.push(comp); continue; }
      } catch { /* key may be a designator */ }
    }
    if (!allComps && typeof pcApi.getAll === 'function') {
      try {
        const list = await pcApi.getAll();
        if (Array.isArray(list)) allComps = list;
      } catch { allComps = null; }
    }
    if (allComps) {
      const upper = key.toUpperCase();
      const matched = allComps.find((c) => {
        if (!c || typeof c !== 'object') return false;
        const pid = typeof c.getState_PrimitiveId === 'function' ? String(c.getState_PrimitiveId() || '') : '';
        return pid === key || (extractDesignators([c])[0] || '').toUpperCase() === upper;
      });
      if (matched) resolved.push(matched);
    } else {
      resolved.push(key);
    }
  }
  return extractDesignators(resolved);
}

function publishSelection(api, designators, nets, raw) {
  if ((designators.length === 0 && nets.length === 0) || typeof api.sys_MessageBus?.publish !== 'function') return;
  api.sys_MessageBus.publish('cg:canvas_selected', { designators, nets, raw, timestamp: new Date().toISOString() });
}

function clearSelectTimer(api) {
  try { api?.sys_Timer?.clearTimeoutTimer?.(PCB_SELECT_TIMER_ID); } catch { /* ignore */ }
}

function removeCanvasSelectionListeners(fallbackApi) {
  const state = getHostState();
  state.pcbListenerToken += 1;
  state.selectSeq += 1;
  clearSelectTimer(fallbackApi);
  const targets = [state.pcbListenerApi, fallbackApi?.pcb_Event].filter(Boolean);
  state.pcbListenerApi = null;
  state.pcbCrossProbeRegistered = false;
  state.pcbMouseRegistered = false;
  for (const pcbEvent of new Set(targets)) {
    if (typeof pcbEvent.removeEventListener !== 'function') continue;
    for (const id of [PCB_CROSS_PROBE_ID, PCB_MOUSE_ID]) {
      try { pcbEvent.removeEventListener(id); } catch { /* ignore */ }
    }
  }
}

function registerCanvasSelectionListener(api) {
  const state = getHostState();
  const pcbEvent = api && api.pcb_Event;
  if (!pcbEvent) return;
  if (state.pcbListenerApi && state.pcbListenerApi !== pcbEvent) removeCanvasSelectionListeners(null);
  const token = state.pcbListenerApi === pcbEvent ? state.pcbListenerToken : (state.pcbListenerToken += 1);
  state.pcbListenerApi = pcbEvent;

  if (!state.pcbCrossProbeRegistered && typeof pcbEvent.addCrossProbeSelectEventListener === 'function') {
    try {
      pcbEvent.addCrossProbeSelectEventListener(PCB_CROSS_PROBE_ID, async (props) => {
        if (token !== state.pcbListenerToken || !readStoredConfig(api).autoSyncSelection) return;
        const seq = (state.selectSeq += 1);
        try {
          const nets = Array.isArray(props?.nets) ? props.nets.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()) : [];
          const designators = await resolveCrossProbeDesignators(api, props?.components);
          if (token !== state.pcbListenerToken || seq !== state.selectSeq) return;
          publishSelection(api, designators, nets, { designators, nets });
        } catch { /* ignore publish error */ }
      });
      state.pcbCrossProbeRegistered = true;
    } catch { /* ignore outside PCB context */ }
  }

  if (!state.pcbMouseRegistered && typeof pcbEvent.addMouseEventListener === 'function') {
    try {
      pcbEvent.addMouseEventListener(PCB_MOUSE_ID, 'all', (eventType, props) => {
        if (token !== state.pcbListenerToken) return;
        const ev = String(eventType || '').toLowerCase();
        if (!ev || /move|hover|wheel|enter|leave|down/.test(ev)) return;
        if (!readStoredConfig(api).autoSyncSelection || typeof api.sys_Timer?.setTimeoutTimer !== 'function') return;
        const seq = (state.selectSeq += 1);
        const hitDesignators = extractDesignators(props);
        clearSelectTimer(api);
        api.sys_Timer.setTimeoutTimer(PCB_SELECT_TIMER_ID, PCB_SELECT_DEBOUNCE_MS, async () => {
          if (token !== state.pcbListenerToken || seq !== state.selectSeq || !readStoredConfig(api).autoSyncSelection) return;
          let designators = hitDesignators;
          try {
            if (typeof api.pcb_SelectControl?.getAllSelectedPrimitives === 'function') {
              designators = extractDesignators(await api.pcb_SelectControl.getAllSelectedPrimitives());
            }
          } catch { /* keep hitDesignators fallback */ }
          if (token !== state.pcbListenerToken || seq !== state.selectSeq) return;
          publishSelection(api, designators, [], { eventType: String(eventType || ''), designators });
        });
      }, false);
      state.pcbMouseRegistered = true;
    } catch { /* ignore outside PCB context */ }
  }
}

export function ensureInitialized() {
  const api = getEda();
  const state = getHostState();
  const bus = api && api.sys_MessageBus;
  if (!bus || typeof bus.rpcService !== 'function') {
    setReady(state, false);
    throw new Error('JLCEDA Pro sys_MessageBus.rpcService is unavailable.');
  }
  const externalReset = state.ready && typeof globalThis !== 'undefined' && globalThis.__CG_EXT_RPC_READY__ === false;
  if (state.messageBus !== bus || externalReset) {
    state.messageBus = bus;
    state.registeredTopics.clear();
    setReady(state, false);
  }
  const services = [
    ['cg:getConfig', () => readStoredConfig(api)],
    ['cg:setConfig', (patch) => writeStoredConfig(api, patch)],
    ['cg:probeSidecar', () => probeSidecar(api)],
    ['cg:sidecarFetch', async (req) => {
      try {
        return await sidecarHttpRequest(api, readStoredConfig(api), req?.path || '/api/health', req?.method || 'GET', req?.body);
      } catch (err) { return { ok: false, status: 0, error: classifyExternalError(err) }; }
    }],
    ['cg:connectWs', () => connectSidecarWs(api)],
    ['cg:disconnectWs', () => { try { api.sys_WebSocket.close(WS_ID); } catch { /* ignore */ } return { ok: true }; }],
    ['cg:getEditorContext', () => { registerCanvasSelectionListener(api); return collectEditorContext(api); }],
    ['cg:focusFinding', (payload) => { registerCanvasSelectionListener(api); return focusFindingOnCanvas(api, payload); }],
    ['cg:highlightFindings', (payload) => { registerCanvasSelectionListener(api); return highlightAllFindings(api, payload); }],
    ['cg:clearHighlights', () => clearAllHighlights(api)],
  ];
  if (!state.ready || services.some(([topic]) => !state.registeredTopics.has(topic))) {
    try { bus.createPrivateMessageBus?.(); } catch { /* bus auto-creates on demand */ }
    let firstError = null;
    for (const [topic, handler] of services) {
      if (state.registeredTopics.has(topic)) continue;
      try { bus.rpcService(topic, handler); state.registeredTopics.add(topic); }
      catch (err) { if (!firstError) firstError = err; }
    }
    if (firstError || services.some(([topic]) => !state.registeredTopics.has(topic))) {
      setReady(state, false);
      throw firstError || new Error('CircuitGuard RPC registration incomplete.');
    }
    setReady(state, true);
  } else {
    initialized = true;
  }
  registerCanvasSelectionListener(api);
}

export function activate() {
  ensureInitialized();
}

export function deactivate() {
  let api = null;
  try {
    api = getEda();
    try { api.sys_WebSocket.close(WS_ID); } catch { /* ignore */ }
  } catch { /* ignore */ }
  removeCanvasSelectionListeners(api);
  const state = getHostState();
  state.messageBus = null;
  state.registeredTopics.clear();
  state.openPanelPromise = null;
  setReady(state, false);
}

let panelProbeSeq = 0;
function probePanelAlive(api) {
  const bus = api.sys_MessageBus;
  const timer = api.sys_Timer;
  if (!bus?.subscribe || !bus?.publish || !timer?.setTimeoutTimer) return Promise.resolve(true);
  const nonce = String(Date.now()) + '-' + (++panelProbeSeq);
  const timerId = 'cg_panel_probe_' + nonce;
  return new Promise(resolve => {
    let task;
    let done = false;
    const finish = alive => {
      if (done) return;
      done = true;
      try { timer.clearTimeoutTimer?.(timerId); } catch {}
      try { task?.cancel?.(); } catch {}
      resolve(alive);
    };
    try {
      task = bus.subscribe('cg:panel_ack', payload => {
        if (payload?.nonce === nonce) finish(true);
      });
      if (timer.setTimeoutTimer(timerId, 1200, () => finish(false), null) === false) return finish(false);
      bus.publish('cg:panel_probe', { nonce });
    } catch { finish(false); }
  });
}

async function tryOpenIFrame(api) {
  try {
    return { opened: await api.sys_IFrame.openIFrame(IFRAME_PATH, 460, 720, IFRAME_ID, PANEL_OPTIONS), error: null };
  } catch (error) {
    return { opened: false, error };
  }
}

export async function openAssistantPanel() {
  const api = getEda();
  const state = getHostState();
  if (state.openPanelPromise) return state.openPanelPromise;
  const run = (async () => {
    ensureInitialized();
    if (typeof api.sys_IFrame?.openIFrame !== 'function') throw new Error('JLCEDA Pro sys_IFrame.openIFrame 不可用。');
    if (typeof api.sys_IFrame.showIFrame === 'function') {
      try { if ((await api.sys_IFrame.showIFrame(IFRAME_ID)) === true) {
          if (await probePanelAlive(api)) return true;
          try { await api.sys_IFrame.closeIFrame(IFRAME_ID); } catch {}
        } } catch { /* proceed to openIFrame */ }
    }
    let attempt = await tryOpenIFrame(api);
    if (attempt.opened === true) return true;
    if (typeof api.sys_IFrame.closeIFrame === 'function') {
      try { await api.sys_IFrame.closeIFrame(IFRAME_ID); } catch { /* ignore stale close error */ }
      attempt = await tryOpenIFrame(api);
      if (attempt.opened === true) return true;
    }
    if (attempt.error) throw attempt.error;
    if (!attempt.opened) showNotice(api, 'CircuitGuard：openIFrame 返回 false，请在扩展管理器重新导入 v0.2.5 扩展。');
    return attempt.opened;
  })();
  state.openPanelPromise = run;
  try {
    return await run;
  } catch (err) {
    showNotice(api, `CircuitGuard 打开小窗失败：${(err && err.message) || String(err)}`);
    throw err;
  } finally {
    if (state.openPanelPromise === run) state.openPanelPromise = null;
  }
}

export async function quickAuditHighlight() {
  const api = getEda();
  try {
    ensureInitialized();
    await openAssistantPanel();
    api.sys_MessageBus.publish('cg:ui_command', { command: 'quick_audit_highlight' });
  } catch (err) {
    showNotice(api, `CircuitGuard 一键体检失败：${(err && err.message) || String(err)}`);
    throw err;
  }
}

export async function clearCanvasHighlights() {
  const api = getEda();
  try {
    ensureInitialized();
    await clearAllHighlights(api);
    showNotice(api, 'CircuitGuard：已清除原理图与 PCB 画布红框标记');
  } catch (err) {
    showNotice(api, `CircuitGuard 清除红框失败：${(err && err.message) || String(err)}`);
    throw err;
  }
}

export async function showAbout() {
  const api = getEda();
  try {
    ensureInitialized();
    await openAssistantPanel();
    api.sys_MessageBus.publish('cg:ui_command', { command: 'open_diagnostics' });
  } catch (err) {
    showNotice(api, `CircuitGuard 打开诊断失败：${(err && err.message) || String(err)}`);
    throw err;
  }
}
