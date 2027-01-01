// ============================================================================
// MessageAction Store - Edit & Regenerate message actions
// ============================================================================
// Lightweight store that decouples message action UI (in MessageBubble)
// from the send logic (in ChatView/useAgent).
// ChatView registers the sender; MessageBubble consumes it.
// ============================================================================

import { create } from 'zustand';
import type { Message } from '@shared/contract';
import type { CreateSessionForkResult } from '@shared/contract/sessionFork';
import type { SessionForkWorkspaceMode } from '@shared/contract/sessionFork';
import type { MessageAttachment } from '@shared/contract';
import type { ConversationEnvelopeContext } from '@shared/contract/conversationEnvelope';
import { IPC_DOMAINS } from '@shared/ipc';
import { isImageAttachmentMissingData } from '@shared/utils/messageAttachments';
import { STARTUP_TIMEOUTS } from '@shared/constants';
import type { SelectedElementInfo } from '@shared/livePreview/protocol';
import { generateMessageId } from '@shared/utils/id';
import ipcService from '../services/ipcService';
import { useAppStore } from './appStore';
import { useComposerStore } from './composerStore';
import { useSessionStore } from './sessionStore';
import { useWorkbenchFocusStore } from './workbenchFocusStore';
import { languages } from '../i18n';
import { toast } from '../hooks/useToast';
import { isChatSendAccepted, type ChatSendDelivery } from '../utils/chatSendState';
import { createLogger } from '../utils/logger';
import { isSecondaryPageActive } from '../utils/secondaryPageActive';

const logger = createLogger('MessageActionStore');

/**
 * ADR-040：定点反馈要把结构化锚点和文本一起送出，所以发送口带 context。
 * 锚点走 envelope.context（host 补 revision 后落 message metadata），文本仍走 content——
 * 两者内容一致但用途不同：文本给模型读，锚点给写前 guard 对账。
 */
export type SendContext = Pick<ConversationEnvelopeContext, 'localityAnchor' | 'livePreviewSelection'> & {
  /** 重试时把原消息的附件一起带回去——只带文本等于让用户丢文件（ai-review #1694 第四轮）。 */
  attachments?: MessageAttachment[];
  /**
   * 失败气泡 / 错误卡重试复用的原 clientMessageId。
   * 不带则走新 UUID（已成功轮 regenerate 必须新开，不能替换原气泡）。
   */
  clientMessageId?: string;
};

type RestoreComposerDraft = {
  content: string;
  attachments?: MessageAttachment[];
  clientMessageId?: string;
};

type SendFn = (content: string, context?: SendContext) => void | Promise<ChatSendDelivery | void>;
type RestoreComposerFn = (draft: RestoreComposerDraft) => void;

/** 实时预览里还没送达的反馈。放 store 不放组件：跳去源码、让出聊天列都会卸载预览框。 */
interface PreviewFeedback {
  text: string;
  sending: boolean;
  /** 最近一次提交的那条消息。原样重发沿用它的编号，宿主据此和离线重放、失败卡去重。 */
  submitted?: { clientMessageId: string; sessionId: string | null; content: string; target: string };
}

interface MessageActionState {
  /** Registered send function (set by ChatView) */
  _send: SendFn | null;
  /** Registered messages accessor (set by ChatView) */
  _getMessages: (() => Message[]) | null;
  /** Registered composer restore (set by ChatView) — 失败气泡「编辑重发」把原文填回输入框。 */
  _restoreComposer: RestoreComposerFn | null;

  /** Register sender — call once from ChatView */
  register: (
    send: SendFn,
    getMessages: () => Message[],
    restoreComposer?: RestoreComposerFn,
  ) => void;
  /** Unregister on unmount */
  unregister: () => void;
  /**
   * Send a plain prompt through the registered chat sender. Brings the chat back first when the
   * workbench has taken its place. Never throws: anything but a 'failed' outcome means accepted.
   */
  sendPrompt: (content: string, context?: SendContext) => Promise<ChatSendDelivery>;

