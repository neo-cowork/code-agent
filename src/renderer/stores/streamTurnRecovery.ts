// ============================================================================
// streamTurnRecovery - 活跃 run 的带序号恢复快照：重建这一轮的草稿，不做配对。
//
// 一轮回答在本页可能是几条草稿（turn_start 建的、B2 分段建的、上次重载重建的）。
// 重载时把它们全部撤下，按序号区间从 host 的事实重新排出这一轮：
// - 不超过库里断点落库行序号的正文：落库行就是它，草稿丢掉（草稿上的思考并到对应的落库行）；
// - 落库行之后、快照段基线之前的正文（断点行还没写进库）：按账本截成一条定格草稿；
// - 当前段：快照正文 + 本页收到的、序号在快照之后的增量；草稿 id 取流正在投递的那条，
//   后续增量（含分段重定向后的）照常落进来；
// - 比快照新的段（重载途中又分了段）：原样保留，当前段只取到它开始的序号为止。
// 全程只看轮次与序号，不比较正文。
// ============================================================================

import type { Message } from '@shared/contract';
import { streamInterruptionReasonFromContent } from '../utils/streamInterruptionPresentation';
import { isStreamRecoveryMessage } from '../utils/streamRecoveryMessage';
import { openTurnRecoveryLedger, type TurnRecoveryLedger } from './streamTurnWatermark';

type RecoveryText = { content: string; reasoning: string };
type MergeRecoveryDraft = (recovery: Message, draft: Message, text: RecoveryText) => Message;

interface TurnDraft {
  message: Message;
  /** 草稿正文从哪个序号之后开始；不经本页流处理来的续答草稿不知道。 */
  start: number | undefined;
}

interface NumberedRecovery {
  turnId: string;
  deltaSeq: number;
  base: number | undefined;
}

