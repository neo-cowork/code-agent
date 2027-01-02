import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { randomUUID, webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  BROWSER_RELAY_ACTION_METHODS_V2,
  BROWSER_RELAY_CAPABILITIES_V2,
  BROWSER_RELAY_PROTOCOL_VERSION_V2,
} from '../../../src/shared/contract/browserRelay';

const extensionRoot = path.join(process.cwd(), 'resources', 'browser-relay-extension');
const legacyRoot = path.join(process.cwd(), 'extension');
const readExt = (file: string) => fs.readFileSync(path.join(extensionRoot, file), 'utf8');

function loadExtractor() {
  const ctx = vm.createContext({ URL });
  vm.runInContext(readExt('clipper-extractor.js'), ctx);
  return vm.runInContext('globalThis.NEO_CLIPPER_EXTRACTOR', ctx) as {
    DEFAULT_WEB_SERVER_URL: string;
    DEFAULT_CAPTURE_API_URL: string;
    TAKEOVER_OVERLAY_ID: string;
    TAKEOVER_OVERLAY_ATTR: string;
    shouldSkipUrl: (url: string) => boolean;
    normalizeLoopbackUrl: (raw: string, fallback?: string) => string | null;
    extractPageSnapshot: (doc: unknown, win: unknown) => {
      url: string;
      title: string;
      content: string;
      excerpt: string;
      selection: string;
      metadata: Record<string, string>;
    };
    buildCapturePayload: (extraction: Record<string, unknown>) => Record<string, unknown> | null;
    formatTabContextChip: (ctx: Record<string, unknown>) => {
      label: string;
      promptBlock: string;
      url: string;
      title: string;
      selection: string;
    } | null;
    stripTakeoverOverlayFromHtml: (html: string) => string;
    stripTakeoverOverlayFromAxTree: (nodes: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
    stripTakeoverOverlayFromDomSnapshot: (snapshot: Record<string, unknown>) => Record<string, unknown>;
  };
}

function loadI18n() {
  const ctx = vm.createContext({});
  vm.runInContext(readExt('sidepanel-i18n.js'), ctx);
  return vm.runInContext('globalThis.NEO_SIDEPANEL_I18N', ctx) as {
    MESSAGES: { zh: Record<string, string>; en: Record<string, string> };
    detectLanguage: (raw: string) => 'zh' | 'en';
    translate: (lang: 'zh' | 'en', key: string, vars?: Record<string, unknown>) => string;
  };
}

interface FakeEl {
  id: string;
  tagName: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  placeholder: string;
  title: string;
  scrollHeight: number;
  scrollTop: number;
  innerHTML: string;
  children: FakeEl[];
  attrs: Map<string, string>;
  listeners: Map<string, Array<(event?: Record<string, unknown>) => unknown>>;
  addEventListener: (type: string, fn: (event?: Record<string, unknown>) => unknown) => void;
  click: () => Promise<void>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  appendChild: (child: FakeEl) => FakeEl;
  remove: () => void;
  focus: () => void;
  parent: FakeEl | null;
}

function makeEl(id: string, tagName = 'div'): FakeEl {
  const el: FakeEl = {
    id,
    tagName,
    className: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    placeholder: '',
    title: '',
    scrollHeight: 0,
    scrollTop: 0,
    innerHTML: '',
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    parent: null,
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    async click() {
      for (const fn of this.listeners.get('click') || []) {
        await fn({});
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    setAttribute(k, v) {
      this.attrs.set(k, v);
    },
    getAttribute(k) {
      return this.attrs.get(k);
    },
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (this.parent) {
        this.parent.children = this.parent.children.filter((c) => c !== this);
        this.parent = null;
      }
    },
    focus: vi.fn(),
  };
  return el;
}

function createSidePanelHarness(options?: {
  sessionStore?: Record<string, unknown>;
  localStore?: Record<string, unknown>;
  fetchImpl?: ReturnType<typeof vi.fn>;
  sendMessageImpl?: ReturnType<typeof vi.fn>;
  navigatorLang?: string;
}) {
  const elements = new Map<string, FakeEl>();
  const ids = [
    'appTitle', 'appSubtitle', 'langToggle', 'settingsToggle',
    'serverDot', 'serverStatusText', 'relayDot', 'relayStatusText', 'clipCounter',
    'settingsPanel', 'webServerUrl', 'captureApiUrl', 'authToken', 'relayPortValue',
    'webServerLabel', 'webServerHint', 'captureServerLabel', 'captureServerHint',
    'authTokenLabel', 'relayPortLabel', 'relayOptionsLink', 'saveSettingsBtn',
    'testConnectionBtn', 'settingsStatus',
    'activeLeaseBanner', 'activeLeaseTitle', 'activeLeaseMeta', 'stopLeaseBtn',
    'pendingLeaseBanner', 'pendingLeaseTitle', 'pendingLeaseOrigin',
    'pendingFocusWrap', 'pendingAllowFocus', 'pendingLeaseAllowFocus',
    'approveLeaseBtn', 'denyLeaseBtn', 'toast',
    'chatStream', 'emptyState', 'emptyStateTitle', 'emptyStateBody',
    'attachTabBtn', 'clipPageBtn', 'clearChatBtn', 'contextChips',
    'promptInput', 'sendBtn',
  ];
  for (const id of ids) {
    elements.set(id, makeEl(id));
  }
  const chatStream = elements.get('chatStream')!;
  chatStream.appendChild(elements.get('emptyState')!);

  const localStore: Record<string, unknown> = { ...(options?.localStore || {}) };
  const sessionStore: Record<string, unknown> = { ...(options?.sessionStore || {}) };
  const runtimeListeners: Array<(msg: Record<string, unknown>) => void> = [];

  const sendMessage = options?.sendMessageImpl || vi.fn(async (msg: Record<string, unknown>) => {
    if (msg.type === 'getStatus') {
      return {
        connectionState: 'connected',
        handshakeComplete: true,
        port: 23001,
        activeLeaseCount: 0,
        activeLeases: [],
        clippedCount: 0,
        currentTab: { title: 'Example', url: 'https://example.test/article', lease: null },
        pendingLease: null,
      };
    }
    return { ok: true };
  });

  const fetchMock = options?.fetchImpl || vi.fn(async (url: string) => {
    if (url.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    if (url.endsWith('/api/sessions')) return { ok: true, status: 200, json: async () => ({ data: { id: 'sess-1' } }) };
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ reply: 'Summary from Neo' }),
    };
  });

  const document = {
    documentElement: { lang: 'en' },
    getElementById: (id: string) => elements.get(id) || null,
    createElement: (tag: string) => makeEl('', tag),
  };

  const chrome = {
    storage: {
      local: {
        get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in localStore).map((k) => [k, localStore[k]]))),
        set: vi.fn(async (values: Record<string, unknown>) => Object.assign(localStore, values)),
      },
      session: {
        get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in sessionStore).map((k) => [k, sessionStore[k]]))),
        set: vi.fn(async (values: Record<string, unknown>) => Object.assign(sessionStore, values)),
        remove: vi.fn(async (keys: string[]) => {
          for (const k of keys) delete sessionStore[k];
        }),
      },
    },
    runtime: {
      sendMessage,
      onMessage: {
        addListener: (fn: (msg: Record<string, unknown>) => void) => runtimeListeners.push(fn),
      },
    },
  };

  const ctx = vm.createContext({
    URL,
    chrome,
    document,
    navigator: { language: options?.navigatorLang || 'en-US' },
    fetch: fetchMock,
    setTimeout,
    clearTimeout,
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
  });
  vm.runInContext(readExt('clipper-extractor.js'), ctx);
  vm.runInContext(readExt('sidepanel-i18n.js'), ctx);
  vm.runInContext(readExt('sidepanel.js'), ctx);

  return { elements, localStore, sessionStore, sendMessage, fetchMock, runtimeListeners };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('Unified Chrome Extension — Manifest, Clipper & Side Panel', () => {
  it('declares MV3 sidePanel, contextMenus, scripting without <all_urls> and preserves version 0.2.0', () => {
    const manifest = JSON.parse(readExt('manifest.json')) as {
      manifest_version: number;
      version: string;
      permissions: string[];
      host_permissions: string[];
      side_panel?: { default_path: string };
      action?: { default_popup?: string; default_icon?: Record<string, string> };
      icons?: Record<string, string>;
    };
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe('0.2.0');
    expect(manifest.permissions).toEqual(expect.arrayContaining([
      'debugger', 'tabs', 'activeTab', 'storage', 'alarms', 'sidePanel', 'contextMenus', 'scripting',
    ]));
    expect(manifest.host_permissions).not.toContain('<all_urls>');
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.action?.default_popup).toBe('popup.html');
    for (const iconPath of Object.values(manifest.icons || {})) {
      expect(fs.existsSync(path.join(extensionRoot, iconPath))).toBe(true);
    }
    expect(fs.existsSync(path.join(extensionRoot, 'sidepanel.html'))).toBe(true);
    expect(fs.existsSync(path.join(extensionRoot, 'sidepanel.js'))).toBe(true);
    expect(fs.existsSync(path.join(extensionRoot, 'sidepanel.css'))).toBe(true);
    expect(fs.existsSync(path.join(extensionRoot, 'takeover-overlay.js'))).toBe(true);
    expect(fs.existsSync(path.join(extensionRoot, 'clipper-extractor.js'))).toBe(true);
    expect(fs.existsSync(path.join(extensionRoot, 'sidepanel-i18n.js'))).toBe(true);
    expect(fs.existsSync(path.join(legacyRoot, 'README.md'))).toBe(true);
  });

  it('keeps zero dead chrome.tabs.query({}) enumerations in production extension scripts', () => {
    for (const file of ['background.js', 'popup.js', 'sidepanel.js', 'takeover-overlay.js', 'clipper-extractor.js']) {
      expect(readExt(file)).not.toMatch(/chrome\.tabs\.query\(\s*\{\s*\}\s*\)/);
    }
  });

  it('validates loopback URLs, strips overlay nodes, and extracts readable markdown & metadata', () => {
    const extractor = loadExtractor();
    expect(extractor.shouldSkipUrl('chrome://extensions')).toBe(true);
    expect(extractor.shouldSkipUrl('about:blank')).toBe(true);
    expect(extractor.shouldSkipUrl('https://example.test/post')).toBe(false);

    expect(extractor.normalizeLoopbackUrl('http://127.0.0.1:8180')).toBe('http://127.0.0.1:8180');
    expect(extractor.normalizeLoopbackUrl('http://localhost:8080/')).toBe('http://localhost:8080');
    expect(extractor.normalizeLoopbackUrl('https://evil.example:8180')).toBeNull();
    expect(extractor.normalizeLoopbackUrl('http://127.0.0.1:8180?leak=1')).toBeNull();
    expect(extractor.normalizeLoopbackUrl('http://user:pass@127.0.0.1:8180')).toBeNull();

    const longBody = 'Agent Neo unifies browser relay, side panel chat, and knowledge base clipping safely. '.repeat(3);
    const removedSelectors: string[] = [];
    const articleNode = {
      nodeType: 1,
      tagName: 'ARTICLE',
      childNodes: [
        { nodeType: 1, tagName: 'H1', textContent: 'Unified Extension', getAttribute: () => null, childNodes: [] },
        { nodeType: 1, tagName: 'P', textContent: longBody, getAttribute: () => null, childNodes: [] },
        {
          nodeType: 1,
          id: extractor.TAKEOVER_OVERLAY_ID,
          tagName: 'DIV',
          textContent: 'Agent Neo is controlling this tab',
          getAttribute: (k: string) => (k === extractor.TAKEOVER_OVERLAY_ATTR ? 'takeover' : null),
          childNodes: [],
        },
      ],
      getAttribute: () => null,
    };
    const fakeDoc = {
      title: 'Unified Extension Post',
      URL: 'https://example.test/post',
      cloneNode: () => ({
        querySelectorAll: (sel: string) => {
          removedSelectors.push(sel);
          return [];
        },
        querySelector: (sel: string) => (sel === 'article' ? articleNode : null),
        body: articleNode,
      }),
      querySelector: (sel: string) => {
        if (sel === 'meta[name="author"]') return { getAttribute: () => 'Neo Team' };
        if (sel === 'meta[name="description"]') return { getAttribute: () => 'Demo description' };
        return null;
      },
    };
    const fakeWin = {
      location: { href: 'https://example.test/post' },
      getSelection: () => ({ toString: () => 'Highlighted snippet' }),
    };

    const snapshot = extractor.extractPageSnapshot(fakeDoc, fakeWin);
    expect(removedSelectors).toContain(`#${extractor.TAKEOVER_OVERLAY_ID}`);
    expect(removedSelectors).toContain(`[${extractor.TAKEOVER_OVERLAY_ATTR}]`);
    expect(snapshot.content).toContain('# Unified Extension');
    expect(snapshot.content).not.toContain('controlling this tab');
    expect(snapshot.selection).toBe('Highlighted snippet');
    expect(snapshot.metadata).toEqual({ author: 'Neo Team', description: 'Demo description' });

    const payload = extractor.buildCapturePayload(snapshot);
    expect(payload).toMatchObject({
      url: 'https://example.test/post',
      title: 'Unified Extension Post',
      source: 'browser_extension',
      metadata: { author: 'Neo Team', description: 'Demo description' },
    });
    expect(extractor.buildCapturePayload({ url: 'https://example.test', title: 'Short', content: 'tiny' })).toBeNull();

    const chip = extractor.formatTabContextChip(snapshot);
    expect(chip?.label).toBe('@Tab · Unified Extension Post');
    expect(chip?.promptBlock).toContain('Selected text:\nHighlighted snippet');
  });

  it('maintains full zh/en localization key parity with no empty strings', () => {
    const i18n = loadI18n();
    const zhKeys = Object.keys(i18n.MESSAGES.zh).sort();
    const enKeys = Object.keys(i18n.MESSAGES.en).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const key of zhKeys) {
      expect(i18n.MESSAGES.zh[key].trim().length).toBeGreaterThan(0);
      expect(i18n.MESSAGES.en[key].trim().length).toBeGreaterThan(0);
    }
    expect(i18n.detectLanguage('zh-CN')).toBe('zh');
    expect(i18n.detectLanguage('en-US')).toBe('en');
    expect(i18n.translate('zh', 'clippedCountLabel', { count: 3 })).toBe('已采集 3 篇');
    expect(i18n.translate('en', 'clippedCountLabel', { count: 3 })).toBe('3 clipped');
  });

  it('pre-fills Side Panel from context-menu selection handoff, attaches @Tab, chats with webServer, and rejects non-loopback URLs', async () => {
    const harness = createSidePanelHarness({
      sessionStore: {
        pendingSidePanelPromptV1: {
          type: 'selection',
          text: 'Zero-trust tab leases prevent silent takeover.',
          url: 'https://docs.example.test/relay',
          title: 'Relay Spec',
        },
      },
      sendMessageImpl: vi.fn(async (msg: Record<string, unknown>) => {
        if (msg.type === 'getStatus') {
          return {
            connectionState: 'connected',
            handshakeComplete: true,
            port: 23001,
            activeLeaseCount: 1,
            activeLeases: [{
              leaseId: 'lease-active-1',
              origin: 'https://docs.example.test',
              hostname: 'docs.example.test',
              state: 'leased',
              expiresAtMs: Date.now() + 60_000,
            }],
            clippedCount: 2,
            currentTab: {
              title: 'Relay Spec',
              url: 'https://docs.example.test/relay',
              lease: {
                leaseId: 'lease-active-1',
                origin: 'https://docs.example.test',
                hostname: 'docs.example.test',
                state: 'leased',
                expiresAtMs: Date.now() + 60_000,
              },
            },
            pendingLease: null,
          };
        }
        if (msg.type === 'getActiveTabContext') {
          return {
            ok: true,
            context: {
              title: 'Relay Spec',
              url: 'https://docs.example.test/relay',
              excerpt: 'Excerpt content from page',
              selection: 'Zero-trust tab leases',
            },
          };
        }
        if (msg.type === 'clipCurrentTab') {
          return { ok: true, clippedCount: 3 };
        }
        if (msg.type === 'returnLeaseById') {
          return { returned: true, leaseId: msg.leaseId };
        }
        return { ok: true };
      }),
    });

    await flush();
    expect(harness.elements.get('promptInput')?.value).toContain('Zero-trust tab leases prevent silent takeover.');
    expect(harness.sessionStore.pendingSidePanelPromptV1).toBeUndefined();
    expect(harness.elements.get('activeLeaseBanner')?.hidden).toBe(false);
    expect(harness.elements.get('clipCounter')?.textContent).toBe('2 clipped');

    // Attach @Tab context replaces same URL chip cleanly.
    await harness.elements.get('attachTabBtn')!.click();
    expect(harness.elements.get('contextChips')?.children).toHaveLength(1);

    // Clip to KB updates count and toast.
    await harness.elements.get('clipPageBtn')!.click();
    await flush();
    expect(harness.elements.get('clipCounter')?.textContent).toBe('3 clipped');
    expect(harness.elements.get('toast')?.textContent).toBe('Saved to Neo Knowledge Base');

    // Reject non-loopback server URL in settings.
    harness.elements.get('webServerUrl')!.value = 'https://remote.attacker.test';
    await harness.elements.get('saveSettingsBtn')!.click();
    await flush();
    expect(harness.elements.get('settingsStatus')?.className).toContain('error');
    expect(harness.localStore.neoWebServerUrl).toBeUndefined();

    // Stop active lease directly from Side Panel.
    await harness.elements.get('stopLeaseBtn')!.click();
    await flush();
    expect(harness.sendMessage).toHaveBeenCalledWith({
      type: 'returnLeaseById',
      leaseId: 'lease-active-1',
    });

    // Send chat message to local webServer (/api/sessions + /api/run).
    await harness.elements.get('sendBtn')!.click();
    await flush();
    expect(harness.fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8180/api/sessions',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(harness.fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8180/api/run',
      expect.objectContaining({ method: 'POST' }),
    );
    const messages = harness.elements.get('chatStream')!.children.slice(1);
    expect(messages).toHaveLength(2);
    expect(messages[1].children[1].textContent).toBe('Summary from Neo');
  });

  it('registers context menus, hands off selection to Side Panel, and enforces sender checks on worker handlers', async () => {
    const contextMenus = {
      create: vi.fn(),
      removeAll: vi.fn((cb: () => void) => cb()),
      onClicked: {
        listeners: [] as Array<(info: Record<string, unknown>, tab: Record<string, unknown>) => void>,
        addListener(fn: (info: Record<string, unknown>, tab: Record<string, unknown>) => void) {
          this.listeners.push(fn);
        },
      },
    };
    const sidePanel = { open: vi.fn(async () => undefined) };
    const sessionStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = { neoCaptureApiUrl: 'http://127.0.0.1:8080' };
    const runtimeListeners: Array<(msg: Record<string, unknown>, sender: Record<string, unknown>, cb: (res: Record<string, unknown>) => void) => boolean> = [];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/browser-relay/config')) {
        return { ok: true, status: 200, json: async () => ({ port: 23001, token: 'mem-token' }) };
      }
      if (url.endsWith('/api/capture')) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'cap-1' } }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });

    const chrome = {
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
      alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
      contextMenus,
      sidePanel,
      scripting: {
        executeScript: vi.fn(async () => [{
          result: {
            url: 'https://example.test/read',
            title: 'Readable Page',
            content: 'Readable article body that is definitely well over one hundred characters long for testing the unified Clipper workflow.',
            excerpt: 'Readable article body',
            selection: 'selected phrase',
            metadata: { author: 'Tester' },
          },
        }]),
      },
      storage: {
        session: {
          get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in sessionStore).map((k) => [k, sessionStore[k]]))),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(sessionStore, values)),
        },
        local: {
          get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in localStore).map((k) => [k, localStore[k]]))),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(localStore, values)),
        },
        onChanged: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 12, windowId: 1, index: 0, active: true, pinned: false, title: 'Readable Page', url: 'https://example.test/read' }]),
        get: vi.fn(async () => ({ id: 12, windowId: 1, index: 0, active: true, pinned: false, title: 'Readable Page', url: 'https://example.test/read' })),
        onRemoved: { addListener: vi.fn() },
        onUpdated: { addListener: vi.fn() },
        sendMessage: vi.fn(async () => undefined),
      },
      windows: {
        get: vi.fn(async () => ({ id: 1, focused: true })),
        create: vi.fn(async () => ({ id: 9, focused: true })),
        update: vi.fn(async () => ({ id: 9, focused: true })),
      },
      debugger: {
        attach: vi.fn(async () => undefined),
        detach: vi.fn(async () => undefined),
        sendCommand: vi.fn(async () => ({})),
        onDetach: { addListener: vi.fn() },
        onEvent: { addListener: vi.fn() },
      },
      runtime: {
        getPlatformInfo: vi.fn(async () => ({ os: 'linux' })),
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn) },
        sendMessage: vi.fn(async () => undefined),
      },
    };

    class DummySocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = 1;
      send() {}
      close() {}
    }

    const ctx = vm.createContext({
      AbortController,
      URL,
      chrome,
      console: { warn: vi.fn(), log: vi.fn(), error: vi.fn() },
      crypto: { randomUUID, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
      fetch: fetchMock,
      WebSocket: DummySocket,
      setTimeout,
      clearTimeout,
      structuredClone,
      importScripts: vi.fn(),
      navigator: { language: 'en-US' },
    });
    vm.runInContext(readExt('protocol-v2.js'), ctx);
    vm.runInContext(readExt('clipper-extractor.js'), ctx);
    vm.runInContext(readExt('sidepanel-i18n.js'), ctx);
    vm.runInContext(readExt('background.js'), ctx);
    await flush();

    // Context menus registered cleanly.
    expect(contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      id: 'neo-ask-about-selection',
      contexts: ['selection'],
    }));
    expect(contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      id: 'neo-clip-page',
    }));

    // Trigger right-click "Ask Agent Neo about selection".
    contextMenus.onClicked.listeners[0](
      { menuItemId: 'neo-ask-about-selection', selectionText: 'Hello Neo' },
      { id: 12, windowId: 1, url: 'https://example.test/read', title: 'Readable Page' },
    );
    await flush();
    expect(sessionStore.pendingSidePanelPromptV1).toMatchObject({
      type: 'selection',
      text: 'Hello Neo',
      url: 'https://example.test/read',
    });
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 12 });

    const callWorker = (msg: Record<string, unknown>, sender: Record<string, unknown>) => (
      new Promise<Record<string, unknown>>((resolve) => {
        runtimeListeners[0](msg, sender, resolve);
      })
    );

    // Reject privileged UI messages sent from a webpage content script.
    const blockedClip = await callWorker({ type: 'clipCurrentTab' }, { tab: { id: 12 } });
    expect(blockedClip.error).toMatchObject({ code: 'RELAY_ACTION_NOT_ALLOWED' });

    const blockedReturn = await callWorker({ type: 'returnLeaseById', leaseId: 'lease-1' }, { tab: { id: 12 } });
    expect(blockedReturn.error).toMatchObject({ code: 'RELAY_ACTION_NOT_ALLOWED' });

    // Allow clipCurrentTab from extension UI page.
    const clipRes = await callWorker({ type: 'clipCurrentTab' }, {});
    expect(clipRes).toMatchObject({ ok: true, clippedCount: 1 });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/api/capture',
      expect.objectContaining({ method: 'POST' }),
    );

    // Verify protocol v2 constants remain untouched.
    const proto = vm.runInContext('globalThis.NEO_BROWSER_RELAY_V2', ctx) as {
      protocolVersion: string;
      capabilities: string[];
      actionMethods: Record<string, string>;
    };
    expect(proto.protocolVersion).toBe(BROWSER_RELAY_PROTOCOL_VERSION_V2);
    expect(proto.capabilities).toEqual([...BROWSER_RELAY_CAPABILITIES_V2]);
    expect(proto.actionMethods).toEqual(BROWSER_RELAY_ACTION_METHODS_V2);
  });

  it('parses real POST /api/run SSE event framing without leaking reasoning, duplicating text, or dropping errors', async () => {
    const sseBody = [
      'event: message',
      `data: ${JSON.stringify({ role: 'user', content: 'USER_PROMPT_SHOULD_NOT_ECHO' })}`,
      '',
      'event: stream_reasoning',
      `data: ${JSON.stringify({ content: 'SECRET_REASONING_1' })}`,
      '',
      'event: message_delta',
      `data: ${JSON.stringify({ path: 'reasoning', text: 'SECRET_REASONING_2' })}`,
      '',
      'event: message_delta',
      `data: ${JSON.stringify({ path: 'content', text: 'Hello ' })}`,
      '',
      'event: stream_chunk',
      `data: ${JSON.stringify({ content: 'DUPLICATE_CHUNK' })}`,
      '',
      'event: message_delta',
      `data: ${JSON.stringify({ path: 'content', text: 'Neo!' })}`,
      '',
      'event: message',
      `data: ${JSON.stringify({ role: 'assistant', content: 'DUPLICATE_FINAL_MESSAGE' })}`,
      '',
    ].join('\n');

    const streamHarness = createSidePanelHarness({
      fetchImpl: vi.fn(async (url: string) => {
        if (url.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/api/sessions')) return { ok: true, status: 200, json: async () => ({ data: { id: 'sess-sse' } }) };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream; charset=utf-8' },
          text: async () => sseBody,
        };
      }),
    });
    await flush();
    streamHarness.elements.get('promptInput')!.value = 'Explain this';
    await streamHarness.elements.get('sendBtn')!.click();
    await flush();

    const chatBubbles = streamHarness.elements.get('chatStream')!.children.slice(1);
    expect(chatBubbles).toHaveLength(2);
    expect(chatBubbles[1].className).toBe('msg assistant');
    expect(chatBubbles[1].children[1].textContent).toBe('Hello Neo!');

    // Fallback to stream_chunk when no message_delta arrives, and surface event: error cleanly.
    const chunkAndErrorSse = [
      'event: stream_reasoning',
      `data: ${JSON.stringify({ content: 'HIDDEN_THINKING' })}`,
      '',
      'event: stream_chunk',
      `data: ${JSON.stringify({ content: 'Partial reply' })}`,
      '',
      'event: error',
      `data: ${JSON.stringify({ message: 'Model rate limit exceeded' })}`,
      '',
    ].join('\n');
    const errorHarness = createSidePanelHarness({
      fetchImpl: vi.fn(async (url: string) => {
        if (url.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/api/sessions')) return { ok: true, status: 200, json: async () => ({ data: { id: 'sess-err' } }) };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          text: async () => chunkAndErrorSse,
        };
      }),
    });
    await flush();
    errorHarness.elements.get('promptInput')!.value = 'Hi';
    await errorHarness.elements.get('sendBtn')!.click();
    await flush();

    const errBubbles = errorHarness.elements.get('chatStream')!.children.slice(1);
    expect(errBubbles).toHaveLength(3);
    expect(errBubbles[1].children[1].textContent).toBe('Partial reply');
    expect(errBubbles[2].className).toBe('msg error');
    expect(errBubbles[2].children[1].textContent).toContain('Model rate limit exceeded');

    // Pure error stream must never be misreported as chatEmptyReply.
    const pureErrorHarness = createSidePanelHarness({
      fetchImpl: vi.fn(async (url: string) => {
        if (url.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/api/sessions')) return { ok: true, status: 200, json: async () => ({ data: { id: 'sess-err2' } }) };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          text: async () => `event: error\ndata: ${JSON.stringify({ message: 'Upstream timeout' })}\n\n`,
        };
      }),
    });
    await flush();
    pureErrorHarness.elements.get('promptInput')!.value = 'Retry';
    await pureErrorHarness.elements.get('sendBtn')!.click();
    await flush();

    const pureErrBubbles = pureErrorHarness.elements.get('chatStream')!.children.slice(1);
    expect(pureErrBubbles).toHaveLength(2);
    expect(pureErrBubbles[1].className).toBe('msg error');
    expect(pureErrBubbles[1].children[1].textContent).toContain('Upstream timeout');
  });
});
