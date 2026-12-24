// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const reply: Message = {
  id: 'mail-wait-1-reply',
  role: 'user',
  content: 'Reply received',
  timestamp: 10,
  metadata: {
    relayedInput: { source: 'mailbox-reply', taskId: 'mail-wait-1-reply' },
    mailboxWait: { kind: 'reply', id: 'mail-wait-1', sender: 'ada@venue.internal', text: 'The venue costs $480.' },
  },
};
const question: Message = { id: 'ask', role: 'user', content: 'Compare the two venues', timestamp: 10 };

function renderFailedTurn(message: Message) {
  useAppStore.setState({ language: 'en' });
  const [turn] = projectTurns([message], 'inquiry', false).turns;
  render(<TurnCard turn={{ ...turn, status: 'error' }} isLastTurn />);
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('TurnCard recovery after a mailbox reply', () => {
  it('offers retry for a question the user typed', () => {
    renderFailedTurn(question);
    expect(screen.getByTestId('turn-failure-retry-button')).toBeTruthy();
  });

  it('keeps the reply visible and never offers to resend its placeholder text', () => {
    renderFailedTurn(reply);
    expect(screen.getByTestId('mailbox-wait-reply').textContent).toContain('The venue costs $480.');
    expect(screen.getByTestId('turn-failure-continue-button')).toBeTruthy();
    expect(screen.queryByTestId('turn-failure-retry-button')).toBeNull();
  });
});
