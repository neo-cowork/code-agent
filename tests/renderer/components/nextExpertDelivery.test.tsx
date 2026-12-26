// @vitest-environment jsdom
// An expert picked in another expert's chat answers one message, whichever route delivers it.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

import {
  useChatInputSubmit,
  type UseChatInputSubmitParams,
} from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import { submitSteerEnvelope } from '../../../src/renderer/components/features/chat/chatViewSteer';
import { addressToNextExpert } from '../../../src/renderer/components/features/chat/nextExpertDelivery';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const SESSION = 'session-running';
const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
const domainInvoke = vi.fn();
const shownExpert = (): string | null => useAppStore.getState().activeAgentId;

function submitParams(overrides: Partial<UseChatInputSubmitParams> = {}): UseChatInputSubmitParams {
  return {
    value: 'Review this clause',
    attachments: [],
    voiceInputContext: null,
    pendingAppshot: null,
    pendingPromptCommand: null,
    pendingAgentSelection: null,
    currentSessionId: SESSION,
    isProcessing: true,
    disabled: true,
    isUploading: false,
    onSend: vi.fn().mockResolvedValue(true),
    onSteer: (envelope) => submitSteerEnvelope(envelope, SESSION, 'turn-1'),
    agentEntries: [],
    buildEnvelope: (content, attachments, runtimeInputMode): ConversationEnvelope => ({
      content,
      attachments,
      context: {
        preferredAgentId: shownExpert() ?? undefined,
        ...(runtimeInputMode ? { runtimeInput: { mode: runtimeInputMode } } : {}),
      },
    }),
    openAgentCommand: vi.fn(),
    addToInputHistory: vi.fn(),
    clearAppshot: vi.fn(),
    inputAreaRef: {
      current: { focus: vi.fn(), getEditor: () => null, getCaretOffset: () => 0, replaceRangeWithChip: vi.fn(), replaceRangeWithText: vi.fn() },
    },
    setValue: vi.fn(),
    setAttachments: vi.fn(),
    setVoiceInputContext: vi.fn(),
    setPendingPromptCommand: vi.fn(),
    setPendingAgentSelection: vi.fn(),
    setScheduleComposerOpen: vi.fn(),
    openGoalConfirm: vi.fn(),
    closeGoalConfirm: vi.fn(),
    openSeedComposer: vi.fn(),
    setActiveAgentId: useAppStore.getState().setActiveAgentId,
    ...overrides,
  };
}

async function submitWhileRunning(steer: boolean): Promise<void> {
  const { result } = renderHook(() => useChatInputSubmit(submitParams()));
  await act(async () => {
    await result.current.handleSubmit(undefined, { steer });
  });
}

beforeEach(() => {
  window.codeAgentDomainAPI = { invoke: domainInvoke } as typeof window.codeAgentDomainAPI;
  useSessionStore.setState({ currentSessionId: SESSION, messages: [] } as never);
  useAppStore.getState().syncActiveAgentForSession(SESSION, options);
  useAppStore.getState().setActiveAgentId('guest');
});

afterEach(() => {
  cleanup();
  domainInvoke.mockReset();
  useAppStore.getState().clearActiveAgentForSession(SESSION);
  useAppStore.getState().syncActiveAgentForSession(null);
});

describe('the next-message expert while a turn is running', () => {
  it.each([
    ['queued', false, {
      id: 'q1',
      sessionId: SESSION,
      status: 'queued',
      envelope: { content: 'Review this clause', context: { preferredAgentId: 'guest' } },
    }, 'enqueue'],
    ['steered into the queue', true, {
      outcome: 'queued',
      queuedInputId: 'q1',
      code: 'TURN_CHANGED',
      message: '',
      acceptedPreferredAgentId: 'guest',
    }, 'interrupt'],
  ] as const)('goes back to the owner once the message is %s', async (_name, steer, data, action) => {
    domainInvoke.mockResolvedValue({ success: true, data });
    await submitWhileRunning(steer);

    const sent = domainInvoke.mock.calls.find((call) => call[1] === action)?.[2] as
      { envelope?: ConversationEnvelope; context?: ConversationEnvelope['context'] };
    expect((sent.envelope ?? sent).context?.preferredAgentId).toBe('guest');
    expect(shownExpert()).toBe('owner');
    useAppStore.getState().syncActiveAgentForSession(SESSION, options);
    expect(shownExpert()).toBe('owner');
  });

  it('stays picked when the message joins the running answer, and covers the message after it', async () => {
    domainInvoke.mockResolvedValueOnce({ success: true, data: { outcome: 'steered' } });
    await submitWhileRunning(true);
    expect(shownExpert()).toBe('guest');
    useAppStore.getState().syncActiveAgentForSession(SESSION, options);
    expect(shownExpert()).toBe('guest');

    domainInvoke.mockResolvedValue({
      success: true,
      data: {
        id: 'q2',
        sessionId: SESSION,
        status: 'queued',
        envelope: { content: 'Review this clause', context: { preferredAgentId: 'guest' } },
      },
    });
    await submitWhileRunning(false);
    expect(domainInvoke.mock.lastCall?.[2].envelope.context.preferredAgentId).toBe('guest');
    expect(shownExpert()).toBe('owner');
  });

  it.each([false, true])('keeps the choice when the message is not accepted (steer: %s)', async (steer) => {
    domainInvoke.mockResolvedValue({ success: false, error: { code: 'INTERNAL_ERROR', message: 'offline' } });
    await submitWhileRunning(steer);

    expect(domainInvoke).toHaveBeenCalled();
    expect(shownExpert()).toBe('guest');
  });
});

describe('retrying a failed message', () => {
  const envelope: ConversationEnvelope = { content: 'Review this clause', context: { workingDirectory: '/repo' } };

  it('addresses the retry to the picked expert and keeps the rest of the context', () => {
    expect(addressToNextExpert(envelope, SESSION).context).toEqual({
      workingDirectory: '/repo', preferredAgentId: 'guest',
    });
  });

  it('leaves the envelope alone without a pick or in another chat', () => {
    expect(addressToNextExpert(envelope, 'session-other')).toBe(envelope);
    useAppStore.getState().setActiveAgentId('owner');
    expect(addressToNextExpert(envelope, SESSION)).toBe(envelope);
  });
});
