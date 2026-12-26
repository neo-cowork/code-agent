import { create } from 'zustand';
import { CUA_TAKEOVER_STOP } from '@shared/constants';

interface TakeoverStopState {
  /** The native listener is really installed. */
  listening: boolean;
  releasedAt: number;
  /** Conversation whose computer use the user just stopped. */
  stoppedSessionId: string | null;
  /** The last stop the user was told about. Outlives the notice, so one stop is announced once. */
  announcedSessionId: string | null;
  setListening: (listening: boolean) => void;
  showStopped: (sessionId: string) => void;
  clearStopped: () => void;
  /** A new stop begins, or the one just announced did not get through after all. */
  resetStopped: () => void;
}

export const useTakeoverStopStore = create<TakeoverStopState>((set) => ({
  listening: false,
  releasedAt: 0,
  stoppedSessionId: null,
  announcedSessionId: null,
  setListening: (listening) => set((state) => ({
    listening,
    releasedAt: state.listening && !listening ? Date.now() : state.releasedAt,
  })),
  showStopped: (sessionId) => set((state) => (
    state.announcedSessionId === sessionId ? state : { stoppedSessionId: sessionId, announcedSessionId: sessionId }
  )),
  clearStopped: () => set({ stoppedSessionId: null }),
  resetStopped: () => set({ stoppedSessionId: null, announcedSessionId: null }),
}));

/**
 * Two quick Esc presses open the rewind panel, unless they are meant to stop Neo's computer use.
 * Those presses also reach this window when it has focus, sometimes just after the stop.
 */
export function isRewindDoublePress(lastEscape: { current: number }): boolean {
  const now = Date.now();
  const { listening, releasedAt } = useTakeoverStopStore.getState();
  if (listening || now - releasedAt < CUA_TAKEOVER_STOP.DOUBLE_ESCAPE_MS) {
    // Somebody who keeps pressing still means the stop.
    if (!listening) useTakeoverStopStore.setState({ releasedAt: now });
    lastEscape.current = 0;
    return false;
  }
  const double = now - lastEscape.current < CUA_TAKEOVER_STOP.DOUBLE_ESCAPE_MS;
  lastEscape.current = double ? 0 : now; // Reset to avoid triple-tap
  return double;
}
