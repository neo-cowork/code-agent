// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { CANCELLATION_TIMEOUTS } from '../../../src/shared/constants';
import { recordTransportFailure, takeTransportFailure } from '../../../src/renderer/api/transportFailures';
import {
  getAgentSendFailureMessage,
  isNoActiveRunCancelResponse,
  isSessionBusyRunConflict,
  isRuntimeBusyStatus,
} from '../../../src/renderer/hooks/agent/agentRuntimeFollowup';
import { useAgent } from '../../../src/renderer/hooks/useAgent';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { usePendingStopStore } from '../../../src/renderer/stores/pendingStopStore';
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';
import { httpFailureMessage } from '../../../src/renderer/utils/httpFailureMessage';
import { getRuntimeFollowupFailureMessage } from '../../../src/renderer/hooks/agent/useAgentIPC';

describe('runtime follow-up helpers', () => {
  it('treats active task states as busy', () => {
    expect(isRuntimeBusyStatus('running')).toBe(true);
    expect(isRuntimeBusyStatus('paused')).toBe(true);
    expect(isRuntimeBusyStatus('queued')).toBe(true);
    // 'cancelling' 在 commit bce470a2 后从 busy 集合里分离出来：
    // busy = 可接受运行中引导的活跃态；cancelling = 不能接，专门走 isRuntimeCancellingStatus
    // 防止用户在 cancelling 期间发引导消息而被静默吞掉。
    expect(isRuntimeBusyStatus('cancelling')).toBe(false);
    expect(isRuntimeBusyStatus('idle')).toBe(false);
    expect(isRuntimeBusyStatus('error')).toBe(false);
  });

  it('keeps Agent not initialized out of the chat-facing copy', () => {
    const message = getRuntimeFollowupFailureMessage(new Error('Agent not initialized'));

    expect(message).toBe('当前任务还没准备好接收引导消息，稍后再发一次。');
    expect(message).not.toContain('Agent not initialized');
    expect(message).not.toContain('中断失败');
  });

  it.each([
    ['zh', 'Neo 暂时没能完成这次请求，请稍后再试。'],
    ['en', 'Neo could not complete the request; please try again in a moment.'],
  ] as const)('uses actionable %s copy when send-message rejects without an HTTP status or Error message', (language, sentence) => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language });
    try {
      expect(getAgentSendFailureMessage(undefined)).toBe(sentence);
      expect(getAgentSendFailureMessage(new Error('network down'))).toBe(sentence);
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  it.each([
    ['zh', '请补一句话说明想让我做什么，然后再发送一次。'],
    ['en', 'Add a sentence saying what you want done, then send again.'],
  ] as const)('maps PROMPT_REQUIRED and a plain 400 to a plain %s sentence', (language, sentence) => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language: language });
    try {
      const coded = Object.assign(new Error('云端代理请求失败 (400): Missing prompt'), { status: 400, code: 'PROMPT_REQUIRED' });
      const plain = Object.assign(new Error('云端代理请求失败 (400): Missing prompt'), { status: 400 });
      for (const error of [coded, plain]) {
        const message = getAgentSendFailureMessage(error);
        expect(message).toBe(sentence);
        expect(message).not.toMatch(/云端代理请求失败|Missing prompt|400/);
      }
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  it.each([
    ['zh', '本地服务没有接受这次请求，请刷新页面后重试。'],
    ['en', 'Neo could not accept this request. Refresh the page and try again.'],
  ] as const)('maps REQUEST_INVALID to the refresh sentence in %s, not the add-a-sentence copy', (language, sentence) => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language: language });
    try {
      const error = Object.assign(new Error('云端代理请求失败 (400): Invalid request'), { status: 400, code: 'REQUEST_INVALID' });
      const message = getAgentSendFailureMessage(error);
      expect(message).toBe(sentence);
      expect(message).not.toMatch(/云端代理请求失败|Invalid request|400/);
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  // 这一档不是失败：模型上一轮已经答完（用户也看到了），只是 run 还没收干净。
  // 判据必须认结构化 status，不能只靠中文文案——文案一改就静默失效。
  it('recognises the session-busy run conflict from status and from the raw host message', () => {
    expect(isSessionBusyRunConflict(Object.assign(new Error('云端代理请求失败 (409): x'), { status: 409 })))
      .toBe(true);
    expect(isSessionBusyRunConflict(new Error('Session s1 already has active run run-abc'))).toBe(true);
    expect(isSessionBusyRunConflict(Object.assign(new Error('boom'), { status: 500 }))).toBe(false);
    expect(isSessionBusyRunConflict(new Error('network down'))).toBe(false);
    expect(isSessionBusyRunConflict(undefined)).toBe(false);
  });

  // N-FIX-SIGNED-OUT-SEND-500-RAW-HTML-REDESIGN：同为 422 时先认稳定码——
  // PROJECT_SOURCE_TRUST 是「旧项目 Source 身份快照缺失」，不是「补一句话」。
  it.each([
    ['zh', '这个项目文件夹需要你确认后 Neo 才能使用。'],
    ['en', 'This project folder needs your confirmation before Neo can use it.'],
  ] as const)('maps 422 PROJECT_SOURCE_TRUST to the %s trust sentence before the generic 422 rule', (language, sentence) => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language: language });
    try {
      const coded = Object.assign(
        new Error('Neo 暂时没能完成这次请求，请稍后再试。'),
        { status: 422, code: 'PROJECT_SOURCE_TRUST' },
      );
      const message = getAgentSendFailureMessage(coded);
      expect(message).toBe(sentence);
      expect(message).not.toContain('补一句话');
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  // ⑤：通用 500（含整页 HTML 错误体）只出一句话，不带 Error: 前缀、不透传响应体。
  it.each([
    ['zh', 'Neo 暂时没能完成这次请求，请稍后再试。'],
    ['en', 'Neo could not complete the request; please try again in a moment.'],
  ] as const)('maps a 500 with an HTML body to one plain %s sentence without the Error: prefix', (language, sentence) => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language: language });
    try {
      const html = '<!DOCTYPE html><html lang="en"><head><title>Error</title></head><body><pre>boom</pre></body></html>';
      const error = Object.assign(new Error(html), { status: 500 });
      const message = getAgentSendFailureMessage(error);
      expect(message).toBe(sentence);
      expect(message).not.toMatch(/Error:|DOCTYPE|<html|boom/);
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  // 非 HTTP 失败（无 status）同样输出当前语言的人话重试句，原始报错转入 console.warn 留痕。
  it('moves raw message to console.warn without Error: prefix for failures without an HTTP status', () => {
    const original = useAppStore.getState().language;
    useAppStore.setState({ language: 'en' });
    try {
      const message = getAgentSendFailureMessage(new Error('network down'));
      expect(message).toBe('Neo could not complete the request; please try again in a moment.');
      expect(message).not.toContain('Error:');
      expect(message).not.toContain('network down');
    } finally {
      useAppStore.setState({ language: original });
    }
  });

  // 域通道（/api/interrupt）非 2xx 的 message 已由 transport 换成人话，直接采用，不落回通用句。
  it('keeps the transport-humanized message of a domain HTTP failure', () => {
    const copy = '这条消息没发出去：这个会话里上一个任务还没结束（可能还在收尾或恢复）。点「重试」会先结束它，再把你的消息重新发送。';
    expect(getAgentSendFailureMessage(Object.assign(new Error(copy), { code: 'HTTP_409' }))).toBe(copy);
    expect(httpFailureMessage({ status: 409, code: 'RUN_SESSION_CONFLICT', language: 'zh' })).toBe(copy);
    expect(httpFailureMessage({ status: 409, language: 'zh' })).toBe('上一轮还没结束，请稍候再发送。');
  });
});

