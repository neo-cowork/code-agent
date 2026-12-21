import { recoverWebBootInPlace } from '../utils/serverConnectionMonitor';
import { useServerConnectionStore } from './serverConnectionStore';
import { useSessionListLoadStore } from './sessionListPagination';
import { useSessionStore } from './sessionStore';

let openBootSession: (() => Promise<void>) | undefined;
let retryBootSettings: (() => Promise<void>) | undefined;
let inFlight: Promise<void> | undefined;
let newTaskTitle: string | undefined;

// With the API offline New task cannot get an id yet. Keep that explicit choice
// in this renderer only, instead of switching back to the remembered chat.
export function deferOfflineNewTask(title: string): boolean {
  if (navigator.onLine !== false || !useSessionListLoadStore.getState().error) return false;
  newTaskTitle = title;
  return true;
}

// Reuse App's settings hydration before opening a chat can start outbox replay.
export function registerBootSettingsRetry(retry: () => Promise<void>): () => void {
  retryBootSettings = retry;
  return () => {
    if (retryBootSettings === retry) retryBootSettings = undefined;
  };
}

async function recoverSessionList(): Promise<void> {
  await Promise.all([useSessionStore.getState().loadSessions(), retryBootSettings?.()]);
  // A newer silent refresh can supersede our list request and inherit loading.
  // Wait for the winning response, or abandon recovery on an identity reset.
  if (useSessionListLoadStore.getState().loading) {
    await new Promise<void>((resolve) => {
      const unsubscribe = useSessionListLoadStore.subscribe((state) => {
        if (state.loading) return;
        unsubscribe();
        resolve();
      });
    });
  }
  const { settled, loading, error } = useSessionListLoadStore.getState();
  if (!settled || loading || error) return;
  const store = useSessionStore.getState();
  const title = newTaskTitle;
  newTaskTitle = undefined;
  if (store.currentSessionId !== null || store.isCreatingSession) return;
  if (title !== undefined) {
    await store.createSession(title, { workingDirectory: null, preserveSecondaryPages: true });
  } else {
    await openBootSession?.();
  }
}

export function retrySessionList(): Promise<void> {
  if (inFlight) return inFlight;
  if (!useSessionListLoadStore.getState().error) return Promise.resolve();
  inFlight = recoverSessionList().finally(() => { inFlight = undefined; });
  return inFlight;
}

// Installed once by initializeSessionStore, for the lifetime of the renderer.
export function bindSessionListReconnect(open: () => Promise<void>): void {
  openBootSession = open;
  if (useSessionListLoadStore.getState().error) recoverWebBootInPlace();
  let waitingForHealth = false;
  useSessionListLoadStore.subscribe((state) => {
    if (!state.error) waitingForHealth = false;
    if (!state.settled) newTaskTitle = undefined;
  });
  useSessionStore.subscribe((state) => {
    if (state.currentSessionId !== null) newTaskTitle = undefined;
  });
  useServerConnectionStore.subscribe((state, previous) => {
    if (state.eventStreamRevision > previous.eventStreamRevision || (waitingForHealth && state.status === 'ok')) {
      void retrySessionList();
    }
  });
  globalThis.window?.addEventListener?.('online', () => {
    if (!useSessionListLoadStore.getState().error) return;
    waitingForHealth = useServerConnectionStore.getState().status !== 'ok';
    if (!waitingForHealth) void retrySessionList();
  });
}
