import { useEffect, useSyncExternalStore } from 'react';
import { getServerConnectionStatus, useServerConnectionStore } from '../../../../stores/serverConnectionStore';

type MarkdownCore = typeof import('./MarkdownCore').default;

let markdownCore: MarkdownCore | null = null;
let loading = false;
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

function loadMarkdownCore(): void {
  // An offline modulepreload can poison Chromium's module map for this page.
  if (markdownCore || loading || navigator.onLine === false) return;
  loading = true;
  const ready = failedStylesheet ? retryStylesheet(failedStylesheet) : Promise.resolve();
  void ready.then(() => import('./MarkdownCore')).then(({ default: component }) => {
    markdownCore = component;
    if (loadFailed) console.info('[MarkdownCore] chunk loaded after retry');
    for (const notify of listeners) notify();
  }).catch((error: unknown) => {
    loadFailed = true;
    console.warn('[MarkdownCore] chunk load failed, using plain text', error);
    if (error instanceof Error && !failedStylesheet) {
      failedStylesheet = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
        .find((link) => error.message === `Unable to preload CSS for ${link.href}`);
    }
  }).finally(() => {
    loading = false;
    if (retryAfterLoad) {
      retryAfterLoad = false;
      loadMarkdownCore();
    }
  });
}

function reconnect(): void {
  if (loading) retryAfterLoad = true;
  else loadMarkdownCore();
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
    loadMarkdownCore();
  }, [content]);
  return component;
}

export function warmMarkdownCore(): void {
  if (getServerConnectionStatus() === 'ok') loadMarkdownCore();
}
