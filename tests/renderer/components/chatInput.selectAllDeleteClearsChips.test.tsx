// @vitest-environment jsdom
// FB-3308（并入 FB-3317）：⌘A（或任何覆盖到 chip 的选区）后 Backspace / Delete / 剪切，内联附件 chip、
// skill chip、资料库 chip 跟文字一起清掉——发送键回到不可用，下一条草稿不再带旧附件 / skill；
// 紧接着的 ⌘Z 把文字与 chip 一起还原。⌘A + 粘贴（对照）照旧保留 chip（#3819 / #3830）；
// 选区没覆盖到的 chip 不动。全程走真实 ChatInput。
// jsdom 没有原生编辑与撤销栈：按浏览器顺序派发 beforeinput → 改 DOM → input；
// ⌘Z 时把删掉的原节点放回原位（Chromium / WebKit 原生撤销的实测行为，见 FB-3308 证据档探针）。
import React, { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageAttachment } from '../../../src/shared/contract';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import type { AgentListEntry } from '../../../src/shared/contract/agentRegistry';
import type { LibraryItem } from '../../../src/shared/contract/library';
import type { InlineChipsEdit } from '../../../src/renderer/components/features/chat/ChatInput/InputArea';
import { zh } from '../../../src/renderer/i18n/zh';

const mocks = vi.hoisted(() => ({
  listLibraryItems: vi.fn(),
  getSessionPin: vi.fn(),
  setSessionPin: vi.fn(),
  // 路径证明：真实 ChatInput 经 InputArea.onInlineChipsEdited 回报的每次编辑
  inlineChipsEdited: vi.fn(),
}));

vi.mock('../../../src/renderer/hooks/useToast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/hooks/useToast')>()),
  toast: { show: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: zh, language: 'zh' }) }));
vi.mock('../../../src/renderer/services/libraryClient', () => ({
  listLibraryItems: mocks.listLibraryItems,
  getSessionPin: mocks.getSessionPin,
  setSessionPin: mocks.setSessionPin,
}));
vi.mock('../../../src/renderer/services/projectClient', () => ({
  listProjects: vi.fn().mockResolvedValue([]),
  getProjectArtifacts: vi.fn().mockResolvedValue([]),
}));
// 真实 hook 原样运行，只在它交给 InputArea 的回调上挂一个记录器
vi.mock('../../../src/renderer/components/features/chat/ChatInput/useSelectionChipDelete', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/components/features/chat/ChatInput/useSelectionChipDelete')>();
  return {
    useSelectionChipDelete: (params: Parameters<typeof actual.useSelectionChipDelete>[0]) => {
      const api = actual.useSelectionChipDelete(params);
      return {
        ...api,
        handleInlineChipsEdited: (edit: InlineChipsEdit, text: string) => {
          mocks.inlineChipsEdited(edit);
          api.handleInlineChipsEdited(edit, text);
        },
      };
    },
  };
});

import { ChatInput, type ChatInputHandle } from '../../../src/renderer/components/features/chat/ChatInput';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { composerDraftStorageKey, readComposerDraft } from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const SESSION_ID = 'session-fb3308';
const OTHER_SESSION_ID = 'session-other';
const FILE: MessageAttachment = {
  id: 'att-notes', type: 'file', category: 'text', name: 'meeting-notes.txt',
  size: 40, mimeType: 'text/plain', data: 'Ship the fix on Friday; Mia owns the QA pass.',
};
const FILE_KEY = `file:${FILE.id}`;
const SKILL_ID = 'meeting-summary';
const SKILL_LABEL = '整理会议纪要';
const SKILL_KEY = `skill:${SKILL_ID}`;
const LIB_ITEM_ID = 'lib-weekly';
const LIB_ITEM_TITLE = '本周周报模板';
const DRAFT = 'Summarize the attached notes into three bullets';
const NEW_DRAFT = 'List the open action items only';
const REMOVE_FILE = zh.chatInput.attachRemoveAria.replace('{name}', FILE.name);

function session(id: string): SessionWithMeta {
  return { id, title: '周会整理', projectId: 'proj-1', modelConfig: {}, createdAt: 1, updatedAt: 1, messageCount: 0 } as unknown as SessionWithMeta;
}

function libraryItem(id: string, title: string): LibraryItem {
  return { id, projectId: 'proj-1', title, kind: 'upload', pathOrUri: `/lib/${id}.md`, tags: [], createdAt: 0, updatedAt: 0 };
}

