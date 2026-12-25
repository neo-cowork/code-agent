import { getProjectDetail } from '../../../services/projectClient';
import { requestedWorkCardFile, workCardFileReason } from '@shared/neoTag/fileOutput';
import { useAppStore } from '../../../stores/appStore';
import { useWorkbenchFocusStore } from '../../../stores/workbenchFocusStore';
import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Brain, Check, ChevronDown, ChevronRight, HelpCircle, Loader2, MessageSquare, Send, Sparkles, X } from 'lucide-react';
import type { NeoWorkCardDetail, NeoWorkCardPriority } from '@shared/contract/tag';
import type { Message } from '@shared/contract/message';
import type { Language } from '../../../i18n';
import {
  isInternalRuntimeText,
  NEO_WORK_CARD_PHASE_CHIP_STYLE,
  NEO_WORK_CARD_PHASE_LABEL,
  statusPhase,
} from '../chat/neoWorkCardPhase';
import {
  extractNeoTopicRounds,
  fetchConversationMessages,
  formatRequesterLabel,
  mergeTopicRounds,
  topicConversationIds,
  topicPrimaryConversationId,
  type NeoTopicRound,
} from './projectCollaborationData';
import { useNeoWorkCardStore } from '../../../stores/neoWorkCardStore';
import { useI18n } from '../../../hooks/useI18n';
import { formatPathForDisplay } from '../../../utils/formatPathForDisplay';
import { formatDateTime } from '../../../utils/formatDateTime';
import { toast } from '../../../hooks/useToast';
import { Badge, Button } from '../../primitives';
import type { Components } from 'react-markdown';
import { useMarkdownCore } from '../chat/MessageBubble/markdownCoreLoader';

// ============================================================================
// Topic 详情（Neo Tag 轻量化重设计）
// 一个 topic = 一次 @neo 协作。详情展示真实内容：每轮请求原话 + Neo 最终回复
// （真源=源会话消息，delta 记账文案不进用户视野）、产物、记忆候选、跳回会话。
// ============================================================================

export interface ProjectCollaborationDetailPaneProps {
  detail: NeoWorkCardDetail | null;
  currentUser?: { id?: string | null; name?: string | null; email?: string | null } | null;
  /** 注入的各会话消息（测试/fixture 用）。传入时绕开 IPC 拉取（ADR-035：topic 可跨多会话）。 */
  messagesByConversation?: Record<string, Message[]>;
  onOpenConversation?: (sessionId: string) => void;
  onCancel?: (workCardId: string) => void | Promise<void>;
  onArchive?: (workCardId: string) => void | Promise<void>;
  onApproveMemory?: (candidateId: string) => void | Promise<void>;
}

function formatTime(timestamp: number, lang: Language): string {
  return formatDateTime(timestamp, lang);
}

