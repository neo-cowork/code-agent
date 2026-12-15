// @vitest-environment jsdom
// Unclaimed env_blocked calendar park: the step names the grant, Stop stays dark, Continue/Abandon stay hidden.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  DurableRunReadService,
  projectDurableRunToSessionPayload,
} from '../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { isParkedForUser } from '../../../src/renderer/components/features/chat/durableResume';
import { useEnvParkedStep } from '../../../src/renderer/hooks/useEnvParkedTarget';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { runtimeStatusCountsAsRunning } from '../../../src/renderer/stores/parkedContinueTurn';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { envWaitingStepText } from '../../../src/renderer/utils/toolStatusLinePresentation';

const SESSION = 'session';
const envelope = {
  schemaVersion: 1 as const,
  runId: 'env-unclaimed',
  sessionId: SESSION,
  engine: { kind: 'native' as const },
  status: 'waiting' as const,
  attempt: 1,
  cursor: { nextEventSeq: 2, checkpointSeq: 1 },
  createdAt: 1,
  updatedAt: 2,
  interruptCause: 'env_blocked' as const,
  envBlocked: { class: 'perm_calendars' as const, target: 'calendar', toolCallId: 'call_cal' },
};

describe('unclaimed env_blocked calendar park on first paint', () => {
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ currentSessionId: null, sessions: [], messages: [] });
    useAppStore.setState({ language: 'zh' });
  });

  it('shows Waiting for you to allow Calendar, and does not light Stop or Continue/Abandon', async () => {
    const reader = { getLatestBySession: vi.fn(async () => envelope) };
    const service = new DurableRunReadService(
      resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }),
      reader,
      () => false,
    );
    const payload = projectDurableRunToSessionPayload(
      await service.readSessionReplay(SESSION, () => ({ status: 'idle' })),
    );
    useAppStore.setState({ language: 'en' });
    useSessionStore.setState({
      currentSessionId: SESSION,
      messages: [],
      sessions: [{
        id: SESSION,
        title: 'tomorrow',
        createdAt: 1,
        updatedAt: 2,
        status: payload.status,
        durableResume: payload.durableResume,
      }] as never,
    });

    const { result, rerender } = renderHook(() => useEnvParkedStep(SESSION));
    expect(result.current).toMatchObject({ toolCallId: 'call_cal', target: 'Calendar', login: false, isRuntime: false });
    expect(envWaitingStepText(languages.en, result.current!.target, result.current!.login)).toBe('Waiting for you to allow Calendar');
    expect(runtimeStatusCountsAsRunning(payload.status, payload.durableResume)).toBe(false);
    expect(isParkedForUser(payload.durableResume, false)).toBe(false);

    act(() => { useAppStore.setState({ language: 'zh' }); });
    rerender();
    expect(result.current?.target).toBe('日历');
    expect(envWaitingStepText(languages.zh, result.current!.target, result.current!.login)).toBe('等你允许日历');
  });
});
