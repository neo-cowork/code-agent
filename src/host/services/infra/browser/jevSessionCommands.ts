import type { Page, Request, Response } from 'playwright';
import type { BrowserService } from '../browserService';
import type { JevCapturedSnapshot } from './jevBrowserSnapshotPrep';
import { MissingBrowserTargetRefError } from './targetRefRegistry';
import { BrowserTargetRefError, type BrowserTargetRef } from './types';

export interface JevSentRequest {
  url: string;
  body: string;
}

/** What one click or Enter press sent, from the page's own network events. */
export interface JevCommitEvidence {
  /** The main frame loaded a new document. */
  leftDocument: boolean;
  /** Document / fetch / XHR requests started by the action and accepted by the server (< 400). */
  sent: JevSentRequest[];
}

export type JevSessionCommand =
  | { op: 'jevCapture' }
  | { op: 'jevClick'; targetRef: BrowserTargetRef }
  | { op: 'jevType'; targetRef: BrowserTargetRef; text: string }
  | { op: 'jevPressEnter' }
  | { op: 'jevWaitForLoad' }
  | { op: 'jevFormValues' };

type Commit = { navigated: boolean; evidence?: JevCommitEvidence };
type Stale = {
  stale: 'missing' | 'invalid';
  refId: string | null;
  snapshotId: string | null;
  message: string;
};

export interface JevResults {
  jevCapture: JevCapturedSnapshot;
  jevClick: Commit | Stale;
  jevType: { filled: true } | Stale;
  jevPressEnter: Commit;
  jevWaitForLoad: string;
  jevFormValues: Record<string, string>;
}

export interface JevSessionHost {
  browser: BrowserService;
  jevClick(ref: BrowserTargetRef, deadline: number): Promise<unknown>;
  jevType(ref: BrowserTargetRef, text: string, deadline: number): Promise<unknown>;
}

const INNER_ACTION_TIMEOUT_MS = 2500;
const NAVIGATION_GRACE_MS = 150;
const DOM_READY_TIMEOUT_MS = 2_000;
/** Bounded wait for a fetch/XHR write so its acceptance can be read; it never fails the action. */
const WRITE_SETTLE_MS = 1_000;
const WRITE_POLL_MS = 50;
const MAX_SENT_BODY_CHARS = 64_000;
const SENT_RESOURCE_TYPES = new Set(['document', 'fetch', 'xhr']);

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

function mainFrameOf(page: Page, request: Request): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    // Service-worker requests and detached frames have no attributable frame.
    return false;
  }
}

/**
 * Runs one click or Enter press and reports whether the main frame navigated plus the
 * requests it sent that the server accepted. A form write answered with 5xx throws:
 * whether it landed is unknown, so the loop must stop instead of retrying.
 */
