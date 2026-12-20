// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(async () => []), on: () => () => {}, invokeDomain: vi.fn(async () => null) },
}));
vi.mock('../../../src/renderer/hooks/useAgent', () => ({
  useAgent: () => ({ messages: useSessionStore((state) => state.messages), sendMessage: vi.fn(), cancel: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});
vi.mock('../../../src/renderer/components/features/chat/ChatInput', () => ({ ChatInput: () => null }));
vi.mock('../../../src/renderer/components/features/chat/TaskStatusBar', () => ({ TaskStatusBar: () => null }));
vi.mock('../../../src/renderer/components/features/chat/DecisionSlot', () => ({ DecisionSlot: () => null }));
vi.mock('../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionChatPanel', () => ({ SurfaceExecutionChatPanel: () => null }));
const scrollToIndexMock = vi.hoisted(() => vi.fn());
const autoscrollToBottomMock = vi.hoisted(() => vi.fn());
vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function MockVirtuoso(props: Record<string, any>, ref) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex: scrollToIndexMock, autoscrollToBottom: autoscrollToBottomMock }));
      return ReactModule.createElement(
        'div',
        { 'data-testid': 'virtuoso-scroller', ref: props.scrollerRef },
        props.data.map((turn: any, index: number) => ReactModule.createElement(
          ReactModule.Fragment,
          { key: turn.turnId },
          props.itemContent(props.firstItemIndex + index, turn),
        )),
      );
    }),
  };
});

import { ChatView } from '../../../src/renderer/components/ChatView';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSessionUIStore } from '../../../src/renderer/stores/sessionUIStore';

const session = useSessionStore.getState();
const ui = useSessionUIStore.getState();
const messages = ['first', 'target'].map((id, timestamp) => ({
  id, timestamp, role: 'user' as const, content: id + ' message',
}));
const search = () => screen.queryByPlaceholderText('搜索当前会话…');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSessionStore.setState(session, true);
  useSessionUIStore.setState(ui, true);
});

async function land(query: string, messageId?: string, empty = false) {
  vi.useFakeTimers();
  useSessionStore.setState({
    currentSessionId: 'source', messages: empty ? [] : messages, isLoading: false, isHydratingSession: false,
  });
  ui.setPendingSearchJump({ sessionId: 'source', query, messageId, createdAt: Date.now() });
  render(<ChatView />);
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  if (!empty) expect(screen.getByText('target message')).toBeTruthy();
}

it.each([
  ['unanchored', '', undefined],
  ['missing anchor', '', 'missing'],
  ['whitespace', '   ', undefined],
])('clears a %s jump without opening empty search', async (_, query, id) => {
  await land(query!, id);
  expect(search()).toBeNull();
  expect(useSessionUIStore.getState().pendingSearchJump).toBeNull();
});

it.each(['', 'target'])('highlights the anchored message for query "%s"', async (query) => {
  await land(query, 'target');
  expect(screen.getByText('target message').closest('[class~="bg-amber-500/5"]')).toBeTruthy();
  expect(useSessionUIStore.getState().pendingSearchJump).toBeNull();
});

it('opens seeded search on a cross-session miss', async () => {
  await land('weekly risks', 'missing');
  expect(search()).toHaveProperty('value', 'weekly risks');
  expect(useSessionUIStore.getState().pendingSearchJump).toBeNull();
});

it('discards an empty session jump before switching to another session', async () => {
  await land('', 'target', true);
  expect(useSessionUIStore.getState().pendingSearchJump).toBeNull();
  act(() => useSessionStore.setState({ currentSessionId: 'other', messages }));
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(screen.getByText('target message').closest('[class~="bg-amber-500/5"]')).toBeNull();
  expect(search()).toBeNull();
});
