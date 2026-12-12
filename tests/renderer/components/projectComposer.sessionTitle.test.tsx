// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import type { MessageAttachment } from '../../../src/shared/contract/message';
import { ProjectComposer } from '../../../src/renderer/components/features/projectSpace/ProjectComposer';

type Send = (envelope: ConversationEnvelope) => Promise<boolean>;

const mocks = vi.hoisted(() => ({
  onSend: vi.fn<Send>(),
  createSession: vi.fn().mockResolvedValue({ id: 'session-test' }),
  addMessage: vi.fn(),
  switchSession: vi.fn(),
  setPendingProjectChatSeed: vi.fn(),
}));

vi.mock('../../../src/renderer/components/features/chat/ChatInput', () => ({
  ChatInput: ({ onSend }: { onSend: Send }) => {
    mocks.onSend.mockImplementation(onSend);
    return null;
  },
}));
vi.mock('../../../src/renderer/components/features/chat/ChatInput/slashPickerModel', () => ({
  deriveSkillLibraryId: vi.fn(),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: { slashSelect: {} } }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: { getState: () => mocks },
}));
vi.mock('../../../src/renderer/stores/projectChatSeedStore', () => ({
  useProjectChatSeedStore: { getState: () => mocks },
}));
vi.mock('../../../src/renderer/stores/composerStore', () => ({
  useComposerStore: { getState: () => ({ activateScope: vi.fn() }) },
  spaceScopeKey: vi.fn(),
}));
vi.mock('../../../src/renderer/stores/skillStore', () => ({ useSkillStore: {} }));
vi.mock('../../../src/renderer/services/invokeSkillIPC', () => ({ invokeSkillIPCOrThrow: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function send(envelope: ConversationEnvelope) {
  render(<ProjectComposer project={null} />);
  await act(async () => {
    expect(await mocks.onSend(envelope)).toBe(true);
  });
  expect(mocks.createSession).toHaveBeenCalledTimes(1);
  return mocks.createSession.mock.calls[0][0];
}

describe('ProjectComposer session title', () => {
  const cap = 'x'.repeat(30);
  const splitPrefix = 'x'.repeat(28);

  it.each([
    ['English sentence', 'Summarize three weekly communications into one report for the team', 'Summarize three weekly…'],
    ['short first word', 'Use internationalizationconfiguration to prepare the report', 'Use…'],
    ['Chinese sentence', '整理本周三篇团队沟通记录，提炼关键决定并写成一份发给整个项目组的汇总报告', '整理本周三篇团队沟通记录…'],
    ['single token', 'x'.repeat(31), `${'x'.repeat(29)}…`],
    ['surrogate pair at the cut', `${splitPrefix}📝notes`, `${splitPrefix}…`],
    ['supplementary letters before a word boundary', `${'𐐀'.repeat(10)} weekly communications report`, `${'𐐀'.repeat(10)} weekly…`],
    ['short title', 'Weekly report', 'Weekly report'],
    ['exact UTF-16 cap', cap, cap],
  ])('sends a bounded title for %s', async (_label, content, expected) => {
    const title = await send({ content });
    expect(title).toBe(expected);
    expect(title.length).toBeLessThanOrEqual(30);
  });

  const attachment: MessageAttachment = {
    id: 'notes',
    type: 'file',
    category: 'text',
    name: 'Weekly communications notes for December.txt',
    size: 12,
    mimeType: 'text/plain',
    data: 'Meeting notes',
  };

  it.each([
    ['  Summarize three weekly communications into one report  ', 'Summarize three weekly…'],
    ['  ', 'Weekly communications notes…'],
  ])('preserves the full envelope when deriving a title from %j', async (content, expected) => {
    const envelope = { content, attachments: [attachment], clientMessageId: 'message-test' };
    expect(await send(envelope)).toBe(expected);
    expect(mocks.addMessage).toHaveBeenCalledWith(expect.objectContaining({
      content,
      attachments: envelope.attachments,
    }));
    expect(mocks.setPendingProjectChatSeed).toHaveBeenCalledWith({
      sessionId: 'session-test',
      envelope,
    });
  });
});