let hostPinIds: string[] = [];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.clear();
  useSessionStore.setState({ currentSessionId: SESSION_ID, sessions: [session(SESSION_ID), session(OTHER_SESSION_ID)] });
  useAppStore.setState({ workingDirectory: null });
  useComposerStore.setState({
    selectedSkillIds: [],
    selectedConnectorIds: [],
    selectedMcpServerIds: [],
    turnCapabilityScopeMode: 'auto',
    pendingPinItemIds: [],
    pendingCommand: null,
  });
  mocks.inlineChipsEdited.mockReset();
  // 资料库 pin 真源在 host：getSessionPin / setSessionPin 共用同一份状态
  hostPinIds = [];
  mocks.listLibraryItems.mockResolvedValue([libraryItem(LIB_ITEM_ID, LIB_ITEM_TITLE)]);
  mocks.getSessionPin.mockReset();
  mocks.getSessionPin.mockImplementation(async (sessionId: string) => ({ sessionId, itemIds: [...hostPinIds] }));
  mocks.setSessionPin.mockReset();
  mocks.setSessionPin.mockImplementation(async (sessionId: string, itemIds: string[]) => {
    hostPinIds = [...itemIds];
    return { sessionId, itemIds };
  });
  (window as { domainAPI?: unknown }).domainAPI = {
    invoke: vi.fn().mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') {
        return Promise.resolve({
          success: true,
          data: {
            generatedAt: 0, roots: [], nodes: [],
            summary: { total: 0, running: 0, completed: 0, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
          },
        });
      }
      if (domain === IPC_DOMAINS.DESKTOP && action === 'getManagedBrowserSession') {
        return Promise.resolve({ success: true, data: { running: false, sessionId: null } });
      }
      if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') {
        return Promise.resolve({ success: true, data: [] });
      }
      return Promise.resolve({ success: false, error: { code: 'NOT_MOCKED', message: 'not mocked in test' } });
    }),
  };
});

afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: [], currentSessionId: null });
});

function editor(): HTMLElement { return screen.getByTestId('chat-composer-textarea'); }
function chipMounts(prefix: string): HTMLElement[] {
  return Array.from(editor().querySelectorAll<HTMLElement>(`[data-composer-chip-key^="${prefix}"]`));
}
// 注意 [attr^=""] 永不命中：「全部挂载点」单独走无前缀选择器
function allChipMounts(): HTMLElement[] {
  return Array.from(editor().querySelectorAll<HTMLElement>('[data-composer-chip-key]'));
}
function plainText(): string { return editor().getAttribute('data-plain-text') ?? ''; }
function sendDisabled(): boolean {
  return (screen.getByRole('button', { name: zh.chatInput.sendAria }) as HTMLButtonElement).disabled;
}

function renderComposer() {
  const onSend = vi.fn<(envelope: ConversationEnvelope) => Promise<boolean>>().mockResolvedValue(true);
  const ref = createRef<ChatInputHandle>();
  render(<ChatInput ref={ref} onSend={onSend} />);
  return { onSend, ref };
}

/** 草稿 = 文字 + 内联 chip（附件经全局拖放入口 addAttachments；skill 经 slash 面板同一 store 动作）。 */
async function withDraft(chips: { file?: boolean; skill?: boolean; library?: boolean }) {
  if (chips.skill) act(() => { useComposerStore.getState().setSelectedSkillIds([SKILL_ID]); });
  if (chips.library) hostPinIds = [LIB_ITEM_ID];
  const ctx = renderComposer();
  if (chips.file) act(() => { ctx.ref.current!.addAttachments([FILE]); });
  if (chips.file) await waitFor(() => expect(chipMounts('file:')).toHaveLength(1));
  if (chips.skill) await waitFor(() => expect(chipMounts('skill:')).toHaveLength(1));
  if (chips.library) await waitFor(() => expect(chipMounts('library:')).toHaveLength(1));
  typeText(DRAFT, 'start');
  expect(plainText()).toBe(DRAFT);
  return ctx;
}

