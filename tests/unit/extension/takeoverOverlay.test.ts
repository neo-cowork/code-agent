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
const readExt = (file: string) => fs.readFileSync(path.join(extensionRoot, file), 'utf8');

interface DomNode {
  id: string;
  tagName: string;
  className: string;
  textContent: string;
  innerHTML: string;
  hidden: boolean;
  disabled: boolean;
  type: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: DomNode[];
  parent: DomNode | null;
  shadowRoot: DomNode | null;
  listeners: Record<string, Array<() => void>>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  appendChild: (node: DomNode) => DomNode;
  remove: () => void;
  attachShadow: (opts: { mode: string }) => DomNode;
  addEventListener: (event: string, fn: () => void) => void;
  getElementById: (id: string) => DomNode | null;
}

function createDomNode(tagName: string): DomNode {
  const node: DomNode = {
    id: '',
    tagName,
    className: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    type: '',
    style: {},
    attrs: {},
    children: [],
    parent: null,
    shadowRoot: null,
    listeners: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getAttribute(k) {
      return this.attrs[k];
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
    attachShadow() {
      const shadow = createDomNode('#shadow-root');
      this.shadowRoot = shadow;
      return shadow;
    },
    addEventListener(event, fn) {
      this.listeners[event] = this.listeners[event] || [];
      this.listeners[event].push(fn);
    },
    getElementById(id) {
      for (const child of this.children) {
        if (child.id === id) return child;
        const nested = child.getElementById(id);
        if (nested) return nested;
      }
      return null;
    },
  };
  return node;
}

function createOverlayHarness(lang = 'zh-CN') {
  const docRoot = createDomNode('html');
  const doc = {
    documentElement: docRoot,
    body: createDomNode('body'),
    createElement: (tag: string) => createDomNode(tag),
    getElementById: (id: string) => docRoot.getElementById(id),
  };
  const winListeners: Record<string, Array<() => void>> = {};
  const msgListeners: Array<(msg: Record<string, unknown>, sender: unknown, cb: (res: unknown) => void) => boolean> = [];
  const sendMessage = vi.fn(async () => ({ returned: true }));

  const ctx = vm.createContext({
    document: doc,
    navigator: { language: lang },
    chrome: {
      runtime: {
        sendMessage,
        onMessage: { addListener: (fn: (typeof msgListeners)[number]) => msgListeners.push(fn) },
      },
    },
    addEventListener: (event: string, fn: () => void) => {
      winListeners[event] = winListeners[event] || [];
      winListeners[event].push(fn);
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });

  vm.runInContext(readExt('takeover-overlay.js'), ctx);
  const api = vm.runInContext('globalThis.__NEO_TAKEOVER_OVERLAY_API__', ctx) as {
    OVERLAY_ID: string;
    OVERLAY_ATTR: string;
    show: (payload: Record<string, unknown>) => boolean;
    hide: () => void;
    getState: () => Record<string, unknown>;
  };

  return { docRoot, msgListeners, winListeners, sendMessage, api };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('Active Tab Takeover Glowing Border Overlay', () => {
  it('mounts click-through Shadow DOM glow border with localized stop pill and cleans up on stop/hide/expiry/pagehide', async () => {
    const harness = createOverlayHarness('zh-CN');

    const shown = harness.api.show({
      leaseId: 'lease-overlay-1',
      origin: 'https://example.test',
      expiresAtMs: Date.now() + 60_000,
      lang: 'zh',
    });
    expect(shown).toBe(true);

    const host = harness.docRoot.getElementById('neo-takeover-overlay-root');
    expect(host).not.toBeNull();
    expect(host?.getAttribute('data-neo-internal-overlay')).toBe('takeover');
    expect(host?.getAttribute('aria-hidden')).toBe('true');
    expect(host?.style.pointerEvents).toBe('none');

    const shadow = host!.shadowRoot!;
    const styleNode = shadow.children.find((c) => c.tagName === 'style');
    expect(styleNode?.textContent).toContain('pointer-events: none');
    expect(styleNode?.textContent).toContain('pointer-events: auto');
    expect(styleNode?.textContent).toContain('prefers-reduced-motion');
    expect(shadow.getElementById('neo-takeover-label')?.textContent).toBe('Agent Neo 正在操作此标签页');
    expect(shadow.getElementById('neo-takeover-stop')?.textContent).toBe('停止控制');

    // Clicking Stop control revokes the lease via background message and removes overlay.
    shadow.getElementById('neo-takeover-stop')!.listeners.click[0]();
    await flush();
    expect(harness.sendMessage).toHaveBeenCalledWith({
      type: 'stopTakeoverFromOverlay',
      leaseId: 'lease-overlay-1',
    });
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).toBeNull();

    // Hide message cleans up overlay.
    harness.msgListeners[0](
      { type: 'neoTakeoverOverlay', action: 'show', leaseId: 'lease-overlay-2', expiresAtMs: Date.now() + 60_000, lang: 'en' },
      {},
      () => {},
    );
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')?.shadowRoot?.getElementById('neo-takeover-stop')?.textContent)
      .toBe('Stop control');
    harness.msgListeners[0](
      { type: 'neoTakeoverOverlay', action: 'hide', leaseId: 'lease-overlay-2' },
      {},
      () => {},
    );
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).toBeNull();

    // Pagehide removes overlay cleanly.
    harness.api.show({ leaseId: 'lease-overlay-3', expiresAtMs: Date.now() + 60_000 });
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).not.toBeNull();
    harness.winListeners.pagehide[0]();
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).toBeNull();

    // Auto-expiry removes overlay promptly.
    harness.api.show({ leaseId: 'lease-overlay-4', expiresAtMs: Date.now() + 30 });
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(harness.docRoot.getElementById('neo-takeover-overlay-root')).toBeNull();
  });

  it('strips overlay nodes from HTML, DOMSnapshot, and Accessibility tree outputs', () => {
    const ctx = vm.createContext({ URL });
    vm.runInContext(readExt('clipper-extractor.js'), ctx);
    const extractor = vm.runInContext('globalThis.NEO_CLIPPER_EXTRACTOR', ctx) as {
      stripTakeoverOverlayFromHtml: (html: string) => string;
      stripTakeoverOverlayFromAxTree: (nodes: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
      stripTakeoverOverlayFromDomSnapshot: (snapshot: Record<string, unknown>) => Record<string, unknown>;
    };

    const html = '<main><button>Buy</button></main><div id="neo-takeover-overlay-root" data-neo-internal-overlay="takeover"><span>Agent Neo</span></div>';
    expect(extractor.stripTakeoverOverlayFromHtml(html)).toBe('<main><button>Buy</button></main>');

    const axNodes = [
      { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2', '3'] },
      { nodeId: '2', role: { value: 'button' }, name: { value: 'Buy' }, childIds: [] },
      { nodeId: '3', role: { value: 'group' }, properties: [{ name: 'data-neo-internal-overlay', value: { value: 'takeover' } }], childIds: ['4'] },
      { nodeId: '4', role: { value: 'button' }, name: { value: 'Stop control' }, childIds: [] },
    ];
    const filteredAx = extractor.stripTakeoverOverlayFromAxTree(axNodes);
    expect(filteredAx.map((n) => n.nodeId)).toEqual(['1', '2']);
    expect(filteredAx[0].childIds).toEqual(['2']);

    const domSnapshot = {
      strings: ['id', 'neo-takeover-overlay-root', 'button'],
      documents: [{
        nodes: {
          parentIndex: [-1, 0, 0, 2],
          nodeName: [0, 2, 0, 2],
          attributes: [[], [], [0, 1], []],
        },
        layout: {
          nodeIndex: [1, 2, 3],
          bounds: [[0, 0, 100, 40], [0, 0, 1280, 720], [10, 10, 80, 30]],
        },
      }],
    };
    const cleaned = extractor.stripTakeoverOverlayFromDomSnapshot(domSnapshot) as {
      documents: Array<{ nodes: { parentIndex: number[] }; layout: { nodeIndex: number[] } }>;
    };
    expect(cleaned.documents[0].nodes.parentIndex).toEqual([-1, 0]);
    expect(cleaned.documents[0].layout.nodeIndex).toEqual([1]);
  });

  it('wires overlay show on approve, hide on disconnect/return, re-show on same-origin update, and verifies stop sender tab', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const tabMessages: Array<{ tabId: number; message: Record<string, unknown> }> = [];
    const tabs = new Map<number, Record<string, unknown>>([
      [7, { id: 7, windowId: 3, index: 0, pinned: false, active: true, title: 'App', url: 'https://app.example.test/' }],
    ]);
    const windows = new Map<number, Record<string, unknown>>([[3, { id: 3, focused: true }]]);
    const sessionStore: Record<string, unknown> = {};
    const runtimeListeners: Array<(msg: Record<string, unknown>, sender: Record<string, unknown>, cb: (res: Record<string, unknown>) => void) => boolean> = [];
    const onUpdatedListeners: Array<(tabId: number, changeInfo: Record<string, unknown>, tab: Record<string, unknown>) => void> = [];
    let socketRef: FakeSocket | null = null;

    class FakeSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 3;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        socketRef = this;
      }
      open() {
        this.readyState = 1;
        this.onopen?.();
      }
      receive(msg: Record<string, unknown>) {
        this.onmessage?.({ data: JSON.stringify(msg) });
      }
      send(raw: string) {
        sent.push(JSON.parse(raw) as Record<string, unknown>);
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    const executeScript = vi.fn(async () => []);
    const chrome = {
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
      alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
      scripting: { executeScript },
      storage: {
        session: {
          get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in sessionStore).map((k) => [k, sessionStore[k]]))),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(sessionStore, values)),
        },
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
        onChanged: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn(async (q: Record<string, unknown>) => (
          Number.isInteger(q.windowId)
            ? [...tabs.values()].filter((t) => t.windowId === q.windowId)
            : [...tabs.values()].filter((t) => t.active)
        )),
        get: vi.fn(async (id: number) => ({ ...tabs.get(id)! })),
        create: vi.fn(async (input: Record<string, unknown>) => {
          const tab = { id: 8, index: 1, pinned: false, active: false, ...input };
          tabs.set(8, tab);
          return { ...tab };
        }),
        update: vi.fn(async (id: number, update: Record<string, unknown>) => {
          Object.assign(tabs.get(id)!, update);
          return { ...tabs.get(id)! };
        }),
        move: vi.fn(async (id: number, move: Record<string, unknown>) => {
          Object.assign(tabs.get(id)!, move);
          return { ...tabs.get(id)! };
        }),
        remove: vi.fn(async (id: number) => {
          tabs.delete(id);
        }),
        sendMessage: vi.fn(async (tabId: number, message: Record<string, unknown>) => {
          tabMessages.push({ tabId, message });
        }),
        onRemoved: { addListener: vi.fn() },
        onUpdated: { addListener: (fn: (typeof onUpdatedListeners)[number]) => onUpdatedListeners.push(fn) },
      },
      windows: {
        get: vi.fn(async (id: number) => ({ ...windows.get(id)! })),
        create: vi.fn(async (input: Record<string, unknown>) => {
          const win = { id: 20, focused: true, type: 'normal' };
          windows.set(20, win);
          Object.assign(tabs.get(Number(input.tabId))!, { windowId: 20, index: 0, active: true });
          return win;
        }),
        update: vi.fn(async () => ({})),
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
        onMessage: { addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn) },
      },
    };

    const ctx = vm.createContext({
      AbortController,
      URL,
      chrome,
      console: { warn: vi.fn(), log: vi.fn(), error: vi.fn() },
      crypto: { randomUUID, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
      fetch: vi.fn(async () => ({ ok: true, json: async () => ({ port: 23001, token: 'tok' }) })),
      WebSocket: FakeSocket,
      setTimeout,
      clearTimeout,
      structuredClone,
      importScripts: vi.fn(),
      navigator: { language: 'zh-CN' },
    });
    vm.runInContext(readExt('protocol-v2.js'), ctx);
    vm.runInContext(readExt('clipper-extractor.js'), ctx);
    vm.runInContext(readExt('sidepanel-i18n.js'), ctx);
    vm.runInContext(readExt('background.js'), ctx);
    await flush();

    socketRef!.open();
    socketRef!.receive({
      type: 'hello_ack',
      protocolVersion: BROWSER_RELAY_PROTOCOL_VERSION_V2,
      connectionGeneration: 'gen-1',
      requiredCapabilities: [...BROWSER_RELAY_CAPABILITIES_V2],
    });
    socketRef!.receive({
      type: 'lease.request',
      protocolVersion: BROWSER_RELAY_PROTOCOL_VERSION_V2,
      requestId: 'req-overlay',
      surfaceSessionId: 'ss-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      agentId: 'agent-1',
      domainScopes: ['selected-tab-origin'],
      actionScopes: [...Object.keys(BROWSER_RELAY_ACTION_METHODS_V2), 'close', 'lease:return'],
      consentDeadlineAt: Date.now() + 20_000,
      expiresAt: Date.now() + 60_000,
    });
    await flush();

    const callWorker = (msg: Record<string, unknown>, sender: Record<string, unknown>) => (
      new Promise<Record<string, unknown>>((resolve) => {
        runtimeListeners[0](msg, sender, resolve);
      })
    );

    const approval = await callWorker({ type: 'approvePendingLease', allowFocus: false }, {});
    await flush();
    const leaseId = (approval.lease as { leaseId: string }).leaseId;

    // Overlay injected & shown upon lease approval.
    expect(executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ['takeover-overlay.js'],
    });
    expect(tabMessages).toContainEqual({
      tabId: 7,
      message: expect.objectContaining({
        type: 'neoTakeoverOverlay',
        action: 'show',
        leaseId,
        origin: 'https://app.example.test',
      }),
    });

    // Cross-origin tab load hides overlay; same-origin re-shows overlay.
    onUpdatedListeners[0](7, { status: 'complete' }, { url: 'https://other.example.test/' });
    await flush();
    expect(tabMessages.at(-1)).toEqual({
      tabId: 7,
      message: expect.objectContaining({ action: 'hide', leaseId }),
    });
    onUpdatedListeners[0](7, { status: 'complete' }, { url: 'https://app.example.test/next' });
    await flush();
    expect(tabMessages.at(-1)).toEqual({
      tabId: 7,
      message: expect.objectContaining({ action: 'show', leaseId }),
    });

    // Wrong tab or subframe cannot stop the lease!
    const wrongTab = await callWorker({ type: 'stopTakeoverFromOverlay', leaseId }, { tab: { id: 99 }, frameId: 0 });
    expect(wrongTab.error).toMatchObject({ code: 'RELAY_LEASE_NOT_OWNED' });
    const subFrame = await callWorker({ type: 'stopTakeoverFromOverlay', leaseId }, { tab: { id: 7 }, frameId: 2 });
    expect(subFrame.error).toMatchObject({ code: 'RELAY_LEASE_NOT_OWNED' });

    // Controlled tab top frame stops the lease cleanly and hides overlay.
    const stopped = await callWorker({ type: 'stopTakeoverFromOverlay', leaseId }, { tab: { id: 7 }, frameId: 0 });
    await flush();
    expect(stopped).toMatchObject({ returned: true, leaseId });
    expect(sent.some((m) => m.type === 'lease.returned' && m.leaseId === leaseId)).toBe(true);
    expect(tabMessages.some((m) => m.tabId === 7 && m.message.action === 'hide' && m.message.leaseId === leaseId)).toBe(true);
  });
});
