import { mkdir, writeFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waitForGlobalCss } from '../fixtures/waitForGlobalCss';

type Locale = 'zh' | 'en';
type AuthMode = 'signed-in' | 'signed-out';

interface FocusTraceEntry {
  step: string;
  key: string;
  active: ElementDescriptor;
  focusinEvents: ElementDescriptor[];
  userMenuExpanded: string | null;
  userMenuOpenEvents: number;
  showAuthModal: boolean;
  underlyingClicks: number;
  sidebarClicks: number;
}

interface ElementDescriptor {
  stopId: string | null;
  tag: string;
  id: string;
  testId: string;
  ariaLabel: string;
  role: string;
  text: string;
  inSettingsPanel: boolean;
  inSidebar: boolean;
  inConfirmDialog: boolean;
}

interface ScrollGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  mainRect: { top: number; bottom: number; height: number };
  titleRect: { top: number; bottom: number; text: string } | null;
  grantsRect: { top: number; bottom: number; text: string } | null;
}

const LOCALE_COPY = {
  zh: {
    userMenu: '用户菜单', menuSettings: '设置', signIn: '登录', signedOutSettings: '设置',
    backToApp: '返回应用', searchPlaceholder: '搜索设置…', shortcutsTab: '快捷键',
    privacyTab: '隐私防线', appearanceTab: '外观', modelTab: '通用模型',
    grantsTitle: '你授权过的权限', closeLabel: '关闭', stayLabel: '继续编辑', discardLabel: '丢弃修改',
  },
  en: {
    userMenu: 'Account menu', menuSettings: 'Settings', signIn: 'Sign in', signedOutSettings: 'Settings',
    backToApp: 'Back to app', searchPlaceholder: 'Search settings...', shortcutsTab: 'Shortcuts',
    privacyTab: 'Privacy guard', appearanceTab: 'Appearance', modelTab: 'General model',
    grantsTitle: 'Permissions you have granted', closeLabel: 'Close', stayLabel: 'Keep editing', discardLabel: 'Discard changes',
  },
} as const;

const HARNESS_MODULE_CODE = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Sidebar } from '/components/Sidebar.tsx';
import { SettingsShell } from '/components/features/settings/SettingsShell.tsx';
import { useKeyboardShortcuts } from '/hooks/useKeyboardShortcuts.ts';
import { useAppStore } from '/stores/appStore.ts';
import { useAuthStore } from '/stores/authStore.ts';
import { useSessionStore } from '/stores/sessionStore.ts';
import { useBundledCapabilityStore } from '/stores/bundledCapabilityStore.ts';
import { useExternalImportStore } from '/stores/externalImportStore.ts';
import { useServerConnectionStore } from '/stores/serverConnectionStore.ts';

const params = new URLSearchParams(window.location.search);
const locale = params.get('lang') === 'en' ? 'en' : 'zh';
const authMode = params.get('auth') === 'signed-out' ? 'signed-out' : 'signed-in';

const settingsState = {
  ui: { language: locale, theme: 'dark', fontSize: 14 },
  models: { default: 'openai', routing: {}, providers: { openai: { enabled: true }, deepseek: { enabled: true } } },
  keybindings: {},
  privacy: { outboundMaskEnabled: true, customRules: [] },
  pluginUi: { thirdPartyEnabled: false },
};
let permissionGrants = Array.from({ length: 12 }, (_, idx) => ({
  id: 'grant-' + (idx + 1), kind: 'tool-always', label: idx % 2 === 0 ? 'bash' : 'write_file',
  source: 'settings', grantedAt: Date.UTC(2026, 11, 1, 10, idx, 0), expiresAt: null, detail: 'Offline workspace rule #' + (idx + 1),
}));

window.__CODE_AGENT_TOKEN__ = 'offline-settings-overlay-token';
const commandApi = { invoke: async (ch) => (ch === 'app:get-version' ? '0.0.0-offline' : null), on: () => () => {}, off: () => {} };
const domainApi = {
  invoke: async (rawDomain, action, payload) => {
    const domain = String(rawDomain || '').replace(/^domain:/, '');
    if (domain === 'settings') {
      if (action === 'get') return { success: true, data: structuredClone(settingsState) };
      if (action === 'set') { Object.assign(settingsState, payload || {}); return { success: true, data: structuredClone(settingsState) }; }
      if (action === 'listPermissionGrants') return { success: true, data: structuredClone(permissionGrants) };
      if (action === 'revokePermissionGrant') {
        permissionGrants = permissionGrants.filter((row) => row.id !== (payload && payload.id));
        return { success: true, data: { revoked: true } };
      }
      if (action === 'listOutboundMaskRecords') return { success: true, data: [] };
    }
    if (domain === 'pii') {
      if (action === 'setup:isReady') return { success: true, data: { ready: false } };
      if (action === 'setup:status') return { success: true, data: { state: 'idle' } };
    }
    if (domain === 'cron') {
      if (action === 'listJobs') return { success: true, data: [] };
      if (action === 'getStats') return { success: true, data: { total: 0, enabled: 0, running: 0, failed: 0 } };
    }
    if (domain === 'session' && action === 'list') return { success: true, data: [] };
    return { success: true, data: null };
  },
};
window.codeAgentAPI = commandApi; window.electronAPI = commandApi;
window.codeAgentDomainAPI = domainApi; window.domainAPI = domainApi;

useAppStore.setState({
  language: locale, showSettings: false, settingsInitialTab: null,
  settingsModelFocus: null, settingsMemoryFocus: null, settingsReturnTo: null, sidebarCollapsed: false,
});
useAuthStore.setState(authMode === 'signed-in'
  ? { isAuthenticated: true, hasResolvedStatus: true, isLoading: false, showAuthModal: false, sessionTrustState: 'verified',
      user: { id: 'fixture-user-01', email: 'fixture.member@example.invalid', username: 'fixture_member', nickname: 'Alex Chen', isAdmin: false } }
  : { isAuthenticated: false, hasResolvedStatus: true, isLoading: false, showAuthModal: false, sessionTrustState: 'none', user: null });
