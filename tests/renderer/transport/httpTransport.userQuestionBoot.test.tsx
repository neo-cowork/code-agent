// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { UserQuestionRequest } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { createHttpCodeAgentAPI } from '../../../src/renderer/api/httpTransport';
import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { useAppIpcListeners } from '../../../src/renderer/hooks/useAppIpcListeners';
import { zh } from '../../../src/renderer/i18n/zh';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const ipcService = { ...actual.ipcService, invoke: vi.fn().mockResolvedValue(undefined) };
  return { ...actual, default: ipcService, ipcService };
});

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: zh, language: 'zh' }),
}));

function pendingOf(sessionId: string) {
  return useSessionStore.getState().getPendingUserQuestions(sessionId);
}

it('renders a replayed ask for its session through the app IPC listener on a fresh store', () => {
  const request: UserQuestionRequest = {
    id: 'q-original',
    sessionId: 's1',
    timestamp: 1,
    questions: [{
      question: '选哪个方案？',
      header: '方案',
      options: [
        { label: 'A', description: '方案 A' },
        { label: 'B', description: '方案 B' },
      ],
    }],
  };
  const freshStore = useSessionStore.getInitialState();
  const previousStore = useSessionStore.getState();
  useSessionStore.setState({ ...freshStore, currentSessionId: 'other-session' });
  const noop = () => undefined;
  let emit: (payload: unknown) => void = noop;
  class TestEventSource {
    static CLOSED = 2;
    readyState = 1;
    onmessage?: (event: MessageEvent<string>) => void;

    constructor() {
      emit = (payload) => this.onmessage?.(new MessageEvent('message', {
        data: JSON.stringify(payload),
      }));
    }

    close() {
      this.readyState = TestEventSource.CLOSED;
    }
  }
  vi.stubGlobal('EventSource', TestEventSource);
  const api = createHttpCodeAgentAPI('http://localhost');
  vi.stubGlobal('codeAgentAPI', api);
  const unsubscribe = api.on(IPC_CHANNELS.SECURITY_TOOL_CREATE_REQUEST, noop);

  function ReplayView() {
    useAppIpcListeners({
      setToolCreateRequest: noop,
      setMcpElicitation: noop,
      setMcpOAuthConsent: noop,
      setConfirmActionRequest: noop,
      openWorkbenchTab: noop,
      setTaskPanelTab: noop,
    });
    const question = useSessionStore((state) =>
      state.currentSessionId
        ? state.pendingUserQuestionsBySessionId.get(state.currentSessionId)?.[0]
        : undefined,
    );
    return <DecisionSlot userQuestion={question} />;
  }

  try {
    emit({
      channel: 'connected',
      args: { streamEpoch: 'http:test', sessionId: '__sse__', seq: 1, requiresSnapshot: true },
    });
    const frame = { channel: IPC_CHANNELS.USER_QUESTION_ASK, args: request };
    emit(frame);
    expect(pendingOf('s1')).toEqual([]);

    render(<ReplayView />);
    expect(pendingOf('s1')).toEqual([request]);
    act(() => emit(frame));
    expect(pendingOf('s1')).toEqual([request]);
    expect(pendingOf('other-session')).toEqual([]);
    expect(screen.queryByTestId('user-question-card')).toBeNull();

    act(() => useSessionStore.setState({ currentSessionId: 's1' }));
    expect(screen.getByTestId('user-question-card').textContent).toContain('选哪个方案？');
  } finally {
    cleanup();
    unsubscribe();
    vi.unstubAllGlobals();
    useSessionStore.setState(previousStore);
  }
});
