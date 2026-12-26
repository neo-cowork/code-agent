import type {
  NeoTagContextPack,
  NeoMemoryCandidate,
  NeoWorkCard,
  NeoWorkCardDelta,
  NeoWorkCardDetail,
  NeoWorkCardPriority,
  NeoWorkCardRevision,
} from '@shared/contract/tag';
import type { Message } from '@shared/contract/message';
import { IPC_DOMAINS } from '@shared/ipc';
import { defaultLanguage, languages, type Language } from '../../../i18n';
import { interpolate } from '../../../i18n/interpolate';
import { statusPhase } from '../chat/neoWorkCardPhase';

// ============================================================================
// Topic 详情的多轮执行结果：实现已搬 shared（host prompt 层与 renderer 共用，ADR-035），
// 这里 re-export 保持既有 import 路径不变。
// ============================================================================

export type { NeoTopicRound } from '@shared/neoTag/topicRounds';
export { extractNeoTopicRounds, mergeTopicRounds, topicConversationIds, topicPrimaryConversationId } from '@shared/neoTag/topicRounds';

/** 只读拉取某个会话的消息（供 topic 详情回溯多轮结果；失败静默返回空）。 */
export async function fetchConversationMessages(sessionId: string): Promise<Message[]> {
  try {
    const response = await window.domainAPI?.invoke<Message[]>(IPC_DOMAINS.SESSION, 'getMessages', { sessionId });
    if (!response?.success) return [];
    return response.data ?? [];
  } catch {
    return [];
  }
}

/**
 * 把发起人 userId 显示成人话：当前用户显示成「我（名字）」，其他人显示原 id。
 * 本地单用户场景下大多是自己，没有单独的成员目录，先做最诚实的映射。
 */
export function formatRequesterLabel(
  requesterUserId: string,
  currentUser?: { id?: string | null; name?: string | null; email?: string | null } | null,
  language: Language = defaultLanguage,
): string {
  const copy = languages[language].neoTopics;
  const id = requesterUserId?.trim() || copy.requesterUnknown;
  const currentId = currentUser?.id?.trim();
  if (currentId && currentId === id) {
    const name = currentUser?.name?.trim() || currentUser?.email?.trim();
    return name ? interpolate(copy.requesterMeNamed, { name }) : copy.requesterMe;
  }
  return id;
}

export interface ProjectCollaborationWorkCardRecord {
  card: NeoWorkCard;
  revision: NeoWorkCardRevision;
  delta?: NeoWorkCardDelta;
  contextPack?: NeoTagContextPack;
  memoryCandidates?: NeoMemoryCandidate[];
}

export interface ProjectCollaborationBadge {
  /** topic 总数 */
  topicCount: number;
  /** 活动中（运行中 + 待你确认） */
  activeCount: number;
  runningCount: number;
  needsInputCount: number;
}

// ============================================================================
// @neo tag 升级 S1：排序比较器（导出纯函数，方便单测）+ priority/dueAt 展示助手
// ============================================================================

export type NeoTopicSortMode = 'recent' | 'priority' | 'dueAt';

export type NeoTopicSortComparator = (a: NeoWorkCardDetail, b: NeoWorkCardDetail) => number;

const PRIORITY_SORT_RANK: Record<NeoWorkCardPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function prioritySortRank(priority: NeoWorkCardPriority | undefined): number {
  return PRIORITY_SORT_RANK[priority ?? 'medium'];
}

/** 最近活动（默认）：updatedAt 降序。消费方走 NEO_TOPIC_SORT_COMPARATORS，不单独导出。 */
const compareNeoTopicsByRecent: NeoTopicSortComparator = (a, b) =>
  b.workCard.updatedAt - a.workCard.updatedAt;

/** 优先级：urgent>high>medium(含 undefined)>low，同级按 updatedAt 降序。 */
export const compareNeoTopicsByPriority: NeoTopicSortComparator = (a, b) => {
  const diff = prioritySortRank(a.workCard.priority) - prioritySortRank(b.workCard.priority);
  return diff !== 0 ? diff : compareNeoTopicsByRecent(a, b);
};

/** 截止：有 dueAt 的升序在前（最紧的最上），无 dueAt 的按 updatedAt 降序垫底。 */
export const compareNeoTopicsByDueAt: NeoTopicSortComparator = (a, b) => {
  const aDue = a.workCard.dueAt ?? null;
  const bDue = b.workCard.dueAt ?? null;
  if (aDue !== null && bDue !== null) return aDue - bDue;
  if (aDue !== null) return -1;
  if (bDue !== null) return 1;
  return compareNeoTopicsByRecent(a, b);
};

export const NEO_TOPIC_SORT_COMPARATORS: Record<NeoTopicSortMode, NeoTopicSortComparator> = {
  recent: compareNeoTopicsByRecent,
  priority: compareNeoTopicsByPriority,
  dueAt: compareNeoTopicsByDueAt,
};

/** priority ≠ medium/undefined 时才出 chip；样式对齐既有 phase chip 的 border/bg 写法。 */
export const NEO_WORK_CARD_PRIORITY_CHIP_STYLE: Record<'urgent' | 'high' | 'low', string> = {
  urgent: 'border-badge-danger/30 bg-rose-400/10 text-badge-danger',
  high: 'border-badge-warning/30 bg-amber-400/10 text-badge-warning',
  low: 'border-zinc-700 bg-zinc-900 text-zinc-400',
};

/** 截止已过期且卡未到终态（phase 非 done/closed）→ 标红。 */
export function isNeoTopicDueOverdue(
  workCard: Pick<NeoWorkCard, 'dueAt' | 'status'>,
  now = Date.now(),
): boolean {
  if (workCard.dueAt == null) return false;
  const phase = statusPhase(workCard.status);
  return workCard.dueAt < now && phase !== 'done' && phase !== 'closed';
}

/** 「截止 M/D」的 M/D 部分（前缀文案走 i18n）。 */
export function formatNeoTopicDueDay(dueAt: number): string {
  const date = new Date(dueAt);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function getProjectCollaborationBadge(
  records: ProjectCollaborationWorkCardRecord[],
): ProjectCollaborationBadge {
  let runningCount = 0;
  let needsInputCount = 0;
  for (const record of records) {
    const phase = statusPhase(record.card.status);
    if (phase === 'running') runningCount += 1;
    else if (phase === 'needs_input') needsInputCount += 1;
  }
  return {
    topicCount: records.length,
    activeCount: runningCount + needsInputCount,
    runningCount,
    needsInputCount,
  };
}