useSessionStore.setState({ sessions: [], currentSessionId: null });
useBundledCapabilityStore.setState({ installed: {} });
useExternalImportStore.setState({ status: 'unavailable', ensureChecked: async () => {} });
useServerConnectionStore.getState().setStatus('ok');

const stopIds = new WeakMap();
window.__HARNESS_STATE__ = {
  underlyingClicks: 0,
  sidebarClicks: 0,
  userMenuOpenEvents: 0,
  toastClicks: 0,
  globalModalClicks: 0,
  undoToastClicks: 0,
  focusinLog: [],
  setGlobalOverlays: null,
  openModelSettings: (provider) => useAppStore.getState().openModelSettings(provider),
  getShowSettings: () => useAppStore.getState().showSettings,
  getShowAuthModal: () => useAuthStore.getState().showAuthModal,
  snapshotTabStops: () => {
    const panel = document.querySelector('[data-testid="settings-panel"]');
    if (!panel) return [];
    const selector = 'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),iframe,audio[controls],video[controls],details > summary:first-of-type,[contenteditable]:not([contenteditable="false"]),[tabindex]';
    const eligible = Array.from(panel.querySelectorAll(selector)).filter((el) => {
      if (!(el instanceof HTMLElement) || el.tabIndex < 0) return false;
      if (el.hasAttribute('disabled') || el.matches(':disabled')) return false;
      if (el.closest('[inert],[hidden]')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (el.getClientRects().length === 0) return false;
      if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
        const checked = Array.from((el.form || panel).querySelectorAll('input[type="radio"]'))
          .find((r) => r.name === el.name && r.checked && !r.disabled);
        if (checked && checked !== el) return false;
      }
      return true;
    });
    const ids = [];
    eligible.forEach((el, idx) => {
      const id = 'stop-' + idx;
      stopIds.set(el, id);
      ids.push(id);
    });
    return ids;
  },
  resetMetrics: () => {
    window.__HARNESS_STATE__.underlyingClicks = 0;
    window.__HARNESS_STATE__.sidebarClicks = 0;
    window.__HARNESS_STATE__.userMenuOpenEvents = 0;
    window.__HARNESS_STATE__.focusinLog = [];
  },
};

function describeNode(el) {
  if (!el || !(el instanceof HTMLElement)) {
    return {
      stopId: null, tag: el ? el.nodeName.toLowerCase() : 'none', id: '', testId: '', ariaLabel: '', role: '',
      text: '', inSettingsPanel: false, inSidebar: false, inConfirmDialog: false,
    };
  }
  const panel = document.querySelector('[data-testid="settings-panel"]');
  const sidebar = document.querySelector('[data-testid="fixture-sidebar-wrap"]');
  const confirmDialog = panel ? panel.querySelector('[role="dialog"]') : null;
  return {
    stopId: stopIds.get(el) || null,
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    testId: el.getAttribute('data-testid') || '',
    ariaLabel: el.getAttribute('aria-label') || '',
    role: el.getAttribute('role') || '',
    text: (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
    inSettingsPanel: Boolean(panel && panel.contains(el)),
    inSidebar: Boolean(sidebar && sidebar.contains(el)),
    inConfirmDialog: Boolean(confirmDialog && confirmDialog.contains(el)),
  };
}
window.__DESCRIBE_ELEMENT__ = describeNode;

document.addEventListener('focusin', (event) => {
  window.__HARNESS_STATE__.focusinLog.push(describeNode(event.target));
}, true);

function HarnessApp() {
  const collapsed = useAppStore((state) => state.sidebarCollapsed);
  const showSettings = useAppStore((state) => state.showSettings);
  const [triggerCount, setTriggerCount] = useState(0);
  const [overlays, setOverlays] = useState({ toast: false, trustModal: false, memo: false, sidebarUndo: false });
  useKeyboardShortcuts({ enableCancel: true, enableSettings: true });

  useEffect(() => {
    window.__HARNESS_STATE__.setGlobalOverlays = (next) => setOverlays((prev) => ({ ...prev, ...next }));
    const menuBtn = document.querySelector('button[aria-haspopup="menu"]');
    const mo = menuBtn ? new MutationObserver(() => {
      if (menuBtn.getAttribute('aria-expanded') === 'true') {
        window.__HARNESS_STATE__.userMenuOpenEvents += 1;
      }
    }) : null;
    if (menuBtn && mo) mo.observe(menuBtn, { attributes: true, attributeFilter: ['aria-expanded'] });
    window.__HARNESS_READY__ = true;
    return () => { mo?.disconnect(); };
  }, []);

  const h = React.createElement;
  return h(
    React.Fragment,
    null,
    overlays.toast ? h('div', { className: 'pointer-events-none fixed bottom-8 left-1/2 -translate-x-1/2', style: { zIndex: 2000 } },
      h('div', { role: 'alert', className: 'pointer-events-auto rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm' },
        h('button', { type: 'button', 'data-testid': 'fixture-global-toast-action', onClick: () => { window.__HARNESS_STATE__.toastClicks += 1; } }, 'Dismiss toast'))) : null,
    h('div', { className: 'flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100' },
      h('div', { 'data-testid': 'fixture-sidebar-wrap', className: (collapsed ? 'w-0' : 'w-60') + ' shrink-0 overflow-hidden', 'aria-hidden': collapsed, onClick: () => { window.__HARNESS_STATE__.sidebarClicks += 1; } },
        h('div', { className: 'w-60 h-full flex flex-col' },
          h(Sidebar, null),
          overlays.sidebarUndo ? h('div', { className: 'fixed bottom-32 left-1/2 -translate-x-1/2', style: { zIndex: 1900 }, role: 'status' },
            h('button', { type: 'button', 'data-testid': 'fixture-sidebar-undo', onClick: (e) => { e.stopPropagation(); window.__HARNESS_STATE__.undoToastClicks += 1; } }, 'Undo')) : null)),
      h('div', { className: 'flex-1 flex flex-col min-w-0 bg-zinc-900' },
        h(SettingsShell, { active: showSettings, className: 'flex-1 min-h-0 flex overflow-hidden' },
          h('div', { className: 'flex flex-1 flex-col items-start gap-4 p-6' },
            h('button', {
              type: 'button', 'data-testid': 'underlying-positive-control',
              className: 'rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100',
              onClick: () => { window.__HARNESS_STATE__.underlyingClicks += 1; setTriggerCount((n) => n + 1); },
            }, (locale === 'zh' ? '底层操作按钮' : 'Underlying action') + ' (' + triggerCount + ')'),
            h('textarea', {
              'data-chat-input': true, 'aria-label': locale === 'zh' ? '聊天输入' : 'Chat input',
              className: 'w-80 rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-sm text-zinc-100',
              placeholder: locale === 'zh' ? '输入消息…' : 'Type a message...',
            }))))),
    overlays.trustModal ? h('div', { className: 'fixed inset-0 flex items-center justify-center', style: { zIndex: 50 } },
      h('div', { role: 'dialog', 'aria-modal': 'true', 'data-testid': 'fixture-global-modal', className: 'rounded-xl border border-zinc-700 bg-zinc-900 p-4' },
        h('button', { type: 'button', 'data-testid': 'fixture-global-modal-open-settings', onClick: () => useAppStore.getState().setShowSettings(true) }, 'Open Settings'),
        h('button', { type: 'button', 'data-testid': 'fixture-global-modal-action', onClick: () => { window.__HARNESS_STATE__.globalModalClicks += 1; } }, 'Trust folder'))) : null,
    overlays.memo ? h('div', { className: 'fixed inset-0 flex items-start justify-center pt-20', style: { zIndex: 1000 } },
      h('div', { 'data-testid': 'fixture-memo-floater', className: 'rounded-xl border border-zinc-700 bg-zinc-900 p-3' },
        h('textarea', { 'data-testid': 'fixture-memo-input', 'aria-label': 'Memo input', rows: 2 }))) : null,
  );
}

const root = createRoot(document.getElementById('root'));
root.render(React.createElement(HarnessApp, null));
`;

const EVIDENCE_DIR = process.env.SETTINGS_OVERLAY_EVIDENCE_DIR || '';

async function maybeWriteEvidence(relPath: string, content: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  const fullPath = path.join(EVIDENCE_DIR, relPath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, 'utf-8');
}

async function maybeSaveShot(page: Page, relPath: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  const fullPath = path.join(EVIDENCE_DIR, relPath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await page.screenshot({ path: fullPath });
}

async function openFixture(
  browser: Browser,
  baseUrl: string,
  locale: Locale,
  auth: AuthMode,
  viewport = { width: 1280, height: 640 },
): Promise<Page> {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      return route.continue();
    }
    return route.abort();
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${baseUrl}/__settings-overlay-harness.html?lang=${locale}&auth=${auth}`, {
    waitUntil: 'domcontentloaded',
  });
  await waitForGlobalCss(page);
  await page.waitForFunction(
    () => Boolean((window as unknown as Record<string, unknown>).__HARNESS_READY__),
    undefined,
    { timeout: 15_000 },
  ).catch((err) => {
    throw new Error(`Harness mount failed (${err.message}); pageErrors=${JSON.stringify(pageErrors)}`);
  });
  return page;
}