/** 模拟打字落定（文字放在开头 / 末尾），走 InputArea 的 input 事件链路。 */
function typeText(text: string, where: 'start' | 'end' = 'end') {
  const root = editor();
  fireEvent(root, new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
  const node = document.createTextNode(text);
  if (where === 'start') root.insertBefore(node, root.firstChild);
  else root.appendChild(node);
  fireEvent.input(root, { inputType: 'insertText', data: text });
}

function select(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function selectAll() {
  const range = document.createRange();
  range.selectNodeContents(editor());
  select(range);
}

/** 只框草稿开头那段文字（不含任何 chip）。 */
function selectLeadingText(length: number) {
  const textNode = Array.from(editor().childNodes).find((node) => node.nodeType === 3 && (node as Text).data.includes(DRAFT))!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, length);
  select(range);
}

/** 原生删除：beforeinput → 浏览器按选区删 DOM → input。返回删除前的子节点（⌘Z 时原样放回）。 */
function nativeDelete(inputType: string): ChildNode[] {
  const root = editor();
  const before = Array.from(root.childNodes);
  fireEvent(root, new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
  window.getSelection()!.getRangeAt(0).deleteContents();
  fireEvent.input(root, { inputType });
  return before;
}

/** 原生 ⌘Z / ⌘⇧Z：beforeinput → 浏览器改 DOM → input。 */
function nativeHistory(inputType: 'historyUndo' | 'historyRedo', mutate: () => void) {
  const root = editor();
  fireEvent.keyDown(root, { key: 'z', metaKey: true, shiftKey: inputType === 'historyRedo' });
  fireEvent(root, new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
  mutate();
  fireEvent.input(root, { inputType });
}

/** 浏览器撤销把删掉的原节点插回去，编辑区里已有的节点（如对账补的挂载点）不动——与 Chromium 实测一致。 */
function restoreNodes(nodes: ChildNode[]) {
  return () => editor().append(...nodes);
}

function paste(text: string) {
  fireEvent.paste(editor(), {
    clipboardData: { items: [], getData: (type: string) => (type === 'text/plain' ? text : '') },
  });
}

async function sendAndGetEnvelope(onSend: ReturnType<typeof renderComposer>['onSend']) {
  fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  return onSend.mock.calls[0][0];
}

describe('FB-3308 附件 chip：全选删除 / 剪切随文字一起清掉', () => {
  it.each([
    ['⌘A + Backspace', 'deleteContentBackward'],
    ['⌘A + Delete', 'deleteContentForward'],
    ['⌘A + 剪切', 'deleteByCut'],
  ])('%s：文字与附件 chip 一起清掉，发送键不可用；再输入一句发送，信封不带该附件', async (_label, inputType) => {
    const { onSend } = await withDraft({ file: true });
    expect(sendDisabled()).toBe(false);
    selectAll();
    if (inputType === 'deleteByCut') fireEvent.cut(editor());
    nativeDelete(inputType);
    // 路径证明：InputArea 的 beforeinput 删除分支算出被删 chip，经新回调交给 ChatInput
    expect(mocks.inlineChipsEdited).toHaveBeenCalledWith({ deletedBySelection: [FILE_KEY], historyUndo: false });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    expect(screen.queryByRole('button', { name: REMOVE_FILE })).toBeNull();
    expect(plainText()).toBe('');
    expect(sendDisabled()).toBe(true);
    typeText(NEW_DRAFT);
    await waitFor(() => expect(sendDisabled()).toBe(false));
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.content).toBe(NEW_DRAFT);
    expect(envelope.attachments ?? []).toEqual([]);
  });

  it('部分选区（只框文字、不含 chip）+ Backspace：文字删掉一段，附件 chip 保留并随信封发出', async () => {
    const { onSend } = await withDraft({ file: true });
    selectLeadingText('Summarize '.length);
    nativeDelete('deleteContentBackward');
    expect(mocks.inlineChipsEdited).toHaveBeenLastCalledWith({ deletedBySelection: [], historyUndo: false });
    expect(plainText()).toBe(DRAFT.slice('Summarize '.length));
    expect(chipMounts('file:')).toHaveLength(1);
    expect(screen.getByRole('button', { name: REMOVE_FILE })).toBeTruthy();
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });

  it('对照 ⌘A + 粘贴：文字被替换，附件 chip 保留并随信封发出', async () => {
    const { onSend } = await withDraft({ file: true });
    selectAll();
    paste(NEW_DRAFT);
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(1));
    expect(plainText()).toBe(NEW_DRAFT);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.content).toBe(NEW_DRAFT);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });

  it('紧接着 ⌘Z：文字与附件 chip 回到原位（同一挂载点），发送键恢复，信封带回附件', async () => {
    const { onSend } = await withDraft({ file: true });
    const originalMount = chipMounts('file:')[0];
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    nativeHistory('historyUndo', restoreNodes(removed));
    expect(mocks.inlineChipsEdited).toHaveBeenLastCalledWith({ deletedBySelection: [], historyUndo: true });
    await waitFor(() => expect(screen.getByRole('button', { name: REMOVE_FILE })).toBeTruthy());
    expect(chipMounts('file:')).toEqual([originalMount]);
    // 原位：草稿文字在前、chip 在后，与删除前一致
    expect(editor().textContent?.indexOf(DRAFT)).toBe(0);
    expect(plainText()).toBe(DRAFT);
    expect(sendDisabled()).toBe(false);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.content).toBe(DRAFT);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });
});

