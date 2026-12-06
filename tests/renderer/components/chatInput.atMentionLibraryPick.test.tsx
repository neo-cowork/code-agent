// @vitest-environment jsdom
//
// FB-2793：@ 面板选中资料库行必须关掉面板、清掉 @query、只钉上一条。
// 下一次 Enter 走发送，不再把同一行取消钉住。

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryItem } from '../../../src/shared/contract/library';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { notifyLibraryPinChanged } from '../../../src/renderer/components/features/knowledge/libraryPinEvents';

const mocks = vi.hoisted(() => ({
  listLibraryItems: vi.fn(),
  getSessionPin: vi.fn(),
  setSessionPin: vi.fn(),
  listProjects: vi.fn(),
  getProjectArtifacts: vi.fn(),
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
  listProjects: mocks.listProjects,
  getProjectArtifacts: mocks.getProjectArtifacts,
}));

import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import { toast } from '../../../src/renderer/hooks/useToast';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const SESSION_ID = 'session-lib-pick';
const LIB_ID = 'lib-xyz';
const LIB_TITLE = 'xyz briefing';

const SESSION = {
  id: SESSION_ID,
  title: '资料会话',
  projectId: 'proj-1',
  modelConfig: { provider: 'openai', model: 'gpt-5' },
  createdAt: 1,
  updatedAt: 1,
  messageCount: 0,
} as unknown as SessionWithMeta;