async function describeActive(page: Page): Promise<ElementDescriptor> {
  return page.evaluate(() => {
    const fn = (window as unknown as Record<string, (el: Element | null) => ElementDescriptor>).__DESCRIBE_ELEMENT__;
    return fn(document.activeElement);
  });
}

async function getHarnessSnapshot(page: Page): Promise<{
  active: ElementDescriptor;
  focusinLog: ElementDescriptor[];
  userMenuExpanded: string | null;
  userMenuOpenEvents: number;
  showAuthModal: boolean;
  underlyingClicks: number;
  sidebarClicks: number;
}> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __DESCRIBE_ELEMENT__: (el: Element | null) => ElementDescriptor;
      __HARNESS_STATE__: {
        focusinLog: ElementDescriptor[];
        userMenuOpenEvents: number;
        underlyingClicks: number;
        sidebarClicks: number;
        getShowAuthModal: () => boolean;
      };
    };
    const menuBtn = document.querySelector('button[aria-haspopup="menu"]');
    return {
      active: w.__DESCRIBE_ELEMENT__(document.activeElement),
      focusinLog: [...w.__HARNESS_STATE__.focusinLog],
      userMenuExpanded: menuBtn ? menuBtn.getAttribute('aria-expanded') : null,
      userMenuOpenEvents: w.__HARNESS_STATE__.userMenuOpenEvents,
      showAuthModal: w.__HARNESS_STATE__.getShowAuthModal(),
      underlyingClicks: w.__HARNESS_STATE__.underlyingClicks,
      sidebarClicks: w.__HARNESS_STATE__.sidebarClicks,
    };
  });
}

async function resetMetrics(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __HARNESS_STATE__: { resetMetrics: () => void } }).__HARNESS_STATE__.resetMetrics();
  });
}

async function pressAndRecord(page: Page, step: string, key: string): Promise<FocusTraceEntry> {
  const beforeLen = await page.evaluate(() => (
    (window as unknown as { __HARNESS_STATE__: { focusinLog: unknown[] } }).__HARNESS_STATE__.focusinLog.length
  ));
  await page.keyboard.press(key);
  const snap = await getHarnessSnapshot(page);
  return {
    step,
    key,
    active: snap.active,
    focusinEvents: snap.focusinLog.slice(beforeLen),
    userMenuExpanded: snap.userMenuExpanded,
    userMenuOpenEvents: snap.userMenuOpenEvents,
    showAuthModal: snap.showAuthModal,
    underlyingClicks: snap.underlyingClicks,
    sidebarClicks: snap.sidebarClicks,
  };
}

