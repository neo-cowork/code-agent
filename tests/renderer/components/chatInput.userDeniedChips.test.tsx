// @vitest-environment jsdom
//
// N-FIX-SUGGESTION-BAR-AFTER-USER-DENY-NETWORK-RETRY：用户在确认卡上拒绝后，host 发来的
// suggestions_update 只带三个固定 id（source user_denied，text 为空），输入框上方的芯片按 id
// 取当前界面语言的文案；切换语言跟着换；不认识的 id 不上屏，也不把建议格占住。
// 入口：渲染整棵 ChatInput，往它注册的 agent:event 监听器投事件（与收线后补播同形）。

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import ipcService from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBundledCapabilityStore } from '../../../src/renderer/stores/bundledCapabilityStore';
import { useComposerNoticeStore } from '../../../src/renderer/stores/composerNoticeStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { USER_DENIED_SUGGESTION_IDS } from '../../../src/shared/constants/followUpSuggestions';

const SESSION = 'session-user-denied-chips';
const ZH_COPY = Object.values(zh.suggestionBar.userDenied);
const EN_COPY = Object.values(en.suggestionBar.userDenied);
const DENIED_EVENT_DATA = Object.values(USER_DENIED_SUGGESTION_IDS).map((id) => ({ id, text: '', source: 'user_denied' }));

type AgentEventListener = (event: { type: string; data: unknown; streamEpoch: string; sessionId: string; seq: number }) => void;

let agentEventListeners: AgentEventListener[] = [];

function pushSuggestions(data: unknown): void {
  const event = { type: 'suggestions_update', data, streamEpoch: 'http:test-epoch', sessionId: SESSION, seq: 300 };
  act(() => {
    for (const listener of agentEventListeners) listener(event);
  });
}

function chipButtons(): HTMLElement[] {
  return screen.queryAllByRole('button').filter((button) => [...ZH_COPY, ...EN_COPY].includes(button.textContent ?? ''));
}

beforeEach(() => {
  agentEventListeners = [];
  useAppStore.getState().setLanguage('zh');
  useBundledCapabilityStore.setState({
    installed: { 'builtin.voice-live': false, 'builtin.voice-input': false },
    states: [],
    loaded: true,
    error: null,
  });
  useSessionStore.setState({
    sessions: [{
      id: SESSION,
      title: SESSION,
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      createdAt: 1,
      updatedAt: 1,
      messageCount: 1,
      turnCount: 1,
      status: 'completed',
    } as SessionWithMeta],
    currentSessionId: SESSION,
    messages: [],
  });
  const invokeDomain = ipcService.invokeDomain.bind(ipcService);
  vi.spyOn(ipcService, 'invokeDomain').mockImplementation((domain, action, payload) => {
    if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') return Promise.resolve([]);
    return invokeDomain(domain, action, payload);
  });
  vi.spyOn(ipcService, 'on').mockImplementation((channel, callback) => {
    if (channel === IPC_CHANNELS.AGENT_EVENT) agentEventListeners.push(callback as AgentEventListener);
    return () => {};
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // 点芯片会把文字存成本会话草稿（localStorage）；不清掉，下一条用例的输入框一开就非空，芯片不显示
  window.localStorage.clear();
  useAppStore.getState().setLanguage('zh');
  useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
});

describe('拒绝审批后的三条固定建议芯片', () => {
  it('shows the zh copy for the three ids, then the en copy after switching language', () => {
    render(<ChatInput onSend={() => true} />);
    expect(agentEventListeners.length).toBeGreaterThan(0);

    pushSuggestions(DENIED_EVENT_DATA);

    expect(ZH_COPY).toEqual(['换个办法，不做刚才那一步', '跳过这一步，接着做剩下的', '我没同意，是因为：']);
    for (const text of ZH_COPY) expect(screen.getByText(text)).toBeTruthy();
    expect(chipButtons()).toHaveLength(3);

    act(() => {
      useAppStore.getState().setLanguage('en');
    });

    expect(EN_COPY).toEqual(['Try another way without that step', 'Skip that step and do the rest', 'I said no because: ']);
    for (const text of EN_COPY) expect(screen.getByText(text.trim())).toBeTruthy();
    for (const text of ZH_COPY) expect(screen.queryByText(text)).toBeNull();
    expect(chipButtons()).toHaveLength(3);
  });

  it('also takes the run-stream shape: a deny inside the foreground run sends the chips before the stream closes, wrapped as { items }', () => {
    render(<ChatInput onSend={() => true} />);

    // 直连轮响应流（attachSessionIdToAgentEventData）：数组载荷包成 { items, streamEpoch, sessionId, seq }
    pushSuggestions({ items: DENIED_EVENT_DATA, streamEpoch: 'http:test-epoch', sessionId: SESSION, seq: 12 });

    for (const text of ZH_COPY) expect(screen.getByText(text)).toBeTruthy();
    expect(chipButtons()).toHaveLength(3);
  });

  it('clicking a chip fills the composer with that sentence (as the user\'s own words)', () => {
    render(<ChatInput onSend={() => true} />);
    pushSuggestions(DENIED_EVENT_DATA);

    fireEvent.click(screen.getByText('我没同意，是因为：'));

    const editor = document.querySelector('[data-chat-input]');
    expect(editor?.textContent).toBe('我没同意，是因为：');
  });

  it('drops unknown user_denied ids and empty texts, even when an unknown id carries text', () => {
    render(<ChatInput onSend={() => true} />);

    pushSuggestions([
      ...DENIED_EVENT_DATA,
      { id: 'user-denied-check-network', text: '检查网络连接状态', source: 'user_denied' },
      { id: 'ctx-9', text: '', source: 'context' },
    ]);

    expect(screen.queryByText('检查网络连接状态')).toBeNull();
    expect(chipButtons()).toHaveLength(3);
  });

  it('an event with only unknown ids renders nothing and does not occupy the suggestion slot', () => {
    render(<ChatInput onSend={() => true} />);

    pushSuggestions([
      { id: 'user-denied-retry', text: '', source: 'user_denied' },
      { id: 'user-denied-check-network', text: '检查网络连接状态', source: 'user_denied' },
    ]);

    expect(screen.queryByText('检查网络连接状态')).toBeNull();
    expect(chipButtons()).toHaveLength(0);
    expect(useComposerNoticeStore.getState().slotActive['suggestion-bar']).not.toBe(true);
  });
});
