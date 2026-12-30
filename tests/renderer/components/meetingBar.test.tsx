// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { RENDERER_POLLING } from '../../../src/shared/constants';
import type { MeetingSessionStatus } from '../../../src/shared/contract/audioCapture';

const mocks = vi.hoisted(() => ({
  getMeetingStatus: vi.fn<() => Promise<MeetingSessionStatus | null>>(),
  startMeeting: vi.fn<(title?: string) => Promise<MeetingSessionStatus>>(),
  pauseMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  resumeMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  stopMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  dismissMeetingUpcoming: vi.fn<() => Promise<MeetingSessionStatus>>(),
  nativeDesktopAvailable: false,
  ipcAvailable: true,
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  unsubscribeSpies: [] as Array<ReturnType<typeof vi.fn>>,
}));

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  getMeetingStatus: mocks.getMeetingStatus,
  startMeeting: mocks.startMeeting,
  pauseMeeting: mocks.pauseMeeting,
  resumeMeeting: mocks.resumeMeeting,
  stopMeeting: mocks.stopMeeting,
  dismissMeetingUpcoming: mocks.dismissMeetingUpcoming,
  isNativeDesktopAvailable: () => mocks.nativeDesktopAvailable,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    isAvailable: () => mocks.ipcAvailable,
    on: (channel: string, cb: (...args: unknown[]) => void) => {
      if (!mocks.ipcAvailable) return undefined;
      let set = mocks.listeners.get(channel);
      if (!set) {
        set = new Set();
        mocks.listeners.set(channel, set);
      }
      set.add(cb);
      const unsub = vi.fn(() => {
        set?.delete(cb);
      });
      mocks.unsubscribeSpies.push(unsub);
      return unsub;
    },
  },
}));

import { MeetingBar } from '../../../src/renderer/components/features/chat/ChatInput/MeetingBar';
import { useMeetingSessionStore } from '../../../src/renderer/stores/meetingSessionStore';
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';
import { selectComposerStatusBarActive, useComposerNoticeStore } from '../../../src/renderer/stores/composerNoticeStore';

function emitHostPush(status: MeetingSessionStatus): void {
  const callbacks = mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED);
  callbacks?.forEach((cb) => cb(status));
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function makeStatus(overrides: Partial<MeetingSessionStatus> = {}): MeetingSessionStatus {
  return {
    current: null,
    silenceMs: 0,
    silenceWarning: false,
    lastEnded: null,
    upcoming: null,
    ...overrides,
  };
}