describe('FB-3308 skill chip：全选删除 / 剪切随文字一起清掉', () => {
  it.each([
    ['⌘A + Backspace', 'deleteContentBackward'],
    ['⌘A + 剪切', 'deleteByCut'],
  ])('%s：skill chip 消失，selectedSkillIds 清空，下一条信封不挂该 skill', async (_label, inputType) => {
    const { onSend } = await withDraft({ skill: true });
    selectAll();
    if (inputType === 'deleteByCut') fireEvent.cut(editor());
    nativeDelete(inputType);
    expect(mocks.inlineChipsEdited).toHaveBeenCalledWith({ deletedBySelection: [SKILL_KEY], historyUndo: false });
    await waitFor(() => expect(chipMounts('skill:')).toHaveLength(0));
    expect(screen.queryByRole('group', { name: SKILL_ID })).toBeNull();
    expect(screen.queryByRole('group', { name: SKILL_LABEL })).toBeNull();
    expect(useComposerStore.getState().selectedSkillIds).toEqual([]);
    expect(sendDisabled()).toBe(true);
    typeText(NEW_DRAFT);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.content).toBe(NEW_DRAFT);
    expect(envelope.context?.selectedSkillIds).toBeUndefined();
  });

  it('部分选区不含 skill chip：skill 保留并随信封发出', async () => {
    const { onSend } = await withDraft({ skill: true });
    selectLeadingText('Summarize '.length);
    nativeDelete('deleteContentBackward');
    expect(chipMounts('skill:')).toHaveLength(1);
    expect(useComposerStore.getState().selectedSkillIds).toEqual([SKILL_ID]);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toEqual([SKILL_ID]);
  });

  it('对照 ⌘A + 粘贴：skill chip 保留并随信封发出', async () => {
    const { onSend } = await withDraft({ skill: true });
    selectAll();
    paste(NEW_DRAFT);
    await waitFor(() => expect(chipMounts('skill:')).toHaveLength(1));
    expect(useComposerStore.getState().selectedSkillIds).toEqual([SKILL_ID]);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toEqual([SKILL_ID]);
  });

  it('紧接着 ⌘Z：skill 写回 selectedSkillIds，chip 回到原挂载点并随信封发出', async () => {
    const { onSend } = await withDraft({ skill: true, file: true });
    const originalMounts = [...chipMounts('skill:'), ...chipMounts('file:')];
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    expect(mocks.inlineChipsEdited).toHaveBeenCalledWith({ deletedBySelection: [SKILL_KEY, FILE_KEY], historyUndo: false });
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(screen.getByRole('group', { name: SKILL_LABEL })).toBeTruthy());
    expect(screen.queryByRole('group', { name: SKILL_ID })).toBeNull();
    expect(useComposerStore.getState().selectedSkillIds).toEqual([SKILL_ID]);
    expect([...chipMounts('skill:'), ...chipMounts('file:')]).toEqual(originalMounts);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toEqual([SKILL_ID]);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });
});

describe('FB-3308 资料库 chip：删除走 removeLibraryPin，⌘Z 经钉住路径补回', () => {
  it('⌘A + Backspace 移除本会话 pin；紧接着 ⌘Z 重新钉上，chip 回来', async () => {
    await withDraft({ library: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('library:')).toHaveLength(0));
    await waitFor(() => expect(mocks.setSessionPin).toHaveBeenLastCalledWith(SESSION_ID, []));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(mocks.setSessionPin).toHaveBeenLastCalledWith(SESSION_ID, [LIB_ITEM_ID]));
    await waitFor(() => expect(screen.getByRole('group', { name: LIB_ITEM_TITLE })).toBeTruthy());
    expect(chipMounts('library:')).toHaveLength(1);
  });

  it('删除写入还没落库就 ⌘Z：重新钉上排在删除之后（同一条 pin 队列），最终 pin 仍在', async () => {
    await withDraft({ library: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(mocks.setSessionPin).toHaveBeenLastCalledWith(SESSION_ID, [LIB_ITEM_ID]));
    expect(mocks.setSessionPin.mock.calls.map((call) => call[1])).toEqual([[], [LIB_ITEM_ID]]);
    expect(hostPinIds).toEqual([LIB_ITEM_ID]);
    await waitFor(() => expect(screen.getByRole('group', { name: LIB_ITEM_TITLE })).toBeTruthy());
  });
});

