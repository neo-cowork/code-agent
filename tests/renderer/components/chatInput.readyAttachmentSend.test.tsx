// @vitest-environment jsdom
//
// FB-2031 回归守卫：附件条已就绪（上传结束、内联 chip 已挂载）后逐键打字、普通发送，
// 提交的 envelope 必须带着这个附件（含文本内容与路径）。每敲一个键都会触发 input 事件，
// 事件里的 chip 对账（handleInlineChipsChanged）不得把没被用户删除的附件清掉。

import React, { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const toastSpy = vi.hoisted(() => ({
  warning: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  show: vi.fn(),
}));

vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: toastSpy }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: zh, language: 'zh' }),
}));

import { ChatInput, type ChatInputHandle } from '../../../src/renderer/components/features/chat/ChatInput';
import ipcService from '../../../src/renderer/services/ipcService';
import { useBundledCapabilityStore } from '../../../src/renderer/stores/bundledCapabilityStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const realCreateSession = useSessionStore.getState().createSession;
const FILE_TEXT = 'Weekly sync\nAction items\n1. Ada: collect repro steps\n';
const FILE_PATH = '/tmp/neo-dogfood-w47-attach.txt';
const REQUEST = 'I uploaded the meeting minutes, list the action items';

function makeSession(id: string): SessionWithMeta {
  return {
    id,
    title: id,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    createdAt: 1,
    updatedAt: 1,
    messageCount: 1,
    turnCount: 1,
  } as SessionWithMeta;
}

function pickFile(container: HTMLElement, file: File): void {
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!fileInput) throw new Error('file input not found');
  Object.defineProperty(fileInput, 'files', { value: [file] });
  fireEvent.change(fileInput);
}

/** 逐键打字：每个字符一次文本节点追加 + input 事件，保住已有 chip 挂载点 */
function typeKeyByKey(text: string): void {
  const editor = screen.getByTestId('chat-composer-textarea');
  for (const ch of text) {
    act(() => {
      editor.appendChild(document.createTextNode(ch));
      fireEvent.input(editor);
    });
  }
}

beforeEach(() => {
  useBundledCapabilityStore.setState({
    installed: { 'builtin.voice-live': false, 'builtin.voice-input': false },
    states: [],
    loaded: true,
    error: null,
  });
  useSessionStore.setState({
    sessions: [makeSession('session-ready-attach')],
    currentSessionId: 'session-ready-attach',
    messages: [],
    createSession: realCreateSession,
  });
  vi.spyOn(ipcService, 'getPathForFile').mockImplementation(() => Promise.resolve(FILE_PATH));
  const realInvokeDomain = ipcService.invokeDomain.bind(ipcService);
  vi.spyOn(ipcService, 'invokeDomain').mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') return Promise.resolve([]);
    return realInvokeDomain(domain, action);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [], createSession: realCreateSession });
});

describe('就绪附件 + 打字 + 普通发送（FB-2031）', () => {
  it('chip 已挂载、上传已结束，逐键打字后点发送，envelope 带着文本附件的内容与路径', async () => {
    const onSend = vi.fn(async (_envelope: ConversationEnvelope) => true);
    const ref = createRef<ChatInputHandle>();
    const { container } = render(<ChatInput ref={ref} onSend={onSend} />);

    pickFile(container, new File([FILE_TEXT], 'neo-dogfood-w47-attach.txt', { type: 'text/plain' }));
    await waitFor(() => expect(container.querySelector('[data-inline-chip="file"]')).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('composer-upload-status')).toBeNull());

    typeKeyByKey(REQUEST);
    expect(container.querySelector('[data-inline-chip="file"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const envelope = onSend.mock.calls[0][0];
    expect(envelope.content).toBe(REQUEST);
    expect(envelope.attachments).toHaveLength(1);
    expect(envelope.attachments![0]!.name).toBe('neo-dogfood-w47-attach.txt');
    expect(envelope.attachments![0]!.path).toBe(FILE_PATH);
    expect(envelope.attachments![0]!.data).toContain('Action items');
  });
});