async function observeCommit(
  page: Page | undefined,
  act: () => Promise<unknown>,
): Promise<Commit> {
  const canTrackNav = Boolean(
    page
    && typeof page.on === 'function'
    && typeof page.off === 'function'
    && typeof page.mainFrame === 'function',
  );
  if (!canTrackNav || !page) {
    await act();
    return { navigated: false };
  }
  let navigated = false;
  let navigationStatus = 0;
  const urlBefore = page.url();
  const started: Request[] = [];
  const statuses = new Map<Request, number>();
  const failed = new Set<Request>();
  let submission: Request | undefined;
  let navigation: Request | undefined;
  let resolveNav: (() => void) | null = null;
  const navPromise = new Promise<void>((resolve) => {
    resolveNav = resolve;
  });
  const onRequest = (request: Request) => {
    if (!SENT_RESOURCE_TYPES.has(request.resourceType()) || !mainFrameOf(page, request)) return;
    started.push(request);
    if (!request.isNavigationRequest()) return;
    navigation = request;
    // A form POST keeps the old document until its redirect commits; wait for it below.
    if (request.method() !== 'GET' && !request.redirectedFrom()) submission = request;
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    statuses.set(request, response.status());
    if (request.isNavigationRequest() && mainFrameOf(page, request)) navigationStatus = response.status();
    if (!submission) return;
    const disposition = response.headers()['content-disposition'] ?? '';
    if (![204, 205].includes(response.status()) && !/^attachment\b/i.test(disposition)) return;
    let origin: Request | null = request;
    while (origin && origin !== submission) origin = origin.redirectedFrom();
    if (origin) resolveNav?.();
  };
  const onRequestFailed = (request: Request) => {
    failed.add(request);
    if (request === navigation) resolveNav?.();
  };
  const onFrameNavigated = (frame: unknown) => {
    if (frame === page.mainFrame()) {
      navigated = true;
      resolveNav?.();
    }
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  page.on('framenavigated', onFrameNavigated);
  try {
    await act();
    if (!navigated && page.url() === urlBefore) {
      // Brief grace window for form-submit / redirect navigation to commit; resolves immediately once navigated.
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          navPromise,
          new Promise<void>((resolve) => {
            graceTimer = setTimeout(resolve, NAVIGATION_GRACE_MS);
          }),
        ]);
      } finally {
        if (graceTimer !== undefined) clearTimeout(graceTimer);
      }
    }
    // A slow POST can still be awaiting its redirect, and a link or an Enter search
    // can still be loading, when the grace window ends. The old document already
    // satisfies DOMContentLoaded. Only an unanswered form write fails closed.
    if (navigation && !navigated) {
      try {
        await raceWithTimeout(navPromise, INNER_ACTION_TIMEOUT_MS);
      } catch (error) {
        if (submission) throw error;
      }
    }
    const moved = navigated || page.url() !== urlBefore;
    if (moved) {
      // Wait for the committed navigation's DOM to parse before post-step capture; let timeouts fail closed.
      await page.waitForLoadState('domcontentloaded', { timeout: DOM_READY_TIMEOUT_MS });
      // A form write answered with 5xx may or may not have landed.
      if (submission && navigationStatus >= 500) throw new Error('navigation_http_error');
    }
    const writes = started.filter((request) => !request.isNavigationRequest() && request.method() !== 'GET');
    const deadline = Date.now() + WRITE_SETTLE_MS;
    while (writes.some((request) => !statuses.has(request) && !failed.has(request)) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, WRITE_POLL_MS));
    }
    const accepted = (request: Request) => {
      const status = statuses.get(request);
      if (status === undefined || status >= 400 || failed.has(request)) return false;
      return !request.isNavigationRequest() || navigationStatus < 400;
    };
    const evidence = {
      // History-API route changes keep the document and its form state.
      leftDocument: moved && started.some((request) => request.isNavigationRequest()),
      sent: started.filter(accepted).map((request) => ({
        url: request.url(),
        body: (request.postData() ?? '').slice(0, MAX_SENT_BODY_CHARS),
      })),
    };
    return { navigated: moved, evidence };
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
    page.off('framenavigated', onFrameNavigated);
  }
}

async function withTarget<T>(run: (deadline: number) => Promise<T>): Promise<T | Stale> {
  try {
    return await run(performance.now() + INNER_ACTION_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof BrowserTargetRefError)) throw error;
    return {
      stale: error instanceof MissingBrowserTargetRefError ? 'missing' : 'invalid',
      refId: error.refId,
      snapshotId: error.snapshotId,
      message: error.message,
    };
  }
}

export async function runJevSessionCommand(
  host: JevSessionHost, command: JevSessionCommand,
): Promise<JevResults[keyof JevResults]> {
  const service = host.browser;
  switch (command.op) {
    case 'jevCapture':
      return service.captureJevPage();
    case 'jevClick':
      return withTarget(deadline => observeCommit(service.getActiveTab()?.page, () =>
        raceWithTimeout(host.jevClick(command.targetRef, deadline), INNER_ACTION_TIMEOUT_MS)));
    case 'jevType':
      return withTarget(async deadline => {
        await raceWithTimeout(host.jevType(command.targetRef, command.text, deadline), INNER_ACTION_TIMEOUT_MS);
        return { filled: true } as const;
      });
    case 'jevPressEnter':
      return observeCommit(service.getActiveTab()?.page, () => service.pressKey('Enter'));
    case 'jevWaitForLoad': {
      const page = service.getActiveTab()?.page;
      if (!page) return 'unavailable';
      const state = await page.evaluate(() => document.readyState).catch(() => 'unknown');
      // A tab that launch() just opened stays on about:blank until its page starts loading.
      if (page.url() === 'about:blank') {
        await page.waitForURL((url) => url.href !== 'about:blank', { timeout: INNER_ACTION_TIMEOUT_MS }).catch(() => undefined);
      }
      await page.waitForLoadState('load', { timeout: INNER_ACTION_TIMEOUT_MS }).catch(() => undefined);
      return state;
    }
    case 'jevFormValues': {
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
    }
  }
}
