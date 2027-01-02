// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, ToolCall } from '@shared/contract';
import { CONNECTOR_EXIT_PREFIX, CONNECTOR_RECONNECT_ZH } from '@shared/i18n/connectorReconnect';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { buildToolCapabilityViews } from '../../../src/renderer/utils/runWorkbenchProjection';
import { buildToolErrorActions } from '../../../src/renderer/utils/toolExecutionPresentation';

const originalLanguage = useAppStore.getState().language;
afterEach(() => {
  cleanup();
  useAppStore.setState({ language: originalLanguage });
});

const instructions = /complete user-facing answer|Translate only|shell commands or background execution/;
const wrapped = (text: string) => `${CONNECTOR_EXIT_PREFIX}${text}” Translate only that sentence for another user language (navigation: Capability Hub > Connectors). Wait for the user to connect it before trying again; connector authorization cannot be replaced with shell commands or background execution.`;

function history(name: string, result: NonNullable<ToolCall['result']>, separate = false): Message[] {
  const call: ToolCall = { id: 'c', name, arguments: name === 'reminders' ? { action: 'list_reminders' } : {} };
  const rows: Message[] = [
    { id: 'u', role: 'user', content: 'Today?', timestamp: 1 },
    { id: 'a', role: 'assistant', content: '', timestamp: 2, toolCalls: [call] },
  ];
  if (separate) rows.push({ id: 't', role: 'tool', content: '', timestamp: 3, toolResults: [result] });
  else call.result = result;
  return rows;
}

function show(rows: Message[], language: 'zh' | 'en') {
  useAppStore.setState({ language });
  const messages = hydrateToolCallResults(rows);
  const projection = projectTurns(messages, 'session', false);
  const { container } = render(<TurnCard turn={projection.turns[0]} defaultExpanded />);
  return { container, projection, call: messages[1].toolCalls![0] };
}

function expand(container: HTMLElement) {
  for (let i = 0; i < 10; i++) {
    const button = container.querySelector('[aria-expanded="false"]');
    if (!button) return;
    fireEvent.click(button);
  }
  throw new Error('Disclosures did not finish opening');
}

describe.each(['zh', 'en'] as const)('%s', (language) => {
  const t = languages[language];
  describe.each(['embedded', 'separate'])('stored %s', (shape) => {
    it.each([
      ['reminders', 'NOT_INITIALIZED', 'reminders'],
      ['reminders', 'not_authorized', 'remindersDenied'],
      ['calendar', 'NOT_INITIALIZED', 'calendar'],
      ['mail', 'not_authorized', 'mail'],
    ] as const)('%s %s', (name, code, key) => {
      const sentence = name === 'mail'
        ? 'Mail 未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制 Mail，然后重试。'
        : CONNECTOR_RECONNECT_ZH[key];
      const result = { toolCallId: 'c', success: false, metadata: { code }, error: wrapped(sentence) };
      const { container, projection, call } = show(history(name, result, shape === 'separate'), language);
      expand(container);
      expect(container.textContent).not.toMatch(instructions);
      expect(screen.getByTestId('tool-error-copy')).toBeTruthy();
      if (name === 'mail') {
        expect(call.result?.userMessage).toBeUndefined();
        expect(call.result?.error).toBe(sentence);
        const headline = t.toolStepHumanize.connectorFailureCodes.not_authorized.mail;
        expect(container.textContent).toContain(headline.summary);
        expect(container.textContent).toContain(headline.detail);
      } else {
        expect(container.textContent).toContain(t.toolErrors.connectorReconnect[key]);
        expect(screen.queryByTestId('tool-raw-error-toggle')).toBeNull();
      }
      expect(buildToolErrorActions(call, 'a', t).errorText).toBe(sentence);
      const reason = buildToolCapabilityViews(projection)[0].blockedReason;
      expect(reason).toBeTruthy();
      expect(reason).not.toMatch(instructions);
      expect(result.error).toBe(wrapped(sentence));
      expect(result).not.toHaveProperty('userMessage');
    });
  });

  describe.each([true, false])('success=%s', (success) => {
    it.each(['delegate_task', 'task_status', 'reminders', 'Bash', 'ToolSearch'])('%s title', (name) => {
      const result = { toolCallId: 'c', success, ...(success ? { output: 'OK' } : { error: 'exit 1' }) };
      const { container } = show(history(name, result), language);
      const raw = /delegate_task|task_status|reminders|Bash|ToolSearch/;
      expect(container.textContent).not.toMatch(raw);
      expand(container);
      const row = screen.queryByTestId(`tool-call-row-${name}`);
      if (name === 'ToolSearch') expect(row).toBeNull();
      else {
        expect(row?.textContent).toBeTruthy();
        expect(row?.textContent).not.toMatch(raw);
      }
    });
  });
});

it('keeps ordinary raw errors accessible', () => {
  const { container } = show(history('Bash', { toolCallId: 'c', success: false, error: 'exit 1' }), 'en');
  expand(container);
  expect(screen.getByTestId('tool-raw-error-content').textContent).toBe('exit 1');
  const toggle = screen.getByTestId('tool-raw-error-toggle');
  fireEvent.click(toggle);
  expect(toggle.textContent).toContain('View original error');
});

it('preserves existing messages, successes and malformed or unrelated errors by identity', () => {
  const failure = { toolCallId: 'c', success: false, error: wrapped('old') };
  for (const result of [
    { ...failure, userMessage: 'current' },
    { ...failure, success: true },
    { ...failure, error: `${CONNECTOR_EXIT_PREFIX}unfinished` },
    { ...failure, error: 'other ' + failure.error },
    { ...failure, error: wrapped('') },
  ]) {
    const rows = history('reminders', result);
    const hydrated = hydrateToolCallResults(rows);
    rows.forEach((row, i) => expect(hydrated[i]).toBe(row));
    expect(hydrated[1].toolCalls![0].result).toBe(result);
  }
});
