// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeCodriveSessionSnapshot } from '@shared/contract/realtimeCodrive';

const invokeDomainMock = vi.fn();

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { useRealtimeCodrive } from '../../../src/renderer/hooks/useRealtimeCodrive';

function makeSnapshot(
  overrides: Partial<RealtimeCodriveSessionSnapshot> = {},
): RealtimeCodriveSessionSnapshot {
  return {
    version: 1,
    conversationId: 'conv-hook-1',
    surfaceSessionId: 'surf-hook-1',
    status: 'driving',
    mode: 'operate',
    speedTier: 'balanced',
    targetFps: 2,
    activeGoal: 'Review report',
    queuedSteerCount: 0,
    pendingSafetyConfirmation: false,
    tutorAnnotationCount: 0,
    budget: {
      framesAccepted: 2,
      framesDeduplicated: 1,
      framesDroppedPrivacy: 0,
      framesDroppedPacing: 0,
      maxFramesPerSession: 360,
      tokensEstimated: 640,
      maxTokenBudget: 120_000,
      windowFramesBuffered: 2,
      maxWindowFrames: 6,
      zeroRetentionEnforced: true,
    },
    startedAtMs: 1000,
    updatedAtMs: 2000,
    ...overrides,
  };
}

describe('useRealtimeCodrive', () => {
  beforeEach(() => {
    invokeDomainMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads initial state and executes start, steer, config updates, pause, resume, and stop', async () => {
    invokeDomainMock
      .mockResolvedValueOnce({ version: 1, snapshot: null })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'listening', activeGoal: '' }) })
      .mockResolvedValueOnce({
        version: 1,
        snapshot: makeSnapshot({
          status: 'driving',
          activeGoal: 'Switch to Q4 tab',
          lastSteer: { seq: 1, utterance: 'Switch to Q4 tab', source: 'voice', receivedAtMs: 2100, applied: true },
        }),
      })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'tutoring', mode: 'tutor' }) })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'tutoring', mode: 'tutor', speedTier: 'fast', targetFps: 4 }) })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'paused', mode: 'tutor' }) })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'tutoring', mode: 'tutor' }) })
      .mockResolvedValueOnce({ version: 1, snapshot: makeSnapshot({ status: 'stopped', endedAtMs: 3000 }) });

    const { result } = renderHook(() => useRealtimeCodrive({
      conversationId: 'conv-hook-1',
      surfaceSessionId: 'surf-hook-1',
    }));

    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(
      'domain:surfaceExecution',
      'codriveGetState',
      { version: 1, conversationId: 'conv-hook-1', surfaceSessionId: 'surf-hook-1' },
    ));
    expect(result.current.status).toBe('idle');

    await act(async () => {
      await result.current.start({ mode: 'operate', speedTier: 'balanced' });
    });
    expect(result.current.status).toBe('listening');

    await act(async () => {
      await result.current.steer('Switch to Q4 tab', 'voice');
    });
    expect(result.current.snapshot?.lastSteer?.source).toBe('voice');
    expect(result.current.status).toBe('driving');

    await act(async () => {
      await result.current.setMode('tutor');
    });
    expect(result.current.mode).toBe('tutor');
    expect(result.current.status).toBe('tutoring');

    await act(async () => {
      await result.current.setSpeedTier('fast');
    });
    expect(result.current.speedTier).toBe('fast');

    await act(async () => {
      await result.current.pause();
    });
    expect(result.current.status).toBe('paused');

    await act(async () => {
      await result.current.resume();
    });
    expect(result.current.status).toBe('tutoring');

    await act(async () => {
      await result.current.stop();
    });
    expect(result.current.status).toBe('stopped');
  });

  it('triggers yieldToHuman(double_escape) when Escape is pressed twice quickly while observing', async () => {
    const yieldedSnapshot = makeSnapshot({
      status: 'human_control',
      yieldReason: 'double_escape',
    });
    invokeDomainMock.mockResolvedValueOnce({ version: 1, snapshot: yieldedSnapshot });

    const { result } = renderHook(() => useRealtimeCodrive({
      conversationId: 'conv-hook-1',
      surfaceSessionId: 'surf-hook-1',
      initialSnapshot: makeSnapshot({ status: 'driving' }),
    }));

    // Single Escape does not trigger yield
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(invokeDomainMock).not.toHaveBeenCalled();

    // Second Escape within 450ms triggers instant yield
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(
      'domain:surfaceExecution',
      'codriveYieldToHuman',
      {
        version: 1,
        conversationId: 'conv-hook-1',
        surfaceSessionId: 'surf-hook-1',
        reason: 'double_escape',
      },
    ));
    expect(result.current.status).toBe('human_control');
    expect(result.current.snapshot?.yieldReason).toBe('double_escape');
  });

  it('sets hasError cleanly when an IPC command fails', async () => {
    invokeDomainMock.mockRejectedValueOnce(new Error('IPC unavailable'));

    const { result } = renderHook(() => useRealtimeCodrive({
      conversationId: 'conv-hook-1',
      surfaceSessionId: 'surf-hook-1',
      initialSnapshot: makeSnapshot({ status: 'driving' }),
    }));

    await act(async () => {
      await result.current.pause();
    });

    expect(result.current.hasError).toBe(true);
  });
});
