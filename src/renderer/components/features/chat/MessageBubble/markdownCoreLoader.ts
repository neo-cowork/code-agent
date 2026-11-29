import { use, useEffect, useSyncExternalStore } from 'react';
import { getServerConnectionStatus, useServerConnectionStore } from '../../../../stores/serverConnectionStore';

type MarkdownCore = typeof import('./MarkdownCore').default;

let markdownCore: MarkdownCore | null = null;
let pendingLoad: Promise<MarkdownCore | null> | undefined;
let loadFailed = false;
let retryAfterLoad = false;
let failedStylesheet: HTMLLinkElement | undefined;
const listeners = new Set<() => void>();

// Vite keeps failed CSS preloads in its seen set. Replace only the exact
// failed link so the second import also has the stylesheet it expects.
function retryStylesheet(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const replacement = link.cloneNode() as HTMLLinkElement;
    replacement.addEventListener('load', () => {
      failedStylesheet = undefined;
      resolve();
    }, { once: true });
    replacement.addEventListener('error', () => {
      reject(new Error(`Unable to preload CSS for ${replacement.href}`));
    }, { once: true });
    failedStylesheet = replacement;
    link.replaceWith(replacement);
  });
}

function loadMarkdownCore(): Promise<MarkdownCore | null> | undefined {
  // A failed (module)preload can poison Chromium's module map for this page, so
  // wait while the host serving the chunks is known down; its recovery retries.
  // Not navigator.onLine: the desktop host is local and serves without internet.
  if (markdownCore || getServerConnectionStatus() !== 'ok') return;
  if (pendingLoad) return pendingLoad;
  const ready = failedStylesheet ? retryStylesheet(failedStylesheet) : Promise.resolve();
  pendingLoad = ready.then(() => import('./MarkdownCore')).then(({ default: component }) => {
    markdownCore = component;
    if (loadFailed) console.info('[MarkdownCore] chunk loaded after retry');
    for (const notify of listeners) notify();
    return component;
  }).catch((error: unknown) => {
    loadFailed = true;
    console.warn('[MarkdownCore] chunk load failed, using plain text', error);
    if (error instanceof Error && !failedStylesheet && typeof document !== 'undefined') {
      failedStylesheet = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
        .find((link) => error.message === `Unable to preload CSS for ${link.href}`);
    }
    return null;
  }).finally(() => {
    pendingLoad = undefined;
    if (retryAfterLoad) {
      retryAfterLoad = false;
      void loadMarkdownCore();
    }
  });
  return pendingLoad;
}

function reconnect(): void {
  if (pendingLoad) retryAfterLoad = true;
  else void loadMarkdownCore();
}

let unsubscribeConnection: (() => void) | undefined;
function subscribe(notify: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('online', reconnect);
    unsubscribeConnection = useServerConnectionStore.subscribe((state, previous) => {
      if ((state.status === 'ok' && previous.status !== 'ok')
        || state.eventStreamRevision !== previous.eventStreamRevision) {
        reconnect();
      }
    });
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0) {
      window.removeEventListener('online', reconnect);
      unsubscribeConnection?.();
    }
  };
}

const getSnapshot = () => markdownCore;

export function useMarkdownCore(content: string): MarkdownCore | null {
  const component = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    void loadMarkdownCore();
  }, [content]);
  if (typeof window === 'undefined' && !component && !loadFailed) {
    // Streaming HTML renderers can wait for the initial import without effects.
    const pending = loadMarkdownCore();
    if (pending) return use(pending);
  }
  return component;
}

export function warmMarkdownCore(): void {
  void loadMarkdownCore();
}
