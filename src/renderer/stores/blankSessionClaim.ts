import { IPC_DOMAINS } from '@shared/ipc';
import { getRendererInstanceId } from '../api/rendererInstanceId';
import { invokeDomain } from '../services/ipcService';

const WINDOW_ID_KEY = 'neo:blank-session-window';
let windowId: string | undefined;
let renewableSession: string | null = null;
let renewal: ReturnType<typeof setInterval> | undefined;

function getBlankSessionWindowId(): string {
  if (windowId) return windowId;
  window.addEventListener?.('pagehide', () => {
    clearInterval(renewal);
    // Refresh retains the window ID. A late release must only affect this document.
    void invokeDomain(IPC_DOMAINS.SESSION, 'releaseBlankSessions', blankSessionOwner()).catch(() => {});
  });
  window.addEventListener?.('pageshow', event => {
    if (!event.persisted) return;
    const sessionId = renewableSession;
    renewableSession = null;
    renewOpenBlankSession(sessionId);
  });
  windowId = getRendererInstanceId();
  try {
    windowId = window.sessionStorage.getItem(WINDOW_ID_KEY) || windowId;
    window.sessionStorage.setItem(WINDOW_ID_KEY, windowId);
  } catch {
    // This window can still claim sessions for the lifetime of the page.
  }
  return windowId;
}

export function blankSessionOwner() {
  return { windowId: getBlankSessionWindowId(), pageId: getRendererInstanceId() };
}

export async function tryClaimBlankSession(sessionId: string): Promise<boolean> {
  try {
    return await invokeDomain<boolean>(IPC_DOMAINS.SESSION, 'claimBlankSession', {
      sessionId, ...blankSessionOwner(),
    }) === true;
  } catch {
    return false;
  }
}

export function renewOpenBlankSession(sessionId: string | null): void {
  if (sessionId === renewableSession) return;
  renewableSession = sessionId;
  clearInterval(renewal);
  if (!sessionId) return;
  void tryClaimBlankSession(sessionId);
  renewal = setInterval(() => { void tryClaimBlankSession(sessionId); }, 20_000);
}
