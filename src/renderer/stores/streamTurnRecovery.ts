// ============================================================================
// streamTurnRecovery - 活跃 run 的带序号恢复快照：重建这一轮的草稿，不做配对。
//
// 一轮回答在本页可能是几条草稿（turn_start 建的、B2 分段建的、上次重载重建的）。
// 重载时把它们全部撤下，按 host 的事实重新排出这一轮：
// - 段号小于库里断点落库行数的段：落库行就是它，草稿丢掉；
// - 还没落库的较早段：按账本把正文截到该段的序号区间；
// - 当前段：快照正文 + 本页收到的、序号在快照之后的增量；草稿 id 取流正在投递的那条，
//   后续增量（含分段重定向后的）照常落进来；
// - 比快照新的段（重载途中又分了段）：原样保留。
// 全程只看轮次、段号与序号，不比较正文。
// ============================================================================

import type { Message } from '@shared/contract';
import { streamInterruptionReasonFromContent } from '../utils/streamInterruptionPresentation';
import { isStreamRecoveryMessage } from '../utils/streamRecoveryMessage';
import { openTurnRecoveryLedger, type TurnRecoveryLedger } from './streamTurnWatermark';

type RecoveryText = { content: string; reasoning: string };
type MergeRecoveryDraft = (recovery: Message, draft: Message, text: RecoveryText) => Message;

interface TurnDraft {
  message: Message;
  ordinal: number;
}

interface NumberedRecovery {
  turnId: string;
  deltaSeq: number;
  segment: number | undefined;
  base: number | undefined;
}

function numberedRecoveryOf(message: Message): NumberedRecovery | null {
  const marker = message.metadata?.streamRecovery;
  if (message.role !== 'assistant' || !marker?.turnId || typeof marker.deltaSeq !== 'number' || !Number.isFinite(marker.deltaSeq)) return null;
  // 已定格为中断的快照走原有呈现，不再续流。
  if (message.metadata?.streamInterruptionReason) return null;
  return {
    turnId: marker.turnId,
    deltaSeq: marker.deltaSeq,
    segment: typeof marker.streamSegment === 'number' && Number.isFinite(marker.streamSegment) ? Math.max(0, Math.trunc(marker.streamSegment)) : undefined,
    base: typeof marker.segmentBaseDeltaSeq === 'number' && Number.isFinite(marker.segmentBaseDeltaSeq) ? Math.max(0, marker.segmentBaseDeltaSeq) : undefined,
  };
}

function collectTurnDrafts(live: Message[], turnId: string, persistedIds: Set<string>, ledger: TurnRecoveryLedger): TurnDraft[] {
  const drafts: TurnDraft[] = [];
  // 不经本页流处理建的续答草稿（账本里没有）按出现顺序排在 0 段之后。
  let unrecordedResume = 0;
  for (const message of live) {
    if (message.role !== 'assistant' || persistedIds.has(message.id)) continue;
    const recorded = ledger.ordinalOf(message.id);
    const marker = message.metadata?.streamRecovery?.turnId === turnId ? message.metadata.streamRecovery : undefined;
    const resumeDraft = Boolean(message.metadata?.streamResumeNote) && message.metadata?.correlation?.turnId === turnId;
    if (recorded === undefined && message.id !== turnId && !marker && !resumeDraft) continue;
    const ordinal = recorded
      ?? (typeof marker?.streamSegment === 'number' ? marker.streamSegment : undefined)
      ?? (message.id === turnId ? 0 : ++unrecordedResume);
    drafts.push({ message, ordinal });
  }
  return drafts;
}

function withoutReasoningKey(message: Message, reasoning: string): Message {
  const { reasoning: _previous, ...rest } = message;
  return reasoning ? { ...rest, reasoning } : rest;
}

