import type { CuaTakeoverSnapshot } from '@shared/ipc';

type TakeoverSignal = CuaTakeoverSnapshot['windows'][number];

interface TakeoverWindow {
  sessionId: string;
  /** Recent signals, oldest first. Every desktop write sends one. */
  signals: Array<{ at: number; held: boolean }>;
  /** Stopped by the user. Late signals must not bring it back. */
  stopped: boolean;
  /** The user stopped it, but the request never reached the host. */
  undelivered: boolean;
  endedAt?: number;
}

const SIGNALS_KEPT = 16;
const WINDOWS_KEPT = 16;

/**
 * Which conversations operate the desktop. Several can be open at once: a run stays open between
 * its writes, and another one may write in the meantime. A gesture means the run that operated the
 * desktop when it was made, so signals are compared by time and not by the order they arrive in.
 */
export function createTakeoverWindows() {
  const windows = new Map<string, TakeoverWindow>();
  const isOpen = (window: TakeoverWindow) => window.endedAt === undefined && !window.stopped;
  const openWindows = () => [...windows.values()].filter(isOpen);

  /** Tells whether this ended the last operation of a conversation the user had stopped. */
  const end = (id: string, at: number): boolean => {
    const window = windows.get(id);
    const stoppedSession = window?.stopped && window.endedAt === undefined ? window.sessionId : undefined;
    // An end can overtake the start on the other stream. Remember it all the same.
    if (window) window.endedAt ??= at;
    else windows.set(id, { sessionId: '', signals: [], stopped: false, undelivered: false, endedAt: at });
    for (const [oldId, old] of windows) {
      if (windows.size <= WINDOWS_KEPT) break;
      if (old.endedAt !== undefined && oldId !== id) windows.delete(oldId);
    }
    return stoppedSession !== undefined
      && ![...windows.values()].some((other) => other.sessionId === stoppedSession && other.endedAt === undefined);
  };

  const signal = ({ takeoverId, ownerSessionId, pointerHeld, at }: TakeoverSignal) => {
    const window: TakeoverWindow = windows.get(takeoverId)
      ?? { sessionId: ownerSessionId, signals: [], stopped: false, undelivered: false };
    if (window.endedAt !== undefined || at < (window.signals.at(-1)?.at ?? 0)) return;
    window.signals.push({ at, held: pointerHeld });
    if (window.signals.length > SIGNALS_KEPT) window.signals.shift();
    windows.set(takeoverId, window);
  };

  return {
    end,
    signal,
    /** Takes over the host's list. Signals newer than the list win. */
    reconcile(snapshot: CuaTakeoverSnapshot) {
      const listed = new Set(snapshot.windows.map((window) => window.takeoverId));
      for (const [id, window] of windows) {
        if (!listed.has(id) && (window.signals.at(-1)?.at ?? 0) < snapshot.at) end(id, snapshot.at);
      }
      snapshot.windows.forEach(signal);
    },
    endSession(sessionId: string, at: number) {
      for (const [id, window] of windows) if (window.sessionId === sessionId) end(id, at);
    },
    /** The conversation a gesture at this time was meant for, if it can still be stopped. */
    ownerAt(at: number, needsPointer: boolean): string | undefined {
      let owner: { window: TakeoverWindow; at: number } | undefined;
      for (const window of windows.values()) {
        const last = window.signals.findLast((entry) => entry.at <= at);
        if (!last || (window.endedAt !== undefined && window.endedAt <= at)) continue;
        if (needsPointer && !last.held) continue;
        if (!owner || last.at >= owner.at) owner = { window, at: last.at };
      }
      return owner && isOpen(owner.window) ? owner.window.sessionId : undefined;
    },
    stop(sessionId: string) {
      for (const window of openWindows()) if (window.sessionId === sessionId) window.stopped = true;
    },
    /** The stop did not get through, so the user must be able to try again. */
    resume(sessionId: string, undelivered: boolean) {
      for (const window of windows.values()) {
        if (window.sessionId !== sessionId || !window.stopped) continue;
        window.stopped = false;
        window.undelivered = undelivered;
      }
    },
    undelivered: () => new Set(openWindows().filter((window) => window.undelivered).map((window) => window.sessionId)),
    hasOpen: (sessionId?: string) => openWindows().some((window) => !sessionId || window.sessionId === sessionId),
    pointerHeld: () => openWindows().some((window) => window.signals.at(-1)?.held === true),
  };
}