  /** Unsent Live Preview feedback by preview tab id. */
  previewFeedback: Record<string, PreviewFeedback>;
  setPreviewFeedbackText: (tabId: string, text: string) => void;
  /** Send a tab's feedback once, about the element selected right now. Keeps the text unless it was accepted. */
  submitPreviewFeedback: (tabId: string) => Promise<void>;
  /** Selection each undelivered message was written about, by clientMessageId. A retry must not pick up a newer one. */
  undeliveredSelections: Record<string, SelectedElementInfo>;
  /** Record how a send ended, whichever entry sent it. */
  settleSend: (clientMessageId: string, delivery: ChatSendDelivery, selection?: SelectedElementInfo | null) => void;
  /** Merge what the caller pinned to this message into the composer context. */
  resolveSendContext: (
    composer: ConversationEnvelopeContext | undefined,
    context: SendContext | undefined,
  ) => ConversationEnvelopeContext | undefined;

  /** Regenerate an assistant message: re-send the preceding user message (a user message id re-sends that question itself). Returns true if a send was dispatched. */
  regenerateMessage: (messageId: string) => boolean;
  /** 失败用户气泡：把原文和附件取回 composer，发出时复用同一个 clientMessageId。 */
  editAndResendMessage: (messageId: string) => void;
  /** Regenerate the last turn: the most recent assistant message, or a trailing question that has no reply yet (keyboard shortcut / stall Retry). Returns true if one was found. */
  regenerateLast: () => boolean;
  /** Create an independent child session from a completed assistant reply. */
  createForkFromReply: (
    messageId: string,
    workspaceMode?: SessionForkWorkspaceMode,
  ) => Promise<void>;
}

function createForkIdempotencyKey(sourceSessionId: string, anchorAssistantMessageId: string): string {
  return `fork:${sourceSessionId}:${anchorAssistantMessageId}:${crypto.randomUUID()}`;
}

/** 能重问的一问：用户亲口发的（非 meta），有字或有附件。regenerateLast 停在哪、regenerateMessage 往回找到哪，同一个口径。 */
function isResendableQuestion(message: Message): boolean {
  return message.role === 'user' && !message.isMeta && Boolean(message.content?.trim() || message.attachments?.length);
}

/**
 * 右栏会占掉聊天的位置（专注模式，或窄窗里展开的右栏），ChatView 随之卸载，发送口也没了。
 * 把位置还给聊天，返回撤销动作。窄窗不走 setWorkbenchCollapsed：那会记成用户自己收起的。
 */
function uncoverChat(): () => void {
  const { workbenchFocused, setWorkbenchFocused } = useWorkbenchFocusStore.getState();
  if (workbenchFocused) {
    setWorkbenchFocused(false);
    return () => setWorkbenchFocused(true);
  }
  const app = useAppStore.getState();
  if (app.workbenchCollapsed || isSecondaryPageActive(app)) return () => {};
  useAppStore.setState({ workbenchCollapsed: true });
  return () => useAppStore.setState({ workbenchCollapsed: false });
}

/** 等 ChatView 挂上发送口。订阅到就走，时限只兜「一直没挂上」。 */
function waitForSender(): Promise<boolean> {
  if (useMessageActionStore.getState()._send) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), STARTUP_TIMEOUTS.RENDERER_WINDOW_READY);
    const unsubscribe = useMessageActionStore.subscribe((state) => {
      if (state._send) finish(true);
    });
  });
}

/** 反馈说的是哪个元素。列表项共用一行源码，所以连文字一起认；布局位置会自己变，不算。 */
const feedbackTarget = (selection: SelectedElementInfo | null): string => (
  selection ? JSON.stringify([selection.location.file, selection.location.line, selection.location.column, selection.text]) : ''
);

// 和失败气泡（failedSendOutbox）一样落盘：断线恢复会整页重载再自动补发，只留内存的话那一次就不知道要改哪个元素。
const UNDELIVERED_SELECTIONS_KEY = 'neo-undelivered-selections';
/** 一直没重发的失败消息没有别的清理时机，只留最近这么多条。 */
const MAX_UNDELIVERED_SELECTIONS = 50;

function readUndeliveredSelections(): Record<string, SelectedElementInfo> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(UNDELIVERED_SELECTIONS_KEY) ?? '{}');
    return saved && typeof saved === 'object' ? { ...saved } : {};
  } catch {
    return {};
  }
}