describe('FB-3308 撤销快照只留一步', () => {
  it('删除后先打字再 ⌘Z：浏览器撤销的是打字，旧附件不写回', async () => {
    const { onSend } = await withDraft({ file: true });
    selectAll();
    nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    typeText('Draft A');
    nativeHistory('historyUndo', () => {
      editor().replaceChildren(document.createTextNode('Draft'));
    });
    expect(plainText()).toBe('Draft');
    expect(chipMounts('file:')).toHaveLength(0);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments ?? []).toEqual([]);
  });

  it('部分删除后直接发送，再 ⌘Z：发送已作废快照，下一条草稿不带回被删附件', async () => {
    const { onSend } = await withDraft({ file: true });
    typeText(' then flag blockers');
    // 选区 = 开头草稿 + 附件 chip，不含末尾那句
    const root = editor();
    const tail = Array.from(root.childNodes).find((node) => node.nodeType === 3 && (node as Text).data === ' then flag blockers')!;
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEndBefore(tail);
    select(range);
    const before = Array.from(root.childNodes);
    nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    const first = await sendAndGetEnvelope(onSend);
    expect(first.content).toBe('then flag blockers');
    expect(first.attachments ?? []).toEqual([]);
    // 发送后浏览器撤销栈里仍有那次删除：⌘Z 把旧节点塞回，但附件不能回到新草稿
    nativeHistory('historyUndo', restoreNodes(before.filter((node) => node !== tail)));
    await waitFor(() => expect(plainText()).toBe(DRAFT));
    expect(screen.queryByRole('button', { name: REMOVE_FILE })).toBeNull();
    fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[1][0].attachments ?? []).toEqual([]);
  });

  it('删除后切换会话再 ⌘Z：上一会话的快照不写进新会话草稿', async () => {
    await withDraft({ file: true, skill: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    act(() => { useSessionStore.setState({ currentSessionId: OTHER_SESSION_ID }); });
    nativeHistory('historyUndo', restoreNodes(removed));
    expect(useComposerStore.getState().selectedSkillIds).toEqual([]);
    expect(screen.queryByRole('button', { name: REMOVE_FILE })).toBeNull();
    expect(screen.queryByRole('group', { name: SKILL_ID })).toBeNull();
    expect(screen.queryByRole('group', { name: SKILL_LABEL })).toBeNull();
  });

  it('⌘Z 后 ⌘⇧Z 重做：chip 再次随文字删掉；再 ⌘Z 又回来', async () => {
    await withDraft({ file: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(screen.getByRole('button', { name: REMOVE_FILE })).toBeTruthy());
    nativeHistory('historyRedo', () => editor().replaceChildren());
    expect(mocks.inlineChipsEdited).toHaveBeenLastCalledWith({ deletedBySelection: [FILE_KEY], historyUndo: false });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    expect(sendDisabled()).toBe(true);
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(screen.getByRole('button', { name: REMOVE_FILE })).toBeTruthy());
    expect(plainText()).toBe(DRAFT);
  });
});

describe('FB-3308 同类：光标折叠的删词 / 删到行首与部分选区撤销', () => {
  /** 原生删到行首（光标折叠）：beforeinput 带 getTargetRanges（jsdom 未实现，按浏览器形状补在事件实例上）。 */
  function nativeDeleteTarget(inputType: string, target: { start: [Node, number]; end: [Node, number] }) {
    const root = editor();
    const staticRange = new StaticRange({
      startContainer: target.start[0], startOffset: target.start[1],
      endContainer: target.end[0], endOffset: target.end[1],
    });
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'getTargetRanges', { value: () => [staticRange] });
    fireEvent(root, event);
    const range = document.createRange();
    range.setStart(...target.start);
    range.setEnd(...target.end);
    range.deleteContents();
    fireEvent.input(root, { inputType });
  }

  function collapseCaretAtEnd() {
    const range = document.createRange();
    range.selectNodeContents(editor());
    range.collapse(false);
    select(range);
  }

  it('光标在行尾 ⌘Backspace 删到行首：目标区间覆盖的 skill chip 一起删掉，信封不挂该 skill', async () => {
    const { onSend } = await withDraft({ skill: true });
    collapseCaretAtEnd();
    const root = editor();
    nativeDeleteTarget('deleteSoftLineBackward', { start: [root, 0], end: [root, root.childNodes.length] });
    expect(mocks.inlineChipsEdited).toHaveBeenLastCalledWith({ deletedBySelection: [SKILL_KEY], historyUndo: false });
    await waitFor(() => expect(chipMounts('skill:')).toHaveLength(0));
    expect(useComposerStore.getState().selectedSkillIds).toEqual([]);
    typeText(NEW_DRAFT);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toBeUndefined();
  });

  it('对照：目标区间只盖住文字（删一个词），skill chip 不动', async () => {
    const { onSend } = await withDraft({ skill: true });
    collapseCaretAtEnd();
    const textNode = Array.from(editor().childNodes).find((node) => node.nodeType === 3 && (node as Text).data.includes(DRAFT))!;
    nativeDeleteTarget('deleteWordBackward', { start: [textNode, 0], end: [textNode, 'Summarize '.length] });
    expect(mocks.inlineChipsEdited).toHaveBeenLastCalledWith({ deletedBySelection: [], historyUndo: false });
    expect(chipMounts('skill:')).toHaveLength(1);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toEqual([SKILL_ID]);
  });

  it('部分选区只删中间那个附件，⌘Z 后信封里的附件顺序与删除前一致', async () => {
    const files: MessageAttachment[] = ['agenda', 'minutes', 'actions'].map((name, index) => ({
      ...FILE, id: `att-${name}`, name: `${name}.txt`, size: 10 + index, data: `${name} body`,
    }));
    const { onSend, ref } = renderComposer();
    act(() => { ref.current!.addAttachments(files); });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(3));
    const root = editor();
    const middle = chipMounts('file:att-minutes')[0];
    const removed = [middle.previousSibling!, middle, middle.nextSibling!];
    const after = middle.nextSibling!.nextSibling;
    const range = document.createRange();
    range.setStartBefore(removed[0]);
    range.setEndAfter(removed[2]);
    select(range);
    nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(2));
    nativeHistory('historyUndo', () => removed.forEach((node) => root.insertBefore(node, after)));
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(3));
    typeText('Merge these into one summary');
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual(['att-agenda', 'att-minutes', 'att-actions']);
  });
});