function uniqueNonEmpty(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

/** 原生 <input type="date"> 的 yyyy-mm-dd 值（本地时区）；dueAt 空 → 空串（清空=传 null）。 */
function toDateInputValue(dueAt: number | null | undefined): string {
  if (dueAt == null) return '';
  const date = new Date(dueAt);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

const REPLY_CLAMP_CHARS = 600;

const CARD_REPLY_MARKDOWN: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
};

const RoundItem: React.FC<{
  round: NeoTopicRound;
  index: number;
  renderMarkdown: boolean;
  onOpenConversation?: (sessionId: string) => void;
}> = ({ round, index, renderMarkdown, onOpenConversation }) => {
  const { t, language } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { conversationId } = round;
  // Models sometimes wrap the proposed file in a Markdown code fence.
  const reply = renderMarkdown
    ? (round.reply ?? '').replace(/^```(?:markdown|md)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gim, '$1')
    : round.reply ?? '';
  const needsClamp = reply.length > REPLY_CLAMP_CHARS;
  const shownReply = expanded || !needsClamp ? reply : `${reply.slice(0, REPLY_CLAMP_CHARS)}…`;
  const MarkdownCore = useMarkdownCore(renderMarkdown ? shownReply : '');
  return (
    <div className="rounded-md border border-zinc-800 bg-zinc-950/40 px-3 py-2.5" data-testid={`neo-topic-round-${index}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 text-[12px] leading-5 text-zinc-300">
          <span className="mr-1.5 rounded border border-zinc-800 bg-zinc-900 px-1 text-[10px] text-zinc-500">{t.neoTopics.you}</span>
          <span className="whitespace-pre-wrap break-words">{round.request}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="text-[10px] text-zinc-600">{formatTime(round.at, language)}</span>
          {/* 轮级跳转（ADR-035）：跳到该轮真正发生的会话 */}
          {onOpenConversation && conversationId && (
            <button
              type="button"
              onClick={() => onOpenConversation(conversationId)}
              className="inline-flex items-center gap-0.5 rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-[10px] text-zinc-500 hover:border-badge-success/30 hover:text-badge-success"
              data-testid={`neo-topic-round-open-${index}`}
            >
              <MessageSquare className="h-2.5 w-2.5" />{t.neoTopics.openConversation}
            </button>
          )}
        </span>
      </div>
      <div className="mt-2 flex items-start gap-1.5">
        <span className="mt-0.5 flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full border border-badge-success/30 bg-emerald-500/15">
          <Sparkles className="h-2 w-2 text-badge-success" />
        </span>
        {round.reply ? (
          <div className="min-w-0 flex-1 text-[12px] leading-5 text-zinc-400">
            {renderMarkdown && MarkdownCore
              ? <div className="space-y-2 break-words"><MarkdownCore content={shownReply} components={CARD_REPLY_MARKDOWN} /></div>
              : <span className="whitespace-pre-wrap break-words">{shownReply}</span>}
            {needsClamp && (
              <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                className="ml-1 inline-flex items-center gap-0.5 text-[11px] text-badge-success/80 hover:text-badge-success"
              >
                {expanded ? <>{t.neoTopics.collapseReply}<ChevronDown className="h-3 w-3" /></>
                  : <>{t.neoTopics.expandReply}<ChevronRight className="h-3 w-3" /></>}
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[12px] text-zinc-600">
            <Loader2 className="h-3 w-3 animate-spin" />{t.neoTopics.noReply}
          </div>
        )}
      </div>
    </div>
  );
};

function FileGrant({ workCard, path }: { workCard: NeoWorkCardDetail['workCard']; path: string }) {
  const { t } = useI18n();
  const [projectName, setProjectName] = useState('');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const act = async () => {
    setPending(true);
    setFailed(false);
    try {
      if (!projectName) {
        const { project } = await getProjectDetail(workCard.projectId);
        if (project.id !== workCard.projectId || !project.name) {
          setFailed(true);
          return;
        }
        setProjectName(project.name);
      } else {
        await useNeoWorkCardStore.getState().grantFile({ workCardId: workCard.id, path });
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="mt-2 space-y-2 text-zinc-200">
      {projectName ? (
        <>
          <div className="break-all">{t.neoTopics.grantProject} · {projectName}</div>
          <div>{t.neoTopics.grantScope}</div>
          <div className="break-all font-medium">{formatPathForDisplay(path)}</div>
          <div className="flex gap-2">
            <Button size="sm" disabled={pending} data-testid="neo-topic-detail-file-grant-confirm" onClick={act}>
              {t.neoTopics.grantConfirm}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} data-testid="neo-topic-detail-file-grant-cancel"
              onClick={() => { setProjectName(''); setFailed(false); }}>
              {t.common.cancel}
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" disabled={pending} data-testid="neo-topic-detail-file-grant" onClick={act}>
          {t.neoTopics.grantFile}
        </Button>
      )}
      {failed && <div role="alert">{t.neoTopics.WORK_CARD_FILE_SCOPE_UNAVAILABLE}</div>}
    </div>
  );
}

export const ProjectCollaborationDetailPane: React.FC<ProjectCollaborationDetailPaneProps> = ({
  detail,
  currentUser,
  messagesByConversation,
  onOpenConversation,
  onCancel,
  onArchive,
  onApproveMemory,
}) => {
  const detailUpdatedAt = detail?.workCard.updatedAt ?? 0;
  const [loadedByConversation, setLoadedByConversation] = useState<Record<string, Message[]>>({});
  const [followUpText, setFollowUpText] = useState('');
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [followUpSending, setFollowUpSending] = useState(false);
  const { t, language } = useI18n();

  // topic 参与过的会话集合（ADR-035）：源会话 + 各轮 delta 归属；老卡自然退化为单会话
  const conversationIds = useMemo(
    () => (detail ? topicConversationIds(detail) : []),
    [detail, detailUpdatedAt],
  );
  const conversationIdsKey = conversationIds.join('|');

  // 注入了 messagesByConversation（测试/fixture）就不走 IPC；否则逐会话拉取（fail-safe：单会话失败返回空）
  useEffect(() => {
    if (messagesByConversation !== undefined || conversationIds.length === 0) return;
    let cancelled = false;
    void Promise.all(conversationIds.map(async (conversationId) => ({
      conversationId,
      messages: await fetchConversationMessages(conversationId),
    }))).then((buckets) => {
      if (cancelled) return;
      setLoadedByConversation(Object.fromEntries(buckets.map((bucket) => [bucket.conversationId, bucket.messages])));
    });
    return () => { cancelled = true; };
  }, [messagesByConversation, conversationIdsKey, detailUpdatedAt]);

  if (!detail) {
    return (
      <div
        className="hidden min-h-0 items-center justify-center px-6 text-center text-sm text-zinc-600 xl:flex"
        data-testid="neo-topic-detail-empty"
      >
        {t.neoTopics.detailEmpty}
      </div>
    );
  }

  const { workCard, deltas } = detail;
  const phase = statusPhase(workCard.status);
  const latestDelta = deltas.at(-1);
  const revision = detail.approvedRevision ?? detail.currentRevision;
  const requestedFile = requestedWorkCardFile(revision);
  const fileReason = phase === 'failed' ? workCardFileReason(workCard.blockedReason) : undefined;
  const awaitingGrant = fileReason === 'WORK_CARD_FILE_NOT_AUTHORIZED' && requestedFile;
  const granted = awaitingGrant && revision?.writeScope.fileGrant;
  const deliveredFile = requestedFile && phase === 'done' && latestDelta?.changedFiles.includes(requestedFile)
    ? revision?.writeScope.fileGrant?.absolutePath
    : undefined;
  // ② topic 主会话规则：主入口 = 最近一轮落点会话，源会话降级为次入口
  const primaryConversationId = topicPrimaryConversationId(detail);
  // blockedReason（host 侧真实阻塞原因）优先于从 delta.risks 猜的文案；为空保持旧回退。
  // runtime 生命周期记账串（如 waiting 态的 "Runtime paused..."）不是给用户看的，过既有过滤器。
  const rawBlockedReason = workCard.blockedReason?.trim() || null;
  const blockedReason = fileReason ? t.neoTopics[fileReason]
    : rawBlockedReason && !isInternalRuntimeText(rawBlockedReason) ? rawBlockedReason : null;
  const messageSource = messagesByConversation ?? loadedByConversation;
  const rounds = mergeTopicRounds(conversationIds.map((conversationId) =>
    extractNeoTopicRounds(messageSource[conversationId] ?? [], workCard.id, conversationId)));

  // 详情页追问（ADR-035）：落最近一轮的会话（详情页没有"当前会话"语境，最近轮 = topic 最新上下文所在）
  const followUpConversationId = rounds.at(-1)?.conversationId ?? workCard.sourceConversationId;
  const canFollowUp = phase !== 'running' && phase !== 'needs_input' && workCard.status !== 'archived' && workCard.status !== 'cancelled';
  const sendFollowUp = async () => {
    const text = followUpText.trim();
    if (!text || followUpSending) return;
    setFollowUpSending(true);
    setFollowUpError(null);
    try {
      await useNeoWorkCardStore.getState().continueAndRun({
        workCardId: workCard.id,
        conversationId: followUpConversationId,
        userText: text,
        requesterUserId: currentUser?.id ?? 'local-user',
      });
      setFollowUpText('');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = workCardFileReason(message);
      setFollowUpError(reason ? t.neoTopics[reason] : message);
    } finally {
      setFollowUpSending(false);
    }
  };
  const checklist = uniqueNonEmpty(deltas.flatMap((delta) => delta.completed)).filter(
    (item) => !isInternalRuntimeText(item),
  );
  const changedFiles = uniqueNonEmpty(deltas.flatMap((delta) => delta.changedFiles));
  const openQuestions = uniqueNonEmpty(latestDelta?.openQuestions ?? []).filter((item) => !isInternalRuntimeText(item));
  const errors = blockedReason ? [blockedReason] : uniqueNonEmpty(latestDelta?.risks ?? []);
  const pendingMemory = detail.memoryCandidates.filter((candidate) => candidate.status === 'pending');
  const isActive = phase === 'running' || phase === 'needs_input';

  // S1 最小元数据编辑：priority 四档 + 截止（清空=传 null），失败 toast
  const actorUserId = currentUser?.id ?? 'local-user';
  const handlePriorityChange = (value: string) => {
    void useNeoWorkCardStore.getState().updateMeta({
      workCardId: workCard.id,
      actorUserId,
      priority: value as NeoWorkCardPriority,
    }).catch((error) => {
      toast.error(error instanceof Error ? error.message : t.neoTopics.updateMetaFailed);
    });
  };
  const handleDueAtChange = (value: string) => {
    void useNeoWorkCardStore.getState().updateMeta({
      workCardId: workCard.id,
      actorUserId,
      dueAt: value ? new Date(`${value}T00:00:00`).getTime() : null,
    }).catch((error) => {
      toast.error(error instanceof Error ? error.message : t.neoTopics.updateMetaFailed);
    });
  };

  // ③「接着做」：先记下这张卡和它的主会话，再打开那个会话。清目标的监听只在会话 id 变化时动手，
  // 不会把刚写上、还没切过去的目标清掉。
  const handleFollowUpInChat = () => {
    useNeoWorkCardStore.getState().setContinuationTarget({
      workCardId: workCard.id,
      title: workCard.title,
      conversationId: primaryConversationId,
    });
    onOpenConversation?.(primaryConversationId);
    if (requestedFile) useWorkbenchFocusStore.getState().setWorkbenchFocused(false);
  };

  return (
    <div className="px-4 py-4" data-testid="neo-topic-detail">
      {/* 头 */}
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-badge-success" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold leading-6 text-zinc-100">{workCard.title}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
            <Badge className={`font-medium ${NEO_WORK_CARD_PHASE_CHIP_STYLE[granted ? 'running' : phase]}`}>
              {phase === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
              {granted ? t.neoTopics.fileGranted : fileReason ? t.neoTopics.fileUndelivered
                : requestedFile && phase === 'done' ? t.neoTopics.fileCompleted : requestedFile ? t.neoTopics.phaseFilters[phase] : NEO_WORK_CARD_PHASE_LABEL[phase]}
            </Badge>
            <span>{t.neoTopics.requester} {requestedFile && workCard.requesterUserId === 'local-user'
              ? t.neoTopics.you : formatRequesterLabel(workCard.requesterUserId, currentUser, language)}</span>
            <span>{t.neoTopics.updated} {formatTime(workCard.updatedAt, language)}</span>
            <select
              value={workCard.priority ?? 'medium'}
              onChange={(event) => handlePriorityChange(event.target.value)}
              className="h-6 rounded-md border border-zinc-800 bg-zinc-900 px-1 text-[11px] text-zinc-400 outline-none focus:border-badge-success/60"
              data-testid="neo-topic-detail-priority"
            >
              <option value="urgent">{t.neoTopics.priorityUrgent}</option>
              <option value="high">{t.neoTopics.priorityHigh}</option>
              <option value="medium">{t.neoTopics.priorityMedium}</option>
              <option value="low">{t.neoTopics.priorityLow}</option>
            </select>
            <label className="inline-flex h-6 items-center gap-1 text-[11px] text-zinc-500">
              {t.neoTopics.duePrefix}
              <input
                type="date"
                value={toDateInputValue(workCard.dueAt)}
                onChange={(event) => handleDueAtChange(event.target.value)}
                className="h-6 rounded-md border border-zinc-800 bg-zinc-900 px-1 text-[11px] text-zinc-400 outline-none focus:border-badge-success/60"
                data-testid="neo-topic-detail-due"
              />
            </label>
          </div>
        </div>
        {onOpenConversation && (
          <span className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenConversation(primaryConversationId)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-badge-success/25 bg-emerald-500/10 px-2 text-xs text-badge-success hover:bg-emerald-500/15"
              data-testid="neo-topic-detail-open-conversation"
            >
              <MessageSquare className="h-3 w-3" />{t.neoTopics.openConversation}
            </button>
            {primaryConversationId !== workCard.sourceConversationId && (
              <button /* ds-allow:button: 次级「源会话」跳转是面板既有小按钮写法的延续（紧凑 border chip），Button primitive 变体不适配 */
                type="button"
                onClick={() => onOpenConversation(workCard.sourceConversationId)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-700/70 bg-zinc-800/60 px-2 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                data-testid="neo-topic-detail-open-source"
              >
                <MessageSquare className="h-3 w-3" />{t.neoTopics.openSourceConversation}
              </button>
            )}
          </span>
        )}
      </div>

      {/* 进行中 */}
      {phase === 'running' && (
        <div className="mt-3 flex items-start gap-1.5 text-[13px] leading-5 text-badge-success/90">
          <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-badge-success" />
          <span>{t.neoTopics.working}</span>
        </div>
      )}

      {/* 待你确认 */}
      {phase === 'needs_input' && (
        <div className="mt-3 rounded-md border border-badge-warning/20 bg-amber-400/[0.06] px-3 py-2 text-[13px] leading-5 text-badge-warning/90">
          <div className="mb-1 flex items-center gap-1 text-badge-warning/80"><HelpCircle className="h-3.5 w-3.5" />{t.neoTopics.waiting}</div>
          {blockedReason
            ? <div data-testid="neo-topic-detail-blocked-reason">{blockedReason}</div>
            : openQuestions.length > 0
              ? openQuestions.map((question, index) => <div key={index}>· {question}</div>)
              : <div>{t.neoTopics.waitingHint}</div>}
        </div>
      )}

      {/* 失败 */}
      {granted && (
        <div role="status" className="mt-3 break-words rounded-md bg-emerald-500/10 px-3 py-2 text-[13px] text-badge-success">
          <div>{t.neoTopics.fileGranted} · {formatPathForDisplay(requestedFile)}</div>
          {t.neoTopics.fileGrantedHint}
        </div>
      )}
      {!granted && phase === 'failed' && errors.length > 0 && (
        <div
          className="mt-3 rounded-md border border-badge-danger/20 bg-rose-400/[0.06] px-3 py-2 text-[13px] leading-5 text-badge-danger/90"
          data-testid="neo-topic-detail-failed"
        >
          {fileReason && requestedFile && (
            <div className="break-all font-medium">{t.neoTopics.requestedFile} · {formatPathForDisplay(requestedFile)}</div>
          )}
          {errors.map((error, index) => <div key={index}>{error}</div>)}
          {awaitingGrant && <FileGrant key={workCard.currentRevisionId} workCard={workCard} path={awaitingGrant} />}
        </div>
      )}

      {/* 每轮执行结果（真源=源会话消息） */}
      {rounds.length > 0 && (
        <div className="mt-4" data-testid="neo-topic-detail-rounds">
          <div className="mb-1.5 text-[11px] font-medium text-zinc-500">
            {t.neoTopics.results}{rounds.length > 1 ? ` · ${t.neoTopics.roundCount.replace('{count}', String(rounds.length))}` : ''}
          </div>
          <div className="grid gap-2">
            {rounds.map((round, index) => (
              <RoundItem
                key={`${round.at}-${index}`}
                round={round}
                index={index}
                renderMarkdown={Boolean(requestedFile)}
                onOpenConversation={onOpenConversation}
              />
            ))}
          </div>
        </div>
      )}

      {/* agent 自报的工作清单（记账文案已滤掉） */}
      {checklist.length > 0 && (
        <ul className="mt-4 grid gap-1.5" data-testid="neo-topic-detail-checklist">
          {checklist.map((item, index) => (
            <li key={`${index}-${item}`} className="flex items-start gap-1.5 text-[13px] leading-5 text-zinc-300">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-badge-success" />
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ul>
      )}

      {/* 产物：改动的文件 */}
      {deliveredFile && onOpenConversation && (
        <div className="mt-4">
          <div className="mb-1.5 text-[11px] font-medium text-zinc-500">{t.neoTopics.fileDelivered}</div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              onOpenConversation(primaryConversationId);
              useAppStore.getState().openPreview(deliveredFile);
            }}
          >
            {requestedFile && formatPathForDisplay(requestedFile)}
          </Button>
        </div>
      )}
      {!requestedFile && changedFiles.length > 0 && (
        <div className="mt-4">
          <div className="mb-1.5 text-[11px] font-medium text-zinc-500">{t.neoTopics.artifacts}</div>
          <div className="grid gap-1" data-testid="neo-topic-detail-files">
            {changedFiles.slice(0, 20).map((file) => (
              <div key={file} className="truncate rounded border border-zinc-800 bg-zinc-950/45 px-2 py-1 text-[11px] text-zinc-400">{file}</div>
            ))}
          </div>
        </div>
      )}

      {/* 记忆候选 */}
      {pendingMemory.length > 0 && (
        <div className="mt-4" data-testid="neo-topic-detail-memory">
          <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-badge-accent/70">
            <Brain className="h-3.5 w-3.5" />{t.neoTopics.memorable}
          </div>
          <div className="grid gap-1.5">
            {pendingMemory.map((candidate) => (
              <div key={candidate.id} className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-badge-accent/15 bg-fuchsia-400/[0.05] px-2.5 py-1.5 text-[12px] text-badge-accent/90">
                <span className="min-w-0 truncate">{candidate.text}</span>
                <button
                  type="button"
                  onClick={() => onApproveMemory?.(candidate.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-badge-accent/25 bg-fuchsia-400/10 px-1.5 py-0.5 text-[11px] text-badge-accent hover:bg-fuchsia-400/15"
                  data-testid={`neo-topic-detail-approve-memory-${candidate.id}`}
                >
                  {t.neoTopics.writeMemory}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 追问（ADR-035）：同 topic 追加一轮，落最近一轮的会话 */}
      {canFollowUp && (
        <div className="mt-4" data-testid="neo-topic-detail-followup">
          {onOpenConversation && (
            <button /* ds-allow:button: 「接着做」是面板既有小按钮写法的延续（紧凑 border chip），Button primitive 变体不适配 */
              type="button"
              onClick={handleFollowUpInChat}
              className="mb-2 inline-flex h-7 items-center gap-1 rounded-md border border-badge-success/25 bg-emerald-500/10 px-2 text-xs text-badge-success hover:bg-emerald-500/15"
              data-testid="neo-topic-detail-followup-chat"
            >
              <MessageSquare className="h-3 w-3" />{requestedFile ? t.neoTopics.fileContinue : t.neoTopics.followUp}
            </button>
          )}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={followUpText}
              onChange={(event) => setFollowUpText(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void sendFollowUp(); }}
              placeholder={t.neoTopics.followUpPlaceholder}
              className="h-8 min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 text-[12px] text-zinc-200 placeholder:text-zinc-600 focus:border-badge-success/40 focus:outline-none"
              data-testid="neo-topic-detail-followup-input"
            />
            <button
              type="button"
              onClick={() => void sendFollowUp()}
              disabled={followUpSending || !followUpText.trim()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-badge-success/25 bg-emerald-500/10 px-2.5 text-xs text-badge-success hover:bg-emerald-500/15 disabled:opacity-40"
              data-testid="neo-topic-detail-followup-send"
            >
              {followUpSending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}{t.neoTopics.sendFollowUp}
            </button>
          </div>
          {followUpError && (
            <div className="mt-1.5 text-[11px] text-badge-danger/90" data-testid="neo-topic-detail-followup-error">{followUpError}</div>
          )}
        </div>
      )}

      {/* 收尾动作：活动中→取消 / 终态→归档 */}
      <div className="mt-5 flex flex-wrap gap-2">
        {isActive ? (
          <button
            type="button"
            onClick={() => onCancel?.(workCard.id)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-700/70 bg-zinc-800/60 px-2 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
            data-testid="neo-topic-detail-cancel"
          >
            <X className="h-3 w-3" />{t.common.cancel}
          </button>
        ) : workCard.status !== 'archived' ? (
          <button
            type="button"
            onClick={() => onArchive?.(workCard.id)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-700/70 bg-zinc-800/60 px-2 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
            data-testid="neo-topic-detail-archive"
          >
            <Archive className="h-3 w-3" />{t.neoTopics.archiveCard}
          </button>
        ) : null}
      </div>
    </div>
  );
};

export default ProjectCollaborationDetailPane;