function writeUndeliveredSelections(selections: Record<string, SelectedElementInfo>): void {
  try {
    if (Object.keys(selections).length) localStorage.setItem(UNDELIVERED_SELECTIONS_KEY, JSON.stringify(selections));
    else localStorage.removeItem(UNDELIVERED_SELECTIONS_KEY);
  } catch {
    logger.warn('Undelivered selections not saved, kept in memory only');
  }
}

export const useMessageActionStore = create<MessageActionState>((set, get) => ({
  _send: null,
  _getMessages: null,
  _restoreComposer: null,
  previewFeedback: {},
  undeliveredSelections: readUndeliveredSelections(),

  register: (send, getMessages, restoreComposer) => set({
    _send: send,
    _getMessages: getMessages,
    _restoreComposer: restoreComposer ?? null,
  }),
  unregister: () => set({ _send: null, _getMessages: null, _restoreComposer: null }),

  sendPrompt: async (content: string, context?: SendContext) => {
    const refuse = (reason: string, error?: unknown): ChatSendDelivery => {
      logger.warn('Prompt not sent', { reason, error: error instanceof Error ? error.name : undefined });
      toast.error(languages[useAppStore.getState().language].turnCard.sendFailed);
      return { outcome: 'failed' };
    };
    if (!get()._send) {
      const sessionId = useSessionStore.getState().currentSessionId;
      const coverAgain = uncoverChat();
      if (!await waitForSender()) {
        coverAgain();
        return refuse('sender_unavailable');
      }
      if (useSessionStore.getState().currentSessionId !== sessionId) return refuse('session_changed');
    }
    const { _send } = get();
    if (!_send) return refuse('sender_unavailable');
    try {
      return (await _send(content, context)) ?? { outcome: 'sent' };
    } catch (error) {
      return refuse('sender_threw', error);
    }
  },

  setPreviewFeedbackText: (tabId, text) => set(({ previewFeedback }) => ({
    previewFeedback: { ...previewFeedback, [tabId]: { ...previewFeedback[tabId], sending: previewFeedback[tabId]?.sending ?? false, text } },
  })),

  submitPreviewFeedback: async (tabId) => {
    const draft = get().previewFeedback[tabId];
    const content = draft?.text.trim();
    if (!draft || !content || draft.sending) return;
    const sessionId = useSessionStore.getState().currentSessionId;
    // 现在就取选区：等聊天挂回来的工夫里，当前页签和选中元素都可能变。
    const livePreviewSelection = useComposerStore.getState().buildContext()?.livePreviewSelection ?? null;
    const target = feedbackTarget(livePreviewSelection);
    // 只有原样重发才是同一条。改了字或换了元素还沿用旧编号，会被在途的旧重试顶替掉；旧的那条留在聊天里自己重试。
    const last = draft.submitted;
    const clientMessageId = last?.sessionId === sessionId && last.content === content && last.target === target
      ? last.clientMessageId
      : generateMessageId();
    set(({ previewFeedback }) => ({
      previewFeedback: { ...previewFeedback, [tabId]: { text: draft.text, sending: true, submitted: { clientMessageId, sessionId, content, target } } },
    }));
    const delivery = await get().sendPrompt(content, { clientMessageId, livePreviewSelection });
    get().settleSend(clientMessageId, delivery, livePreviewSelection);
  },

  settleSend: (clientMessageId, delivery, selection) => {
    const accepted = isChatSendAccepted(delivery);
    const { [clientMessageId]: known, ...others } = get().undeliveredSelections;
    const keep = !accepted && selection;
    if (known || keep) {
      const undeliveredSelections = Object.fromEntries(
        Object.entries(keep ? { ...others, [clientMessageId]: selection } : others).slice(-MAX_UNDELIVERED_SELECTIONS),
      );
      set({ undeliveredSelections });
      writeUndeliveredSelections(undeliveredSelections);
    }
    set(({ previewFeedback }) => ({
      previewFeedback: Object.fromEntries(Object.entries(previewFeedback).flatMap(([tabId, draft]) => {
        if (draft.submitted?.clientMessageId !== clientMessageId) return [[tabId, draft]];
        if (!accepted) return [[tabId, { ...draft, sending: false }]];
        return draft.text.trim() === draft.submitted.content ? [] : [[tabId, { text: draft.text, sending: false }]];
      })),
    }));
  },

  resolveSendContext: (composer, context) => {
    const { livePreviewSelection: current, ...rest } = composer ?? {};
    const retryId = context?.clientMessageId;
    const pinned = context?.livePreviewSelection !== undefined
      ? context.livePreviewSelection
      : retryId ? get().undeliveredSelections[retryId] : current;
    const resolved: ConversationEnvelopeContext = {
      ...rest,
      ...(pinned ? { livePreviewSelection: pinned } : {}),
      ...(context?.localityAnchor ? { localityAnchor: context.localityAnchor } : {}),
    };
    return Object.keys(resolved).length > 0 ? resolved : undefined;
  },

  regenerateMessage: (messageId: string) => {
    const { _send, _getMessages, _restoreComposer } = get();
    if (!_send || !_getMessages) return false;

    const messages = _getMessages();
    const sessionId = useSessionStore.getState().currentSessionId;
    const running = Boolean(
      sessionId && useSessionStore.getState().isSessionRunning(sessionId),
    );
    // Find the assistant message, then look backward for the preceding user message
    const idx = messages.findIndex((m) => m.id === messageId);
    if (idx < 0) return false;

    const blockMissingImageResend = (
      content: string,
      attachments: MessageAttachment[],
      clientMessageId?: string,
    ): false => {
      const intact = attachments.filter((attachment) => !isImageAttachmentMissingData(attachment));
      _restoreComposer?.({
        content,
        attachments: intact,
        ...(clientMessageId ? { clientMessageId } : {}),
      });
      toast.error(languages[useAppStore.getState().language].turnCard.failedImageDataLost);
      return false;
    };

    // 失败用户气泡留在时间线上；错误消息仍可挂 retryPrompt / retryClientMessageId。
    // 有锚点就用锚点——否则往回找会命中**上一轮**的提问，把已经答完的问题重发一遍。
    const anchor = messages[idx].metadata as
      {
        retryPrompt?: unknown;
        retryAttachments?: unknown;
        retrySessionId?: unknown;
        retryClientMessageId?: unknown;
      } | undefined;
    // 锚点绑了会话就必须对得上：错误消息会落到**当下**的会话，跨会话重试等于把
    // A 的内容和附件发进 B，污染 B 的上下文（ai-review #1694 第六轮）。
    // 对不上就当没有锚点，回落到往回找——那条路本来就只看本会话的消息。
    const anchorSessionId = typeof anchor?.retrySessionId === 'string' ? anchor.retrySessionId : undefined;
    const anchorUsable = !anchorSessionId
      || anchorSessionId === useSessionStore.getState().currentSessionId;
    const retryPrompt = anchor?.retryPrompt;
    const retryAttachments = Array.isArray(anchor?.retryAttachments)
      ? (anchor.retryAttachments as MessageAttachment[])
      : undefined;
    const retryClientMessageId = typeof anchor?.retryClientMessageId === 'string'
      ? anchor.retryClientMessageId
      : undefined;
    // 时间线上同 id 的当前用户消息是真源：A 失败 → 编辑成 B 再失败后，点第一张
    // 错误卡不能把化石 retryPrompt（A）覆盖掉已经在气泡上的 B。
    if (anchorUsable && retryClientMessageId) {
      const liveUser = messages.find(
        (message) => message.id === retryClientMessageId && message.role === 'user',
      );
      if (liveUser && (liveUser.content?.trim() || liveUser.attachments?.length)) {
        if (liveUser.attachments?.some(isImageAttachmentMissingData)) {
          return blockMissingImageResend(liveUser.content ?? '', liveUser.attachments, retryClientMessageId);
        }
        const retryContext = {
          ...(liveUser.attachments?.length ? { attachments: liveUser.attachments } : {}),
          clientMessageId: retryClientMessageId,
        };
        _send(liveUser.content ?? '', retryContext);
        return true;
      }
    }
    // 纯附件消息的 retryPrompt 是空串——有附件就照样能重试，别按文本判。
    // 没有同 id 用户气泡时才退回锚点化石（旧路径：乐观气泡曾被删掉）。
    if (anchorUsable && typeof retryPrompt === 'string' && (retryPrompt.trim() || retryAttachments?.length)) {
      if (retryAttachments?.some(isImageAttachmentMissingData)) {
        return blockMissingImageResend(retryPrompt, retryAttachments, retryClientMessageId);
      }
      const retryContext = {
        ...(retryAttachments?.length ? { attachments: retryAttachments } : {}),
        ...(retryClientMessageId ? { clientMessageId: retryClientMessageId } : {}),
      };
      if (Object.keys(retryContext).length > 0) _send(retryPrompt, retryContext);
      else _send(retryPrompt);
      return true;
    }

    // 传进来的就是一问（首字前停下、没有助手消息的那一轮）时从它自己找起，不然会落到上一问。
    for (let i = messages[idx].role === 'user' ? idx : idx - 1; i >= 0; i--) {
      if (isResendableQuestion(messages[i])) {
        const failed = messages[i].metadata?.sendFailed === true;
        if (running && !failed) return false;
        const userAttachments = messages[i].attachments;
        if (failed && userAttachments?.some(isImageAttachmentMissingData)) {
          return blockMissingImageResend(messages[i].content ?? '', userAttachments, messages[i].id);
        }
        const retryContext = {
          ...(userAttachments?.length ? { attachments: userAttachments } : {}),
          ...(failed && messages[i].id ? { clientMessageId: messages[i].id } : {}),
        };
        const prompt = messages[i].content ?? '';
        if (Object.keys(retryContext).length > 0) _send(prompt, retryContext);
        else _send(prompt);
        return true;
      }
    }
    return false;
  },

  editAndResendMessage: (messageId) => {
    const { _restoreComposer, _getMessages } = get();
    if (!_restoreComposer || !_getMessages) return;
    const target = _getMessages().find((message) => message.id === messageId);
    if (target?.role !== 'user' || target.metadata?.sendFailed !== true || !target.id) return;
    if (!target.content?.trim() && !target.attachments?.length) return;
    const intact = target.attachments?.filter((attachment) => !isImageAttachmentMissingData(attachment));
    const droppedHollow = (intact?.length ?? 0) < (target.attachments?.length ?? 0);
    _restoreComposer({
      content: target.content ?? '',
      ...(intact?.length ? { attachments: intact } : {}),
      clientMessageId: target.id,
    });
    if (droppedHollow) toast.error(languages[useAppStore.getState().language].turnCard.failedImageDataLost);
  },

  regenerateLast: () => {
    const { _getMessages, regenerateMessage } = get();
    if (!_getMessages) return false;
    const messages = _getMessages();
    // 最后一轮 = 最后一条助手消息，或后面还没有回复的一问：首字前停下的一轮没有助手消息
    // （开轮前就停，或空草稿随停止被清掉），越过这一问去找助手消息会把上一轮已答完的问题重发一遍。
    for (let i = messages.length - 1; i >= 0; i--) {
      if ((messages[i].role === 'assistant' || isResendableQuestion(messages[i])) && messages[i].id) {
        regenerateMessage(messages[i].id);
        return true;
      }
    }
    return false;
  },

  createForkFromReply: async (messageId: string, workspaceMode = 'shared_current') => {
    const sessionStore = useSessionStore.getState();
    const sessionId = sessionStore.currentSessionId;
    if (!sessionId) return;
    const language = useAppStore.getState().language;
    const forkCopy = languages[language].chatTrace.fork;
    if (sessionStore.isSessionRunning(sessionId)) {
      toast.error(forkCopy.stillRunning);
      return;
    }

    try {
      const result = await ipcService.invokeDomain<CreateSessionForkResult>(
        IPC_DOMAINS.SESSION,
        'fork',
        {
          sourceSessionId: sessionId,
          anchorAssistantMessageId: messageId,
          idempotencyKey: createForkIdempotencyKey(sessionId, messageId),
          workspaceMode,
        },
      );
      // The source task remains untouched. Refresh the list so lineage is visible,
      // then load the independently persisted child through the normal session path.
      await useSessionStore.getState().loadSessions({ silent: true });
      await useSessionStore.getState().switchSession(result.childSession.id);
      const workspaceLabel = language === 'en'
        ? forkCopy.workspaceModes[workspaceMode]
        : result.workspaceLabel;
      toast.success(forkCopy.created.replace('{label}', workspaceLabel));
    } catch (error) {
      toast.error(forkCopy.failed.replace('{error}', error instanceof Error ? error.message : String(error)));
    }
  },
}));
