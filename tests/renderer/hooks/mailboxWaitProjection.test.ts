// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, MessageMetadata } from '../../../src/shared/contract';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const WAIT_ID = 'mail-wait-2f91d105-6fa5-4c64-8312-05bd8cb24dc9';
const REPLY_TEXT = 'The venue costs $480 for a half day. We can host your workshop on January 19 or January 26, 2027.';
const SUMMARY = 'Half day is $480. Open dates: January 19 or January 26, 2027.';

// Row shape written by replyContinuation.ts: a user-role turn input, not is_meta.
const reply: Message = {
  id: `${WAIT_ID}-reply`,
  role: 'user',
  content: 'Reply received',
  timestamp: 40,
  metadata: {
    memoryTainted: true,
    relayedInput: { source: 'mailbox-reply', taskId: `${WAIT_ID}-reply` },
    mailboxWait: { kind: 'reply', id: WAIT_ID, sender: 'ada@venue.internal', text: REPLY_TEXT },
  },
};

function relayed(id: string, timestamp: number, metadata: MessageMetadata): Message {
  return { id, role: 'user', content: `internal ${id}`, timestamp, metadata };
}

const history: Message[] = [
  { id: 'ask', role: 'user', timestamp: 10, content: 'Email the venue for the price and available dates.' },
  { id: 'sent', role: 'assistant', timestamp: 20, content: 'The email is on its way.' },
  { id: `${WAIT_ID}-waiting`, role: 'assistant', timestamp: 30, isMeta: true, content: 'Waiting for a reply', metadata: { mailboxWait: { kind: 'waiting', id: WAIT_ID } } },
  reply,
  { id: 'summary', role: 'assistant', timestamp: 50, content: SUMMARY },
];

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('mailbox receipts on session reload', () => {
  it.each(['stopped', 'expired'] as const)('replaces only the %s wait', (kind) => {
    const messages: Message[] = [
      { id: 'one-waiting', role: 'assistant', timestamp: 1, isMeta: true, content: 'Waiting', metadata: { mailboxWait: { id: 'one', kind: 'waiting' } } },
      { id: 'two-waiting', role: 'assistant', timestamp: 2, isMeta: true, content: 'Waiting', metadata: { mailboxWait: { id: 'two', kind: 'waiting' } } },
      { id: 'one-ended', role: 'assistant', timestamp: 3, isMeta: true, content: 'Ended', metadata: { mailboxWait: { id: 'one', kind } } },
    ];
    const { turns } = projectTurns(messages, 'inquiry', false);
    expect(turns.flatMap(turn => turn.nodes.map(node => node.metadata?.mailboxWait))).toEqual([
      { id: 'two', kind: 'waiting' }, { id: 'one', kind },
    ]);
  });

  it('shows the persisted user-role reply ahead of its summary in a turn of its own', () => {
    const { turns } = projectTurns(history, 'inquiry', false);
    expect(turns.map((turn) => turn.nodes.map((node) => node.messageId))).toEqual([
      ['ask', 'sent'],
      [reply.id, 'summary'],
    ]);
    // TurnCard keeps the user node outside the fold, so tool steps cannot hide the reply.
    expect(turns[1].nodes[0]).toMatchObject({ type: 'user', metadata: { mailboxWait: reply.metadata?.mailboxWait } });
  });

  it('marks the reply turn active while the reply is being handled', () => {
    const projection = projectTurns(history.slice(0, 4), 'inquiry', true);
    expect(projection.turns[projection.activeTurnIndex].nodes[0].messageId).toBe(reply.id);
  });

  it.each([
    ['en', 'Reply from'],
    ['zh', '回复来自'],
  ] as const)('renders one %s sender card with the original text after a repeated delivery', (language, label) => {
    useAppStore.setState({ language });
    // The live broadcast and the reloaded transcript can both carry the same reply.
    const { turns } = projectTurns([...history.slice(0, 4), { ...reply }, history[4]], 'inquiry', false);
    render(React.createElement(React.Fragment, null, turns.flatMap((turn) => turn.nodes)
      .map((node, index) => React.createElement(TraceNodeRenderer, { key: index, node }))));

    const card = within(screen.getByTestId('mailbox-wait-reply'));
    expect(card.getByText(`${label} ada@venue.internal`)).toBeTruthy();
    expect(card.getByText(REPLY_TEXT)).toBeTruthy();
    expect(screen.getAllByText(SUMMARY)).toHaveLength(1);
    expect(screen.queryByTestId('mailbox-waiting')).toBeNull();
    // The stored transcript line follows the host language, so it never reaches the page.
    expect(screen.queryByText('Reply received')).toBeNull();
  });

  it('keeps unrelated internal inputs hidden', () => {
    const { turns } = projectTurns([
      ...history,
      relayed('delegated', 60, { relayedInput: { source: 'delegated-task', taskId: 'task-1' } }),
      relayed('wake', 61, { relayedInput: { source: 'background-wake', taskId: 'task-1' } }),
      relayed('reply-without-receipt', 62, { relayedInput: { source: 'mailbox-reply', taskId: `${WAIT_ID}-reply` } }),
      relayed('receipt-on-other-input', 63, {
        relayedInput: { source: 'delegated-task', taskId: 'task-2' },
        mailboxWait: { kind: 'reply', id: 'mail-wait-other', sender: 'ada@venue.internal', text: REPLY_TEXT },
      }),
    ], 'inquiry', false);
    expect(turns.flatMap((turn) => turn.nodes.map((node) => node.messageId))).toEqual(['ask', 'sent', reply.id, 'summary']);
  });
});