function libraryItem(): LibraryItem {
  return {
    id: LIB_ID,
    projectId: 'proj-1',
    title: LIB_TITLE,
    kind: 'upload',
    pathOrUri: '/lib/xyz-briefing.md',
    tags: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

let pinnedIds: string[] = [];

function editor(): HTMLElement {
  return screen.getByTestId('chat-composer-textarea');
}

function plainText(): string {
  return editor().getAttribute('data-plain-text') ?? '';
}

function libraryChips(): Element[] {
  return Array.from(editor().querySelectorAll('[data-composer-chip-key^="library:"]'));
}

function typeAtCaret(text: string): void {
  const root = editor();
  root.appendChild(document.createTextNode(text));
  const selection = window.getSelection();
  if (!selection) throw new Error('missing selection');
  selection.selectAllChildren(root);
  selection.collapseToEnd();
  fireEvent.input(root);
}

describe('资料库 @ 选中关闭面板且下一次 Enter 发送', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    pinnedIds = [];
    useSessionStore.setState({ currentSessionId: SESSION_ID, sessions: [SESSION], messages: [] });
    useAppStore.setState({ workingDirectory: null });
    useComposerStore.setState({
      selectedSkillIds: [],
      selectedConnectorIds: [],
      selectedMcpServerIds: [],
      turnCapabilityScopeMode: 'auto',
      pendingPinItemIds: [],
      pendingCommand: null,
    });
    mocks.listLibraryItems.mockResolvedValue([libraryItem()]);
    mocks.listProjects.mockResolvedValue([{ id: 'proj-1', name: 'Neo 项目' }]);
    mocks.getProjectArtifacts.mockResolvedValue([]);
    mocks.getSessionPin.mockClear();
    mocks.setSessionPin.mockClear();
    mocks.getSessionPin.mockImplementation(async () => ({ sessionId: SESSION_ID, itemIds: [...pinnedIds] }));
    mocks.setSessionPin.mockImplementation(async (sessionId: string, itemIds: string[]) => {
      pinnedIds = [...itemIds];
      notifyLibraryPinChanged(sessionId);
      return { sessionId, itemIds: [...pinnedIds] };
    });
    (window as { domainAPI?: unknown }).domainAPI = {
      invoke: vi.fn().mockImplementation((domain: string, action: string) => {
        if (domain === IPC_DOMAINS.SESSION && action === 'list') {
          return Promise.resolve({ success: true, data: [] });
        }
        if (domain === IPC_DOMAINS.AGENT && action === 'getTree') {
          return Promise.resolve({
            success: true,
            data: {
              generatedAt: 0,
              roots: [],
              nodes: [],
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
    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
    useAppStore.setState({ workingDirectory: null });
    useComposerStore.setState({ pendingPinItemIds: [] });
  });

  async function openLibraryRow(): Promise<void> {
    typeAtCaret('@xyz');
    await waitFor(() => {
      expect(document.querySelector('[data-at-mention-popover]')).toBeTruthy();
    });
  }

  it('输入 @xyz 后 Enter 清掉触发词、留下 1 颗资料库 chip，再 Enter 走发送且 pin 仍是 1', async () => {
    const onSend = vi.fn(async () => true);
    render(<ChatInput onSend={onSend} />);
    await openLibraryRow();

    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });

    await waitFor(() => {
      expect(plainText()).not.toContain('@xyz');
      expect(libraryChips()).toHaveLength(1);
      expect(document.querySelector('[data-at-mention-popover]')).toBeNull();
    });
    expect(pinnedIds).toEqual([LIB_ID]);
    expect(mocks.setSessionPin).toHaveBeenCalledTimes(1);

    typeAtCaret('summarize this file in 3 bullets');
    await waitFor(() => expect(plainText()).toContain('summarize this file in 3 bullets'));
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(pinnedIds).toEqual([LIB_ID]);
    expect(libraryChips()).toHaveLength(1);
    expect(document.querySelector('[data-at-mention-popover]')).toBeNull();
  });

  it('已钉住的资料库行再选一次只清掉 @query，chip 仍是 1 颗', async () => {
    pinnedIds = [LIB_ID];
    const onSend = vi.fn(async () => true);
    render(<ChatInput onSend={onSend} />);
    await waitFor(() => expect(libraryChips()).toHaveLength(1));

    await openLibraryRow();
    expect(document.querySelector('[aria-label="已带入对话"]')).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });

    await waitFor(() => {
      expect(plainText()).not.toContain('@xyz');
    });
    expect(libraryChips()).toHaveLength(1);
    expect(pinnedIds).toEqual([LIB_ID]);
    expect(mocks.setSessionPin).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('面板里的 pin 集合过期（chip × 已取消）时再选同一行会重新钉上', async () => {
    pinnedIds = [LIB_ID];
    render(<ChatInput onSend={vi.fn(async () => true)} />);
    await waitFor(() => expect(libraryChips()).toHaveLength(1));
    await openLibraryRow();
    pinnedIds = [];
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    await waitFor(() => expect(mocks.setSessionPin).toHaveBeenCalledTimes(1));
    expect(pinnedIds).toEqual([LIB_ID]);
    expect(plainText()).not.toContain('@xyz');
  });

  it.each([
    ['光标在触发词中间', 3],
    ['光标在 @ 前面', 0],
  ])('%s时 Enter 仍清掉整段 @xyz', async (_name, offset) => {
    render(<ChatInput onSend={vi.fn(async () => true)} />);
    await openLibraryRow();
    const node = Array.from(editor().childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('@xyz'));
    if (!node) throw new Error('missing text node');
    window.getSelection()?.collapse(node, offset);
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    await waitFor(() => expect(plainText()).not.toMatch(/@|xyz|^z$/));
    expect(libraryChips()).toHaveLength(1);
  });

  it('FB-2140：选中 @ 资料库行后立即发送，onSend 必须等 setSessionPin 落库完成后才触发', async () => {
    let resolveSetPin: (() => void) | null = null;
    mocks.setSessionPin.mockImplementation(async (sessionId: string, itemIds: string[]) => {
      await new Promise<void>((resolve) => {
        resolveSetPin = resolve;
      });
      pinnedIds = [...itemIds];
      notifyLibraryPinChanged(sessionId);
      return { sessionId, itemIds: [...pinnedIds] };
    });

    const pinnedAtSendTime: string[][] = [];
    const onSend = vi.fn(async () => {
      pinnedAtSendTime.push([...pinnedIds]);
      return true;
    });

    render(<ChatInput onSend={onSend} />);
    typeAtCaret('list the action items in the file I referenced @xyz');
    await waitFor(() => {
      expect(document.querySelector('[data-at-mention-popover]')).toBeTruthy();
    });

    // Enter #1 选中资料库行（setSessionPin 尚在在途），紧接着 Enter #2 发送消息
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    await waitFor(() => expect(resolveSetPin).not.toBeNull());

    let sendDone = false;
    act(() => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    void Promise.resolve().then(() => {
      sendDone = onSend.mock.calls.length > 0;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendDone).toBe(false);
    expect(onSend).not.toHaveBeenCalled();

    await act(async () => {
      resolveSetPin?.();
    });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(pinnedAtSendTime).toEqual([[LIB_ID]]);
  });

  it('FB-2140：新会话正在创建（getPendingSessionCreate 非空）时选中 @ 资料库行，pin 写到新会话而非旧会话', async () => {
    let resolveCreate: ((s: SessionWithMeta | null) => void) | null = null;
    const pendingCreatePromise = new Promise<SessionWithMeta | null>((resolve) => {
      resolveCreate = resolve;
    });
    const newSession = { ...SESSION, id: 'session-new-target' } as SessionWithMeta;
    const origGetPending = useSessionStore.getState().getPendingSessionCreate;
    useSessionStore.setState({
      getPendingSessionCreate: () => pendingCreatePromise,
    } as Partial<ReturnType<typeof useSessionStore.getState>>);

    try {
      const onSend = vi.fn(async () => true);
      render(<ChatInput onSend={onSend} />);
      await openLibraryRow();

      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });

      expect(mocks.setSessionPin).not.toHaveBeenCalledWith(SESSION_ID, expect.anything());

      useSessionStore.setState({
        currentSessionId: newSession.id,
        sessions: [newSession, SESSION],
        getPendingSessionCreate: origGetPending,
      } as Partial<ReturnType<typeof useSessionStore.getState>>);

      await act(async () => {
        resolveCreate?.(newSession);
      });

      await waitFor(() => {
        expect(mocks.setSessionPin).toHaveBeenCalledWith('session-new-target', [LIB_ID]);
      });
    } finally {
      useSessionStore.setState({
        getPendingSessionCreate: origGetPending,
      } as Partial<ReturnType<typeof useSessionStore.getState>>);
    }
  });

  it('FB-2140：所引用的资料文件无法读取时向用户弹出明确错误提示', async () => {
    vi.mocked(toast.error).mockClear();
    mocks.setSessionPin.mockRejectedValueOnce(new Error('LIBRARY_FILE_UNREADABLE'));
    render(<ChatInput onSend={vi.fn(async () => true)} />);
    await openLibraryRow();

    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        zh.library.pinFileUnreadable,
        expect.objectContaining({ label: zh.library.pinFileUnreadableAction }),
      );
    });
  });

  it('FB-2140：读不到文件的提示带「改用上传」动作，点击后打开输入框的文件选择器', async () => {
    vi.mocked(toast.error).mockClear();
    mocks.setSessionPin.mockRejectedValueOnce(new Error('LIBRARY_FILE_UNREADABLE'));
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(<ChatInput onSend={vi.fn(async () => true)} />);
      await openLibraryRow();
      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      const action = vi.mocked(toast.error).mock.calls[0]?.[1];
      expect(action?.label).toBe(zh.library.pinFileUnreadableAction);
      expect(clickSpy).not.toHaveBeenCalled();

      act(() => {
        action?.onClick();
      });

      expect(clickSpy).toHaveBeenCalledTimes(1);
      const clicked = clickSpy.mock.contexts[0] as HTMLInputElement;
      expect(clicked.type).toBe('file');
    } finally {
      clickSpy.mockRestore();
    }
  });
  it('FB-2140：选中新资料后、写入返回前点掉已钉的另一颗 chip，新引用不被旧列表覆盖', async () => {
    const OTHER_ID = 'lib-other';
    pinnedIds = [OTHER_ID];
    mocks.listLibraryItems.mockResolvedValue([
      libraryItem(),
      { ...libraryItem(), id: OTHER_ID, title: 'other notes', pathOrUri: '/lib/other.md' },
    ]);
    let releaseFirstWrite: (() => void) | null = null;
    mocks.setSessionPin.mockImplementationOnce(async (sessionId: string, itemIds: string[]) => {
      await new Promise<void>((resolve) => {
        releaseFirstWrite = resolve;
      });
      pinnedIds = [...itemIds];
      notifyLibraryPinChanged(sessionId);
      return { sessionId, itemIds: [...pinnedIds] };
    });

    render(<ChatInput onSend={vi.fn(async () => true)} />);
    await waitFor(() => expect(libraryChips()).toHaveLength(1));
    await openLibraryRow();
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    await waitFor(() => expect(releaseFirstWrite).not.toBeNull());

    // 新增写入还在途时，用户点掉旧的那颗 chip
    fireEvent.click(screen.getByRole('button', { name: zh.library.pinnedChipRemoveAria.replace('{title}', 'other notes') }));
    await act(async () => {
      releaseFirstWrite?.();
    });

    await waitFor(() => expect(pinnedIds).toEqual([LIB_ID]));
  });
  it('FB-2140：pin 写入迟迟不返回时，等待计入 15 秒发送窗口，超时后不发送，pin 之后落库也不补发', async () => {
    let releasePin: (() => void) | null = null;
    mocks.setSessionPin.mockImplementation(async (sessionId: string, itemIds: string[]) => {
      await new Promise<void>((resolve) => {
        releasePin = resolve;
      });
      pinnedIds = [...itemIds];
      return { sessionId, itemIds: [...pinnedIds] };
    });
    const onSend = vi.fn(async () => true);
    render(<ChatInput onSend={onSend} />);
    typeAtCaret('list the action items in the file I referenced @xyz');
    await waitFor(() => expect(document.querySelector('[data-at-mention-popover]')).toBeTruthy());
    await act(async () => {
      fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
    });
    await waitFor(() => expect(releasePin).not.toBeNull());

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });
      expect(onSend).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(15_001);
      });
      await act(async () => {
        releasePin?.();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(onSend).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // 放在最后：修复前这条永不返回的 pin 会一直占住 SESSION_ID 的队列，放前面会连累后面的用例
  it('FB-2140 (I1)：pin 写入一直不返回时，第一次发送超时回滚；占位到上限让位后，再发送不再被同一条卡住', async () => {
    vi.mocked(toast.error).mockClear();
    mocks.setSessionPin.mockImplementation(() => new Promise<never>(() => {}));
    const onSend = vi.fn(async () => true);
    render(<ChatInput onSend={onSend} />);
    typeAtCaret('list the action items in the file I referenced @xyz');
    await waitFor(() => expect(document.querySelector('[data-at-mention-popover]')).toBeTruthy());

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // 选中资料库行：pin 写入开始并一直不返回
      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });
      // fake setTimeout 下不用 waitFor（它收尾要等一个 setTimeout(0)），act 已冲完微任务，直接断言
      expect(mocks.setSessionPin).toHaveBeenCalledTimes(1);

      // 第一次发送：等 pin，15 秒发送窗口到点后回滚草稿，不发
      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });
      await act(async () => {
        vi.advanceTimersByTime(15_001);
      });
      expect(onSend).not.toHaveBeenCalled();
      expect(plainText()).toContain('list the action items in the file I referenced');

      // pin 占位到上限（从写入开始 20 秒）后让位，并明确告诉用户这次没带进去
      expect(toast.error).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(onSend).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(zh.library.pinFailed);

      // 用户再按一次发送：不再等那条永不返回的写入，立刻发出
      await act(async () => {
        fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 });
      });
      expect(onSend).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
