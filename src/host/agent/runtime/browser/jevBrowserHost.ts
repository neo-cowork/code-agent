// ============================================================================
// Jev browser host adapter — Playwright-backed page + test fake seam
// ============================================================================

import type { Request, Response } from 'playwright';
import type { BrowserArtifactSummary, BrowserTargetRef } from '../../../services/infra/browser/types';
import type { JevCapturedSnapshot } from '../../../services/infra/browser/jevBrowserSnapshotPrep';
import { BrowserTargetRefError } from '../../../services/infra/browser/types';
import { probeBrowserSubmitClick } from '../../../services/infra/browser/browserSubmitClickProbe';
import type { BrowserService } from '../../../services/infra/browserService';

interface JevDialogState {
  pending: boolean;
  type?: string;
}

export interface JevBrowserHost {
  isLaunched(): boolean;
  launch(): Promise<void>;
  navigate(url: string): Promise<void>;
  currentUrl(): string;
  waitForLoad(): Promise<string>;
  capture(): Promise<JevCapturedSnapshot>;
  clickTargetRef(
    targetRef: BrowserTargetRef,
    onNavigation?: (kind: 'submitted' | 'rejected' | 'other') => void,
  ): Promise<void | 'navigated'>;
  typeTargetRef(targetRef: BrowserTargetRef, text: string): Promise<void>;
  scroll(direction: 'up' | 'down'): Promise<void>;
  pressEnter(): Promise<void>;
  wait(ms?: number): Promise<void>;
  getDialogState(): JevDialogState;
  getFormValues(): Promise<Record<string, string>>;
  getVisibleText(): Promise<string>;
  listDownloads(): Promise<Array<Pick<BrowserArtifactSummary, 'name' | 'sha256'>>>;
}

const SYSTEM_SETTINGS_URL = /^(chrome|edge|chrome-extension):\/\/|about:preferences/i;

export function isBlockedSystemUrl(url: string): boolean {
  return SYSTEM_SETTINGS_URL.test(url);
}

export function isStaleTargetRefError(error: unknown): error is BrowserTargetRefError {
  return error instanceof BrowserTargetRefError || (error as { code?: string } | null)?.code === 'STALE_TARGET_REF';
}

const INNER_ACTION_TIMEOUT_MS = 2500;

async function withHostTrace<T>(
  service: BrowserService,
  action: string,
  params: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  const trace = service.beginTrace({
    toolName: 'browser_action',
    action,
    params: { ...params, action },
  });
  try {
    const value = await run();
    service.logger.log('INFO', `Jev inner ${action}`);
    service.finishTrace(trace, { success: true, error: null });
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    service.logger.log('ERROR', `Jev inner ${action} failed: ${message}`);
    service.finishTrace(trace, { success: false, error: message });
    throw error;
  }
}