describe('in-flight send-message stop latch and automatic cancel replay', () => {
  const SESSION_ID = 'session-stop-while-sending';
  const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
  const invokeMock = vi.fn();
  const domainInvokeMock = vi.fn(async () => ({ success: true, data: [] }));
  let eventSeq = 0;

  function installBridge(): void {
    const on = (channel: string, callback: (payload: unknown) => void) => {
      const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
      bucket.add(callback);
      ipcListeners.set(channel, bucket);
      return () => bucket.delete(callback);
    };
    const bridge = {
      invoke: invokeMock,
      on,
      off: () => undefined,
    };
    Object.assign(window, {
      codeAgentAPI: bridge,
      electronAPI: bridge,
      domainAPI: { invoke: domainInvokeMock },
    });
  }

  function emitAgentEvent(
    type: string,
    data: Record<string, unknown>,
    sessionId = SESSION_ID,
  ): void {
    const bucket = ipcListeners.get('agent:event');
    if (!bucket || bucket.size === 0) {
      throw new Error('Expected active agent:event listener');
    }
    const payload = type === 'stream_end'
      ? { type, sessionId, data: { sessionId, ...data } }
      : {
          type,
          sessionId,
          streamEpoch: 'http:stop-while-sending',
          seq: ++eventSeq,
          data: { sessionId, ...data },
        };
    act(() => {
      for (const listener of bucket) {
        listener(payload);
      }
    });
  }

  function resetStores(): void {
    eventSeq = 0;
    ipcListeners.clear();
    invokeMock.mockReset();
    domainInvokeMock.mockReset();
    domainInvokeMock.mockResolvedValue({ success: true, data: [] });
    window.sessionStorage.clear();

    const priorMessages: Message[] = [
      {
        id: 'user-prior-1',
        role: 'user',
        content: '整理上周项目例会纪要',
        timestamp: 1_000,
      },
      {
        id: 'assistant-prior-1',
        role: 'assistant',
        content: '已完成上周项目例会纪要整理。',
        timestamp: 2_000,
      },
    ];
    const baseSession: ReturnType<typeof useSessionStore.getState>['sessions'][number] = {
      id: SESSION_ID,
      title: '会议纪要整理',
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      createdAt: 1_000,
      updatedAt: 2_000,
      status: 'idle',
      messageCount: 2,
      turnCount: 1,
    };

    useTerminalRunGuardStore.setState({
      terminalBySession: new Map(),
      unendedRuns: new Set(),
    });
    useStreamingMessageAccumulatorStore.setState({ entries: {} });
    usePendingStopStore.setState({ entries: {} });
    useServerConnectionStore.setState({
      status: 'ok',
      eventStreamRevision: 1,
      retryState: 'idle',
    });
    useAppStore.setState({
      language: 'zh',
      isProcessing: false,
      processingSessionIds: new Set(),
    });
    useTaskStore.setState({ sessionStates: {} });
    useSessionStore.setState({
      currentSessionId: SESSION_ID,
      sessions: [baseSession],
      messages: priorMessages,
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      runningSessionIds: new Set(),
      error: null,
    });
    installBridge();
  }

  afterEach(() => {
    cleanup();
  });

  it.each([
    {
      caseId: 'no-active-run',
      label: 'No active run',
      firstCancelResponse: { message: 'No active run' },
    },
    {
      caseId: 'live-no-active-agent',
      label: 'live route NO_ACTIVE_RUN',
      firstCancelResponse: { message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' },
    },
  ])('latches Stop during pending agent:send-message ($label), replays agent:cancel once send resolves, and prevents relapsing to running or streaming reply text', async ({ caseId, firstCancelResponse }) => {
    resetStores();
    const clientMessageId = `user-inflight-${caseId}`;

    let resolveSendMessage: (() => void) | undefined;
    let firstCancelResolved!: () => void;
    const firstCancelDone = new Promise<void>((resolve) => {
      firstCancelResolved = resolve;
    });
    let cancelCallCount = 0;

    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'agent:send-message') {
        return new Promise<undefined>((resolve) => {
          resolveSendMessage = () => resolve(undefined);
        });
      }
      if (channel === 'agent:cancel') {
        cancelCallCount += 1;
        if (cancelCallCount === 1) {
          queueMicrotask(firstCancelResolved);
          return Promise.resolve(firstCancelResponse);
        }
        return Promise.resolve({
          message: 'Cancelled',
          runId: `run-latched-${caseId}`,
          sessionId: SESSION_ID,
        });
      }
      return Promise.resolve(undefined);
    });

    const hook = renderHook(() => useAgent());

    let sendPromise!: Promise<unknown>;
    try {
      act(() => {
        sendPromise = hook.result.current.sendMessage({
          sessionId: SESSION_ID,
          clientMessageId,
          content: 'Write 25 concise meeting-facilitation checklist tips in plain text without using tools',
        });
      });

      await vi.waitFor(() => {
        expect(
          invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message'),
        ).toHaveLength(1);
      });
      expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(true);
      expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('running');

      let cancelPromise!: Promise<void>;
      act(() => {
        cancelPromise = hook.result.current.cancel();
      });
      await firstCancelDone;
      await act(async () => {
        await Promise.resolve();
      });

      // Simulate real web-mode taskStore refresh / session:updated(running) broadcasts
      // arriving while POST /api/run is still registering on the server.
      act(() => {
        useTaskStore.setState({ sessionStates: {} });
        useTaskStore.getState().updateSessionState(SESSION_ID, { status: 'running' });
      });

      const midSendCancelCount = invokeMock.mock.calls.filter((call) => call[0] === 'agent:cancel').length;
      const midSendStatus = useTaskStore.getState().sessionStates[SESSION_ID]?.status;
      const midSendProcessing = useAppStore.getState().isSessionProcessing(SESSION_ID);

      // Resolve send-message and push live run kickoff / chunk events.
      await act(async () => {
        resolveSendMessage?.();
        await Promise.all([sendPromise, cancelPromise]);
      });

      emitAgentEvent('turn_start', { turnId: `turn-aborted-${caseId}` });
      emitAgentEvent('stream_chunk', {
        turnId: `turn-aborted-${caseId}`,
        content: '1. Define the meeting objective before sending invites.',
      });

      const statusAfterStreamChunk = useTaskStore.getState().sessionStates[SESSION_ID]?.status;
      const processingAfterStreamChunk = useAppStore.getState().isSessionProcessing(SESSION_ID);

      emitAgentEvent('stream_end', {});

      expect(midSendCancelCount).toBe(1);
      expect(midSendStatus).toBe('cancelling');
      expect(midSendProcessing).toBe(true);

      const cancelCalls = invokeMock.mock.calls.filter((call) => call[0] === 'agent:cancel');
      expect(cancelCalls.length).toBeGreaterThanOrEqual(2);
      expect(cancelCalls[0]).toEqual(['agent:cancel', { sessionId: SESSION_ID }]);
      expect(cancelCalls[1]).toEqual(['agent:cancel', { sessionId: SESSION_ID }]);

      expect(statusAfterStreamChunk).toBe('cancelled');
      expect(processingAfterStreamChunk).toBe(false);
      expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelled');
      expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
      expect(useTerminalRunGuardStore.getState().hasTerminal(SESSION_ID)).toBe(true);

      const messages = useSessionStore.getState().messages;
      const sentUser = messages.find((msg) => msg.id === clientMessageId);
      expect(sentUser?.metadata?.workbench?.runCancellation?.status).toBe('cancelled');
      const assistantAfterSent = messages.slice(messages.findIndex((msg) => msg.id === clientMessageId) + 1)
        .filter((msg) => msg.role === 'assistant');
      expect(assistantAfterSent).toHaveLength(0);
      expect(messages.some((msg) => msg.content.includes('Define the meeting objective'))).toBe(false);
      expect(messages.find((msg) => msg.id === 'assistant-prior-1')?.content).toBe('已完成上周项目例会纪要整理。');
    } finally {
      resolveSendMessage?.();
    }
  });

  it('converges to cancelled when turn_start arrives before replayed cancel settles, then allows the next normal send to stream', async () => {
    resetStores();

    let resolveSendMessage!: () => void;
    let resolveSecondCancel!: (value: { message: string; runId: string; sessionId: string }) => void;
    let cancelCallCount = 0;

    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'agent:send-message') {
        const sendCalls = invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message').length;
        if (sendCalls === 1) {
          return new Promise<undefined>((resolve) => {
            resolveSendMessage = () => resolve(undefined);
          });
        }
        return Promise.resolve(undefined);
      }
      if (channel === 'agent:cancel') {
        cancelCallCount += 1;
        if (cancelCallCount === 1) {
          return Promise.resolve({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
        }
        if (cancelCallCount === 2) {
          return new Promise((resolve) => {
            resolveSecondCancel = resolve;
          });
        }
        return Promise.resolve({
          message: 'Cancelled',
          runId: 'run-fenced-2',
          sessionId: SESSION_ID,
        });
      }
      return Promise.resolve(undefined);
    });

    const hook = renderHook(() => useAgent());

    let firstSendPromise!: Promise<unknown>;
    act(() => {
      firstSendPromise = hook.result.current.sendMessage({
        sessionId: SESSION_ID,
        clientMessageId: 'user-inflight-race',
        content: 'Draft 20 onboarding checklist items',
      });
    });

    await vi.waitFor(() => {
      expect(
        invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message'),
      ).toHaveLength(1);
    });

    let cancelPromise!: Promise<void>;
    act(() => {
      cancelPromise = hook.result.current.cancel();
    });

    await vi.waitFor(() => {
      expect(cancelCallCount).toBe(1);
    });

    act(() => {
      resolveSendMessage();
    });

    await vi.waitFor(() => {
      expect(cancelCallCount).toBe(2);
    });

    // Server starts emitting turn_start while cancel #2 is in-flight, and cancel #2 returns 202 cancel_requested.
    emitAgentEvent('turn_start', { turnId: 'turn-mid-cancel' });
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelling');

    await act(async () => {
      resolveSecondCancel({
        message: 'cancel_requested',
        runId: 'run-fenced-2',
        sessionId: SESSION_ID,
      });
      await Promise.all([firstSendPromise, cancelPromise]);
    });

    // Trailing stream_chunk after settlement must not flip back to running or accumulate text.
    emitAgentEvent('stream_chunk', {
      turnId: 'turn-mid-cancel',
      content: 'Should not appear after stop',
    });

    const cancelCalls = invokeMock.mock.calls.filter((call) => call[0] === 'agent:cancel');
    expect(cancelCalls).toHaveLength(3);
    expect(cancelCalls[2]).toEqual([
      'agent:cancel',
      { runId: 'run-fenced-2', sessionId: SESSION_ID },
    ]);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelled');
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(
      useSessionStore.getState().messages.some((msg) => msg.content.includes('Should not appear')),
    ).toBe(false);

    // Follow-up normal send on the same session must still stream normally.
    await act(async () => {
      await hook.result.current.sendMessage({
        sessionId: SESSION_ID,
        clientMessageId: 'user-followup-normal',
        content: 'Give a one-line greeting',
      });
    });

    emitAgentEvent('turn_start', { turnId: 'turn-normal-2' });
    emitAgentEvent('stream_chunk', { turnId: 'turn-normal-2', content: 'Hello team!' });
    emitAgentEvent('agent_complete', {});

    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(
      useSessionStore.getState().messages.find((msg) => msg.id === 'turn-normal-2')?.content,
    ).toBe('Hello team!');
  });

  it('clears the in-flight send generation cleanly without replaying cancel if agent:send-message rejects', async () => {
    resetStores();

    let rejectSendMessage!: (reason: unknown) => void;
    let firstCancelResolved!: () => void;
    const firstCancelDone = new Promise<void>((resolve) => {
      firstCancelResolved = resolve;
    });

    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'agent:send-message') {
        return new Promise<undefined>((_, reject) => {
          rejectSendMessage = reject;
        });
      }
      if (channel === 'agent:cancel') {
        queueMicrotask(firstCancelResolved);
        return Promise.resolve({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
      }
      return Promise.resolve(undefined);
    });

    const hook = renderHook(() => useAgent());

    let sendPromise!: Promise<unknown>;
    act(() => {
      sendPromise = hook.result.current.sendMessage({
        sessionId: SESSION_ID,
        clientMessageId: 'user-inflight-fail',
        content: 'Draft sprint review notes',
      });
    });

    await vi.waitFor(() => {
      expect(
        invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message'),
      ).toHaveLength(1);
    });

    let cancelPromise!: Promise<void>;
    act(() => {
      cancelPromise = hook.result.current.cancel();
    });
    await firstCancelDone;

    await act(async () => {
      rejectSendMessage(Object.assign(new Error('Internal Server Error'), { status: 500 }));
      await Promise.all([sendPromise, cancelPromise]);
    });

    expect(
      invokeMock.mock.calls.filter((call) => call[0] === 'agent:cancel'),
    ).toHaveLength(1);
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('error');
  });

  it('bounds latched cancel waiting when agent:send-message hangs, and still replays cancel if that hung send resolves after session store updates or another send attempt', async () => {
    resetStores();
    vi.useFakeTimers();
    try {
      let releaseHungSend: (() => void) | undefined;
      let runRegisteredOnServer = false;
      let cancelledRegisteredRun = false;

      invokeMock.mockImplementation((channel: string) => {
        if (channel === 'agent:send-message') {
          const sendCount = invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message').length;
          if (sendCount === 1) {
            return new Promise<undefined>((resolve) => {
              releaseHungSend = () => {
                runRegisteredOnServer = true;
                resolve(undefined);
              };
            });
          }
          return Promise.reject(Object.assign(new Error('Session already has active run'), { status: 409 }));
        }
        if (channel === 'agent:cancel') {
          if (runRegisteredOnServer) {
            cancelledRegisteredRun = true;
            return Promise.resolve({
              message: 'Cancelled',
              runId: 'run-late-registered',
              sessionId: SESSION_ID,
            });
          }
          return Promise.resolve({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
        }
        return Promise.resolve(undefined);
      });

      const hook = renderHook(() => useAgent());

      let hungSendPromise!: Promise<unknown>;
      act(() => {
        hungSendPromise = hook.result.current.sendMessage({
          sessionId: SESSION_ID,
          clientMessageId: 'user-hung-send-1',
          content: 'Draft quarterly roadmap risks',
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message'),
      ).toHaveLength(1);

      let cancelSettled = false;
      let cancelPromise!: Promise<void>;
      act(() => {
        cancelPromise = hook.result.current.cancel().then(() => {
          cancelSettled = true;
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(cancelSettled).toBe(false);
      expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelling');

      // Advance past CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT so bounded exit triggers.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT + CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL * 2);
        await cancelPromise;
      });

      expect(cancelSettled).toBe(true);
      expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelled');
      expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);

      // Advance > 250ms and trigger sessionStore updates (e.g. loadSessions) + a follow-up send attempt:
      // neither must erase the unresolved first generation's latched stop!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
        useSessionStore.setState({
          sessions: [...useSessionStore.getState().sessions],
        });
        await hook.result.current.sendMessage({
          sessionId: SESSION_ID,
          clientMessageId: 'user-followup-after-timeout',
          content: 'Follow-up after stop timeout',
        });
      });

      // Now the original hung send-message finally returns from server preflight:
      // it must still immediately replay agent:cancel and kill that late-registered run.
      await act(async () => {
        releaseHungSend?.();
        await hungSendPromise;
      });

      expect(cancelledRegisteredRun).toBe(true);
      expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelled');
      expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves running status and startTime on HTTP 500 cancel failure during in-flight send, and excludes non-NO_ACTIVE_RUN codes', async () => {
    expect(isNoActiveRunCancelResponse({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' })).toBe(true);
    expect(isNoActiveRunCancelResponse({ message: 'No active agent to cancel' })).toBe(true);
    expect(isNoActiveRunCancelResponse({ message: 'No active run' })).toBe(true);
    expect(isNoActiveRunCancelResponse({ message: 'No active agent to cancel', code: 'RUN_STILL_ACTIVE' })).toBe(false);
    expect(isNoActiveRunCancelResponse({ message: 'Cancelled' })).toBe(false);

    resetStores();
    takeTransportFailure('agent:cancel');

    let releaseSend: (() => void) | undefined;
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'agent:send-message') {
        return new Promise<undefined>((resolve) => {
          releaseSend = () => resolve(undefined);
        });
      }
      if (channel === 'agent:cancel') {
        recordTransportFailure('agent:cancel', 500, 'Internal Server Error');
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });

    const hook = renderHook(() => useAgent());

    let sendPromise!: Promise<unknown>;
    try {
      act(() => {
        sendPromise = hook.result.current.sendMessage({
          sessionId: SESSION_ID,
          clientMessageId: 'user-http-500-cancel',
          content: 'Draft product launch checklist',
        });
      });
      await vi.waitFor(() => {
        expect(
          invokeMock.mock.calls.filter((call) => call[0] === 'agent:send-message'),
        ).toHaveLength(1);
      });
      const initialStartTime = useTaskStore.getState().sessionStates[SESSION_ID]?.startTime;
      expect(typeof initialStartTime).toBe('number');

      await act(async () => {
        await hook.result.current.cancel();
      });

      const afterFailedCancel = useTaskStore.getState().sessionStates[SESSION_ID];
      expect(afterFailedCancel?.status).toBe('running');
      expect(afterFailedCancel?.startTime).toBe(initialStartTime);
      expect(usePendingStopStore.getState().entries[SESSION_ID]?.phase).toBe('failed');
    } finally {
      takeTransportFailure('agent:cancel');
      releaseSend?.();
      await act(async () => {
        await sendPromise.catch(() => {});
      });
    }
  });
});
