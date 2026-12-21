// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wrapTicketsAsLinks } from '../../../src/renderer/components/features/chat/MessageBubble/filePathProcessor';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { MemberOutputMarkdown } from '../../../src/renderer/components/features/expert/MemberOutputMarkdown';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ticket boundaries', () => {
  it.each([
    'R7/AB-1234/45', 'T8/XY-7890/99', 'AB-1234/45', 'R7/AB-1234',
    '完整取件确认码 R7/AB-1234/45 和 T8/XY-7890/99，斜杠是码的一部分。',
    'BD-2026-088', 'X-BD-12', 'AB-12-CD', 'AB-12-c', '9BD-12', '-BD-12', 'aBD-12',
    '`BD-2026-088`', '`JIRA-42`', '```\nBD-2026-088 JIRA-42\n```',
    '[JIRA-42](https://example.com)', '`JIRA-42', 'JIRA-42`', 'UTC-8',
  ])('preserves %s', (input) => {
    expect(wrapTicketsAsLinks(input)).toBe(input);
  });

  it.each(['JIRA-42', 'JIRA-42.', 'JIRA-42,', '(JIRA-42)', '（JIRA-42）', 'JIRA-42，', 'JIRA-42。'])(
    'links the standalone key in %s', (input) => {
      expect(wrapTicketsAsLinks(input)).toBe(input.replace('JIRA-42', '[JIRA-42](!ticket)'));
    },
  );
});

const line = 'Confirmation Code: BD-2026-088, ticket JIRA-42.';
it.each([
  ['MessageContent', <MessageContent content={line} isStreaming={false} />],
  ['MemberOutputMarkdown', <MemberOutputMarkdown output={line} fallback="" />],
] as const)('%s keeps the confirmation code intact and copies only the ticket', async (_, component) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const view = render(component);
  const buttons = await view.findAllByRole('button', { name: 'JIRA-42' });
  expect(buttons).toHaveLength(1);
  expect(view.queryByRole('button', { name: 'BD-2026' })).toBeNull();
  expect(view.container.querySelector('p')?.textContent).toBe(line);
  fireEvent.click(buttons[0]);
  expect(writeText).toHaveBeenCalledExactlyOnceWith('JIRA-42');
});

it('MemberOutputMarkdown opts the final report into text selection and keeps the ticket a button', async () => {
  const view = render(<MemberOutputMarkdown output={line} fallback="" />);
  const [ticket] = await view.findAllByRole('button', { name: 'JIRA-42' });
  const paragraph = view.container.querySelector('p');
  expect(paragraph?.textContent).toBe(line);
  expect(paragraph?.closest('.select-text')).not.toBeNull();
  expect(ticket.tagName).toBe('BUTTON');
});

it('MessageContent preserves slash and hyphen codes and copies only standalone JIRA-42', async () => {
  const input = 'Codes R7/AB-1234/45, T8/XY-7890/99 and ABC-1234-5678; ticket JIRA-42.';
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const view = render(<MessageContent content={input} isStreaming={false} />);
  const ticket = await view.findByRole('button', { name: 'JIRA-42' });
  for (const name of ['AB-1234', 'XY-7890', 'ABC-1234']) {
    expect(view.queryByRole('button', { name })).toBeNull();
  }
  expect(view.container.querySelector('p')?.textContent).toBe(input);
  expect(ticket.title).toBe('点击复制 JIRA-42');
  fireEvent.click(ticket);
  expect(writeText).toHaveBeenCalledExactlyOnceWith('JIRA-42');
});
