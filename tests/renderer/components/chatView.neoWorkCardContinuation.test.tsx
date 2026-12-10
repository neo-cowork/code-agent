// @vitest-environment jsdom
// 工作卡「接着做」：目标写入 → ChatView 上的发送包装走 submitNeoTagContinuation → 同卡续接。
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentListEntry } from '../../../src/shared/contract/agentRegistry';
import type { ComposerAgentSelection, ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import type { ContinueNeoWorkCardResult } from '../../../src/shared/contract/tag';
import type { Message } from '../../../src/shared/contract';

const { sendMessageMock, captured } = vi.hoisted(() => ({
  sendMessageMock: vi.fn(async () => ({ outcome: 'started' as const })),
  captured: {
    onSend: null as null | ((envelope: ConversationEnvelope) => Promise<boolean>),
  },
}));

vi.mock('../../../src/renderer/services/rolesClient', () => ({
  getFirstWake: vi.fn(async () => null),
  listRoles: vi.fn(async () => []),
  listWakeProposals: vi.fn(async () => []),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { on: () => () => {}, invoke: vi.fn(async () => null), invokeDomain: vi.fn(async () => null) },
}));
vi.mock('../../../src/renderer/hooks/useAgent', () => ({
  useAgent: () => ({ messages: [], sendMessage: sendMessageMock, cancel: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  const { useAppStore } = await import('../../../src/renderer/stores/appStore');
  return {
    useI18n: () => {
      const language = useAppStore((state) => state.language);
      return { t: languages[language], language };
    },
  };
});
vi.mock('../../../src/renderer/components/features/chat/ChatInput', () => ({
  ChatInput: React.forwardRef(function CapturingChatInput(
    props: { onSend?: (envelope: ConversationEnvelope) => Promise<boolean> },
    _ref,
  ) {
    captured.onSend = props.onSend ?? null;
    return null;
  }),
}));
vi.mock('../../../src/renderer/components/features/chat/TaskStatusBar', () => ({ TaskStatusBar: () => null }));
vi.mock('../../../src/renderer/components/features/chat/DecisionSlot', () => ({ DecisionSlot: () => null }));
vi.mock('../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionChatPanel', () => ({
  SurfaceExecutionChatPanel: () => null,
}));

import { ChatView } from '../../../src/renderer/components/ChatView';
import { NeoContinuationChip } from '../../../src/renderer/components/features/chat/ChatInput/NeoContinuationChip';
import { useChatInputEnvelope } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputEnvelope';
import { useChatInputSubmit } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import { useNeoWorkCardContinuationSend } from '../../../src/renderer/components/features/chat/useNeoWorkCardContinuationSend';
import { toast } from '../../../src/renderer/hooks/useToast';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useNeoWorkCardStore } from '../../../src/renderer/stores/neoWorkCardStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const appState = useAppStore.getState();
const authState = useAuthStore.getState();
const sessionState = useSessionStore.getState();
const originalContinueAndRun = useNeoWorkCardStore.getState().continueAndRun;

function sessionRecord(id: string): SessionWithMeta {
  return {
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    modelConfig: { provider: 'openai', model: 'test-model' },
    messageCount: 0,
    turnCount: 0,
  };
}

function continuationResult(roundTurnId = 'turn-round-2'): ContinueNeoWorkCardResult {
  return { roundTurnId, detail: { workCard: { id: 'card-1' } } } as ContinueNeoWorkCardResult;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  captured.onSend = null;
  useAppStore.setState({ language: 'zh' });
  useAuthStore.setState({ user: { id: 'user-7', email: 'u@example.com' }, isAuthenticated: true });
  useSessionStore.setState({
    currentSessionId: 'sess-1',
    messages: [],
    sessions: [sessionRecord('sess-1')],
    isLoading: false,
    isHydratingSession: false,
  });
  useNeoWorkCardStore.setState({ continuationTarget: null, continueAndRun: originalContinueAndRun });
});

afterEach(() => {
  cleanup();
  useNeoWorkCardStore.setState({ continuationTarget: null, continueAndRun: originalContinueAndRun });
  useAppStore.setState(appState, true);
  useAuthStore.setState(authState, true);
  useSessionStore.setState(sessionState, true);
});

describe('useNeoWorkCardContinuationSend', () => {
  it('目标为空时原样透传，不调用 runContinuation', async () => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn();
    useNeoWorkCardStore.setState({ continuationTarget: null, continueAndRun });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));

    let sent = false;
    await act(async () => {
      sent = await result.current({ content: '普通消息' });
    });

    expect(sent).toBe(true);
    expect(send).toHaveBeenCalledWith({ content: '普通消息' });
    expect(continueAndRun).not.toHaveBeenCalled();
  });

  it('目标属于别的会话时原样透传，不把这句话挂到那张卡上', async () => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn();
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-stale', title: '旧卡', conversationId: 'sess-other' },
      continueAndRun,
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));

    await act(async () => {
      await result.current({ content: '这句不该续接' });
    });

    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(useNeoWorkCardStore.getState().continuationTarget?.workCardId).toBe('card-stale');
  });

  it('发往其他会话的消息不消耗当前会话的续接目标', async () => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn();
    useNeoWorkCardStore.setState({ continueAndRun });
    useNeoWorkCardStore.getState().setContinuationTarget({
      workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1',
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));
    const envelope = { content: '普通消息', sessionId: 'sess-other' };

    await act(async () => {
      await result.current(envelope);
    });

    expect(send).toHaveBeenCalledWith(envelope);
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(useNeoWorkCardStore.getState().continuationTarget?.workCardId).toBe('card-1');
  });

  it('切换会话后，旧请求返回时不补显到新会话或清掉新目标', async () => {
    const pending = Promise.withResolvers<ContinueNeoWorkCardResult>();
    useNeoWorkCardStore.setState({ continueAndRun: () => pending.promise });
    useNeoWorkCardStore.getState().setContinuationTarget({
      workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1',
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(vi.fn(async () => true)));

    await act(async () => {
      const sent = result.current({ content: '再加一页结论' });
      await useSessionStore.getState().switchSession('sess-other');
      useNeoWorkCardStore.getState().setContinuationTarget({
        workCardId: 'card-2', title: '周报', conversationId: 'sess-other',
      });
      pending.resolve(continuationResult());
      expect(await sent).toBe(true);
    });

    expect(useSessionStore.getState().currentSessionId).toBe('sess-other');
    expect(useSessionStore.getState().messages).toEqual([]);
    expect(useNeoWorkCardStore.getState().continuationTarget?.workCardId).toBe('card-2');
  });

  it('失败时 toast 并保留目标，不透传', async () => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => {
      throw new Error('保存失败');
    });
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));

    let sent = true;
    await act(async () => {
      sent = await result.current({ content: '再加一页结论' });
    });

    expect(sent).toBe(false);
    expect(toastError).toHaveBeenCalledWith('保存失败');
    expect(send).not.toHaveBeenCalled();
    expect(useNeoWorkCardStore.getState().continuationTarget?.workCardId).toBe('card-1');
    toastError.mockRestore();
  });

  it('续接附件无法传给工作卡时保留目标并让输入框恢复草稿', async () => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn();
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    useNeoWorkCardStore.setState({ continueAndRun });
    useNeoWorkCardStore.getState().setContinuationTarget({
      workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1',
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));
    await act(async () => {
      expect(await result.current({
        content: '参考这张图',
        attachments: [{ id: 'att-1', type: 'image', name: 'note.png', category: 'image', mimeType: 'image/png', size: 1 }],
      })).toBe(false);
    });
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('续接消息暂时无法发送附件。请移除附件，或退出续接后再发送。');
    expect(useNeoWorkCardStore.getState().continuationTarget?.workCardId).toBe('card-1');
    toastError.mockRestore();
  });

  it.each([
    { artifactReferences: [{ id: 'artifact', name: 'summary.md', sessionId: 'sess-1' }] },
    { sessionReferences: [{ id: 'sess-other', title: '上一段讨论' }] },
  ])('续接引用无法传给工作卡时保留目标和草稿', async (context) => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    const target = { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' };
    useNeoWorkCardStore.setState({ continueAndRun });
    useNeoWorkCardStore.getState().setContinuationTarget(target);
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));
    await act(async () => {
      expect(await result.current({ content: '请参考', context })).toBe(false);
    });
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('引用'));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBe(target);
    toastError.mockRestore();
  });

  it.each([
    { selectedSkillIds: ['skill-a'] },
    { selectedConnectorIds: ['conn-a'] },
    { selectedMcpServerIds: ['mcp-a'] },
    { selectedAgent: { id: 'agent-a' } },
    { preferredAgentId: 'agent-a' },
  ])('续接时带了技能/连接器/MCP/专家选择则拒发并保留目标和选择', async (context) => {
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    const target = { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' };
    useNeoWorkCardStore.setState({ continueAndRun });
    useNeoWorkCardStore.getState().setContinuationTarget(target);
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));
    await act(async () => {
      expect(await result.current({ content: '再加一页', context })).toBe(false);
    });
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('续接消息暂时无法指定'));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBe(target);
    toastError.mockRestore();
  });

  it('会话已绑定专家、这一轮没有另选时，续接照常提交并清掉目标', async () => {
    useAppStore.setState({ activeAgentId: 'expert-bound' });
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));

    await act(async () => {
      expect(await result.current({
        content: '再加一页结论',
        context: {
          preferredAgentId: 'expert-bound',
          preferredAgentName: '竞品分析',
          selectedAgent: {
            id: 'expert-bound',
            name: '竞品分析',
            token: '竞品分析',
            via: 'agent_chip',
          },
        },
      })).toBe(true);
    });

    expect(toastError).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({
      workCardId: 'card-1',
      conversationId: 'sess-1',
      userText: '再加一页结论',
    }));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
    toastError.mockRestore();
  });

  it.each([
    {
      preferredAgentId: 'expert-bound',
      selectedAgent: { id: 'expert-bound', name: '竞品分析', token: '竞品分析', via: 'slash_picker' as const },
    },
    {
      preferredAgentId: 'expert-bound',
      selectedAgent: { id: 'expert-bound', name: '竞品分析', token: '竞品分析', via: 'agent_command' as const },
    },
    {
      preferredAgentId: 'expert-bound',
      selectedAgent: { id: 'expert-bound', name: '竞品分析', token: '竞品分析', via: 'agent_chip' as const },
      routing: { mode: 'direct' as const, targetAgentIds: ['expert-mentioned'] },
    },
    { preferredAgentId: 'expert-other' },
    {
      selectedSkillIds: ['skill-a'],
      preferredAgentId: 'expert-bound',
      selectedAgent: { id: 'expert-bound', name: '竞品分析', token: '竞品分析', via: 'agent_chip' as const },
    },
  ])('会话已绑定专家时，本轮另选专家、@提及或技能仍拒发并保留目标', async (context) => {
    useAppStore.setState({ activeAgentId: 'expert-bound' });
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    const target = { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' };
    useNeoWorkCardStore.setState({ continueAndRun });
    useNeoWorkCardStore.getState().setContinuationTarget(target);
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(send));

    await act(async () => {
      expect(await result.current({ content: '再加一页结论', context })).toBe(false);
    });

    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('续接消息暂时无法指定'));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBe(target);
    toastError.mockRestore();
  });

  it('同一条 roundTurnId 已经在会话里时不再补一条本地消息', async () => {
    const existing: Message = { id: 'turn-round-2', role: 'user', content: '已经在了', timestamp: 1 };
    useSessionStore.setState({ messages: [existing] });
    const continueAndRun = vi.fn(async () => continuationResult());
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(vi.fn(async () => true)));

    await act(async () => {
      await result.current({ content: '再加一页结论' });
    });

    expect(useSessionStore.getState().messages).toEqual([existing]);
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
  });

  it('未登录时 requesterUserId 用 local-user', async () => {
    useAuthStore.setState({ user: null });
    const continueAndRun = vi.fn(async () => continuationResult());
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });
    const { result } = renderHook(() => useNeoWorkCardContinuationSend(vi.fn(async () => true)));

    await act(async () => {
      await result.current({ content: '再加一页结论' });
    });

    expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({ requesterUserId: 'local-user' }));
  });

  it('先写下目的地会话的目标，再切到那个会话，目标还在；再切走才清掉', async () => {
    useSessionStore.setState({ currentSessionId: 'sess-a', sessions: [sessionRecord('sess-a')] });
    renderHook(() => useNeoWorkCardContinuationSend(vi.fn(async () => true)));

    act(() => {
      useNeoWorkCardStore.setState({
        continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-b' },
      });
    });
    expect(useNeoWorkCardStore.getState().continuationTarget).toEqual({
      workCardId: 'card-1',
      title: '竞品摘要',
      conversationId: 'sess-b',
    });

    await act(async () => {
      await useSessionStore.getState().switchSession('sess-b');
    });
    expect(useNeoWorkCardStore.getState().continuationTarget?.conversationId).toBe('sess-b');

    await act(async () => {
      await useSessionStore.getState().switchSession('sess-c');
    });
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
  });

  it('人已经在目标会话里，再切到别的会话，续接目标被清掉', async () => {
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
    });
    renderHook(() => useNeoWorkCardContinuationSend(vi.fn(async () => true)));

    await act(async () => {
      await useSessionStore.getState().switchSession('sess-other');
    });

    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
  });

  const boundExpertEntry: AgentListEntry = {
    id: 'expert-bound',
    name: '竞品分析',
    displayName: '竞品分析',
    description: '',
    source: 'user',
    modelTier: 'balanced',
    readonly: false,
    tools: [],
  };

  it.each([
    { label: 'slash 面板绑定专家', via: 'slash_picker' as const },
    { label: '/agent 面板或 @专家行绑定专家', via: 'agent_command' as const },
  ])('$label 后发送普通续接文字，走 buildEnvelope → agent_chip 并完成同卡续接', async ({ via }) => {
    const agentEntries: AgentListEntry[] = [boundExpertEntry];
    useAppStore.setState({ activeAgentId: 'expert-bound' });
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    const setValue = vi.fn();
    const setPendingAgentSelection = vi.fn();
    const pendingAgentSelection: ComposerAgentSelection = {
      id: 'expert-bound',
      name: '竞品分析',
      token: '竞品分析',
      via,
    };
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });

    const { result } = renderHook(() => {
      const wrappedSend = useNeoWorkCardContinuationSend(send);
      const buildEnvelope = useChatInputEnvelope({
        swarmAgents: [],
        agentEntries,
        activeAgentId: 'expert-bound',
        browserSession: { sessionActive: false } as never,
        voiceInputContext: null,
        buildContext: () => undefined,
        pendingPromptCommand: null,
        pendingAgentSelection,
      });
      const { handleSubmit } = useChatInputSubmit({
        value: '再加一页结论',
        attachments: [],
        voiceInputContext: null,
        pendingAppshot: null,
        pendingPromptCommand: null,
        pendingAgentSelection,
        currentSessionId: 'sess-1',
        isProcessing: false,
        disabled: false,
        isUploading: false,
        onSend: wrappedSend,
        agentEntries,
        buildEnvelope,
        openAgentCommand: vi.fn(),
        addToInputHistory: vi.fn(),
        clearAppshot: vi.fn(),
        inputAreaRef: { current: null },
        setValue,
        setAttachments: vi.fn(),
        setVoiceInputContext: vi.fn(),
        setPendingPromptCommand: vi.fn(),
        setPendingAgentSelection,
        setScheduleComposerOpen: vi.fn(),
        openGoalConfirm: vi.fn(),
        closeGoalConfirm: vi.fn(),
        openSeedComposer: vi.fn(),
        setActiveAgentId: (id) => useAppStore.getState().setActiveAgentId(id),
      });
      return { buildEnvelope, handleSubmit };
    });

    expect(result.current.buildEnvelope('再加一页结论').context?.selectedAgent?.via).toBe('agent_chip');

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(toastError).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({
      workCardId: 'card-1',
      conversationId: 'sess-1',
      userText: '再加一页结论',
    }));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
    toastError.mockRestore();
  });

  it.each([
    { label: '未绑定专家时同条 /agent 名字 正文', initialActiveAgentId: null, input: '/agent 竞品分析 再加一页结论' },
    { label: '已绑定同名专家时同条 /agent 名字 正文', initialActiveAgentId: 'expert-bound', input: '/agent 竞品分析 再加一页结论' },
    { label: '已绑定专家时同条 /agent default 正文', initialActiveAgentId: 'expert-bound', input: '/agent default 再加一页结论' },
  ])('$label 通过 selectedAgentOverride 仍被拒发并回滚输入与专家绑定', async ({ initialActiveAgentId, input }) => {
    const agentEntries: AgentListEntry[] = [boundExpertEntry];
    useAppStore.setState({ activeAgentId: initialActiveAgentId });
    const send = vi.fn(async () => true);
    const continueAndRun = vi.fn(async () => continuationResult());
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-1');
    const setValue = vi.fn();
    const setPendingAgentSelection = vi.fn();
    const target = { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' };
    useNeoWorkCardStore.setState({ continuationTarget: target, continueAndRun });

    const { result } = renderHook(() => {
      const wrappedSend = useNeoWorkCardContinuationSend(send);
      const buildEnvelope = useChatInputEnvelope({
        swarmAgents: [],
        agentEntries,
        activeAgentId: initialActiveAgentId,
        browserSession: { sessionActive: false } as never,
        voiceInputContext: null,
        buildContext: () => undefined,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
      });
      return useChatInputSubmit({
        value: input,
        attachments: [],
        voiceInputContext: null,
        pendingAppshot: null,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
        currentSessionId: 'sess-1',
        isProcessing: false,
        disabled: false,
        isUploading: false,
        onSend: wrappedSend,
        agentEntries,
        buildEnvelope,
        openAgentCommand: vi.fn(),
        addToInputHistory: vi.fn(),
        clearAppshot: vi.fn(),
        inputAreaRef: { current: null },
        setValue,
        setAttachments: vi.fn(),
        setVoiceInputContext: vi.fn(),
        setPendingPromptCommand: vi.fn(),
        setPendingAgentSelection,
        setScheduleComposerOpen: vi.fn(),
        openGoalConfirm: vi.fn(),
        closeGoalConfirm: vi.fn(),
        openSeedComposer: vi.fn(),
        setActiveAgentId: (id) => useAppStore.getState().setActiveAgentId(id),
      });
    });

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(continueAndRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('续接消息暂时无法指定'));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBe(target);
    expect(setValue).toHaveBeenLastCalledWith(input);
    expect(useAppStore.getState().activeAgentId).toBe(initialActiveAgentId);
    toastError.mockRestore();
  });

  it.each([
    { label: '原会话已有专家时 /agent 切换失败', previousAgentId: 'expert-prev', input: '/agent 竞品分析 再加一页结论' },
    { label: '原会话无专家时 /agent 切换失败', previousAgentId: null, input: '/agent 竞品分析 再加一页结论' },
    { label: '原会话已有专家时 /agent default 失败', previousAgentId: 'expert-prev', input: '/agent default 再加一页结论' },
  ])('$label：发送途中切到会话 B，失败回滚不污染 B 且恢复 A 的持久化条目', async ({ previousAgentId, input }) => {
    const SESSION_MAP_KEY = 'app:activeAgentIdBySession';
    const agentEntries: AgentListEntry[] = [boundExpertEntry];
    useAppStore.getState().syncActiveAgentForSession('sess-b');
    useAppStore.getState().setActiveAgentId('expert-b');
    useAppStore.getState().syncActiveAgentForSession('sess-a');
    if (previousAgentId) useAppStore.getState().setActiveAgentId(previousAgentId);

    let resolveSend!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => { resolveSend = resolve; }));

    const { result } = renderHook(() => {
      const buildEnvelope = useChatInputEnvelope({
        swarmAgents: [],
        agentEntries,
        activeAgentId: previousAgentId,
        browserSession: { sessionActive: false } as never,
        voiceInputContext: null,
        buildContext: () => undefined,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
      });
      return useChatInputSubmit({
        value: input,
        attachments: [],
        voiceInputContext: null,
        pendingAppshot: null,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
        currentSessionId: 'sess-a',
        isProcessing: false,
        disabled: false,
        isUploading: false,
        onSend,
        agentEntries,
        buildEnvelope,
        openAgentCommand: vi.fn(),
        addToInputHistory: vi.fn(),
        clearAppshot: vi.fn(),
        inputAreaRef: { current: null },
        setValue: vi.fn(),
        setAttachments: vi.fn(),
        setVoiceInputContext: vi.fn(),
        setPendingPromptCommand: vi.fn(),
        setPendingAgentSelection: vi.fn(),
        setScheduleComposerOpen: vi.fn(),
        openGoalConfirm: vi.fn(),
        closeGoalConfirm: vi.fn(),
        openSeedComposer: vi.fn(),
        setActiveAgentId: (id) => useAppStore.getState().setActiveAgentId(id),
      });
    });

    let submitPromise!: Promise<void | boolean>;
    await act(async () => {
      submitPromise = result.current.handleSubmit();
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledTimes(1);

    // onSend 尚未返回时用户切到会话 B
    useAppStore.getState().syncActiveAgentForSession('sess-b');
    expect(useAppStore.getState().activeAgentSessionKey).toBe('sess-b');
    expect(useAppStore.getState().activeAgentId).toBe('expert-b');

    await act(async () => {
      resolveSend(false);
      await submitPromise;
    });

    expect(useAppStore.getState().activeAgentSessionKey).toBe('sess-b');
    expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['sess-b']).toBe('expert-b');
    expect(stored['sess-a']).toBe(previousAgentId ?? undefined);
  });

  it.each([
    { label: '停留在会话 A 且原有专家', previousAgentId: 'expert-prev', input: '/agent 竞品分析 再加一页结论' },
    { label: '停留在会话 A 且原无专家', previousAgentId: null, input: '/agent 竞品分析 再加一页结论' },
    { label: '停留在会话 A 且 /agent default', previousAgentId: 'expert-prev', input: '/agent default 再加一页结论' },
  ])('$label：发送失败仍同时恢复 activeAgentId 与会话 A 的持久化条目', async ({ previousAgentId, input }) => {
    const SESSION_MAP_KEY = 'app:activeAgentIdBySession';
    const agentEntries: AgentListEntry[] = [boundExpertEntry];
    useAppStore.getState().syncActiveAgentForSession('sess-a');
    if (previousAgentId) useAppStore.getState().setActiveAgentId(previousAgentId);

    const onSend = vi.fn(async () => false);
    const { result } = renderHook(() => {
      const buildEnvelope = useChatInputEnvelope({
        swarmAgents: [],
        agentEntries,
        activeAgentId: previousAgentId,
        browserSession: { sessionActive: false } as never,
        voiceInputContext: null,
        buildContext: () => undefined,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
      });
      return useChatInputSubmit({
        value: input,
        attachments: [],
        voiceInputContext: null,
        pendingAppshot: null,
        pendingPromptCommand: null,
        pendingAgentSelection: null,
        currentSessionId: 'sess-a',
        isProcessing: false,
        disabled: false,
        isUploading: false,
        onSend,
        agentEntries,
        buildEnvelope,
        openAgentCommand: vi.fn(),
        addToInputHistory: vi.fn(),
        clearAppshot: vi.fn(),
        inputAreaRef: { current: null },
        setValue: vi.fn(),
        setAttachments: vi.fn(),
        setVoiceInputContext: vi.fn(),
        setPendingPromptCommand: vi.fn(),
        setPendingAgentSelection: vi.fn(),
        setScheduleComposerOpen: vi.fn(),
        openGoalConfirm: vi.fn(),
        closeGoalConfirm: vi.fn(),
        openSeedComposer: vi.fn(),
        setActiveAgentId: (id) => useAppStore.getState().setActiveAgentId(id),
      });
    });

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(useAppStore.getState().activeAgentSessionKey).toBe('sess-a');
    expect(useAppStore.getState().activeAgentId).toBe(previousAgentId);
    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['sess-a']).toBe(previousAgentId ?? undefined);
  });
});

