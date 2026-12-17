// @vitest-environment jsdom
// N-QUIT-STOP-REOPEN-HALF-STATE-FU2：user_stop 停靠行旁的「你停止了这次任务」说明。
// N-FIX-STEP-HEADER-AND-STOPPED-ROW-REPEAT：停靠行只说原因（谁/为什么），操作入口只在输入框一处；
// 环境授权停车说在等什么、不出「继续」；输入框上方已有录制条时让位不叠行。
// 装配镜像 ChatView 的接线（同 durableResume.abandonState.test.tsx 的 ParkedRow 先例）。
import React from 'react';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(async () => undefined), invokeDomain: vi.fn(async () => undefined) },
  invoke: vi.fn(async () => undefined),
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

import ipcService from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import {
  DurableParkedNotice,
  DurableResumeNotice,
  isParkedForUser,
  shouldShowParkedNotice,
  useParkedNoticeYields,
  useAbandonParkedRun,
  useDurableContinueVisible,
  useDurableResumeContinuation,
  useGuardedDurableContinue,
} from '../../../src/renderer/components/features/chat/durableResume';
import { SendButton } from '../../../src/renderer/components/features/chat/ChatInput/SendButton';
import { useEnvParkedStep } from '../../../src/renderer/hooks/useEnvParkedTarget';
import { useI18n } from '../../../src/renderer/hooks/useI18n';

type Resume = {
  mode: string;
  canContinue: boolean;
  runId?: string;
  interruptCause?: string;
  quotaWait?: unknown;
  envBlocked?: {
    class: 'perm_automation' | 'perm_calendars';
    target: string;
    toolCallId: string;
    autoRecoveryFallback?: { reason: 'failed' | 'timeout'; at: number };
  };
};

function ParkedRow({ resume, turnActive, statusBar = false }: { resume: Resume | undefined; turnActive: boolean; statusBar?: boolean }) {
  const { t } = useI18n();
  const show = useDurableContinueVisible(resume, turnActive);
  const durableContinue = useGuardedDurableContinue(resume?.interruptCause, useDurableResumeContinuation('s1', resume?.runId));
  const abandon = useAbandonParkedRun('s1', resume?.runId);
  return (
    <>
      {resume?.mode === 'auto-resuming' && <DurableResumeNotice text={t.chat.durableResumeNotice} />}
      {resume?.mode === 'queued' && <DurableResumeNotice text={t.chat.durableResumeQueuedNotice} />}
      {shouldShowParkedNotice(resume, turnActive, statusBar) && (
        <DurableParkedNotice
          interruptCause={resume?.interruptCause}
          envBlocked={resume?.envBlocked}
          canContinue={resume?.canContinue}
          onRetry={durableContinue.onContinue}
        />
      )}
      <SendButton hasContinuation={show} canAbandon={isParkedForUser(resume, turnActive)} isProcessing={turnActive} onContinue={durableContinue.onContinue} onAbandon={abandon.onAbandon} onStop={() => undefined} />
    </>
  );
}

const STOP: Resume = { mode: 'continue', canContinue: true, runId: 'r1', interruptCause: 'user_stop' };
const NOTICE = 'durable-stopped-notice';

