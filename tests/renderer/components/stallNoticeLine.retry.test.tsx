// @vitest-environment jsdom
// ============================================================================
// N-FIX-MODEL-TURN-STALL-AFTER-CONNECTOR-TOOL-RESULT-FALLBACK：输入框上方的卡住提示。
// host 发稳定 code（model_thinking / model_waiting），这里翻成人话；模型阶段多一个「重试」：
// 先 AGENT_CANCEL 停下这一轮，等会话收线（running → false）再经真实 messageActionStore.regenerateLast
// 把原问题重新问一遍。工具阶段只留「先停下」。
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';

const ipc = vi.hoisted(() => ({
  listeners: new Set<(payload: unknown) => void>(),
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
}));
const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: i18nState.language === 'en' ? en : zh, language: i18nState.language }) };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    isAvailable: () => true,
    invoke: ipc.invoke,
    invokeDomain: vi.fn(async () => null),
    on: vi.fn(() => () => undefined),
  },
  ipcService: {
    invoke: ipc.invoke,
    on: (_channel: string, callback: (payload: unknown) => void) => {
      ipc.listeners.add(callback);
      return () => { ipc.listeners.delete(callback); };
    },
  },
}));

import { StallNoticeLine } from '../../../src/renderer/components/features/chat/StallNoticeLine';
import { CANCELLATION_TIMEOUTS } from '../../../src/shared/constants';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const SESSION = 'session-stall';
const QUESTION = 'What time is it on the server? Convert it to London and New York so I can pick a meeting slot for all three.';

const timeline: Message[] = [
  { id: 'user-1', role: 'user', content: QUESTION, timestamp: 1 },
  {
    id: 'assistant-tool', role: 'assistant', content: '', timestamp: 2,
    toolCalls: [{ id: 'call_clock', name: 'mcp__clock__get-time', arguments: {} }],
  },
  { id: 'assistant-thinking', role: 'assistant', content: '', timestamp: 3, thinking: 'Hmm, let me reconsider…' },
];

const send = vi.fn();
const emit = (payload: unknown) => act(() => { ipc.listeners.forEach((listener) => listener(payload)); });
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const setRunning = (running: boolean) => act(() => {
  useSessionStore.setState({ runningSessionIds: new Set(running ? [SESSION] : []) });
});

const modelNotice = (detail: string, level: 'hint' | 'escalated' = 'hint') => (
  { sessionId: SESSION, level, phase: 'model', detail }
);