describe('ChatView 接着做发送', () => {
  it('设置续接目标→提交→走 submitNeoTagContinuation，runContinuation 收到这张卡的 workCardId', async () => {
    const continueAndRun = vi.fn(async () => continuationResult());
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      continueAndRun,
    });

    render(<ChatView />);
    expect(captured.onSend).toEqual(expect.any(Function));

    let sent = false;
    await act(async () => {
      sent = await captured.onSend!({
        content: '再加一页结论',
        clientMessageId: 'cm-1',
      });
    });

    expect(sent).toBe(true);
    expect(continueAndRun).toHaveBeenCalledTimes(1);
    expect(continueAndRun).toHaveBeenCalledWith({
      workCardId: 'card-1',
      conversationId: 'sess-1',
      userText: '再加一页结论',
      requesterUserId: 'user-7',
      selectedArtifactIds: [],
      clientSourceMessageId: 'cm-1',
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
    expect(useSessionStore.getState().messages).toEqual([
      expect.objectContaining({
        id: 'turn-round-2',
        role: 'user',
        content: '再加一页结论',
        metadata: {
          neoTag: {
            workCardId: 'card-1',
            sourceConversationId: 'sess-1',
            sourceTurnId: 'turn-round-2',
          },
        },
      }),
    ]);
  });
});