describe('FB-3308 r1：删除后草稿有不经编辑区 input 的变更，一步撤销快照作废（PR#4238 I1）', () => {
  function attachmentsNamed(names: string[]): MessageAttachment[] {
    return names.map((name, index) => ({
      ...FILE, id: `att-${name}`, name: `${name}.txt`, size: 100 + index, data: `${name} body`,
    }));
  }

  /** 框选只删一颗附件 chip（连同两侧光标锚点）；返回 ⌘Z 时把原节点插回原位的函数。 */
  function deleteOneAttachmentChip(id: string): () => void {
    const root = editor();
    const mount = chipMounts(`file:${id}`)[0];
    const removed = [mount.previousSibling!, mount, mount.nextSibling!];
    const after = mount.nextSibling!.nextSibling;
    const range = document.createRange();
    range.setStartBefore(removed[0]);
    range.setEndAfter(removed[2]);
    select(range);
    nativeDelete('deleteContentBackward');
    return () => removed.forEach((node) => root.insertBefore(node, after));
  }

  it('删除后经全局拖放入口再加一个附件，再 ⌘Z：被删附件不写回、新附件保留、不留空挂载点', async () => {
    const files = attachmentsNamed(['agenda', 'minutes', 'actions']);
    const { onSend, ref } = renderComposer();
    act(() => { ref.current!.addAttachments(files); });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(3));
    const undoDom = deleteOneAttachmentChip('att-minutes');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(2));
    act(() => { ref.current!.addAttachments(attachmentsNamed(['budget'])); });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(3));
    nativeHistory('historyUndo', undoDom);
    await waitFor(() => expect(chipMounts('file:att-minutes')).toHaveLength(0));
    expect(chipMounts('file:')).toHaveLength(3);
    typeText('Compare the budget with the agenda');
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual(['att-agenda', 'att-actions', 'att-budget']);
  });

  it('评审原场景：附件已满 10 个，删一颗后「+」再加一颗再 ⌘Z：仍是 10 个（新加的在），被删的不写回，不截断任何条目', async () => {
    const names = Array.from({ length: 10 }, (_, index) => `notes-${index + 1}`);
    const { onSend, ref } = renderComposer();
    act(() => { ref.current!.addAttachments(attachmentsNamed(names)); });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(10));
    const undoDom = deleteOneAttachmentChip('att-notes-4');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(9));
    act(() => { ref.current!.addAttachments(attachmentsNamed(['budget'])); });
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(10));
    nativeHistory('historyUndo', undoDom);
    await waitFor(() => expect(chipMounts('file:att-notes-4')).toHaveLength(0));
    typeText('Summarize all of these');
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([
      ...names.filter((name) => name !== 'notes-4').map((name) => `att-${name}`), 'att-budget',
    ]);
  });

  it('删除 skill 后经「+」菜单同一 store 动作挂上另一个 skill，再 ⌘Z：被删 skill 不写回', async () => {
    const { onSend } = await withDraft({ skill: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('skill:')).toHaveLength(0));
    act(() => { useComposerStore.getState().setSelectedSkillIds(['data-cleaning']); });
    await waitFor(() => expect(chipMounts('skill:data-cleaning')).toHaveLength(1));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(chipMounts(SKILL_KEY)).toHaveLength(0));
    expect(useComposerStore.getState().selectedSkillIds).toEqual(['data-cleaning']);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.context?.selectedSkillIds).toEqual(['data-cleaning']);
  });

  it('删除后文字被编辑区外改写（欢迎页示例卡追加模板），再 ⌘Z：被删附件不写回', async () => {
    const { onSend, ref } = await withDraft({ file: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    act(() => { ref.current!.appendDraftPrompt('Write up meeting minutes'); });
    await waitFor(() => expect(plainText()).toBe('Write up meeting minutes'));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments ?? []).toEqual([]);
  });

  it('删除后点 × 移除另一颗 chip，再 ⌘Z：被删附件不写回', async () => {
    const { onSend } = await withDraft({ file: true, skill: true });
    const fileMount = chipMounts('file:')[0];
    const removed = [fileMount.previousSibling!, fileMount, fileMount.nextSibling!];
    const range = document.createRange();
    range.setStartBefore(removed[0]);
    range.setEndAfter(removed[2]);
    select(range);
    nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    fireEvent.click(chipMounts('skill:')[0].querySelector('button')!);
    await waitFor(() => expect(chipMounts('skill:')).toHaveLength(0));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments ?? []).toEqual([]);
  });
});