describe('MeetingBar — Host push subscription, session isolation, and polling convergence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.nativeDesktopAvailable = false;
    mocks.ipcAvailable = true;
    mocks.listeners.clear();
    mocks.unsubscribeSpies = [];
    mocks.getMeetingStatus.mockResolvedValue(makeStatus());
    setDocumentVisibility('visible');
    useServerConnectionStore.setState({ eventStreamRevision: 0 });
    useMeetingSessionStore.getState().reset();
    useComposerNoticeStore.setState({ notices: {}, inProgress: {}, slotActive: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setDocumentVisibility('visible');
  });

  it('subscribes to Host MEETING_STATUS_CHANGED push, updates UI immediately, and unsubscribes on unmount', () => {
    const { unmount } = render(<MeetingBar sessionId="sess-A" />);
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(1);
    expect(screen.queryByTestId('meeting-bar')).toBeNull();

    act(() => {
      emitHostPush(makeStatus({
        version: 1,
        current: {
          id: 'm-live',
          title: 'Architecture Sync',
          startedAtMs: Date.now() - 5_000,
          endedAtMs: null,
          state: 'recording',
          endReason: null,
        },
      }));
    });

    expect(screen.getByTestId('meeting-bar')).toBeTruthy();
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(true);

    unmount();
    expect(mocks.unsubscribeSpies[0]).toHaveBeenCalledTimes(1);
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(0);
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(false);
  });

  it('isolates ended banner and error by sessionId and releases composerNoticeStore slot on session switch', async () => {
    const { rerender } = render(<MeetingBar sessionId="sess-A" />);

    // Error occurs in sess-A
    mocks.startMeeting.mockRejectedValueOnce(new Error('transcription_engine_missing'));
    await act(async () => {
      await useMeetingSessionStore.getState().start();
    });
    expect(screen.getByTestId('meeting-error')).toBeTruthy();
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(true);

    // Switch to sess-B -> error banner disappears AND composer slot is released
    rerender(<MeetingBar sessionId="sess-B" />);
    expect(screen.queryByTestId('meeting-error')).toBeNull();
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(false);

    // Switch back to sess-A -> dismiss prerequisite error, then push an ended meeting in sess-A
    rerender(<MeetingBar sessionId="sess-A" />);
    act(() => {
      useMeetingSessionStore.getState().dismiss('sess-A');
      emitHostPush(makeStatus({
        version: 2,
        current: null,
        lastEnded: {
          id: 'm-ended-A',
          title: 'Weekly Sync',
          startedAtMs: 1_000,
          endedAtMs: 9_000,
          state: 'ended',
          endReason: 'silence',
        },
      }));
    });
    expect(screen.getByTestId('meeting-ended')).toBeTruthy();
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(true);

    // Switch to sess-B -> ended banner does NOT leak and composer slot is released
    rerender(<MeetingBar sessionId="sess-B" />);
    expect(screen.queryByTestId('meeting-ended')).toBeNull();
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(false);
  });

  it('converges polling to zero in pure Web idle mode even across 5 minutes', async () => {
    mocks.nativeDesktopAvailable = false;
    render(<MeetingBar sessionId="sess-web" />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });

    expect(mocks.getMeetingStatus).not.toHaveBeenCalled();
  });

  it('stops 30s idle polling on Native Desktop when Host push is active, and re-syncs only on visibility return', async () => {
    mocks.nativeDesktopAvailable = true;
    mocks.ipcAvailable = true;
    render(<MeetingBar sessionId="sess-native" />);

    // Initial hydration call on mount
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Advance 5 minutes while idle & visible -> NO periodic 30s polling!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Hide tab -> still no polling
    act(() => {
      setDocumentVisibility('hidden');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Return to foreground -> single re-sync refresh
    act(() => {
      setDocumentVisibility('visible');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);
  });

  it('pauses active-meeting polling while document is hidden and resumes when visible again', async () => {
    mocks.nativeDesktopAvailable = true;
    const activeStatus = makeStatus({
      version: 1,
      current: {
        id: 'm-rec',
        title: 'Active Call',
        startedAtMs: Date.now(),
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });
    mocks.getMeetingStatus.mockResolvedValue(activeStatus);
    render(<MeetingBar sessionId="sess-active" />);

    // Start recording via Host push
    act(() => {
      emitHostPush(activeStatus);
    });
    await act(async () => {
      await Promise.resolve();
    });
    mocks.getMeetingStatus.mockClear();

    // Visible + active -> polls at MEETING_STATUS (5s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS * 2);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);

    // Hidden -> polling completely paused
    act(() => {
      setDocumentVisibility('hidden');
    });
    mocks.getMeetingStatus.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS * 10);
    });
    expect(mocks.getMeetingStatus).not.toHaveBeenCalled();

    // Return visible -> immediate re-sync + active polling resumes
    act(() => {
      setDocumentVisibility('visible');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);
  });

  it('I6: deduplicates subscriptions/polling across dual MeetingBar instances and preserves shared composer slot on single unmount', async () => {
    mocks.nativeDesktopAvailable = true;
    const activeStatus = makeStatus({
      epoch: 'e-dual',
      version: 1,
      current: {
        id: 'm-dual',
        title: 'Dual Mount Call',
        startedAtMs: Date.now(),
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });
    mocks.getMeetingStatus.mockResolvedValue(activeStatus);

    const first = render(<MeetingBar sessionId="sess-A" />);
    const second = render(<MeetingBar sessionId="sess-B" />);

    await act(async () => {
      await Promise.resolve();
    });

    // Single shared IPC subscription and single initial hydration fetch despite 2 mounted instances
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(1);
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(true);

    // Single shared 5s polling loop (1 tick = 1 fetch, NOT 2)
    mocks.getMeetingStatus.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Unmounting one instance keeps IPC subscription alive, preserves composer slot, and restores activeSessionId to surviving instance A
    second.unmount();
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(1);
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(true);
    expect(useMeetingSessionStore.getState().activeSessionId).toBe('sess-A');

    // Calling store.reset() while an instance is still mounted preserves its active IPC push subscription
    act(() => {
      useMeetingSessionStore.getState().reset();
    });
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(1);

    // Unmounting the last instance cleans up subscription and releases slot
    first.unmount();
    expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size).toBe(0);
    expect(selectComposerStatusBarActive(useComposerNoticeStore.getState())).toBe(false);
  });

  it('recovers from initial getMeetingStatus failure on Desktop, SSE reconnect/replay gap, and full remount', async () => {
    mocks.nativeDesktopAvailable = true;
    const activeStatus = makeStatus({
      epoch: 'e-rec',
      version: 2,
      current: {
        id: 'm-recovered',
        title: 'Recovered Recording',
        startedAtMs: Date.now() - 2_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });
    // 1. Initial read fails with null -> 5s retry automatically recovers snapshot
    mocks.getMeetingStatus.mockResolvedValueOnce(null).mockResolvedValueOnce(makeStatus({ epoch: 'e-rec', version: 1 }));
    const mounted = render(<MeetingBar sessionId="sess-rec" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);

    // Once hydrated and idle, periodic polling stops again
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);

    // 2. SSE reconnect (eventStreamRevision 0 -> 1 is initial open, 1 -> 2 is reconnect) triggers refresh
    act(() => {
      useServerConnectionStore.getState().markEventStreamConnected(); // 0 -> 1 (initial)
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);

    mocks.getMeetingStatus.mockResolvedValueOnce(activeStatus);
    await act(async () => {
      useServerConnectionStore.getState().markEventStreamConnected(); // 1 -> 2 (reconnect)
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('meeting-bar').textContent).toContain('Recovered Recording');

    // 3. SSE replay gap (AGENT_STREAM_SNAPSHOT_REQUIRED with reason !== initial_snapshot) triggers refresh
    const streamGapCallbacks = mocks.listeners.get(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED);
    act(() => {
      streamGapCallbacks?.forEach((cb) => cb({ reason: 'initial_snapshot' }));
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(3);

    mocks.getMeetingStatus.mockResolvedValueOnce(makeStatus({ epoch: 'e-rec', version: 3 }));
    await act(async () => {
      streamGapCallbacks?.forEach((cb) => cb({ reason: 'epoch_changed' }));
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(4);

    // 4. Pure Web hidden-tab SSE reconnect records pendingRecoveryRefresh and recovers on visibility return (retrying if first attempt fails)
    mocks.nativeDesktopAvailable = false;
    mocks.getMeetingStatus.mockClear();
    act(() => {
      setDocumentVisibility('hidden');
      useServerConnectionStore.getState().markEventStreamConnected(); // 2 -> 3 while hidden
    });
    expect(mocks.getMeetingStatus).not.toHaveBeenCalled();

    mocks.getMeetingStatus
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeStatus({ ...activeStatus, version: 4 }));
    await act(async () => {
      setDocumentVisibility('visible');
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MEETING_STATUS);
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('meeting-bar').textContent).toContain('Recovered Recording');

    // 5. Full unmount + remount on pure Web refreshes with newer version (5) and restores recording bar
    mounted.unmount();
    mocks.getMeetingStatus.mockClear();
    mocks.getMeetingStatus.mockResolvedValueOnce(makeStatus({ ...activeStatus, version: 5, current: { ...activeStatus.current!, title: 'Remounted Recording' } }));
    const remounted = render(<MeetingBar sessionId="sess-rec" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('meeting-bar').textContent).toContain('Remounted Recording');
    remounted.unmount();
  });

  it('prevents pre-gap in-flight idle refresh from clearing hidden-tab pendingRecoveryMinTicket', async () => {
    mocks.nativeDesktopAvailable = false;
    let resolvePreGapRefresh!: (s: MeetingSessionStatus | null) => void;
    const preGapPromise = new Promise<MeetingSessionStatus | null>((resolve) => {
      resolvePreGapRefresh = resolve;
    });
    const postGapRecording = makeStatus({
      epoch: 'e-gap',
      version: 2,
      current: {
        id: 'm-gap',
        title: 'Gap Started Recording',
        startedAtMs: Date.now() - 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });

    const mounted = render(<MeetingBar sessionId="sess-gap" />);
    // Start an in-flight pre-gap refresh (ticket 1) before tab hides and gap occurs
    mocks.getMeetingStatus.mockReturnValueOnce(preGapPromise);
    let inFlight!: Promise<void>;
    act(() => {
      inFlight = useMeetingSessionStore.getState().refresh();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Tab enters background, then replay gap occurs -> locks pendingRecoveryMinTicket = 2
    const streamGapCallbacks = mocks.listeners.get(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED);
    act(() => {
      setDocumentVisibility('hidden');
      streamGapCallbacks?.forEach((cb) => cb({ reason: 'replay_gap' }));
    });
    // No new refresh while hidden
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

    // Pre-gap stale idle snapshot (ticket 1) arrives late while hidden -> must NOT clear pending recovery!
    await act(async () => {
      resolvePreGapRefresh(makeStatus({ epoch: 'e-gap', version: 1, current: null }));
      await inFlight;
    });

    // Returning to foreground still triggers post-gap recovery refresh (ticket 2) and reveals recording
    mocks.getMeetingStatus.mockResolvedValueOnce(postGapRecording);
    await act(async () => {
      setDocumentVisibility('visible');
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('meeting-bar').textContent).toContain('Gap Started Recording');
    mounted.unmount();
  });

  it('isolates foreign SSE pushes under cross-origin API config while discovering same-origin recording via fallback refresh', async () => {
    mocks.nativeDesktopAvailable = false;
    localStorage.setItem('code-agent-api-url', 'http://127.0.0.1:19190/');
    try {
      mocks.getMeetingStatus
        .mockResolvedValueOnce(makeStatus({ epoch: 'host-a', version: 1, current: null }))
        .mockResolvedValueOnce(makeStatus({
          epoch: 'host-a',
          version: 2,
          current: {
            id: 'm-host-a',
            title: 'Same Origin Host A Call',
            startedAtMs: Date.now(),
            endedAtMs: null,
            state: 'recording',
            endReason: null,
          },
        }));

      const mounted = render(<MeetingBar sessionId="sess-same-origin" />);
      // Foreign SSE push is NOT subscribed
      expect(mocks.listeners.get(IPC_CHANNELS.MEETING_STATUS_CHANGED)?.size ?? 0).toBe(0);
      // Initial same-origin discovery runs immediately
      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);

      // 120s (IDLE_FALLBACK_POLL_MS = MAX_BACKOFF * 4) fallback poll discovers recording started in another window on Host A
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RENDERER_POLLING.MAX_BACKOFF * 4);
      });
      expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('meeting-bar').textContent).toContain('Same Origin Host A Call');
      mounted.unmount();
    } finally {
      localStorage.removeItem('code-agent-api-url');
    }
  });

  it('prevents pre-gap delayed stopMeeting mutation response from clearing hidden-tab pending recovery', async () => {
    mocks.nativeDesktopAvailable = false;
    let resolveStop!: (s: MeetingSessionStatus) => void;
    mocks.stopMeeting.mockReturnValueOnce(new Promise<MeetingSessionStatus>((resolve) => {
      resolveStop = resolve;
    }));

    const mounted = render(<MeetingBar sessionId="sess-stop-gap" />);
    act(() => {
      emitHostPush(makeStatus({
        epoch: 'e-mut-gap',
        version: 1,
        current: {
          id: 'm-old',
          title: 'Old Call',
          startedAtMs: Date.now() - 5_000,
          endedAtMs: null,
          state: 'recording',
          endReason: null,
        },
      }));
    });

    // User initiates stopMeeting BEFORE replay gap
    let stopPromise!: Promise<void>;
    act(() => {
      stopPromise = useMeetingSessionStore.getState().stop('sess-stop-gap');
    });

    // Page goes to background and replay gap occurs (another window starts a new recording v3)
    const streamGapCallbacks = mocks.listeners.get(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED);
    act(() => {
      setDocumentVisibility('hidden');
      streamGapCallbacks?.forEach((cb) => cb({ reason: 'replay_gap' }));
    });
    expect(mocks.getMeetingStatus).not.toHaveBeenCalled();

    // Delayed pre-gap stopMeeting response (v2, idle) resolves while hidden -> must NOT clear pending recovery!
    await act(async () => {
      resolveStop(makeStatus({
        epoch: 'e-mut-gap',
        version: 2,
        current: null,
        lastEnded: {
          id: 'm-old',
          title: 'Old Call',
          startedAtMs: Date.now() - 5_000,
          endedAtMs: Date.now() - 1_000,
          state: 'ended',
          endReason: 'manual',
        },
      }));
      await stopPromise;
    });

    // Returning to foreground still triggers post-gap refresh and discovers the new recording (v3)
    mocks.getMeetingStatus.mockResolvedValueOnce(makeStatus({
      epoch: 'e-mut-gap',
      version: 3,
      current: {
        id: 'm-new',
        title: 'New Window Call',
        startedAtMs: Date.now(),
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    await act(async () => {
      setDocumentVisibility('visible');
      await Promise.resolve();
    });
    expect(mocks.getMeetingStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('meeting-bar').textContent).toContain('New Window Call');
    mounted.unmount();
  });
});