describe('durable stopped notice (user_stop)', () => {
  beforeEach(() => {
    useSessionStore.setState({ loadSessions: vi.fn(async () => undefined) } as never);
    useAppStore.setState({ language: 'zh' } as never);
  });

  it('① shows zh text beside Continue and Abandon; en locale shows en text', () => {
    const { unmount } = render(<ParkedRow resume={STOP} turnActive={false} />);
    expect(screen.getByTestId(NOTICE).textContent).toContain('你停止了这次任务 · 点「继续」可接着做');
    expect(screen.getByTestId('continue-run-button')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^(放弃|Abandon)$/ })).toBeTruthy();
    unmount();
    useAppStore.setState({ language: 'en' } as never);
    render(<ParkedRow resume={STOP} turnActive={false} />);
    expect(screen.getByTestId(NOTICE).textContent).toContain('You stopped this task · press Continue to pick it up');
  });

  it('② each continuable cause says why it stopped; hidden for other modes, active turn, quota wait and canContinue=false', () => {
    const reasons: Array<[string, string]> = [
      ['guard_halt', '上一步不确定有没有做完'],
      ['budget_exhausted', '应用多次意外退出'],
    ];
    for (const [cause, text] of reasons) {
      const { unmount } = render(<ParkedRow resume={{ ...STOP, interruptCause: cause }} turnActive={false} />);
      expect(screen.getByTestId(NOTICE).textContent).toContain(text);
      expect(screen.getByTestId(NOTICE).textContent).not.toContain('任务已停止');
      unmount();
    }
    const hidden: Array<[Resume, boolean]> = [
      [{ ...STOP, quotaWait: { dueAt: 1, duePassed: false } }, false],
      [{ mode: 'auto-resuming', canContinue: false, interruptCause: 'user_stop' }, false],
      [{ mode: 'queued', canContinue: false, interruptCause: 'user_stop' }, false],
      [STOP, true],
      [{ ...STOP, canContinue: false }, false],
    ];
    for (const [resume, active] of hidden) {
      const { unmount } = render(<ParkedRow resume={resume} turnActive={active} />);
      expect(screen.queryByTestId(NOTICE)).toBeNull();
      unmount();
    }
  });

  it('③ one action entry: the parked row carries no buttons, Continue + Abandon sit together in the composer', () => {
    render(<ParkedRow resume={{ ...STOP, interruptCause: 'guard_halt' }} turnActive={false} />);
    expect(within(screen.getByTestId(NOTICE)).queryAllByRole('button')).toHaveLength(0);
    expect(screen.getAllByTestId('continue-run-control')).toHaveLength(1);
    expect(screen.getAllByTestId('continue-run-button')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^(放弃|Abandon)$/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^(放弃|Abandon)$/ }).closest('[data-testid="continue-run-control"]')).not.toBeNull();
  });

  it('④ yields to a composer status bar (recording / loop) instead of stacking another row; Continue stays', () => {
    render(<ParkedRow resume={STOP} turnActive={false} statusBar />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    expect(screen.getByTestId('continue-run-button')).toBeTruthy();
  });

  it('⑤ env_blocked park says what it waits for, never 中断/已停止; no Continue, Abandon stays beside Send (not in the row)', () => {
    const env: Resume = { ...STOP, interruptCause: 'env_blocked', envBlocked: { class: 'perm_automation', target: 'calendar', toolCallId: 'c1' } };
    render(<ParkedRow resume={env} turnActive={false} />);
    const text = screen.getByTestId(NOTICE).textContent ?? '';
    expect(text).toBe('等你允许日历 · 允许后自动继续');
    expect(text).not.toMatch(/中断|已停止/);
    expect(screen.queryByTestId('continue-run-button')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(继续|Continue)$/ })).toBeNull();
    expect(within(screen.getByTestId(NOTICE)).queryAllByRole('button')).toHaveLength(0);
    // 不想授权的用户仍能放弃：自动续做的等待窗口有上限（envResumeWaiter），放弃入口不能跟着「继续」一起消失
    expect(screen.getAllByRole('button', { name: /^(放弃|Abandon)$/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^(放弃|Abandon)$/ }).closest('[data-testid="continue-run-control"]')).not.toBeNull();
  });

  it('⑦ quotaWait hides parked predicates and composer Abandon/Continue; user_stop and env_blocked keep them', () => {
    const quota: Resume = { ...STOP, quotaWait: { dueAt: 1, duePassed: false } };
    expect(isParkedForUser(quota, false)).toBe(false);
    expect(shouldShowParkedNotice(quota, false)).toBe(false);
    expect(renderHook(() => useDurableContinueVisible(quota, false)).result.current).toBe(false);
    const quotaView = render(<ParkedRow resume={quota} turnActive={false} />);
    expect(screen.queryByTestId('continue-run-control')).toBeNull();
    expect(screen.queryByTestId('abandon-run-button')).toBeNull();
    expect(screen.queryByTestId('continue-run-button')).toBeNull();
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    quotaView.unmount();

    const stopped = render(<ParkedRow resume={STOP} turnActive={false} />);
    expect(isParkedForUser(STOP, false)).toBe(true);
    expect(shouldShowParkedNotice(STOP, false)).toBe(true);
    expect(renderHook(() => useDurableContinueVisible(STOP, false)).result.current).toBe(true);
    expect(screen.getByTestId(NOTICE).textContent).toContain('你停止了这次任务');
    expect(screen.getByTestId('continue-run-control')).toBeTruthy();
    expect(screen.getByTestId('abandon-run-button')).toBeTruthy();
    expect(screen.getByTestId('continue-run-button')).toBeTruthy();
    stopped.unmount();

    const env: Resume = { ...STOP, interruptCause: 'env_blocked', envBlocked: { class: 'perm_automation', target: 'calendar', toolCallId: 'c1' } };
    render(<ParkedRow resume={env} turnActive={false} />);
    expect(isParkedForUser(env, false)).toBe(true);
    expect(shouldShowParkedNotice(env, false)).toBe(true);
    expect(renderHook(() => useDurableContinueVisible(env, false)).result.current).toBe(false);
    expect(screen.getByTestId(NOTICE).textContent).toBe('等你允许日历 · 允许后自动继续');
    expect(screen.getByTestId('continue-run-control')).toBeTruthy();
    expect(screen.getByTestId('abandon-run-button')).toBeTruthy();
    expect(screen.queryByTestId('continue-run-button')).toBeNull();
  });

  it('⑥ env_blocked park with an open grant card in this turn: the card says it all, the parked row is not rendered; resolved card / no card brings the row back', () => {
    const env: Resume = { ...STOP, interruptCause: 'env_blocked', envBlocked: { class: 'perm_automation', target: 'calendar', toolCallId: 'c1' } };
    function WiredRow() {
      const yields = useParkedNoticeYields(env as never);
      return shouldShowParkedNotice(env, false, yields)
        ? <DurableParkedNotice interruptCause={env.interruptCause} envBlocked={env.envBlocked} />
        : null;
    }
    const card = (phase: string) => ({
      id: 'env-assist:r1|perm_automation|calendar', role: 'assistant', content: '', timestamp: 1,
      metadata: { envAssist: { id: 'r1|perm_automation|calendar', sessionId: 's1', runId: 'r1', class: 'perm_automation',
        target: { id: 'calendar', labelKey: 'env.target.calendar' }, phase, sentenceKey: 'env.sentence.calendar',
        resume: { mode: 'manual' }, updatedAt: 1 } },
    });
    useSessionStore.setState({ messages: [card('needs_user')] } as never);
    const { rerender } = render(<WiredRow />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    useSessionStore.setState({ messages: [card('resolved')] } as never);
    rerender(<WiredRow />);
    expect(screen.getByTestId(NOTICE).textContent).toBe('等你允许日历 · 允许后自动继续');
    useSessionStore.setState({ messages: [] } as never);
    rerender(<WiredRow />);
    expect(screen.getByTestId(NOTICE).textContent).toBe('等你允许日历 · 允许后自动继续');
  });

  it('⑧ calendar restart fallback shows zh/en copy with one Retry button, dispatches continue once with expectedRunId, and surfaces over an obsolete grant card', async () => {
    const invokeDomain = vi.mocked(ipcService.invokeDomain);
    invokeDomain.mockReset();
    let resolveContinue: (() => void) | undefined;
    invokeDomain.mockImplementation(() => new Promise<undefined>((resolve) => { resolveContinue = () => resolve(undefined); }));

    const fallback: Resume = {
      ...STOP,
      runId: 'cal-run-1',
      interruptCause: 'env_blocked',
      envBlocked: {
        class: 'perm_calendars',
        target: 'calendar',
        toolCallId: 'cal-call-1',
        autoRecoveryFallback: { reason: 'failed', at: 100 },
      },
    };
    const obsoleteCard = {
      id: 'env-assist:cal-run-1|perm_calendars|calendar',
      role: 'assistant',
      content: '',
      timestamp: 1,
      metadata: {
        envAssist: {
          id: 'cal-run-1|perm_calendars|calendar',
          sessionId: 's1',
          runId: 'cal-run-1',
          class: 'perm_calendars',
          target: { id: 'calendar', labelKey: 'env.target.calendar' },
          phase: 'needs_user',
          sentenceKey: 'env.sentence.calendar',
          resume: { mode: 'auto' },
          updatedAt: 1,
        },
      },
    };
    useSessionStore.setState({
      sessions: [{ id: 's1', durableResume: fallback }],
      messages: [obsoleteCard],
      loadSessions: vi.fn(async () => undefined),
    } as never);
    // Once Calendar access is confirmed and fallback is active, the step header must not still claim "waiting for you to allow Calendar".
    expect(renderHook(() => useEnvParkedStep('s1')).result.current).toBeUndefined();

    function WiredFallback({ resume, turnActive }: { resume: Resume; turnActive: boolean }) {
      const yields = useParkedNoticeYields(resume as never);
      return <ParkedRow resume={resume} turnActive={turnActive} statusBar={yields} />;
    }

    const { rerender, unmount } = render(<WiredFallback resume={fallback} turnActive={false} />);
    const notice = screen.getByTestId(NOTICE);
    expect(notice.textContent).toContain('日历已允许，上次查询被重启打断，点这里重新查');
    const retryBtn = within(notice).getByRole('button', { name: '重试' });
    expect(within(notice).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByTestId('continue-run-button')).toBeNull();
    expect(screen.getByRole('button', { name: '放弃' })).toBeTruthy();

    // Clicking Retry twice while in flight dispatches production continue exactly once with expectedRunId.
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);
    expect(invokeDomain).toHaveBeenCalledTimes(1);
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'continue', { sessionId: 's1', expectedRunId: 'cal-run-1' });
    expect((retryBtn as HTMLButtonElement).disabled).toBe(true);
    resolveContinue?.();
    await waitFor(() => expect((retryBtn as HTMLButtonElement).disabled).toBe(false));

    // Active turn hides the fallback notice; unreclaimed lease (canContinue: false) hides Retry.
    rerender(<WiredFallback resume={fallback} turnActive />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    rerender(<WiredFallback resume={{ ...fallback, canContinue: false }} turnActive={false} />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    unmount();

    // English UI renders English fallback copy and Retry button (also for timeout reason).
    useAppStore.setState({ language: 'en' } as never);
    render(<WiredFallback resume={{
      ...fallback,
      envBlocked: { ...fallback.envBlocked!, autoRecoveryFallback: { reason: 'timeout', at: 200 } },
    }} turnActive={false} />);
    const enNotice = screen.getByTestId(NOTICE);
    expect(enNotice.textContent).toContain('Calendar access is allowed. The last query was interrupted by a restart. Retry to check again.');
    expect(enNotice.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    expect(within(enNotice).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('⑨ in-flight continue lock is scoped per session so switching sessions does not block Retry on another session', async () => {
    const invokeDomain = vi.mocked(ipcService.invokeDomain);
    invokeDomain.mockReset();
    const resolvers = new Map<string, () => void>();
    invokeDomain.mockImplementation((_domain: unknown, _action: unknown, payload: unknown) => new Promise<undefined>((resolve) => {
      const { sessionId } = payload as { sessionId: string };
      resolvers.set(sessionId, () => resolve(undefined));
    }));
    useSessionStore.setState({ loadSessions: vi.fn(async () => undefined) } as never);

    const { result, rerender } = renderHook(
      ({ sessionId, expectedRunId }: { sessionId: string; expectedRunId: string }) => useDurableResumeContinuation(sessionId, expectedRunId),
      { initialProps: { sessionId: 'sA', expectedRunId: 'run-A' } },
    );

    // Start session A continuation (stays pending) and confirm duplicate on session A is blocked.
    const firstA = result.current();
    const dupA = result.current();
    expect(invokeDomain).toHaveBeenCalledTimes(1);
    expect(invokeDomain).toHaveBeenLastCalledWith(IPC_DOMAINS.AGENT, 'continue', { sessionId: 'sA', expectedRunId: 'run-A' });

    // Switch to session B while session A is still in flight: session B dispatches immediately.
    rerender({ sessionId: 'sB', expectedRunId: 'run-B' });
    const firstB = result.current();
    expect(invokeDomain).toHaveBeenCalledTimes(2);
    expect(invokeDomain).toHaveBeenLastCalledWith(IPC_DOMAINS.AGENT, 'continue', { sessionId: 'sB', expectedRunId: 'run-B' });

    resolvers.get('sA')?.();
    resolvers.get('sB')?.();
    await Promise.all([firstA, dupA, firstB]);
  });
});