describe('FB-3308 r2：被删的 chip 消失后又回来，同样算草稿变更（PR#4238 I2）', () => {
  it('框选删掉附件和 skill 后经「+」菜单同一 store 动作挂回同一个 skill，再 ⌘Z：被删附件不写回', async () => {
    const { onSend } = await withDraft({ file: true, skill: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    expect(mocks.inlineChipsEdited).toHaveBeenCalledWith({ deletedBySelection: [SKILL_KEY, FILE_KEY], historyUndo: false });
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    act(() => { useComposerStore.getState().setSelectedSkillIds([SKILL_ID]); });
    await waitFor(() => expect(chipMounts(SKILL_KEY)).toHaveLength(1));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    expect(chipMounts(SKILL_KEY)).toHaveLength(1);
    expect(useComposerStore.getState().selectedSkillIds).toEqual([SKILL_ID]);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments ?? []).toEqual([]);
    expect(envelope.context?.selectedSkillIds).toEqual([SKILL_ID]);
  });

  it('对照：无会话草稿里资料库 pin 异步移除还没落定就 ⌘Z，仍按过渡态写回（附件与资料库 chip 都回来）', async () => {
    useSessionStore.setState({ currentSessionId: null });
    useComposerStore.setState({ pendingPinItemIds: [LIB_ITEM_ID] });
    const { ref } = renderComposer();
    act(() => { ref.current!.addAttachments([FILE]); });
    await waitFor(() => expect(chipMounts('library:')).toHaveLength(1));
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(1));
    typeText(DRAFT, 'start');
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    // 资料库 chip 的条目由 pendingPinItemIds 异步解析：此刻它还在列表里（过渡态），文件 chip 已移除
    expect(useComposerStore.getState().pendingPinItemIds).toEqual([]);
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('group', { name: LIB_ITEM_TITLE })).toBeTruthy());
    expect(useComposerStore.getState().pendingPinItemIds).toEqual([LIB_ITEM_ID]);
  });
});

describe('FB-3308 r3：系统同步写回同一 key 不作废一步撤销快照（PR#4238 I3）', () => {
  function broadcastPinChange() {
    act(() => { window.dispatchEvent(new CustomEvent('app:libraryPinChanged', { detail: SESSION_ID })); });
  }

  it('框选删掉附件和资料库 pin 后，pin 广播带回删除落库前的旧列表（系统同步），再 ⌘Z：附件写回恰好一份、资料库 chip 一份', async () => {
    const { onSend } = await withDraft({ file: true, library: true });
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
    await waitFor(() => expect(mocks.setSessionPin).toHaveBeenLastCalledWith(SESSION_ID, []));
    // 系统同步：广播重拉时 host 给的是删除落库前的列表，同一 key 回到 pinned 列表；没有 input、没有用户添加
    hostPinIds = [LIB_ITEM_ID];
    broadcastPinChange();
    await waitFor(() => expect(chipMounts('library:')).toHaveLength(1));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => {
      expect(chipMounts('file:')).toHaveLength(1);
      expect(chipMounts('library:')).toHaveLength(1);
    });
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });

  it('删资料库 pin 的写库失败、chip 被回滚写回（系统写回同一 key），再 ⌘Z：附件写回恰好一份、资料库 chip 一份', async () => {
    const { onSend } = await withDraft({ file: true, library: true });
    mocks.setSessionPin.mockRejectedValueOnce(new Error('pin write failed'));
    selectAll();
    const removed = nativeDelete('deleteContentBackward');
    await waitFor(() => expect(chipMounts('file:')).toHaveLength(0));
    // removePin 写库失败 → setPinnedItems(prev) 回滚，资料库 chip 由系统写回
    await waitFor(() => expect(chipMounts('library:')).toHaveLength(1));
    nativeHistory('historyUndo', restoreNodes(removed));
    await waitFor(() => {
      expect(chipMounts('file:')).toHaveLength(1);
      expect(chipMounts('library:')).toHaveLength(1);
    });
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });

  it('没有删除进行中时，单独一次系统同步（pin 广播重拉）不报错、不改草稿', async () => {
    const { onSend } = await withDraft({ file: true, library: true });
    const keysBefore = allChipMounts().map((mount) => mount.getAttribute('data-composer-chip-key'));
    const reloadsBefore = mocks.getSessionPin.mock.calls.length;
    expect(() => broadcastPinChange()).not.toThrow();
    await waitFor(() => expect(mocks.getSessionPin.mock.calls.length).toBeGreaterThan(reloadsBefore));
    await act(async () => { await Promise.resolve(); });
    expect(plainText()).toBe(DRAFT);
    expect(allChipMounts().map((mount) => mount.getAttribute('data-composer-chip-key'))).toEqual(keysBefore);
    const envelope = await sendAndGetEnvelope(onSend);
    expect(envelope.content).toBe(DRAFT);
    expect(envelope.attachments?.map((attachment) => attachment.id)).toEqual([FILE.id]);
  });
});

