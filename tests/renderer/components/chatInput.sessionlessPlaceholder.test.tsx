// @vitest-environment jsdom
// N-FIX-WORKSPACE-FEED-COMPOSER-PLACEHOLDER-SESSIONLESS:
// sessionless 模式（协作空间等新会话入口）必须固定显示新任务占位（placeholderCode），
// 不能继承 useSessionStore 中上一会话残留的 messages / messageCount 而显示续聊占位（placeholderContinue）。
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import type { Message } from '../../../src/shared/contract';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { chatInputZh } from '../../../src/renderer/i18n/chatInput';
import ipcService from '../../../src/renderer/services/ipcService';
import { useBundledCapabilityStore } from '../../../src/renderer/stores/bundledCapabilityStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const PREVIOUS_SESSION_ID = 'session-previous-project-chat';

function makePopulatedSession(): SessionWithMeta {
  return {
    id: PREVIOUS_SESSION_ID,
    title: 'Weekly community notes',
    modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
    createdAt: 1,
    updatedAt: 2,
    messageCount: 2,
    turnCount: 1,
  } as SessionWithMeta;
}

function makePopulatedMessages(): Message[] {
  return [
    {
      id: 'msg-user-1',
      role: 'user',
      content: 'Summarize three weekly community event notes into a short action checklist',
      timestamp: 1,
    },
    {
      id: 'msg-assistant-1',
      role: 'assistant',
      content: '1. Confirm venue\n2. Send RSVP reminder\n3. Publish recap',
      timestamp: 2,
    },
  ];
}

beforeEach(() => {
  useBundledCapabilityStore.setState({
    installed: { 'builtin.voice-live': false, 'builtin.voice-input': false },
    states: [],
    loaded: true,
    error: null,
  });
  const invokeDomain = ipcService.invokeDomain.bind(ipcService);
  vi.spyOn(ipcService, 'invokeDomain').mockImplementation((domain, action, payload) => {
    if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') return Promise.resolve([]);
    return invokeDomain(domain, action, payload);
  });
  useSessionStore.setState({
    sessions: [makePopulatedSession()],
    currentSessionId: PREVIOUS_SESSION_ID,
    messages: makePopulatedMessages(),
    pendingUserQuestionsBySessionId: new Map(),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useSessionStore.setState({
    sessions: [],
    currentSessionId: null,
    messages: [],
    pendingUserQuestionsBySessionId: new Map(),
  });
});

describe('ChatInput sessionless placeholder', () => {
  it('renders placeholderCode (not placeholderContinue) when sessionless=true even with populated messages and currentSessionId', () => {
    render(<ChatInput onSend={() => true} sessionless />);

    const overlay = screen.getByText(chatInputZh.chatInput.placeholderCode);
    expect(overlay.tagName).toBe('SPAN');
    expect(screen.queryByText(chatInputZh.chatInput.placeholderContinue)).toBeNull();
  });

  it('keeps rendering placeholderContinue when sessionless=false with populated session messages', () => {
    render(<ChatInput onSend={() => true} sessionless={false} />);

    const overlay = screen.getByText(chatInputZh.chatInput.placeholderContinue);
    expect(overlay.tagName).toBe('SPAN');
    expect(screen.queryByText(chatInputZh.chatInput.placeholderCode)).toBeNull();
  });
});