function finiteSeq(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

function numberedRecoveryOf(message: Message): NumberedRecovery | null {
  const marker = message.metadata?.streamRecovery;
  const deltaSeq = finiteSeq(marker?.deltaSeq);
  if (message.role !== 'assistant' || !marker?.turnId || deltaSeq === undefined) return null;
  // 已定格为中断的快照走原有呈现，不再续流。
  if (message.metadata?.streamInterruptionReason) return null;
  return { turnId: marker.turnId, deltaSeq, base: finiteSeq(marker.segmentBaseDeltaSeq) };
}

function collectTurnDrafts(live: Message[], turnId: string, persistedIds: Set<string>, ledger: TurnRecoveryLedger): TurnDraft[] {
  const drafts: TurnDraft[] = [];
  for (const message of live) {
    if (message.role !== 'assistant' || persistedIds.has(message.id)) continue;
    const recorded = ledger.startOf(message.id);
    const ownRecovery = message.metadata?.streamRecovery?.turnId === turnId;
    const resumeDraft = Boolean(message.metadata?.streamResumeNote) && message.metadata?.correlation?.turnId === turnId;
    if (recorded === undefined && message.id !== turnId && !ownRecovery && !resumeDraft) continue;
    drafts.push({ message, start: recorded ?? (message.id === turnId ? 0 : undefined) });
  }
  return drafts;
}

function withoutReasoningKey(message: Message, reasoning: string): Message {
  const { reasoning: _previous, ...rest } = message;
  return reasoning ? { ...rest, reasoning } : rest;
}

function withoutRecoveryMarker(message: Message): Message {
  const { streamRecovery: _marker, ...metadata } = message.metadata ?? {};
  return { ...message, metadata };
}

function knownStarts(drafts: TurnDraft[]): Array<[string, number]> {
  return drafts.flatMap((draft): Array<[string, number]> => (draft.start === undefined ? [] : [[draft.message.id, draft.start]]));
}

/** 快照没带段基线（只在手工构造的旧数据里出现）：它描述的是流此刻投递的那条草稿，其余草稿原样留着。 */
function rebuildWithoutBase(
  recovery: Message,
  info: NumberedRecovery,
  drafts: TurnDraft[],
  ledger: TurnRecoveryLedger,
  mergeDraft: MergeRecoveryDraft,
): Message[] {
  const source = drafts.find((draft) => draft.message.id === ledger.routeId) ?? drafts[drafts.length - 1];
  const lo = source?.start ?? info.deltaSeq;
  ledger.hydrate({ from: lo, to: info.deltaSeq, content: recovery.content ?? '', reasoning: recovery.reasoning ?? '' });
  const text = ledger.text(lo, Number.POSITIVE_INFINITY);
  const currentId = source?.message.id ?? info.turnId;
  const merged = source ? mergeDraft(recovery, source.message, text) : recovery;
  ledger.adopt(knownStarts(drafts));
  return [
    ...drafts.filter((draft) => draft !== source).map((draft) => draft.message),
    withoutReasoningKey({ ...merged, id: currentId, content: text.content }, text.reasoning),
  ];
}

function reconcileTurn(
  recovery: Message,
  info: NumberedRecovery,
  snapshot: Message[],
  live: Message[],
  mergeDraft: MergeRecoveryDraft,
): { snapshot: Message[]; live: Message[] } {
  const { turnId, deltaSeq } = info;
  const ledger = openTurnRecoveryLedger(turnId);
  const persisted = snapshot.filter((message) => message !== recovery
    && message.role === 'assistant'
    && !isStreamRecoveryMessage(message)
    && message.metadata?.correlation?.turnId === turnId);
  const breakRows = persisted.filter((message) => streamInterruptionReasonFromContent(message.content) === 'stream-break');
  // 本页已收到这一轮的终稿，或库里已有它的正式回复：快照停在提交之前，交给普通合并。
  if (ledger.committed || persisted.length > breakRows.length) {
    return { snapshot: snapshot.filter((message) => message !== recovery), live };
  }

  // 库里已有的行（恢复消息自己除外：它与 turn_start 草稿同用 turnId）。
  const persistedIds = new Set(snapshot.filter((message) => message !== recovery).map((message) => message.id));
  const drafts = collectTurnDrafts(live, turnId, persistedIds, ledger);
  const ownDrafts = new Set(drafts.map((draft) => draft.message));
  const index = snapshot.indexOf(recovery);
  const assemble = (turnMessages: Message[], settled = new Map<Message, Message>()) => {
    const settle = (rows: Message[]) => rows.map((row) => settled.get(row) ?? row);
    return {
      snapshot: [...settle(snapshot.slice(0, index)), ...turnMessages, ...settle(snapshot.slice(index + 1))],
      live: live.filter((message) => !ownDrafts.has(message)),
    };
  };

  if (info.base === undefined) return assemble(rebuildWithoutBase(recovery, info, drafts, ledger, mergeDraft));

  // 库里断点行覆盖到的序号。没记序号的旧行只能当作都在快照这一段之前。
  const breakEnds = breakRows.map((row) => finiteSeq(row.metadata?.streamBreakDeltaSeq));
  const endsKnown = breakEnds.every((end) => end !== undefined);
  const savedThrough = endsKnown ? Math.max(0, ...(breakEnds as number[])) : info.base;
  // 快照的段从落库边界之前开始：它描述的是已落库的那段，当前段从落库边界之后开始。
  // 段基线不早于边界就是当前段（还没出正文、只有工具调用时 deltaSeq 也可能就等于边界）。
  const fresh = info.base >= savedThrough;
  const currentStart = fresh ? info.base : savedThrough;
  ledger.hydrate(fresh
    ? { from: info.base, to: deltaSeq, content: recovery.content ?? '', reasoning: recovery.reasoning ?? '' }
    : { from: deltaSeq, to: deltaSeq, content: '', reasoning: '' });

  const newer = drafts.filter((draft) => draft.start !== undefined && draft.start > currentStart)
    .sort((a, b) => (a.start as number) - (b.start as number));
  const newerIds = new Set(newer.map((draft) => draft.message.id));
  const currentEnd = Math.max(newer.length > 0 ? newer[0].start as number : Number.POSITIVE_INFINITY, fresh ? deltaSeq : currentStart);
  const older = drafts.filter((draft) => !newerIds.has(draft.message.id))
    .sort((a, b) => (b.start ?? -1) - (a.start ?? -1));

  // 当前段沿用流正在投递的 id；那条若已是更新的段，取承载当前段起点的草稿。
  const route = ledger.routeId ?? turnId;
  const currentId = newerIds.has(route)
    ? older.find((draft) => draft.start !== undefined && draft.start <= currentStart)?.message.id
      ?? (newerIds.has(turnId) ? `${turnId}:from:${currentStart}` : turnId)
    : route;
  const source = drafts.find((draft) => draft.message.id === currentId);
  const text = ledger.text(currentStart, currentEnd);
  const recoveryBase: Message = fresh ? recovery : { ...recovery, content: '', toolCalls: [] };
  const merged = source ? mergeDraft(recoveryBase, source.message, text) : recoveryBase;
  const current = withoutReasoningKey({ ...merged, id: currentId, content: text.content }, text.reasoning);

  // 落库边界与当前段起点之间（断点行还没写进库）：截成一条定格草稿，id 取收过这段增量的草稿。
  const unsaved: Message[] = [];
  const adopted: Array<[string, number]> = [[currentId, currentStart]];
  if (currentStart > savedThrough) {
    const between = ledger.text(savedThrough, currentStart);
    if (between.content || between.reasoning) {
      const holder = older.find((draft) => draft.message.id !== currentId && draft.start !== undefined && draft.start <= savedThrough);
      const id = holder?.message.id ?? `${currentId}:before:${currentStart}`;
      const base: Message = holder ? withoutRecoveryMarker(holder.message) : {
        id, role: 'assistant', content: '', timestamp: recovery.timestamp, metadata: { correlation: { turnId } },
      };
      unsaved.push(withoutReasoningKey({ ...base, id, content: between.content }, between.reasoning));
      adopted.push([id, savedThrough]);
    }
  }
  ledger.adopt([...adopted, ...knownStarts(newer)]);

  // 已落库的段：断点行只存了正文，把本页在该段序号区间里收到的思考并到对应的落库行上。
  const settled = new Map<Message, Message>();
  if (endsKnown) {
    let from = 0;
    breakRows.forEach((row, rowIndex) => {
      const to = breakEnds[rowIndex] as number;
      const reasoning = ledger.text(from, to).reasoning;
      from = to;
      if (reasoning && !row.reasoning) settled.set(row, { ...row, reasoning });
    });
  }

  return assemble([...unsaved, current, ...newer.map((draft) => draft.message)], settled);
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
