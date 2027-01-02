import { describe, expect, it, vi } from 'vitest';
import {
  applyBrowserStylePreviewOnPage,
  clearBrowserStylePreviewOnPage,
  inspectBrowserElementAtPointOnPage,
  inspectBrowserElementsInRectOnPage,
  isLocalhostUrl,
  validateStylePreviewPatch,
} from '../../../../../src/host/services/infra/browser/browserDomInspector';
import { buildManagedBrowserSessionState } from '../../../../../src/host/services/infra/browser/browserSessionState';
import type { BrowserTab } from '../../../../../src/host/services/infra/browser/types';

describe('browserDomInspector helpers', () => {
  it('detects localhost / loopback URLs accurately for React fiber opt-in', () => {
    expect(isLocalhostUrl('http://localhost:3000/dashboard')).toBe(true);
    expect(isLocalhostUrl('http://127.0.0.1:8180/')).toBe(true);
    expect(isLocalhostUrl('http://[::1]:5173/app')).toBe(true);
    expect(isLocalhostUrl('http://app.localhost:8080/')).toBe(true);
    expect(isLocalhostUrl('https://example.com/')).toBe(false);
    expect(isLocalhostUrl('not-a-url')).toBe(false);
  });

  it('validates whitelisted style preview patches and blocks unsafe CSS/keys', () => {
    expect(validateStylePreviewPatch({
      textContent: 'Save changes',
      color: '#ffffff',
      backgroundColor: 'rgb(14, 165, 233)',
      fontSize: '16px',
      padding: '8px 16px',
      margin: '4px 0',
    })).toEqual({
      ok: true,
      patch: {
        textContent: 'Save changes',
        color: '#ffffff',
        backgroundColor: 'rgb(14, 165, 233)',
        fontSize: '16px',
        padding: '8px 16px',
        margin: '4px 0',
      },
    });

    expect(validateStylePreviewPatch({})).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ position: 'fixed' })).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ backgroundColor: 'url(https://evil.test/x)' })).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ color: 'red; background: url(x)' })).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ color: 'expression(alert(1))' })).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ textContent: 'a\x01b' })).toMatchObject({ ok: false });
    expect(validateStylePreviewPatch({ textContent: 'x'.repeat(501) })).toMatchObject({ ok: false });
  });

  it('passes localhost flag to page.evaluate for point and rect inspection and rejects invalid bounds', async () => {
    const evaluate = vi.fn(async (_fn: unknown, arg: unknown) => {
      const a = arg as { pointX?: number; allowReactFiber?: boolean; area?: unknown };
      if (a.area) return [];
      return {
        tagName: 'button',
        selector: '#submit-btn',
        accessibleName: 'Submit',
        role: 'button',
        textSnippet: 'Submit',
        rect: { x: 10, y: 20, width: 100, height: 36 },
        computedStyles: {
          color: 'rgb(255, 255, 255)',
          backgroundColor: 'rgb(37, 99, 235)',
          fontFamily: 'Inter',
          fontSize: '14px',
          fontWeight: '600',
          lineHeight: '20px',
          padding: '8px 16px',
          margin: '0px',
          borderRadius: '6px',
        },
        reactComponentName: a.allowReactFiber ? 'SubmitButton' : null,
        isLocalhost: a.allowReactFiber,
      };
    });

    const localPage = { url: () => 'http://localhost:5173/', evaluate } as never;
    const localEl = await inspectBrowserElementAtPointOnPage(localPage, 50, 30);
    expect(localEl?.reactComponentName).toBe('SubmitButton');
    expect(localEl?.isLocalhost).toBe(true);

    const remotePage = { url: () => 'https://example.com/', evaluate } as never;
    const remoteEl = await inspectBrowserElementAtPointOnPage(remotePage, 50, 30);
    expect(remoteEl?.reactComponentName).toBeNull();
    expect(remoteEl?.isLocalhost).toBe(false);

    await expect(inspectBrowserElementAtPointOnPage(localPage, -1, 10)).rejects.toThrow();
    await expect(inspectBrowserElementsInRectOnPage(localPage, { x: 0, y: 0, width: 0, height: 10 })).rejects.toThrow();

    const area = await inspectBrowserElementsInRectOnPage(localPage, { x: 10.4, y: 20.6, width: 120.2, height: 80.7 });
    expect(area.rect).toEqual({ x: 10, y: 21, width: 120, height: 81 });
    expect(area.elements).toEqual([]);
  });

  it('applies and clears style previews safely via whitelisted evaluate calls', async () => {
    const evaluate = vi.fn(async (_fn: unknown, arg: unknown) => {
      if (typeof arg === 'object' && arg !== null && 'stylePatch' in arg) {
        return [
          { selector: '#hero', property: 'color', before: 'rgb(0, 0, 0)', after: '#38bdf8' },
        ];
      }
      return true;
    });
    const page = { evaluate } as never;

    const applied = await applyBrowserStylePreviewOnPage(page, '#hero', { color: '#38bdf8' });
    expect(applied).toEqual({
      applied: true,
      selector: '#hero',
      diffs: [{ selector: '#hero', property: 'color', before: 'rgb(0, 0, 0)', after: '#38bdf8' }],
    });

    await expect(applyBrowserStylePreviewOnPage(page, '', { color: 'red' })).rejects.toThrow();
    await expect(applyBrowserStylePreviewOnPage(page, '#hero', { color: 'url(evil)' })).rejects.toThrow();

    const cleared = await clearBrowserStylePreviewOnPage(page, '#hero');
    expect(cleared).toEqual({ cleared: true });
  });

  it('serializes full multi-tab list with active and agentControlled flags in ManagedBrowserSessionState', () => {
    const tab1 = { id: 'tab-1', url: 'https://a.test', title: 'Tab A', page: {} as never, agentControlled: true } as BrowserTab;
    const tab2 = { id: 'tab-2', url: 'https://b.test', title: 'Tab B', page: {} as never, agentControlled: false, faviconUrl: 'https://b.test/fav.ico' } as BrowserTab;
    const state = buildManagedBrowserSessionState({
      sessionId: 'sess-1',
      profileId: 'p1',
      profileMode: 'persistent',
      workspaceScope: 'ws',
      artifactDir: '/tmp/a',
      lease: null,
      proxy: { mode: 'direct', bypass: [], source: 'default' },
      externalBridge: { enabled: false, status: 'stopped', requiresExplicitAuthorization: true },
      accountState: null,
      running: true,
      tabCount: 2,
      activeTab: tab2,
      tabs: [tab1, tab2],
      mode: 'headless',
      providerDiagnostics: {
        provider: 'playwright-bundled',
        requestedProvider: 'auto',
        executable: null,
        cdpPort: null,
        missingExecutable: false,
        recommendedAction: null,
        providerFallbackReason: null,
      },
      profileDir: '/tmp/p',
      viewport: { width: 1280, height: 720 },
      allowedHosts: [],
      blockedHosts: [],
      lastTrace: null,
    });

    expect(state.tabs).toHaveLength(2);
    expect(state.tabs?.[0]).toMatchObject({ id: 'tab-1', active: false, agentControlled: true });
    expect(state.tabs?.[1]).toMatchObject({ id: 'tab-2', active: true, agentControlled: false, faviconUrl: 'https://b.test/fav.ico' });
    expect(state.activeTab).toMatchObject({ id: 'tab-2', active: true });
  });
});
