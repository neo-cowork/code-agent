// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookTriggerEventData, Message } from '../../../src/shared/contract';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { applyConversationStreamEvent, type ConversationStreamState } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';
import { buildTurnExecutionClarityProjection } from '../../../src/renderer/utils/turnTimelineProjection';

const mocks = vi.hoisted(() => ({
  createForkFromReply: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    createForkFromReply: mocks.createForkFromReply,
    sendPrompt: vi.fn(),
  }),
}));

import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { languages } from '../../../src/renderer/i18n';

function completedTurn(status: TraceTurn['status'] = 'completed'): TraceTurn {
  return {
    turnId: 'turn-2',
    turnNumber: 2,
    status,
    startTime: 1_000,
    endTime: status === 'completed' ? 2_000 : undefined,
    nodes: [
      { id: 'u2', type: 'user', content: '第二问', timestamp: 1_000 },
      {
        id: 'a2-text',
        messageId: 'a2',
        type: 'assistant_text',
        content: '第二答',
        timestamp: 2_000,
        feedbackEligible: true,
      },
    ],
  } as TraceTurn;
}

describe('TurnCard Fork reply action', () => {
  beforeEach(() => {
    mocks.createForkFromReply.mockReset();
    mocks.createForkFromReply.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('forks a completed assistant reply with shared_current on a single click, anchored to the persisted assistant message', async () => {
    render(<TurnCard turn={completedTurn()} sessionId="source-session" />);

    fireEvent.click(screen.getByRole('button', { name: '从这条回复创建分支' }));

    await waitFor(() => expect(mocks.createForkFromReply).toHaveBeenCalledWith('a2', 'shared_current'));
  });

  it.each(['background delivery', 'plain follow-up', 'reply with Hooks'] as const)(
    'forks a live %s using the persisted assistant ID',
    async (scenario) => {
      const sessionId = 'source-session';
      const turnId = 'live-turn';
      const persistedId = 'persisted-reply';
      let messages: Message[] = [{ id: 'question', role: 'user', content: 'Introduce Example Domain', timestamp: 100 }];
      const state: ConversationStreamState = {
        currentTurnMessageId: null,
        committedAssistantMessageIds: new Set(),
        lastDeltaSeqByTurn: new Map(),
        segmentRedirectByTurn: new Map(),
      };
      let now = 120;
      const actions = {
        getMessages: () => messages,
        addMessage: (message: Message) => { messages = [...messages, message]; },
        updateMessage: (id: string, updates: Partial<Message>) => {
          messages = messages.map((message) => message.id === id ? { ...message, ...updates } : message);
        },
        setMessages: (next: Message[]) => { messages = next; },
        queueUpdate: vi.fn(),
        now: () => now,
      };
      const emit = (event: Parameters<typeof applyConversationStreamEvent>[0]) => {
        applyConversationStreamEvent(event, state, actions);
      };
      if (scenario === 'background delivery') {
        emit({ type: 'message', data: {
          id: 'session-task-result-report',
          role: 'system',
          content: '[任务结果] 网页截图｜已完成｜截图和幻灯片已完成',
          timestamp: 110,
          metadata: { backgroundTaskResult: {
            source: 'agent-result', taskId: 'task', shortName: '网页截图', status: 'completed', summary: '截图和幻灯片已完成',
          } },
        } });
      } else if (scenario === 'plain follow-up') {
        messages.push({ id: 'prior-delivery', role: 'assistant', content: 'The slides are ready.', timestamp: 105 });
        messages.push({ id: 'follow-up', role: 'user', content: 'Give me a mnemonic', timestamp: 110 });
      }
      emit({ type: 'turn_start', data: { turnId, iteration: 1 } });
      emit({ type: 'message_delta', data: {
        role: 'assistant', path: 'content', op: 'replace', text: 'Example Domain is reserved for examples.',
        turnId, messageId: turnId, deltaSeq: 1,
      } });
      now = 140;
      emit({ type: 'message', data: {
        id: persistedId, role: 'assistant', timestamp: now, content: 'Example Domain is reserved for examples.',
        metadata: { correlation: { turnId, traceId: 'run-trace' } },
      } });
      emit({ type: 'message_snapshot', data: {
        role: 'assistant', turnId, messageId: persistedId, content: 'Example Domain is reserved for examples.',
      } });
      emit({ type: 'turn_end', data: { turnId } });

      const hookEvents: HookTriggerEventData[] = scenario === 'reply with Hooks' ? [{
        event: 'Stop', action: 'allow', durationMs: 4, hookCount: 1, modified: false,
        hookType: 'observer', sources: ['global'], timestamp: 145, turnId,
      }] : [];
      function LiveReply() {
        const projection = buildTurnExecutionClarityProjection({
          projection: useTurnProjection(messages, sessionId, false),
          capabilities: { skills: [], connectors: [], mcpServers: [] },
          launchRequests: [], swarmEvents: [], routingEvents: [], hookEvents,
          hookCopy: languages.zh.turnHooks,
        });
        const turn = projection.turns.at(-1)!;
        if (hookEvents.length) {
          expect(turn.nodes.some((node) => node.turnTimeline?.kind === 'hook_activity')).toBe(true);
        }
        return <TurnCard turn={turn} sessionId={sessionId} />;
      }
      render(<LiveReply />);
      fireEvent.click(screen.getByRole('button', { name: '从这条回复创建分支' }));

      await waitFor(() => expect(mocks.createForkFromReply).toHaveBeenCalledWith(persistedId, 'shared_current'));
      expect(messages.some((message) => message.id === turnId)).toBe(false);
    },
  );

  it('keeps the Fork action visible but disabled while the source session is processing', () => {
    render(
      <TurnCard
        turn={completedTurn()}
        sessionId="source-session"
        isSessionProcessing={true}
      />,
    );

    const button = screen.getByRole('button', { name: '从这条回复创建分支' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(mocks.createForkFromReply).not.toHaveBeenCalled();
  });

  it('does not offer Fork before the assistant reply is completed', () => {
    render(<TurnCard turn={completedTurn('streaming')} sessionId="source-session" />);

    expect(screen.queryByRole('button', { name: '从这条回复创建分支' })).toBeNull();
  });

  it('places compact source context immediately before the first user message', () => {
    render(
      <TurnCard
        turn={completedTurn()}
        sessionId="source-session"
        beforeUserMessage={<div data-testid="fork-source-hint">由此分支</div>}
      />,
    );

    const hint = screen.getByTestId('fork-source-hint');
    const userMessage = screen.getByText('第二问');
    expect(hint.compareDocumentPosition(userMessage) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });
});
