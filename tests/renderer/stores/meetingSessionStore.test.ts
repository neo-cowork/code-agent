// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingSessionStatus } from '../../../src/shared/contract/audioCapture';

const mocks = vi.hoisted(() => ({
  getMeetingStatus: vi.fn<() => Promise<MeetingSessionStatus | null>>(),
  startMeeting: vi.fn<(title?: string) => Promise<MeetingSessionStatus>>(),
  pauseMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  resumeMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  stopMeeting: vi.fn<() => Promise<MeetingSessionStatus>>(),
  dismissMeetingUpcoming: vi.fn<() => Promise<MeetingSessionStatus>>(),
  nativeDesktopAvailable: false,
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

import {
  selectVisibleLastEnded,
  selectVisibleMeetingError,
  useMeetingSessionStore,
} from '../../../src/renderer/stores/meetingSessionStore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

describe('meetingSessionStore — monotonic sync, error classification, session isolation, equality guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useMeetingSessionStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('drops out-of-order refresh response: late t1 must not overwrite newer t2 status', async () => {
    const t1 = deferred<MeetingSessionStatus | null>();
    const t2 = deferred<MeetingSessionStatus | null>();
    mocks.getMeetingStatus
      .mockReturnValueOnce(t1.promise)
      .mockReturnValueOnce(t2.promise);

    const p1 = useMeetingSessionStore.getState().refresh();
    const p2 = useMeetingSessionStore.getState().refresh();

    const newerStatus = makeStatus({
      current: {
        id: 'm-new',
        title: 'Product Review',
        startedAtMs: 2_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });
    const staleStatus = makeStatus({ current: null });

    t2.resolve(newerStatus);
    await p2;
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-new');

    t1.resolve(staleStatus);
    await p1;
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-new');
  });

  it('drops stale in-flight refresh that resolves after stop() completes', async () => {
    const staleRefresh = deferred<MeetingSessionStatus | null>();
    mocks.getMeetingStatus.mockReturnValueOnce(staleRefresh.promise);
    mocks.stopMeeting.mockResolvedValueOnce(makeStatus({
      current: null,
      lastEnded: {
        id: 'm-1',
        title: 'Standup',
        startedAtMs: 1_000,
        endedAtMs: 5_000,
        state: 'ended',
        endReason: 'manual',
      },
    }));

    const refreshPromise = useMeetingSessionStore.getState().refresh();
    await useMeetingSessionStore.getState().stop();
    expect(useMeetingSessionStore.getState().status?.current).toBeNull();

    staleRefresh.resolve(makeStatus({
      current: {
        id: 'm-1',
        title: 'Standup',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    await refreshPromise;

    expect(useMeetingSessionStore.getState().status?.current).toBeNull();
  });

  it('I2: refresh started DURING start() or resume() cannot drop start result or clear fresh failure error', async () => {
    // Case A: refresh started during start() resolves idle first -> must NOT drop start() success
    const startDef = deferred<MeetingSessionStatus>();
    const midRefreshDef = deferred<MeetingSessionStatus | null>();
    mocks.startMeeting.mockReturnValueOnce(startDef.promise);
    mocks.getMeetingStatus.mockReturnValueOnce(midRefreshDef.promise);

    const startPromise = useMeetingSessionStore.getState().start();
    const midRefreshPromise = useMeetingSessionStore.getState().refresh();

    midRefreshDef.resolve(makeStatus({ current: null }));
    await midRefreshPromise;

    startDef.resolve(makeStatus({
      current: {
        id: 'm-started',
        title: 'Kickoff',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    await startPromise;
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-started');

    // Case B: refresh started during failing resume() resolves paused after resume() fails -> error preserved
    const pausedStatus = makeStatus({
      version: 2,
      epoch: 'e-1',
      current: {
        id: 'm-started',
        title: 'Kickoff',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
    });
    useMeetingSessionStore.getState().applyPushedStatus(pausedStatus);

    const resumeDef = deferred<MeetingSessionStatus>();
    const resumeMidRefresh = deferred<MeetingSessionStatus | null>();
    mocks.resumeMeeting.mockReturnValueOnce(resumeDef.promise);
    mocks.getMeetingStatus.mockReturnValueOnce(resumeMidRefresh.promise);

    const resumePromise = useMeetingSessionStore.getState().resume();
    const resumeMidPromise = useMeetingSessionStore.getState().refresh();

    resumeDef.reject(new Error('transcription_engine_missing'));
    await resumePromise;
    expect(useMeetingSessionStore.getState().error).toBe('transcription_engine_missing');

    resumeMidRefresh.resolve(pausedStatus);
    await resumeMidPromise;
    expect(useMeetingSessionStore.getState().error).toBe('transcription_engine_missing');

    // Case C: subsequent unrecovered paused refresh or duplicate paused push MUST NOT clear error
    mocks.getMeetingStatus.mockResolvedValueOnce(pausedStatus);
    await useMeetingSessionStore.getState().refresh();
    expect(useMeetingSessionStore.getState().error).toBe('transcription_engine_missing');

    useMeetingSessionStore.getState().applyPushedStatus(pausedStatus);
    expect(useMeetingSessionStore.getState().error).toBe('transcription_engine_missing');

    // Case D: true recovery to recording clears stale error
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      version: 3,
      epoch: 'e-1',
      current: {
        id: 'm-started',
        title: 'Kickoff',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().error).toBeNull();
  });

  it('I5: handles Host epoch rebuild, rejects retired epoch, rejects unversioned downgrade, and fences pre-reset promises', async () => {
    // Versioned protocol established on epoch-1 at version 18
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-1',
      version: 18,
      current: {
        id: 'm-e1',
        title: 'Epoch 1 Call',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-e1');

    // Lower version on same epoch is ignored
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-1',
      version: 17,
      current: null,
    }));
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-e1');

    // Unversioned legacy payload rejected once versioned protocol is active
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({ current: null }));
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-e1');

    // Host rebuilds with new epoch-2 starting at version 1 -> accepted!
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-2',
      version: 1,
      current: {
        id: 'm-e2',
        title: 'Epoch 2 Call',
        startedAtMs: 2_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-e2');

    // Late message from retired epoch-1 must be dropped
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-1',
      version: 99,
      current: null,
    }));
    expect(useMeetingSessionStore.getState().status?.current?.id).toBe('m-e2');

    // R3-1: A stale refresh with a different epoch must be rejected by refreshTicket BEFORE mutating retiredEpochs
    const staleCrossEpochRefresh = deferred<MeetingSessionStatus | null>();
    mocks.getMeetingStatus.mockReturnValueOnce(staleCrossEpochRefresh.promise);
    const staleCrossPromise = useMeetingSessionStore.getState().refresh();

    // Newer push arrives on epoch-2, advancing appliedRefreshSeq past staleCrossPromise
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-2',
      version: 2,
      current: {
        id: 'm-e2',
        title: 'Epoch 2 Call',
        startedAtMs: 2_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
    }));

    // Stale refresh resolves late with an unseen epoch-0 -> MUST NOT retire epoch-2!
    staleCrossEpochRefresh.resolve(makeStatus({
      epoch: 'epoch-0',
      version: 1,
      current: null,
    }));
    await staleCrossPromise;

    // Subsequent valid push on epoch-2 must STILL be accepted!
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-2',
      version: 3,
      current: {
        id: 'm-e2',
        title: 'Epoch 2 Call',
        startedAtMs: 2_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().status?.current?.state).toBe('recording');

    // R4-3: Once hostEpoch is active, epoch-less payload with higher version must be rejected without advancing hostVersion
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      version: 99,
      current: null,
    }));
    expect(useMeetingSessionStore.getState().status?.current?.state).toBe('recording');
    // Valid epoch-2 version 4 must still be accepted (proving version 99 did NOT pollute hostVersion)
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'epoch-2',
      version: 4,
      current: {
        id: 'm-e2',
        title: 'Epoch 2 Call',
        startedAtMs: 2_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().status?.current?.state).toBe('paused');

    // In-flight promise started before reset() must not leak state after reset()
    const preResetRefresh = deferred<MeetingSessionStatus | null>();
    mocks.getMeetingStatus.mockReturnValueOnce(preResetRefresh.promise);
    const pendingRefresh = useMeetingSessionStore.getState().refresh();
    useMeetingSessionStore.getState().reset();
    preResetRefresh.resolve(makeStatus({
      epoch: 'epoch-2',
      version: 2,
      current: {
        id: 'm-ghost',
        title: 'Ghost',
        startedAtMs: 3_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    await pendingRefresh;
    expect(useMeetingSessionStore.getState().status).toBeNull();
  });

  it('classifies underscore error codes & plain messages accurately and clears transient network error on recovery', async () => {
    expect(useMeetingSessionStore.getState().classifyError(Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' }))).toMatchObject({
      category: 'permission',
      code: 'permission_denied',
    });
    expect(useMeetingSessionStore.getState().classifyError(Object.assign(new Error('unreachable'), { code: 'NETWORK_ERROR' }))).toMatchObject({
      category: 'network',
      code: 'network_error',
    });
    expect(useMeetingSessionStore.getState().classifyError(Object.assign(new Error('slow'), { code: 'REQUEST_TIMEOUT' }))).toMatchObject({
      category: 'timeout',
      code: 'request_timeout',
    });
    expect(useMeetingSessionStore.getState().classifyError(Object.assign(new Error('device busy'), { code: 'AUDIO_START_FAILED' }))).toMatchObject({
      category: 'audio',
      code: 'audio_start_failed',
    });
    expect(useMeetingSessionStore.getState().classifyError(Object.assign(new Error('transcription_engine_missing'), { code: 'AUDIO_START_FAILED' }))).toMatchObject({
      category: 'prerequisite',
      code: 'transcription_engine_missing',
    });

    useMeetingSessionStore.getState().setActiveSession('sess-A');
    const paused = makeStatus({
      epoch: 'e-net',
      version: 1,
      current: {
        id: 'm-paused',
        title: 'Paused Call',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
    });
    useMeetingSessionStore.getState().applyPushedStatus(paused);

    // R3-3a: resume() fails with network error -> duplicate unrecovered paused push MUST NOT clear error
    mocks.resumeMeeting.mockRejectedValueOnce(new Error('Failed to fetch'));
    await useMeetingSessionStore.getState().resume();
    expect(useMeetingSessionStore.getState().error).not.toBe('generic');
    expect(useMeetingSessionStore.getState().errorDetail?.category).toBe('network');

    useMeetingSessionStore.getState().applyPushedStatus(paused);
    expect(useMeetingSessionStore.getState().errorDetail?.category).toBe('network');

    // R4-2a: Active refresh round-trip succeeding clears transient network error
    mocks.getMeetingStatus.mockResolvedValueOnce(paused);
    await useMeetingSessionStore.getState().refresh();
    expect(useMeetingSessionStore.getState().error).toBeNull();

    // R4-2b: pause() fails while recording -> duplicate recording push MUST NOT clear error; paused clears it
    const recording = makeStatus({
      epoch: 'e-net',
      version: 2,
      current: {
        id: 'm-paused',
        title: 'Paused Call',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    });
    useMeetingSessionStore.getState().applyPushedStatus(recording);
    mocks.pauseMeeting.mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
    await useMeetingSessionStore.getState().pause();
    expect(useMeetingSessionStore.getState().errorDetail?.category).toBe('permission');

    useMeetingSessionStore.getState().applyPushedStatus(recording);
    expect(useMeetingSessionStore.getState().errorDetail?.category).toBe('permission');

    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'e-net',
      version: 3,
      current: {
        id: 'm-paused',
        title: 'Paused Call',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
    }));
    expect(useMeetingSessionStore.getState().error).toBeNull();
    expect(useMeetingSessionStore.getState().errorDetail).toBeNull();
  });

  it('I3: binds start() ownership even on fast-end push before start() resolves, and dismiss() does not swallow masked ended banner', async () => {
    const startDef = deferred<MeetingSessionStatus>();
    mocks.startMeeting.mockReturnValueOnce(startDef.promise);

    // Start in sess-A, immediately switch to sess-B BEFORE start() resolves
    useMeetingSessionStore.getState().setActiveSession('sess-A');
    const startPromise = useMeetingSessionStore.getState().start();
    useMeetingSessionStore.getState().setActiveSession('sess-B');

    // R3-4: Fast-end push arrives BEFORE start() HTTP returns -> must STILL bind to sess-A, NOT sess-B
    useMeetingSessionStore.getState().applyPushedStatus(makeStatus({
      epoch: 'e-owner',
      version: 2,
      current: null,
      lastEnded: {
        id: 'm-owned-by-A',
        title: 'Session A Meeting',
        startedAtMs: 1_000,
        endedAtMs: 9_000,
        state: 'ended',
        endReason: 'silence',
      },
    }));

    startDef.resolve(makeStatus({
      epoch: 'e-owner',
      version: 1,
      current: {
        id: 'm-owned-by-A',
        title: 'Session A Meeting',
        startedAtMs: 1_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
    }));
    await startPromise;

    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-B')).toBeNull();
    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-A')?.id).toBe('m-owned-by-A');

    // R3-3b: In sess-A, an error occurs while m-owned-by-A ended banner is unseen;
    // clicking dismiss() clears ONLY the visible error, NOT the masked unseen ended banner!
    useMeetingSessionStore.getState().setActiveSession('sess-A');
    mocks.startMeeting.mockRejectedValueOnce(new Error('transcription_engine_missing'));
    await useMeetingSessionStore.getState().start();
    expect(selectVisibleMeetingError(useMeetingSessionStore.getState(), 'sess-A')).toBe('transcription_engine_missing');

    useMeetingSessionStore.getState().dismiss('sess-A');
    expect(selectVisibleMeetingError(useMeetingSessionStore.getState(), 'sess-A')).toBeNull();
    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-A')?.id).toBe('m-owned-by-A');

    // Second dismiss() (now that ended banner is visible) marks it dismissed
    useMeetingSessionStore.getState().dismiss('sess-A');
    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-A')).toBeNull();

    // R4-1: Switching to sess-B and calling start() that returns pre-existing lastEnded m-owned-by-A
    // without entering recording MUST NOT rebind m-owned-by-A to sess-B!
    useMeetingSessionStore.setState({ dismissedEndedId: null });
    useMeetingSessionStore.getState().setActiveSession('sess-B');
    mocks.startMeeting.mockResolvedValueOnce(makeStatus({
      epoch: 'e-owner',
      version: 3,
      current: null,
      lastEnded: {
        id: 'm-owned-by-A',
        title: 'Session A Meeting',
        startedAtMs: 1_000,
        endedAtMs: 9_000,
        state: 'ended',
        endReason: 'silence',
      },
    }));
    await useMeetingSessionStore.getState().start('sess-B');
    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-B')).toBeNull();
    expect(selectVisibleLastEnded(useMeetingSessionStore.getState(), 'sess-A')?.id).toBe('m-owned-by-A');
  });

  it('avoids replacing status object reference or notifying subscribers when status is structurally unchanged', async () => {
    const initial = makeStatus({
      current: {
        id: 'm-eq',
        title: 'Weekly',
        startedAtMs: 5_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
      silenceMs: 0,
      silenceWarning: false,
      lastEnded: null,
      upcoming: null,
    });
    mocks.getMeetingStatus.mockResolvedValueOnce(initial);
    await useMeetingSessionStore.getState().refresh();
    const firstRef = useMeetingSessionStore.getState().status;

    const listener = vi.fn();
    const unsub = useMeetingSessionStore.subscribe(listener);

    mocks.getMeetingStatus.mockResolvedValueOnce(makeStatus({
      current: {
        id: 'm-eq',
        title: 'Weekly',
        startedAtMs: 5_000,
        endedAtMs: null,
        state: 'paused',
        endReason: null,
      },
      silenceMs: 0,
      silenceWarning: false,
      lastEnded: null,
      upcoming: null,
    }));
    await useMeetingSessionStore.getState().refresh();
    unsub();

    expect(useMeetingSessionStore.getState().status).toBe(firstRef);
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps nativeDesktop getMeetingStatus and stopMeeting strictly same-origin even when code-agent-api-url is cross-origin', async () => {
    const actualNativeDesktop = await vi.importActual<typeof import('../../../src/renderer/services/nativeDesktop')>(
      '../../../src/renderer/services/nativeDesktop',
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        success: true,
        data: makeStatus({ epoch: 'host-same-origin', version: 1 }),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ = 'page-host-secret';
    localStorage.setItem('code-agent-api-url', 'http://127.0.0.1:19190/');
    try {
      const status = await actualNativeDesktop.getMeetingStatus();
      expect(status?.epoch).toBe('host-same-origin');
      await actualNativeDesktop.stopMeeting();
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        '/api/domain/desktop/getMeetingStatus',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        '/api/domain/desktop/stopMeeting',
        expect.objectContaining({ method: 'POST' }),
      );
    } finally {
      delete (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__;
      localStorage.removeItem('code-agent-api-url');
      fetchSpy.mockRestore();
    }
  });
});