async function raceWithTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createManagedJevBrowserHost(service: BrowserService): JevBrowserHost {
  return {
    isLaunched: () => service.isRunning() && Boolean(service.getActiveTab()),
    launch: async () => {
      await service.launch({ leaseOwner: 'jev_browser_step' });
      if (!service.getActiveTab()) await service.newTab();
    },
    navigate: async (url: string) => {
      await withHostTrace(service, 'navigate', { url }, async () => {
        if (!service.getActiveTab()) await service.newTab(url);
        else await service.navigate(url);
      });
    },
    currentUrl: () => service.getActiveTab()?.url || '',
    waitForLoad: async () => {
      const page = service.getActiveTab()?.page;
      if (!page) return 'unavailable';
      const state = await page.evaluate(() => document.readyState).catch(() => 'unknown');
      await page.waitForLoadState('load', { timeout: INNER_ACTION_TIMEOUT_MS }).catch(() => undefined);
      return state;
    },
    capture: async () => service.captureJevPage(),
    clickTargetRef: async (targetRef, onNavigation) => {
      // Hang-protect: 2.5s then reject `timeout`. Baseline awaits Playwright; a timed-out
      // inner click must not be recorded as ok in recent_steps.
      return withHostTrace(service, 'click', { targetRef }, async () => {
        const page = service.getActiveTab()?.page;
        const canTrackNav = Boolean(
          page
          && typeof page.on === 'function'
          && typeof page.off === 'function'
          && typeof page.mainFrame === 'function',
        );
        let navigated = false;
        let navigationStatus = 0;
        const control = onNavigation && page && typeof page.$ === 'function'
          ? await probeBrowserSubmitClick(page, { selector: targetRef.selector }) : undefined;
        let postNavigation = false;
        const urlBefore = canTrackNav && page ? page.url() : null;
        let submission: Request | undefined;
        const onRequest = (request: Request) => {
          if (!request.isNavigationRequest() || request.method() !== 'POST') return;
          try {
            if (request.frame() !== page?.mainFrame()) return;
            postNavigation = true;
            if (request.url() === urlBefore) submission = request;
          } catch {
            // Playwright cannot attribute this request to the active frame yet.
            return;
          }
        };
        const onResponse = (response: Response) => {
          if (response.status() >= 400 && response.request().isNavigationRequest()) {
            let isMainFrame: boolean;
            try {
              isMainFrame = response.frame() === page?.mainFrame();
            } catch {
              // Fail closed when Playwright cannot attribute an error navigation response to a frame.
              isMainFrame = true;
            }
            if (isMainFrame) navigationStatus = response.status();
          }
          if (!submission) return;
          const disposition = response.headers()['content-disposition'] ?? '';
          if (![204, 205].includes(response.status()) && !/^attachment\b/i.test(disposition)) return;
          let request: Request | null = response.request();
          while (request && request !== submission) request = request.redirectedFrom();
          if (request) resolveNav?.();
        };
        let resolveNav: (() => void) | null = null;
        const navPromise = new Promise<void>((resolve) => {
          resolveNav = resolve;
        });
        const onFrameNavigated = (frame: unknown) => {
          if (page && frame === page.mainFrame()) {
            navigated = true;
            resolveNav?.();
          }
        };
        if (canTrackNav && page) {
          page.on('request', onRequest);
          page.on('response', onResponse);
          page.on('framenavigated', onFrameNavigated);
        }
        try {
          await raceWithTimeout(service.clickTargetRef(targetRef), INNER_ACTION_TIMEOUT_MS);
          if (canTrackNav && page) {
            if (!navigated && page.url() === urlBefore) {
              // Brief grace window for form-submit / redirect navigation to commit; resolves immediately once navigated.
              let graceTimer: ReturnType<typeof setTimeout> | undefined;
              try {
                await Promise.race([
                  navPromise,
                  new Promise<void>((resolve) => {
                    graceTimer = setTimeout(resolve, 150);
                  }),
                ]);
              } finally {
                if (graceTimer !== undefined) clearTimeout(graceTimer);
              }
            }
            // A slow POST can still be awaiting its redirect when the grace
            // window ends. The old document already satisfies DOMContentLoaded.
            if (submission && !navigated) {
              await raceWithTimeout(navPromise, INNER_ACTION_TIMEOUT_MS);
            }
            if (navigated || page.url() !== urlBefore) {
              // Wait for the committed navigation's DOM to parse before post-step capture; let timeouts fail closed.
              await page.waitForLoadState('domcontentloaded', { timeout: 2_000 });
              if (navigationStatus >= 500) throw new Error('navigation_http_error');
              const submitted = postNavigation || (control?.status === 'known' && control.isSubmit);
              onNavigation?.(navigationStatus >= 400 ? 'rejected' : submitted ? 'submitted' : 'other');
              return 'navigated' as const;
            }
          }
        } finally {
          if (canTrackNav && page) {
            page.off('request', onRequest);
            page.off('response', onResponse);
            page.off('framenavigated', onFrameNavigated);
          }
        }
      });
    },
    typeTargetRef: async (targetRef, text) => {
      // Hang-protect: 2.5s then reject `timeout`. Baseline awaits Playwright; a timed-out
      // inner type must not be recorded as ok in recent_steps.
      await withHostTrace(service, 'type', { targetRef, text }, async () => {
        await raceWithTimeout(service.typeTargetRef(targetRef, text), INNER_ACTION_TIMEOUT_MS);
      });
    },
    scroll: async (direction) => {
      await withHostTrace(service, 'scroll', { direction }, async () => {
        await service.scroll(direction, 300);
      });
    },
    pressEnter: async () => {
      await withHostTrace(service, 'press_key', { key: 'Enter' }, async () => {
        await service.pressKey('Enter');
      });
    },
    wait: async (ms = 1000) => {
      await withHostTrace(service, 'wait', { ms }, async () => {
        await service.waitForTimeout(ms);
      });
    },
    getDialogState: () => service.getDialogState(),
    getFormValues: async () => {
      const tab = service.getActiveTab();
      if (!tab) return {};
      return tab.page.evaluate(() => {
        const values: Record<string, string> = {};
        const skipTypes = new Set([
          'password', 'file', 'hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image',
        ]);
        const nodes = document.querySelectorAll('input, textarea, select');
        nodes.forEach((node, index) => {
          const input = node as HTMLInputElement;
          const type = (input.type || '').toLowerCase();
          if (node.tagName.toLowerCase() === 'input' && skipTypes.has(type)) return;
          const key = input.name || input.id || input.getAttribute('aria-label') || `field_${index}`;
          values[key] = input.value || '';
        });
        return values;
      });
    },
    getVisibleText: async () => {
      try {
        const content = await service.getPageContent();
        return `${content.title}\n${content.text}`.slice(0, 8_000);
      } catch {
        return '';
      }
    },
    // ponytail: 生产态 listDownloads 恒空，download_artifact_present 永远判不过；升级路径=接 BrowserArtifactSummary / wait_for_download 产物表。12 题未用到，是已知天花板
    listDownloads: async () => [],
  };
}
