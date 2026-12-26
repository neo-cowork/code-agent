// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import { useBundledCapabilityStore } from '../../../src/renderer/stores/bundledCapabilityStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import ipcService from '../../../src/renderer/services/ipcService';
import { routeEnvelopeToQuestionCard } from '../../../src/renderer/components/features/chat/ChatInput/questionCardAnswer';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import type { UseVoiceInputOptions } from '../../../src/renderer/hooks/useVoiceInput';

let voice: UseVoiceInputOptions;
vi.mock('../../../src/renderer/components/features/chat/ChatInput/VoiceInputController', () => ({
  VoiceInputController: (props: UseVoiceInputOptions) => { voice = props; return null; },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState({ currentSessionId: null, pendingUserQuestionsBySessionId: new Map() });
});

const cases = ['排队', '排着吧', 'queue it', '不用了', '先不做'].flatMap(content =>
  [true, false].map(open => ({ content, open })));

it.each(cases)('dictation final through the composer: $content (open=$open)', async ({ content, open }) => {
  const sessionId = `dictation-${content}-${open}`;
  useBundledCapabilityStore.setState({ installed: { 'builtin.voice-input': true, 'builtin.voice-live': false }, loaded: true });
  useSessionStore.setState({ currentSessionId: sessionId });
  const questions = [{ header: 'Full', question: 'Queue?', options: [] }];
  useSessionStore.getState().addPendingUserQuestion({ id: 'helper', requesterTaskId: 'held', sessionId, questions, timestamp: 1 });
  if (open) useSessionStore.getState().addPendingUserQuestion({ id: 'full', backgroundTaskOverflow: true, sessionId, questions, timestamp: 2 });
  const invoke = vi.fn(async (_domain: string, action: string, _payload: unknown) => ({
    success: true, data: action === 'answerOverflow' ? true : action === 'getTree' ? undefined : [],
  }));
  vi.stubGlobal('codeAgentDomainAPI', { invoke });
  const onSend = vi.fn(async () => true);
  const onSteer = vi.fn();
  const { getByTestId } = render(<ChatInput onSend={onSend} onSteer={onSteer} isProcessing />);
  act(() => { voice.onStreamStart!(); voice.onTranscript!(content); });
  const editor = getByTestId('chat-composer-textarea');
  await waitFor(() => expect(editor.textContent).toBe(content));
  fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13 });
  await waitFor(() => expect(invoke.mock.calls.filter(([, action]) => action === 'answerOverflow')).toEqual([
    [IPC_DOMAINS.AGENT, 'answerOverflow', expect.objectContaining({
      sessionId, content, cardId: open ? 'full' : undefined, context: expect.objectContaining({ voiceInput: expect.objectContaining({ inputSource: 'voice' }) }),
    })],
  ]));
  expect(invoke.mock.calls.some(([, action]) => action === 'enqueue')).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
  expect(onSteer).not.toHaveBeenCalled();
  expect(useSessionStore.getState().getPendingUserQuestions(sessionId).map(q => q.id)).toEqual(['helper']);
});

it('keeps an exact replacement option on the original question route', async () => {
  const sessionId = 'replacement';
  useSessionStore.getState().addPendingUserQuestion({
    id: 'full', backgroundTaskOverflow: true, sessionId, timestamp: 1,
    questions: [{ header: 'Full', question: 'Queue?', options: [{ label: 'Replace review', description: '' }] }],
  });
  const invoke = vi.spyOn(ipcService, 'invoke').mockResolvedValue(undefined);
  try {
    expect(routeEnvelopeToQuestionCard(sessionId, { content: 'Replace review and summarize' }, '')).toBeUndefined();
    expect(await routeEnvelopeToQuestionCard(sessionId, { content: 'Replace review' }, '')).toBe(true);
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.USER_QUESTION_RESPONSE, {
      requestId: 'full', answers: { Full: 'Replace review' },
    });
  } finally {
    invoke.mockRestore();
  }
});