async function measureMainGeometry(page: Page, grantsTitle: string): Promise<ScrollGeometry> {
  return page.evaluate((grantsHeading) => {
    const main = document.querySelector('[data-testid="settings-panel"] main');
    if (!main) throw new Error('Settings <main> not found');
    const mainRect = main.getBoundingClientRect();
    const titleEl = document.getElementById('settings-page-title');
    const titleRect = titleEl ? titleEl.getBoundingClientRect() : null;
    const grantsEl = Array.from(main.querySelectorAll('h2, h3, h4, div')).find(
      (node) => node.textContent?.trim() === grantsHeading,
    ) ?? null;
    const grantsRect = grantsEl ? grantsEl.getBoundingClientRect() : null;
    return {
      scrollTop: main.scrollTop,
      scrollHeight: main.scrollHeight,
      clientHeight: main.clientHeight,
      mainRect: { top: mainRect.top, bottom: mainRect.bottom, height: mainRect.height },
      titleRect: titleRect
        ? { top: titleRect.top, bottom: titleRect.bottom, text: titleEl?.textContent?.trim() ?? '' }
        : null,
      grantsRect: grantsRect
        ? { top: grantsRect.top, bottom: grantsRect.bottom, text: grantsEl?.textContent?.trim() ?? '' }
        : null,
    };
  }, grantsTitle);
}

async function snapshotEligibleTabStops(page: Page): Promise<string[]> {
  return page.evaluate(() => (
    (window as unknown as { __HARNESS_STATE__: { snapshotTabStops: () => string[] } }).__HARNESS_STATE__.snapshotTabStops()
  ));
}

async function runExactTabCycle(
  page: Page,
  expectedStops: string[],
  direction: 'Tab' | 'Shift+Tab',
  prefix: string,
  trace: FocusTraceEntry[],
  expectMenuClosed: boolean,
): Promise<string[]> {
  const n = expectedStops.length;
  expect(n).toBeGreaterThanOrEqual(8);
  const start = await describeActive(page);
  expect(start.stopId).toBe(expectedStops[0]);

  const observedOrder: string[] = [];
  for (let stepIdx = 1; stepIdx <= n; stepIdx += 1) {
    const entry = await pressAndRecord(page, `${prefix}-${stepIdx}`, direction);
    trace.push(entry);
    const expectedId = direction === 'Tab'
      ? expectedStops[stepIdx % n]
      : expectedStops[(n - stepIdx) % n];
    expect(entry.active.inSettingsPanel).toBe(true);
    expect(entry.active.inSidebar).toBe(false);
    expect(
      entry.active.stopId,
      `${prefix} step ${stepIdx}/${n} (${direction}): expected ${expectedId}, got ${entry.active.stopId} (${entry.active.tag} ${entry.active.text || entry.active.ariaLabel})`,
    ).toBe(expectedId);
    for (const ev of entry.focusinEvents) {
      expect(ev.inSettingsPanel).toBe(true);
      expect(ev.inSidebar).toBe(false);
    }
    expect(entry.sidebarClicks).toBe(0);
    expect(entry.underlyingClicks).toBe(0);
    if (expectMenuClosed) {
      expect(entry.userMenuExpanded, `${prefix} step ${stepIdx}: user menu opened`).toBe('false');
      expect(entry.userMenuOpenEvents, `${prefix} step ${stepIdx}: intermediate user menu open detected`).toBe(0);
    }
    observedOrder.push(entry.active.stopId!);
  }
  expect(new Set(observedOrder).size).toBe(n);
  expect(observedOrder[n - 1]).toBe(expectedStops[0]);
  return observedOrder;
}