function reconcileTurn(
  recovery: Message,
  info: NumberedRecovery,
  snapshot: Message[],
  live: Message[],
  mergeDraft: MergeRecoveryDraft,
): { snapshot: Message[]; live: Message[] } {
  const { turnId } = info;
  const ledger = openTurnRecoveryLedger(turnId);
  const persisted = snapshot.filter((message) => message !== recovery
    && message.role === 'assistant'
    && !isStreamRecoveryMessage(message)
    && message.metadata?.correlation?.turnId === turnId);
  // 库里这一轮的 B2 断点落库行，按落库顺序就是第 0、1、… 段。
  const breakRows = persisted.filter((message) => streamInterruptionReasonFromContent(message.content) === 'stream-break');
  const persistedBreaks = breakRows.length;
  // 本页已收到这一轮的终稿，或库里已有它的正式回复：快照停在提交之前，交给普通合并。
  if (ledger.committed || persisted.length > persistedBreaks) {
    return { snapshot: snapshot.filter((message) => message !== recovery), live };
  }

  // 库里已有的行（恢复消息自己除外：它与 turn_start 草稿同用 turnId）。
  const persistedIds = new Set(snapshot.filter((message) => message !== recovery).map((message) => message.id));
  const drafts = collectTurnDrafts(live, turnId, persistedIds, ledger);
  const hostSegment = info.segment ?? Math.max(persistedBreaks, 0, ...drafts.map((draft) => draft.ordinal));
  // 库里已落了快照这一段的断点行：快照比库旧，当前段是下一段，正文只来自之后的增量。
  const segment = Math.max(hostSegment, persistedBreaks);
  const fromSnapshot = segment === hostSegment;
  const heldBefore = ledger.heldSeq;
  // 当前段从哪个序号之后开始：本页分段时记下的、或快照的段基线；都不知道时只能从快照末序号算起。
  const knownStart = ledger.segmentStart(segment);
  const base = info.base ?? (segment === 0 ? 0 : undefined);
  const startKnown = knownStart !== undefined || (fromSnapshot && base !== undefined);
  const lo = fromSnapshot
    ? Math.min(knownStart ?? base ?? info.deltaSeq, base ?? Number.POSITIVE_INFINITY)
    : knownStart ?? Math.max(heldBefore, info.deltaSeq);
  ledger.hydrate(fromSnapshot
    ? { from: base ?? lo, to: info.deltaSeq, content: recovery.content ?? '', reasoning: recovery.reasoning ?? '' }
    : { from: info.deltaSeq, to: info.deltaSeq, content: '', reasoning: '' });
  const newer = drafts.filter((draft) => draft.ordinal > segment).sort((a, b) => a.ordinal - b.ordinal);
  const newerStart = newer.length > 0 ? ledger.segmentStart(newer[0].ordinal) : undefined;
  const hi = Math.max(newerStart ?? Number.POSITIVE_INFINITY, fromSnapshot ? info.deltaSeq : lo);

  const earlier = drafts.filter((draft) => draft.ordinal < segment && draft.ordinal >= persistedBreaks)
    .sort((a, b) => a.ordinal - b.ordinal);
  const sameSegment = drafts.filter((draft) => draft.ordinal === segment);
  const route = ledger.routeId ?? turnId;
  const routeDraft = drafts.find((draft) => draft.message.id === route);
  const source = sameSegment.find((draft) => draft.message.id === route) ?? sameSegment[sameSegment.length - 1];
  // 当前段沿用流正在投递的 id；只有它已是更新的段时才另取。
  let currentId = route;
  if (routeDraft && routeDraft.ordinal > segment) {
    currentId = source?.message.id
      ?? (newer.some((draft) => draft.message.id === turnId) ? `${turnId}:segment:${segment}` : turnId);
  }

  // 较早一段草稿自己的序号区间。turn_start 建的草稿与本页流处理分出的续答都可知；
  // 不经本页流处理来的续答草稿不知道，就不动它的正文。
  const ownText = (draft: TurnDraft): RecoveryText | undefined => {
    if (ledger.ordinalOf(draft.message.id) === undefined && draft.message.id !== turnId) return undefined;
    const start = ledger.segmentStart(draft.ordinal);
    const end = ledger.segmentStart(draft.ordinal + 1) ?? (draft.ordinal + 1 === segment && startKnown ? lo : undefined);
    return start !== undefined && end !== undefined ? ledger.text(start, end) : undefined;
  };
  const keptEarlier = earlier.map((draft) => {
    // 还没落库的较早段截到它自己的区间：漏收分段信号时串进来的下一段增量不留在这里。
    const own = ownText(draft);
    let message = own ? withoutReasoningKey({ ...draft.message, content: own.content }, own.reasoning) : draft.message;
    if (message.id === currentId) message = { ...message, id: `${message.id}:segment:${draft.ordinal}` };
    return { message, ordinal: draft.ordinal };
  });
  // 已落库的较早段：断点行只存了正文，把本页那段草稿的思考等内容并到同段的断点行上。
  const settledRows = new Map<Message, Message>();
  for (const draft of drafts) {
    const row = draft.ordinal < persistedBreaks ? breakRows[draft.ordinal] : undefined;
    if (!row || settledRows.has(row)) continue;
    const reasoning = ownText(draft)?.reasoning ?? draft.message.reasoning ?? '';
    const settledRow = mergeDraft(row, draft.message, { content: row.content, reasoning });
    const { streamRecovery: _marker, ...metadata } = settledRow.metadata ?? {};
    settledRows.set(row, withoutReasoningKey({ ...settledRow, metadata }, reasoning));
  }

  const text = ledger.text(lo, hi);
  const recoveryBase: Message = fromSnapshot ? recovery : { ...recovery, content: '', toolCalls: [] };
  const merged = source ? mergeDraft(recoveryBase, source.message, text) : recoveryBase;
  const marker = merged.metadata?.streamRecovery;
  const current = withoutReasoningKey({
    ...merged,
    id: currentId,
    content: text.content,
    ...(marker ? { metadata: { ...merged.metadata, streamRecovery: { ...marker, streamSegment: segment } } } : {}),
  }, text.reasoning);

  ledger.adopt([
    ...keptEarlier.map((draft): [string, number] => [draft.message.id, draft.ordinal]),
    [currentId, segment],
    ...newer.map((draft): [string, number] => [draft.message.id, draft.ordinal]),
  ], segment, startKnown ? lo : undefined);

  const index = snapshot.indexOf(recovery);
  const ownDrafts = new Set(drafts.map((draft) => draft.message));
  const settled = (rows: Message[]) => rows.map((row) => settledRows.get(row) ?? row);
  return {
    snapshot: [
      ...settled(snapshot.slice(0, index)),
      ...keptEarlier.map((draft) => draft.message),
      current,
      ...newer.map((draft) => draft.message),
      ...settled(snapshot.slice(index + 1)),
    ],
    live: live.filter((message) => !ownDrafts.has(message)),
  };
}

/**
 * 对快照里每条活跃 run 的带序号恢复消息重建它那一轮，返回替换后的快照与剩余 live。
 * 无序号（旧版）或已定格为中断的恢复消息原样留给普通合并。
 */
export function reconcileNumberedRecoveryDrafts(
  snapshot: Message[],
  live: Message[],
  mergeDraft: MergeRecoveryDraft,
): { snapshot: Message[]; live: Message[] } {
  let result = { snapshot, live };
  for (const message of snapshot) {
    const info = numberedRecoveryOf(message);
    if (info) result = reconcileTurn(message, info, result.snapshot, result.live, mergeDraft);
  }
  return result;
}