describe('StallNoticeLine 卡住提示', () => {
  beforeEach(() => {
    i18nState.language = 'zh';
    ipc.listeners.clear();
    ipc.invoke.mockClear();
    send.mockClear();
    useSessionStore.setState({ currentSessionId: SESSION, runningSessionIds: new Set([SESSION]) });
    useMessageActionStore.getState().register(send, () => timeline);
    useBackgroundTaskStore.setState({ tasks: [] });
  });

  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
    vi.useRealTimers();
  });

  it('③ model_thinking renders the no-answer copy with Retry; Retry stops first, re-asks only after running → false', async () => {
    const regenerateLast = vi.spyOn(useMessageActionStore.getState(), 'regenerateLast');
    render(<StallNoticeLine />);
    emit(modelNotice('model_thinking'));

    expect(screen.getByTestId('stall-notice').textContent).toBe('想了很久还没开始回答重试先停下');
    fireEvent.click(screen.getByTestId('stall-notice-retry'));

    expect(ipc.invoke).toHaveBeenCalledTimes(1);
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_CANCEL, { sessionId: SESSION });
    expect(screen.queryByTestId('stall-notice')).toBeNull();
    await flush();
    const regeneratedWhileRunning = regenerateLast.mock.calls.length;

    setRunning(false);
    await flush();

    const result = {
      cancelChannel: ipc.invoke.mock.calls[0]?.[0],
      regeneratedWhileRunning,
      regeneratedAfterStop: regenerateLast.mock.calls.length,
      resent: send.mock.calls.map((call) => call[0]),
      cancelBeforeResend: ipc.invoke.mock.invocationCallOrder[0] < send.mock.invocationCallOrder[0],
    };
    process.stdout.write(`[stall-retry] ${JSON.stringify(result)}\n`);
    expect(result).toEqual({
      cancelChannel: IPC_CHANNELS.AGENT_CANCEL,
      regeneratedWhileRunning: 0,
      regeneratedAfterStop: 1,
      resent: [QUESTION],
      cancelBeforeResend: true,
    });
  });

  it('model_waiting keeps 卡住了：等模型回响 and also offers Retry; escalated wording', () => {
    render(<StallNoticeLine />);
    emit(modelNotice('model_waiting'));
    expect(screen.getByTestId('stall-notice').textContent).toBe('卡住了：等模型回响重试先停下');
    emit(modelNotice('model_waiting', 'escalated'));
    expect(screen.getByTestId('stall-notice').textContent).toBe('还是卡住：等模型回响重试先停下');
    emit(modelNotice('model_thinking', 'escalated'));
    expect(screen.getByTestId('stall-notice').textContent).toBe('想了很久，还是没开始回答重试先停下');
  });

  it('English copy for the model codes', () => {
    i18nState.language = 'en';
    render(<StallNoticeLine />);
    emit(modelNotice('model_thinking'));
    expect(screen.getByTestId('stall-notice').textContent).toBe('Thinking for a long time, no answer yetRetryStop');
    emit(modelNotice('model_waiting'));
    expect(screen.getByTestId('stall-notice').textContent).toBe('Stuck: waiting for the model to respondRetryStop');
  });

  it('a stuck tool step keeps only Stop (re-asking would just rerun the same step)', () => {
    render(<StallNoticeLine />);
    emit({ sessionId: SESSION, level: 'hint', phase: 'tool', detail: 'mcp__clock__get-time' });
    const line = screen.getByTestId('stall-notice').textContent ?? '';
    expect(line.startsWith('卡住了：')).toBe(true);
    expect(line).not.toContain('mcp__');
    expect(screen.queryByTestId('stall-notice-retry')).toBeNull();
    fireEvent.click(screen.getByTestId('stall-notice-stop'));
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_CANCEL, { sessionId: SESSION });
    expect(send).not.toHaveBeenCalled();
  });

  // Recorded next to the timeout notice: "Still stuck: Running a command", ten minutes after the backup had been stopped.
  it.each([['zh', '还是卡住：正在运行命令先停下'], ['en', 'Still stuck: Running a commandStop']] as const)(
    'never says in %s that a command is still running once the background command hit its time limit', (language, line) => {
      i18nState.language = language;
      const helper = {
        id: 'helper', sessionId: SESSION, source: 'session_command_center' as const, title: 'Backup', status: 'running' as const,
        createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      };
      const setHelper = (change: object) => act(() => { useBackgroundTaskStore.setState({ tasks: [{ ...helper, ...change }] }); });
      const text = () => screen.queryByTestId('stall-notice')?.textContent;
      const stuck = { sessionId: SESSION, level: 'escalated', phase: 'tool', detail: 'Bash' };
      setHelper({});
      render(<StallNoticeLine />);
      emit(stuck);
      expect(text()).toBe(line);
      setHelper({ metadata: { commandTimedOut: true } });
      expect(text()).toBeUndefined();
      emit(stuck);
      expect(text()).toBeUndefined();
      // The model is still waited for, the helper started the command again, it is done, or it belongs to another session.
      emit(modelNotice('model_waiting'));
      expect(text()).toBeTruthy();
      emit(stuck);
      setHelper({ metadata: {} });
      expect(text()).toBe(line);
      setHelper({ metadata: { commandTimedOut: true }, status: 'cancelled' });
      expect(text()).toBe(line);
      setHelper({ metadata: { commandTimedOut: true }, sessionId: 'session-other' });
      expect(text()).toBe(line);
    });

  it('does not re-ask into another task when the user switched away before the stop settled', async () => {
    render(<StallNoticeLine />);
    emit(modelNotice('model_thinking'));
    fireEvent.click(screen.getByTestId('stall-notice-retry'));
    await flush();
    act(() => { useSessionStore.setState({ currentSessionId: 'session-other' }); });
    setRunning(false);
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('gives up (no late surprise resend) when the turn does not settle within the stop budget', async () => {
    vi.useFakeTimers();
    render(<StallNoticeLine />);
    emit(modelNotice('model_thinking'));
    fireEvent.click(screen.getByTestId('stall-notice-retry'));
    await act(async () => { await vi.advanceTimersByTimeAsync(CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT + 1); });
    setRunning(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(send).not.toHaveBeenCalled();
  });
});