describe('Settings overlay focus containment and tab scroll reset', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let baseUrl: string;
  let cacheDir: string;

  beforeAll(async () => {
    const freePort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const addr = probe.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        probe.close(() => resolve(port));
      });
    });
    cacheDir = mkdtempSync(path.join(os.tmpdir(), 'settings-overlay-vite-'));
    server = await createServer({
      configFile: path.resolve(process.cwd(), 'vite.config.ts'),
      cacheDir,
      server: { host: '127.0.0.1', port: freePort, strictPort: true },
      logLevel: 'error',
      plugins: [{
        name: 'settings-overlay-harness',
        resolveId(id) {
          if (id === '/__settings-overlay-harness.js') return '\0settings-overlay-harness.js';
          return null;
        },
        load(id) {
          if (id === '\0settings-overlay-harness.js') return HARNESS_MODULE_CODE;
          return null;
        },
        configureServer(viteServer) {
          viteServer.middlewares.use('/__settings-overlay-harness.html', async (req, res) => {
            const rawHtml = `<!doctype html>
<html class="dark">
  <head>
    <meta charset="utf-8" />
    <title>Settings Overlay Fixture</title>
    <link rel="stylesheet" href="/styles/global.css" />
  </head>
  <body class="bg-zinc-950 text-zinc-100 m-0 h-screen overflow-hidden">
    <div id="root" class="h-screen w-screen overflow-hidden"></div>
    <script type="module" src="/__settings-overlay-harness.js"></script>
  </body>
</html>`;
            const html = await viteServer.transformIndexHtml(req.url || '/__settings-overlay-harness.html', rawHtml);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(html);
          });
        },
      }],
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') {
      throw new Error('Vite server did not expose a TCP address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  });

  it.each(['zh', 'en'] as const)('%s signed-in fixture A: Shift+Tab from Search never opens covered User Menu, full Tab/Shift+Tab cycles stay contained, close/reopen works by keyboard', async (locale) => {
    const copy = LOCALE_COPY[locale];
    const page = await openFixture(browser, baseUrl, locale, 'signed-in');
    const trace: FocusTraceEntry[] = [];
    try {
      // Positive control: underlying controls work outside Settings
      const positiveBtn = page.getByTestId('underlying-positive-control');
      await positiveBtn.waitFor({ state: 'visible' });
      await positiveBtn.click();
      expect((await getHarnessSnapshot(page)).underlyingClicks).toBe(1);

      const userMenuBtn = page.getByRole('button', { name: copy.userMenu });
      await userMenuBtn.waitFor({ state: 'visible' });
      await userMenuBtn.click();
      expect(await userMenuBtn.getAttribute('aria-expanded')).toBe('true');

      const settingsMenuItem = page.getByRole('menuitem', { name: copy.menuSettings, exact: true });
      await settingsMenuItem.waitFor({ state: 'visible' });
      await settingsMenuItem.click();

      const panel = page.getByTestId('settings-panel');
      await panel.waitFor({ state: 'visible' });
      const backBtn = panel.getByRole('button', { name: copy.backToApp });
      const searchInput = panel.getByPlaceholder(copy.searchPlaceholder);
      await backBtn.waitFor({ state: 'visible' });
      await searchInput.waitFor({ state: 'visible' });
      await page.waitForSelector('[data-testid="settings-panel"] [data-model-provider], [data-testid="settings-panel"] input[data-model-api-key]');

      // Path A: click Search, Shift+Tab twice, then Enter
      await searchInput.click();
      await resetMetrics(page);
      const rev1 = await pressAndRecord(page, 'search-shift-tab-1', 'Shift+Tab');
      trace.push(rev1);
      expect(rev1.active.inSettingsPanel).toBe(true);
      expect(rev1.active.text).toContain(copy.backToApp);

      const rev2 = await pressAndRecord(page, 'search-shift-tab-2', 'Shift+Tab');
      trace.push(rev2);
      const enterAfterRev = await pressAndRecord(page, 'search-shift-tab-2-enter', 'Enter');
      trace.push(enterAfterRev);
      expect(
        {
          rev2InPanel: rev2.active.inSettingsPanel,
          rev2InSidebar: rev2.active.inSidebar,
          rev2AriaLabel: rev2.active.ariaLabel,
          userMenuExpanded: enterAfterRev.userMenuExpanded,
          sidebarClicks: enterAfterRev.sidebarClicks,
          underlyingClicks: enterAfterRev.underlyingClicks,
        },
        `Path A (${locale}) Shift+Tab x2 + Enter escaped to active=${JSON.stringify(rev2.active)} menuExpanded=${enterAfterRev.userMenuExpanded}`,
      ).toEqual({
        rev2InPanel: true,
        rev2InSidebar: false,
        rev2AriaLabel: expect.any(String),
        userMenuExpanded: 'false',
        sidebarClicks: 0,
        underlyingClicks: 0,
      });

      // Repeat Space on a separate clean pass (clear API key first if Space edited it so dirty guard stays clean)
      const spacePage = await openFixture(browser, baseUrl, locale, 'signed-in');
      try {
        await spacePage.getByRole('button', { name: copy.userMenu }).click();
        await spacePage.getByRole('menuitem', { name: copy.menuSettings, exact: true }).click();
        const spacePanel = spacePage.getByTestId('settings-panel');
        await spacePanel.waitFor({ state: 'visible' });
        await spacePage.waitForSelector('[data-testid="settings-panel"] [data-model-provider], [data-testid="settings-panel"] input[data-model-api-key]');
        await spacePanel.getByPlaceholder(copy.searchPlaceholder).click();
        await resetMetrics(spacePage);
        trace.push(await pressAndRecord(spacePage, 'space-pass-shift-tab-1', 'Shift+Tab'));
        const spaceRev2 = await pressAndRecord(spacePage, 'space-pass-shift-tab-2', 'Shift+Tab');
        trace.push(spaceRev2);
        expect(spaceRev2.active.inSettingsPanel).toBe(true);
        const spaceAfterRev = await pressAndRecord(spacePage, 'space-pass-space', 'Space');
        trace.push(spaceAfterRev);
        expect(spaceAfterRev.userMenuExpanded).toBe('false');
        expect(spaceAfterRev.sidebarClicks).toBe(0);
        expect(spaceAfterRev.underlyingClicks).toBe(0);
      } finally {
        await spacePage.close();
      }

      await maybeSaveShot(page, `shots/${locale}-01-signed-in-settings-contained.png`);

      // Full exact forward Tab cycle + full exact backward Shift+Tab cycle over ALL eligible stops
      await backBtn.focus();
      await resetMetrics(page);
      const expectedStops = await snapshotEligibleTabStops(page);
      await runExactTabCycle(page, expectedStops, 'Tab', 'forward-tab', trace, true);
      await runExactTabCycle(page, expectedStops, 'Shift+Tab', 'backward-shift-tab', trace, true);

      // Verify zero covered escapes across the whole run
      const snap = await getHarnessSnapshot(page);
      expect(snap.userMenuExpanded).toBe('false');
      expect(snap.sidebarClicks).toBe(0);
      expect(snap.underlyingClicks).toBe(0);

      // Close via Back, top close icon, and Escape in separate passes; reopen without mouse
      await backBtn.click();
      await panel.waitFor({ state: 'hidden' });
      const afterBackClose = await describeActive(page);
      expect(afterBackClose.inSettingsPanel).toBe(false);
      // Reopen via keyboard from restored underlying control (Account menu -> Settings)
      await userMenuBtn.focus();
      await page.keyboard.press('Enter');
      await settingsMenuItem.waitFor({ state: 'visible' });
      await settingsMenuItem.focus();
      await page.keyboard.press('Enter');
      await panel.waitFor({ state: 'visible' });

      // Close via top X icon button
      await panel.getByRole('button', { name: copy.closeLabel }).click();
      await panel.waitFor({ state: 'hidden' });
      await positiveBtn.focus();
      await page.keyboard.press('Enter');
      expect((await getHarnessSnapshot(page)).underlyingClicks).toBeGreaterThanOrEqual(1);

      // Reopen and close via existing Escape shortcut
      await userMenuBtn.focus();
      await page.keyboard.press('Enter');
      await settingsMenuItem.waitFor({ state: 'visible' });
      await settingsMenuItem.focus();
      await page.keyboard.press('Enter');
      await panel.waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      expect((await describeActive(page)).inSettingsPanel).toBe(false);

      await maybeWriteEvidence(`logs/${locale}-signed-in-focus-trace.json`, JSON.stringify(trace, null, 2));
    } finally {
      await page.close();
    }
  }, 45_000);
  it.each(['zh', 'en'] as const)('%s signed-out fixture B: Shift+Tab from Back wraps inside Settings, never focuses covered sidebar footer, returns focus on close', async (locale) => {
    const copy = LOCALE_COPY[locale];
    const page = await openFixture(browser, baseUrl, locale, 'signed-out');
    const trace: FocusTraceEntry[] = [];
    try {
      const footer = page.getByTestId('sidebar-signed-out-footer');
      await footer.waitFor({ state: 'visible' });
      const signInBtn = footer.getByRole('button', { name: copy.signIn });
      const settingsFooterBtn = footer.getByRole('button', { name: copy.signedOutSettings });
      await signInBtn.waitFor({ state: 'visible' });
      await settingsFooterBtn.waitFor({ state: 'visible' });

      // Positive control outside Settings: underlying trigger works
      const positiveBtn = page.getByTestId('underlying-positive-control');
      await positiveBtn.click();
      expect((await getHarnessSnapshot(page)).underlyingClicks).toBe(1);

      // Open Settings from signed-out sidebar footer button
      await settingsFooterBtn.click();
      const panel = page.getByTestId('settings-panel');
      await panel.waitFor({ state: 'visible' });
      const backBtn = panel.getByRole('button', { name: copy.backToApp });
      await backBtn.waitFor({ state: 'visible' });
      await page.waitForSelector('[data-testid="settings-panel"] [data-model-provider], [data-testid="settings-panel"] input[data-model-api-key]');

      // Path B: start on Back to app, press Shift+Tab -> wraps to last item in Settings, not Sidebar
      await backBtn.focus();
      await resetMetrics(page);
      const revFromBack = await pressAndRecord(page, 'back-shift-tab-enter-pass', 'Shift+Tab');
      trace.push(revFromBack);
      const enterRes = await pressAndRecord(page, 'back-wrap-enter', 'Enter');
      trace.push(enterRes);
      expect(
        {
          inSettingsPanel: revFromBack.active.inSettingsPanel,
          inSidebar: revFromBack.active.inSidebar,
          showAuthModal: enterRes.showAuthModal,
          sidebarClicks: enterRes.sidebarClicks,
          underlyingClicks: enterRes.underlyingClicks,
        },
        `Path B (${locale}) Shift+Tab from Back escaped to active=${JSON.stringify(revFromBack.active)}`,
      ).toEqual({
        inSettingsPanel: true,
        inSidebar: false,
        showAuthModal: false,
        sidebarClicks: 0,
        underlyingClicks: 0,
      });

      // Separate pass with Space
      await backBtn.focus();
      await resetMetrics(page);
      const revFromBackSpace = await pressAndRecord(page, 'back-shift-tab-space-pass', 'Shift+Tab');
      trace.push(revFromBackSpace);
      expect(revFromBackSpace.active.inSettingsPanel).toBe(true);
      const spaceRes = await pressAndRecord(page, 'back-wrap-space', 'Space');
      trace.push(spaceRes);
      expect(spaceRes.showAuthModal).toBe(false);
      expect(spaceRes.sidebarClicks).toBe(0);

      // Full exact Tab + Shift+Tab cycles over ALL eligible stops inside signed-out fixture
      await backBtn.focus();
      await resetMetrics(page);
      const expectedStops = await snapshotEligibleTabStops(page);
      await runExactTabCycle(page, expectedStops, 'Tab', 'signed-out-fwd', trace, false);
      await runExactTabCycle(page, expectedStops, 'Shift+Tab', 'signed-out-bwd', trace, false);

      await maybeSaveShot(page, `shots/${locale}-02-signed-out-settings-contained.png`);

      // Close via Escape -> returns focus to the invoking sidebar Settings button; Enter reopens without mouse
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      const returned = await describeActive(page);
      expect(returned.inSidebar).toBe(true);
      expect(returned.text).toContain(copy.signedOutSettings);
      await page.keyboard.press('Enter');
      await panel.waitFor({ state: 'visible' });

      await maybeWriteEvidence(`logs/${locale}-signed-out-focus-trace.json`, JSON.stringify(trace, null, 2));
    } finally {
      await page.close();
    }
  }, 45_000);
  it.each(['zh', 'en'] as const)('%s scroll reset (lazy & warm), same-tab retention, search theme->Appearance, openModelSettings deep link, dirty ConfirmDialog scope', async (locale) => {
    const copy = LOCALE_COPY[locale];
    const page = await openFixture(browser, baseUrl, locale, 'signed-in', { width: 1280, height: 600 });
    const geomLog: Record<string, unknown> = {};
    try {
      await page.getByRole('button', { name: copy.userMenu }).click();
      await page.getByRole('menuitem', { name: copy.menuSettings, exact: true }).click();
      const panel = page.getByTestId('settings-panel');
      await panel.waitFor({ state: 'visible' });

      const nav = panel.locator('nav');
      const shortcutsBtn = nav.getByRole('button', { name: copy.shortcutsTab, exact: true });
      const privacyBtn = nav.getByRole('button', { name: copy.privacyTab, exact: true });

      // Open Shortcuts (long section) and scroll down a screen
      await shortcutsBtn.click();
      await page.waitForFunction(
        (expectedTitle) => document.getElementById('settings-page-title')?.textContent?.trim() === expectedTitle
          && !document.querySelector('[data-testid="settings-tab-skeleton"]'),
        copy.shortcutsTab,
      );
      await page.evaluate(() => {
        const main = document.querySelector('[data-testid="settings-panel"] main');
        if (main) main.scrollTop = 420;
      });
      const beforeLazySwitch = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.beforeLazySwitch = beforeLazySwitch;
      expect(beforeLazySwitch.scrollHeight).toBeGreaterThan(beforeLazySwitch.clientHeight);
      expect(beforeLazySwitch.scrollTop).toBeGreaterThan(200);

      // Bring privacyBtn into view inside left nav first, then verify switching does not reset left nav scroll
      await privacyBtn.scrollIntoViewIfNeeded();
      const navScrollBefore = await page.evaluate(() => (
        document.querySelector('[data-testid="settings-panel"] nav')?.scrollTop ?? 0
      ));
      expect(navScrollBefore).toBeGreaterThan(0);

      // Mouse switch to Privacy guard (lazy first load)
      await privacyBtn.click();
      await page.getByText(copy.grantsTitle, { exact: true }).waitFor({ state: 'attached' });
      await page.waitForFunction(() => !document.querySelector('[data-testid="settings-tab-skeleton"]'));
      const afterLazySwitch = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.afterLazySwitch = afterLazySwitch;
      expect(
        afterLazySwitch.scrollTop,
        `Path C (${locale}) lazy switch retained scrollTop=${afterLazySwitch.scrollTop} titleRect=${JSON.stringify(afterLazySwitch.titleRect)} mainRect=${JSON.stringify(afterLazySwitch.mainRect)} grantsRect=${JSON.stringify(afterLazySwitch.grantsRect)}`,
      ).toBe(0);
      expect(afterLazySwitch.titleRect).not.toBeNull();
      expect(afterLazySwitch.titleRect!.top).toBeGreaterThanOrEqual(afterLazySwitch.mainRect.top - 1);
      expect(afterLazySwitch.titleRect!.bottom).toBeLessThanOrEqual(afterLazySwitch.mainRect.bottom + 1);
      expect(afterLazySwitch.grantsRect).not.toBeNull();
      expect(afterLazySwitch.grantsRect!.top).toBeGreaterThanOrEqual(afterLazySwitch.mainRect.top - 1);
      expect(afterLazySwitch.grantsRect!.bottom).toBeLessThanOrEqual(afterLazySwitch.mainRect.bottom + 1);

      const navScrollAfter = await page.evaluate(() => (
        document.querySelector('[data-testid="settings-panel"] nav')?.scrollTop ?? 0
      ));
      expect(navScrollAfter).toBe(navScrollBefore);

      await maybeSaveShot(page, `shots/${locale}-03-privacy-top-after-switch.png`);

      // Warm pass: return to Shortcuts (already loaded), scroll down, switch to warm Privacy via keyboard Enter
      await shortcutsBtn.click();
      await page.waitForFunction(
        (expectedTitle) => document.getElementById('settings-page-title')?.textContent?.trim() === expectedTitle
          && !document.querySelector('[data-testid="settings-tab-skeleton"]'),
        copy.shortcutsTab,
      );
      await page.evaluate(() => {
        const main = document.querySelector('[data-testid="settings-panel"] main');
        if (main) main.scrollTop = 420;
      });
      const beforeWarmSwitch = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.beforeWarmSwitch = beforeWarmSwitch;
      expect(beforeWarmSwitch.scrollTop).toBeGreaterThan(200);

      await privacyBtn.focus();
      await page.keyboard.press('Enter');
      await page.getByText(copy.grantsTitle, { exact: true }).waitFor({ state: 'visible' });
      const afterWarmSwitch = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.afterWarmSwitch = afterWarmSwitch;
      expect(afterWarmSwitch.scrollTop).toBe(0);
      expect(afterWarmSwitch.titleRect!.top).toBeGreaterThanOrEqual(afterWarmSwitch.mainRect.top - 1);
      expect(afterWarmSwitch.grantsRect!.top).toBeGreaterThanOrEqual(afterWarmSwitch.mainRect.top - 1);
      expect(afterWarmSwitch.grantsRect!.bottom).toBeLessThanOrEqual(afterWarmSwitch.mainRect.bottom + 1);

      // Same-tab activation + ordinary control/content update retain positive scroll offset
      await page.evaluate(() => {
        const main = document.querySelector('[data-testid="settings-panel"] main');
        if (main) main.scrollTop = 260;
      });
      const beforeSameTab = await measureMainGeometry(page, copy.grantsTitle);
      expect(beforeSameTab.scrollTop).toBeGreaterThanOrEqual(200);
      await privacyBtn.click();
      const afterSameTabClick = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.afterSameTabClick = afterSameTabClick;
      expect(afterSameTabClick.scrollTop).toBeGreaterThanOrEqual(200);

      // Revoke one visible grant row inside Privacy -> content updates in same tab, scroll stays positive
      const revokeBtn = panel.locator('[data-testid="permission-grant-revoke"]').nth(4);
      await revokeBtn.waitFor({ state: 'visible' });
      const countBeforeRevoke = await panel.locator('[data-testid="permission-grant-row"]').count();
      await revokeBtn.click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid="permission-grant-row"]').length === expected,
        countBeforeRevoke - 1,
      );
      const afterControlUpdate = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.afterControlUpdate = afterControlUpdate;
      expect(afterControlUpdate.scrollTop).toBeGreaterThan(0);

      // Search "theme" -> select Appearance
      const searchInput = panel.getByPlaceholder(copy.searchPlaceholder);
      await searchInput.click();
      await searchInput.fill('theme');
      const appearanceResult = panel.locator('aside button').filter({ hasText: copy.appearanceTab }).first();
      await appearanceResult.waitFor({ state: 'visible' });
      await appearanceResult.click();
      await page.waitForFunction(
        (expectedTitle) => document.getElementById('settings-page-title')?.textContent?.trim() === expectedTitle
          && !document.querySelector('[data-testid="settings-tab-skeleton"]'),
        copy.appearanceTab,
      );
      const afterSearchAppearance = await measureMainGeometry(page, copy.grantsTitle);
      geomLog.afterSearchAppearance = afterSearchAppearance;
      expect(afterSearchAppearance.scrollTop).toBe(0);
      await maybeSaveShot(page, `shots/${locale}-04-search-theme-appearance.png`);

      // Disappearing control re-entry: after search dropdown closed, Tab stays inside settings-panel
      const afterDisappearTab = await pressAndRecord(page, 'after-search-close-tab', 'Tab');
      expect(afterDisappearTab.active.inSettingsPanel).toBe(true);

      // Targeted model deep link via store's openModelSettings('openai')
      await page.evaluate(() => {
        (window as unknown as { __HARNESS_STATE__: { openModelSettings: (p: string) => void } })
          .__HARNESS_STATE__.openModelSettings('openai');
      });
      const apiKeyInput = panel.locator('[data-model-provider="openai"] input[data-model-api-key]');
      await apiKeyInput.waitFor({ state: 'visible' });
      await page.waitForFunction(() => (
        document.activeElement instanceof HTMLInputElement
        && document.activeElement.hasAttribute('data-model-api-key')
        && document.activeElement.closest('[data-model-provider]')?.getAttribute('data-model-provider') === 'openai'
      ));
      // Confirm no late reset steals focus on subsequent frames
      await page.waitForTimeout(100);
      const deepLinkActive = await page.evaluate(() => ({
        isApiKey: document.activeElement instanceof HTMLInputElement && document.activeElement.hasAttribute('data-model-api-key'),
        provider: document.activeElement?.closest('[data-model-provider]')?.getAttribute('data-model-provider') ?? null,
      }));
      geomLog.deepLinkActive = deepLinkActive;
      expect(deepLinkActive).toEqual({ isApiKey: true, provider: 'openai' });

      // Dirty-form ConfirmDialog: keeps its own focus scope, Cancel stays on tab, Discard switches
      await apiKeyInput.fill('offline-staged-key');
      await page.evaluate(() => {
        const main = document.querySelector('[data-testid="settings-panel"] main');
        if (main) main.scrollTop = 120;
      });
      const scrollBeforeDirtyNav = await page.evaluate(() => (
        document.querySelector('[data-testid="settings-panel"] main')?.scrollTop ?? 0
      ));
      await privacyBtn.click();
      const confirmDialog = panel.locator('[role="dialog"]');
      await confirmDialog.waitFor({ state: 'visible' });
      for (let i = 0; i < 6; i += 1) {
        const step = await pressAndRecord(page, `confirm-dialog-tab-${i + 1}`, i % 2 === 0 ? 'Tab' : 'Shift+Tab');
        expect(step.active.inConfirmDialog).toBe(true);
      }
      await maybeSaveShot(page, `shots/${locale}-05-dirty-confirm-dialog.png`);

      // Cancel keeps Model tab and scroll position
      await confirmDialog.getByRole('button', { name: copy.stayLabel }).click();
      await confirmDialog.waitFor({ state: 'hidden' });
      expect(await page.locator('#settings-page-title').textContent()).toContain(copy.modelTab);
      const scrollAfterCancel = await page.evaluate(() => (
        document.querySelector('[data-testid="settings-panel"] main')?.scrollTop ?? 0
      ));
      expect(scrollAfterCancel).toBe(scrollBeforeDirtyNav);

      // Accept Discard switches to Privacy and resets scroll to 0
      await privacyBtn.click();
      await confirmDialog.waitFor({ state: 'visible' });
      await confirmDialog.getByRole('button', { name: copy.discardLabel }).click();
      await confirmDialog.waitFor({ state: 'hidden' });
      await page.getByText(copy.grantsTitle, { exact: true }).waitFor({ state: 'visible' });
      expect(await page.locator('#settings-page-title').textContent()).toContain(copy.privacyTab);
      expect((await measureMainGeometry(page, copy.grantsTitle)).scrollTop).toBe(0);

      await maybeWriteEvidence(`logs/${locale}-scroll-and-deeplink.json`, JSON.stringify(geomLog, null, 2));
    } finally {
      await page.close();
    }
  }, 45_000);
  it('keeps sibling global toast, FolderTrust-style modal, sidebar UndoToast, role-less MemoFloater interactive and restores chat input focus', async () => {
    const page = await openFixture(browser, baseUrl, 'en', 'signed-in');
    try {
      // Mount Toast + FolderTrust-style global modal + sidebar UndoToast BEFORE opening Settings
      await page.evaluate(() => {
        (window as unknown as { __HARNESS_STATE__: { setGlobalOverlays: (o: Record<string, boolean>) => void } })
          .__HARNESS_STATE__.setGlobalOverlays({ toast: true, trustModal: true, sidebarUndo: true });
      });
      await page.getByTestId('fixture-global-modal-open-settings').click();
      const panel = page.getByTestId('settings-panel');
      await panel.waitFor({ state: 'visible' });

      await page.getByTestId('fixture-global-toast-action').click();
      await page.getByTestId('fixture-global-modal-action').click();
      await page.getByTestId('fixture-sidebar-undo').click();
      const overlayCounts = await page.evaluate(() => {
        const s = (window as unknown as { __HARNESS_STATE__: { toastClicks: number; globalModalClicks: number; undoToastClicks: number } }).__HARNESS_STATE__;
        return { toastClicks: s.toastClicks, globalModalClicks: s.globalModalClicks, undoToastClicks: s.undoToastClicks };
      });
      expect(overlayCounts).toEqual({ toastClicks: 1, globalModalClicks: 1, undoToastClicks: 1 });

      // Role-less MemoFloater opened while Settings is open keeps focus and accepts typing
      await page.evaluate(() => {
        (window as unknown as { __HARNESS_STATE__: { setGlobalOverlays: (o: Record<string, boolean>) => void } })
          .__HARNESS_STATE__.setGlobalOverlays({ toast: false, trustModal: false, sidebarUndo: false, memo: true });
      });
      const memoInput = page.getByTestId('fixture-memo-input');
      await memoInput.waitFor({ state: 'visible' });
      await memoInput.click();
      await page.keyboard.type('quick memo');
      expect(await memoInput.inputValue()).toBe('quick memo');
      expect((await describeActive(page)).testId).toBe('fixture-memo-input');

      // Closing global overlays restores strict focus containment inside Settings; closing via Escape from chat-input entry restores chat input
      await page.evaluate(() => {
        (window as unknown as { __HARNESS_STATE__: { setGlobalOverlays: (o: Record<string, boolean>) => void } })
          .__HARNESS_STATE__.setGlobalOverlays({ memo: false });
      });
      const backBtn = panel.getByRole('button', { name: LOCALE_COPY.en.backToApp });
      await backBtn.focus();
      const wrap = await pressAndRecord(page, 'after-global-overlays-closed-shift-tab', 'Shift+Tab');
      expect(wrap.active.inSettingsPanel).toBe(true);
      expect(wrap.active.inSidebar).toBe(false);

      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      const toggle = process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash';
      const sidebar = page.getByTestId('fixture-sidebar-wrap');
      await page.keyboard.press(toggle);
      expect(await sidebar.getAttribute('aria-hidden')).toBe('true');
      const chatInput = page.locator('[data-chat-input]');
      await chatInput.focus();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma');
      await panel.waitFor({ state: 'visible' });
      await page.keyboard.press(toggle);
      expect(await sidebar.getAttribute('aria-hidden')).toBe('false');
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-chat-input'));
      expect(await sidebar.getAttribute('aria-hidden')).toBe('false');
    } finally {
      await page.close();
    }
  }, 45_000);
});