describe('NeoContinuationChip', () => {
  it('只在目标会话与当前会话一致时显示；点 × 清掉目标', () => {
    const view = render(<NeoContinuationChip />);
    expect(screen.queryByTestId('neo-continuation-chip')).toBeNull();

    act(() => {
      useNeoWorkCardStore.setState({
        continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-other' },
      });
    });
    view.rerender(<NeoContinuationChip />);
    expect(screen.queryByTestId('neo-continuation-chip')).toBeNull();

    act(() => {
      useNeoWorkCardStore.setState({
        continuationTarget: { workCardId: 'card-1', title: '竞品摘要', conversationId: 'sess-1' },
      });
    });
    view.rerender(<NeoContinuationChip />);
    const chip = screen.getByTestId('neo-continuation-chip');
    expect(chip.textContent).toContain('续接 · ');
    expect(chip.textContent).toContain('竞品摘要');

    fireEvent.click(screen.getByRole('button', { name: '移除续接' }));
    expect(useNeoWorkCardStore.getState().continuationTarget).toBeNull();
    expect(screen.queryByTestId('neo-continuation-chip')).toBeNull();
  });

  it('英文界面用 Continuing 前缀', () => {
    useAppStore.setState({ language: 'en' });
    useNeoWorkCardStore.setState({
      continuationTarget: { workCardId: 'card-1', title: 'Competitor summary', conversationId: 'sess-1' },
    });
    render(<NeoContinuationChip />);
    const chip = screen.getByTestId('neo-continuation-chip');
    expect(chip.textContent).toContain('Continuing · ');
    expect(chip.textContent).toContain('Competitor summary');
    expect(screen.getByRole('button', { name: 'Remove continuation' })).toBeTruthy();
  });
});