describe('FB-3308 r5：撤销快照跟随草稿文字（PR#4238 I4）', () => {
  const expert: AgentListEntry = {
    id: 'expert-alpha', name: 'AlphaExpert', description: 'Test expert',
    source: 'user', modelTier: 'balanced', readonly: false, tools: [],
  };

  beforeEach(() => {
    useAgentRegistryStore.getState().setEntries([expert]);
    useAppStore.setState({ activeAgentId: expert.id });
  });

  afterEach(() => {
    useAgentRegistryStore.getState().setEntries([]);
    useAppStore.setState({ activeAgentId: null });
  });

  function deleteDraftKeepingTrigger(trigger: string): ChildNode[] {
    typeText(trigger, 'start');
    const root = editor();
    const range = document.createRange();
    // Keep the trigger so the open picker can still consume the next action.
    range.setStart(root, 1);
    range.setEnd(root, root.childNodes.length);
    select(range);
    const removed = nativeDelete('deleteContentBackward').slice(1);
    expect(plainText()).toBe(trigger);
    expect(chipMounts(FILE_KEY)).toHaveLength(0);
    return removed;
  }

  async function expectStaleAttachmentIgnored(mount: HTMLElement, currentText: string) {
    expect(plainText()).toBe(currentText);
    // Replay the stale mount alone to check what the composer restores independently of browser text history.
    nativeHistory('historyUndo', restoreNodes([mount]));
    expect(plainText()).toBe(currentText);
    await waitFor(() => expect(allChipMounts()).toHaveLength(0));
  }

  it.each(['Please send the design review action items to /design', '/'])(
    'switches experts through the bottom-bar chip and preserves the stored draft %j',
    async (draft) => {
      const secondExpert = { ...expert, id: 'expert-beta', name: 'BetaExpert' };
      useAgentRegistryStore.getState().setEntries([expert, secondExpert]);
      renderComposer();
      typeText(draft);
      const draftKey = composerDraftStorageKey(SESSION_ID, false);
      await waitFor(() => expect(readComposerDraft(draftKey)).toBe(draft));

      fireEvent.click(screen.getByTestId('chat-input-agent-chip'));
      expect(plainText()).toBe(draft);
      const picker = document.querySelector<HTMLElement>('[data-agent-command-autocomplete]')!;
      fireEvent.click(within(picker).getByRole('button', { name: /BetaExpert/ }));

      expect(plainText()).toBe(draft);
      expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain('BetaExpert');
      expect(readComposerDraft(draftKey)).toBe(draft);
    },
  );

  it('全选删除后输入 /agent 并按 Enter，再 ⌘Z：保留新 /agent 文字，不恢复附件', async () => {
    await withDraft({ file: true });
    const mount = chipMounts(FILE_KEY)[0];
    selectAll();
    nativeDelete('deleteContentBackward');
    expect(chipMounts(FILE_KEY)).toHaveLength(0);

    // Enter 提交裸命令后补全 `/agent `，撤销快照不再回写附件。
    typeText('/agent');
    fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    await expectStaleAttachmentIgnored(mount, '/agent ');
  });

  it.each([
    { trigger: '@alph', panel: 'agent-mention-autocomplete' },
    { trigger: '/agent alph', panel: 'agent-command-autocomplete' },
  ])('删掉正文和附件后在 $trigger 面板选专家，再 ⌘Z：不恢复附件', async ({ trigger, panel }) => {
    await withDraft({ file: true });
    const mount = chipMounts(FILE_KEY)[0];
    deleteDraftKeepingTrigger(trigger);

    const picker = document.querySelector<HTMLElement>(`[data-${panel}]`)!;
    fireEvent.click(within(picker).getByRole('button', { name: /AlphaExpert/ }));
    await expectStaleAttachmentIgnored(mount, '');
  });

  it('在仍打开的 @ 专家面板按 Esc 只收起面板，⌘Z 仍恢复正文和附件', async () => {
    await withDraft({ file: true });
    const removed = deleteDraftKeepingTrigger('@alph');

    expect(document.querySelector('[data-agent-mention-autocomplete]')).toBeTruthy();
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(document.querySelector('[data-agent-mention-autocomplete]')).toBeNull();
    expect(plainText()).toBe('@alph');

    nativeHistory('historyUndo', restoreNodes(removed));
    expect(plainText()).toBe(`@alph${DRAFT}`);
    await waitFor(() => expect(chipMounts(FILE_KEY)).toHaveLength(1));
  });
});
