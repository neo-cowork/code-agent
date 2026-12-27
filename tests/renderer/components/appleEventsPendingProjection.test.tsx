// @vitest-environment jsdom
// Production notice -> persisted messages -> real turn projection and chat rendering.
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Message, ToolResult } from '../../../src/shared/contract';

const mock = vi.hoisted(() => ({ language: 'en' as 'en' | 'zh', notices: [] as Message[], remindersDataPending: false }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[mock.language], language: mock.language }) };
});
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  // -1744: macOS has not been answered yet.
  resolveShellBridgeClientFromEnv: () => ({ post: async () => ({ code: -1744 }) }),
}));
vi.mock('../../../src/host/connectors/native/passiveAutomation', async (original) => ({
  ...await original<typeof import('../../../src/host/connectors/native/passiveAutomation')>(),
  isDataAccessPending: () => mock.remindersDataPending,
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => [],
    addMessageToSession: async (_id: string, notice: Message) => { mock.notices.push(notice); },
  }),
}));
vi.mock('../../../src/renderer/services/ipcService', async (original) => ({
  ...await original<typeof import('../../../src/renderer/services/ipcService')>(),
  invokeDomain: async (_domain: string, action: string) => action === 'getAvailability' ? { available: true } : { status: 'checked' },
}));

import { publishEnvAssistToolNotice } from '../../../src/host/permissions/envAssist/toolNotice';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';

const sessionId = 'permission-test-session';

async function renderNotice(toolName: string, code: string, extra: { metadata?: Record<string, unknown>; card?: boolean } = {}) {
  const result: ToolResult = { toolCallId: 'call-1', success: false, error: 'Permission blocked the action.', metadata: { code, ...extra.metadata } };
  await publishEnvAssistToolNotice({ toolName, result, sessionId, runId: 'permission-test-run', onEvent: () => undefined });
  if (extra.card === false) expect(result.metadata?.envAssist).toBeUndefined();
  else expect(result.metadata?.envAssist).toBeDefined();
  const messages: Message[] = [
    { id: 'request', role: 'user', timestamp: 1, content: 'Use the app' },
    { id: 'tool', role: 'assistant', timestamp: 2, content: '', toolCalls: [{ id: 'call-1', name: toolName, arguments: {}, result }] },
    ...mock.notices,
    { id: 'reply', role: 'assistant', timestamp: Date.now() + 1, content: 'The action did not happen.' },
  ];
  function Conversation() {
    return <>{useTurnProjection(messages, sessionId, false).turns.map((turn) => <TurnCard key={turn.turnId} turn={turn} sessionId={sessionId} />)}</>;
  }
  render(<Conversation />);
}

afterEach(() => { cleanup(); mock.notices.length = 0; mock.remindersDataPending = false; });

it.each([
  ['en', 'mail', 'Waiting for you to allow Mail', 'Allow Mail'],
  ['en', 'mail_draft', 'Waiting for you to allow Mail', 'Allow Mail'],
  ['en', 'reminders_create', 'Waiting for you to allow Reminders', 'Allow Reminders'],
  ['zh', 'mail', '等你允许访问邮件', '允许访问邮件'],
  ['zh', 'mail_draft', '等你允许访问邮件', '允许访问邮件'],
  ['zh', 'reminders_create', '等你允许访问提醒事项', '允许访问提醒事项'],
] as const)('%s %s shows both the waiting step and one permission card', async (language, toolName, copy, button) => {
  mock.language = language;
  await renderNotice(toolName, 'awaiting_permission');
  expect(screen.getAllByText(new RegExp(copy))).toHaveLength(1);
  expect(screen.getAllByTestId('env-assist-card')).toHaveLength(1);
  expect(await screen.findByRole('button', { name: button })).toBeDefined();
});

// The read-only lookup before write approval can meet the second system question, which the card cannot answer.
it.each([
  ['en', 'reminders_update', 'Waiting for you to allow Reminders'],
  ['en', 'reminders_delete', 'Waiting for you to allow Reminders'],
  ['zh', 'reminders_update', '等你允许访问提醒事项'],
  ['zh', 'reminders_delete', '等你允许访问提醒事项'],
] as const)('%s %s shows the waiting step without a permission card', async (language, toolName, copy) => {
  mock.language = language;
  mock.remindersDataPending = true;
  await renderNotice(toolName, 'awaiting_permission', { metadata: { connector: 'reminders', executionStarted: false }, card: false });
  expect(screen.getAllByText(new RegExp(copy))).toHaveLength(1);
  expect(screen.queryByTestId('env-assist-card')).toBeNull();
});

it('still drops the tool step for an ordinary denial with a grant card', async () => {
  mock.language = 'en';
  await renderNotice('mail', 'not_authorized');
  expect(screen.queryByText(/Mail is not authorized/)).toBeNull();
  expect(screen.getAllByTestId('env-assist-card')).toHaveLength(1);
  expect(await screen.findByRole('button', { name: 'Allow Mail' })).toBeDefined();
});
