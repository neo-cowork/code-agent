import { recoverWebBootInPlace } from '../utils/serverConnectionMonitor';
import { offlineBootRestore } from './sessionBootDraft';
import { useServerConnectionStore } from './serverConnectionStore';
import { useSessionListLoadStore } from './sessionListPagination';
import { useSessionStore } from './sessionStore';

let openBootSession: (() => Promise<void>) | undefined;
type BootRetry = (canRestoreSession: () => boolean) => Promise<void>;
let retryBootSettings: BootRetry | undefined;
let inFlight: Promise<void> | undefined;
let newTaskTitle: string | undefined;

// Auth initialization can reset the store during reconnect. Only reattach the
// pending turns if the newly loaded list selected that same remembered chat.
export async function switchBootSession(id: string, restoredId?: string | null): Promise<void> {
  const store = useSessionStore.getState();
  if (id === restoredId) offlineBootRestore(useSessionStore.setState, id);
  await store.switchSession(id, { preserveSecondaryPages: true, force: id === restoredId });
}

function restoredChat() {
  const { currentSessionId, offlineRestoredSessionId } = useSessionStore.getState();
  return currentSessionId !== null && currentSessionId === offlineRestoredSessionId;
}

export function leaveOfflineRestoredChat(): boolean {
  if (!restoredChat() || useSessionStore.getState().isHydratingSession) return false;
  useSessionStore.setState({ currentSessionId: null, offlineRestoredSessionId: null, messages: [] });
  return true;
}

// With the API offline New task cannot get an id yet. Keep that explicit choice
// in this renderer only, instead of switching back to the remembered chat.
export function deferOfflineNewTask(title: string): boolean {
  if (navigator.onLine !== false || !useSessionListLoadStore.getState().error) return false;
  newTaskTitle = title;
  return true;
}

// Reuse App's settings hydration before opening a chat can start outbox replay.
export function registerBootSettingsRetry(retry: BootRetry): () => void {
  retryBootSettings = retry;
  return () => {
    if (retryBootSettings === retry) retryBootSettings = undefined;
  };
}

async function recoverSessionList(): Promise<void> {
  // Auth initialization may already refresh the list. Let it own that read
  // and never restart identity resolution over a user's new selection.
  if (retryBootSettings) await retryBootSettings(() => {
    const current = useSessionStore.getState();
    return newTaskTitle === undefined && (current.currentSessionId === null || restoredChat()) && !current.isCreatingSession;
  });
  if (useSessionListLoadStore.getState().error) await useSessionStore.getState().loadSessions();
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
  if (store.isCreatingSession || store.isHydratingSession) return;
  if (store.currentSessionId !== null) {
    if (restoredChat()) await store.switchSession(store.currentSessionId, { force: true, preserveSecondaryPages: true });
    return;
  }
  if (title !== undefined) {
    await store.createSession(title, { workingDirectory: null, preserveSecondaryPages: true });
  } else {
    await openBootSession?.();
  }
}

export function retrySessionList(): Promise<void> {
  if (inFlight) return inFlight;
  if (!useSessionListLoadStore.getState().error && !restoredChat()) return Promise.resolve();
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
    if (!useSessionListLoadStore.getState().error && !restoredChat()) return;
    waitingForHealth = useServerConnectionStore.getState().status !== 'ok';
    if (!waitingForHealth) void retrySessionList();
  });
}
