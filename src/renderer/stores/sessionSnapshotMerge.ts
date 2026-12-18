import type { ContentPart, Message, SessionStatus, StreamRecoverySnapshot } from '@shared/contract';
import { hydrateToolCallResults } from '../utils/messageHydration';
import { isPersistedStreamInterruptionMessage, streamInterruptionReasonFromContent } from '../utils/streamInterruptionPresentation';
import {
  isSessionActiveForStreamRecovery,
  isStreamRecoveryMessage,
  mergeStreamSnapshotIntoMessages,
  stripStreamRecoveryMarker,
} from '../utils/streamRecoveryMessage';
import {
  advanceTurnWatermarkOnMerge,
  applyBufferedTurnDeltasToRecoveryMessages,
  freezeDraftThroughSequence,
  mergeSequencedSnapshotFields,
  noteSnapshotSegmentBoundary,
  resolveB2DraftSegment,
  resolveLivePrimaryDraftSegment,
  setPrimaryDraftSegment,
} from './streamTurnWatermark';
import { useStreamingMessageAccumulatorStore } from './streamingMessageAccumulatorStore';

/** 短前言（「好的。」）不能当成同一条流式草稿的前缀。 */
const STREAMING_COUNTERPART_MIN_PREFIX = 32;

function liveMessageExtendsSnapshot(snapshotMessage: Message | undefined, liveMessage: Message): boolean {
  if (!snapshotMessage) return true;
  if ((liveMessage.content?.length ?? 0) > (snapshotMessage.content?.length ?? 0)) return true;
  if ((liveMessage.reasoning?.length ?? 0) > (snapshotMessage.reasoning?.length ?? 0)) return true;
  if ((liveMessage.toolCalls?.length ?? 0) > (snapshotMessage.toolCalls?.length ?? 0)) return true;
  if ((liveMessage.artifacts?.length ?? 0) > (snapshotMessage.artifacts?.length ?? 0)) return true;
  return false;
}

function precedingUserId(messages: Message[], target: Message): string | undefined {
  const index = messages.findIndex((message) => message.id === target.id);
  if (index < 0) return undefined;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return messages[i].id;
  }
  return undefined;
}

function hasStreamingBodyPrefix(left: string, right: string, minPrefix = 0): boolean {
  const a = left.trimStart();
  const b = right.trimStart();
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (!shorter) return a === b || left === '' || right === '';
  return shorter.length >= minPrefix && longer.startsWith(shorter);
}

function isStreamingAssistantCounterpart(left: string | undefined, right: string | undefined): boolean {
  const a = left ?? '';
  const b = right ?? '';
  if (!a || !b) return false;
  if (a === b) return true;
  return hasStreamingBodyPrefix(a, b, STREAMING_COUNTERPART_MIN_PREFIX);
}

function correlationTurnId(message: Message): string | undefined {
  const turnId = message.metadata?.correlation?.turnId?.trim();
  return turnId || undefined;
}

function liveMatchesTurnId(liveMessage: Message, turnId: string): boolean {
  const liveKey = correlationTurnId(liveMessage);
  if (liveKey) return liveKey === turnId;
  return liveMessage.id === turnId;
}

function findLiveCounterpart(
  snapshotMessage: Message,
  snapshot: Message[],
  live: Message[],
  liveById: Map<string, Message>,
  snapshotById: Map<string, Message>,
): Message | undefined {
  if (snapshotMessage.role !== 'assistant') return undefined;
  // 同一个 tool call id 只能属于一条 assistant 消息：配对证据比正文/轮次键都强，先认它。
  // 纯工具轮落库那条正文为空、直播草稿却可能带前言，正文判据配不上，同一调用就会画两行。
  const sharedToolCallLive = live.find((liveMessage) => (
    liveById.has(liveMessage.id)
    && !snapshotById.has(liveMessage.id)
    && liveMessage.role === 'assistant'
    && sharesToolCallId(snapshotMessage, liveMessage)
  ));
  if (sharedToolCallLive) return sharedToolCallLive;
  const snapshotKey = correlationTurnId(snapshotMessage)
    ?? snapshotMessage.metadata?.streamRecovery?.turnId?.trim()
    ?? undefined;
  if (snapshotKey) {
    for (const liveMessage of live) {
      if (!liveById.has(liveMessage.id)) continue;
      if (snapshotById.has(liveMessage.id)) continue;
      if (liveMessage.role !== 'assistant') continue;
      if (!liveMatchesTurnId(liveMessage, snapshotKey)) continue;
      return liveMessage;
    }
    return undefined;
  }

  const snapshotUserId = precedingUserId(snapshot, snapshotMessage);
  for (const liveMessage of live) {
    if (!liveById.has(liveMessage.id)) continue;
    if (snapshotById.has(liveMessage.id)) continue;
    if (liveMessage.role !== 'assistant') continue;
    if (precedingUserId(live, liveMessage) !== snapshotUserId) continue;
    // 失败轮的错误载体正文为空，正文判据配不上：renderer 自补的 `agent-error-<ts>`
    // 与落库那条同轮同为失败消息即是同一次失败。配不上就会落到尾部、挂进最新一轮
    // （N-FIX-AGENT-ERROR-CARD-STICKS-TO-LATER-TURNS）。
    const sameFailure = Boolean(snapshotMessage.metadata?.agentError && liveMessage.metadata?.agentError);
    if (!sameFailure && !isStreamingAssistantCounterpart(snapshotMessage.content, liveMessage.content)) continue;
    if (hasConflictingToolCalls(snapshotMessage, liveMessage)) continue;
    return liveMessage;
  }
  return undefined;
}

/**
 * 两条消息携带的 tool call id 集合完全相同（且非空）：就是同一条 assistant 的两份副本。
 * 只部分重叠的（直播聚合草稿 vs 多条落库）不在此列，由合并末段的逐 id 去重收口。
 */
function sharesToolCallId(a: Message, b: Message): boolean {
  const left = new Set((a.toolCalls ?? []).map((call) => call.id).filter(Boolean));
  const right = new Set((b.toolCalls ?? []).map((call) => call.id).filter(Boolean));
  return left.size > 0 && left.size === right.size && [...left].every((id) => right.has(id));
}

/**
 * 正文相似只是**弱**证据：两轮回答碰巧一样就会被并掉。
 * 有 correlation.turnId 时按该键配对，正文相似度只在双方都没有关联键时回落。
 * 无键回落仍保留工具调用冲突护栏：两边都有工具调用且互不为子集时拒绝合并。
 */
function hasConflictingToolCalls(a: Message, b: Message): boolean {
  const idsOf = (m: Message) => new Set((m.toolCalls ?? []).map((call) => call.id).filter(Boolean));
  const left = idsOf(a);
  const right = idsOf(b);
  if (left.size === 0 || right.size === 0) return false;
  const subset = (small: Set<string>, big: Set<string>) => [...small].every((id) => big.has(id));
  return !subset(left, right) && !subset(right, left);
}

/**
 * 合并必须是**无损**的：配对判据是「前置 user 相同 + 正文相似」这种弱证据，一定会有
 * 误配的时候；只要合并本身不丢东西，误配的代价就从「数据消失」降到「两段一样的正文
 * 并成一条」——后者正是本单要的效果，前者是新 bug。
 *
 * 🔴 别再走「哪边多留哪边」那条路：那等于每加一种结构化载荷（toolCalls、artifacts、
 * deliverables…）就要补一条挑选规则，而载荷种类是开放的，ai-review 已经按这个形状
 * 连点两轮（工具调用一轮、artifacts 一轮）。数组一律按 id 取并集，缺 id 的按引用去重。
 */
/**
 * 同 id 时**后来的（live）赢**：live 那份带着刚到的执行结果/输出路径，旧快照那份可能还是
 * 「运行中」。先到先得会把已完成工具的结果清掉（ai-review #1696 第五轮①）。
 * 顺序按首次出现位置保持稳定，避免合并后卡片跳动。
 */
function unionById<T>(
  left: T[] | undefined,
  right: T[] | undefined,
): T[] | undefined {
  if (!left?.length) return right;
  if (!right?.length) return left;
  const order: unknown[] = [];
  const byKey = new Map<unknown, T>();
  for (const item of [...left, ...right]) {
    const key = (item as { id?: unknown } | undefined)?.id ?? item;
    if (!byKey.has(key)) order.push(key);
    byKey.set(key, item); // 后写覆盖 ⇒ live 赢
  }
  return order.map((key) => byKey.get(key) as T);
}

/**
 * 消息上的数组载荷一律按 id 取并集，**不逐个点名**：载荷种类是开放的
 * （toolCalls / toolResults / attachments / artifacts / …），点名式合并每加一种就要补一条
 * 规则，ai-review 已按这个形状连点三轮。这里反过来：默认全部取并集，
 * 只把**顺序敏感**的字段列进例外。
 */
const ORDER_SENSITIVE_ARRAY_FIELDS = new Set(['contentParts']);

/** contentParts 承载的正文 = 各 text 段拼接（tool_call 段不产正文）。 */
function contentPartsText(parts: ContentPart[]): string {
  let text = '';
  for (const part of parts) {
    if (part.type === 'text') text += part.text;
  }
  return text;
}

/** 正文取舍：更长的那份，等长留 snapshot。分叉正文在配对层就已被拒（见下方注释）。 */
function pickBody(snapshotBody: string | undefined, liveBody: string | undefined): string | undefined {
  if (snapshotBody == null) return liveBody;
  if (liveBody == null) return snapshotBody;
  return liveBody.length > snapshotBody.length ? liveBody : snapshotBody;
}

function isNumberedStreamRecoveryMessage(message: Message): boolean {
  const seq = message.metadata?.streamRecovery?.deltaSeq;
  return isStreamRecoveryMessage(message) && typeof seq === 'number' && Number.isFinite(seq);
}

function resolveMergedTextFields(
  snapshotMessage: Message,
  liveMessage: Message,
  segmentOverride?: number,
): { content: string; reasoning: string | undefined } {
  const recoveryMeta = snapshotMessage.metadata?.streamRecovery;
  const snapshotSeq = recoveryMeta?.deltaSeq;
  const recoveryTurnId = recoveryMeta?.turnId?.trim() || snapshotMessage.id;
  if (typeof snapshotSeq === 'number' && Number.isFinite(snapshotSeq)) {
    const sequenced = mergeSequencedSnapshotFields({
      turnId: recoveryTurnId,
      segment: segmentOverride ?? recoveryMeta?.streamSegment,
      segmentBaseDeltaSeq: recoveryMeta?.segmentBaseDeltaSeq,
      snapshotWatermark: snapshotSeq,
      snapshotContent: snapshotMessage.content,
      snapshotReasoning: snapshotMessage.reasoning,
      preserveEmptyReasoning: snapshotMessage.reasoning !== undefined || liveMessage.reasoning !== undefined,
    });
    advanceTurnWatermarkOnMerge(
      recoveryTurnId,
      sequenced.watermark,
      sequenced.content.length,
      (sequenced.reasoning ?? '').length,
    );
    return {
      content: sequenced.content,
      reasoning: sequenced.reasoning,
    };
  }
  return {
    content: pickBody(snapshotMessage.content, liveMessage.content) ?? '',
    reasoning: pickBody(snapshotMessage.reasoning, liveMessage.reasoning),
  };
}

function canPairUnnumberedRecoveryMessageWithLive(snapshotMessage: Message, liveMessage: Message): boolean {
  const snapshotBody = snapshotMessage.content ?? '';
  const liveBody = liveMessage.content ?? '';
  if (!liveBody) return true;
  if (!snapshotBody) return false;
  return hasStreamingBodyPrefix(snapshotBody, liveBody);
}

/**
 * contentParts 只能整份选一边（交错顺序有语义，取并集会打乱）。判据不是
 * 「元素更多」——带工具分段的旧快照元素更多、承载的正文却可能更短，选中它
 * 投影就只渲染旧分段，live 已显示的新正文整个消失（ai-review #1696 第六轮）。
 * 判据是承载正文必须覆盖合并后的 content；两边都覆盖不了就整份弃用，
 * 宁可回落到 content 直渲，也不能让已显示的正文消失。同分时 live 赢。
 */
function pickContentParts(
  snapshotParts: ContentPart[] | undefined,
  liveParts: ContentPart[] | undefined,
  mergedContent: string,
): ContentPart[] | undefined {
  let best: ContentPart[] | undefined;
  for (const parts of [snapshotParts, liveParts]) {
    if (!parts?.length) continue;
    if (!contentPartsText(parts).startsWith(mergedContent)) continue;
    if (!best || parts.length >= best.length) best = parts;
  }
  return best;
}

function mergeArrayPayloads(
  snapshotMessage: Message,
  liveMessage: Message,
  mergedContent: string,
): Partial<Message> {
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(snapshotMessage), ...Object.keys(liveMessage)]);
  for (const key of keys) {
    const a = (snapshotMessage as unknown as Record<string, unknown>)[key];
    const b = (liveMessage as unknown as Record<string, unknown>)[key];
    if (!Array.isArray(a) && !Array.isArray(b)) continue;
    if (ORDER_SENSITIVE_ARRAY_FIELDS.has(key)) {
      out[key] = pickContentParts(
        a as ContentPart[] | undefined,
        b as ContentPart[] | undefined,
        mergedContent,
      );
      continue;
    }
    out[key] = unionById(a as unknown[] | undefined, b as unknown[] | undefined);
  }
  return out as Partial<Message>;
}

function mergeAssistantPair(
  snapshotMessage: Message,
  liveMessage: Message,
  segmentOverride?: number,
): Message {
  const adoptPersistedInterruptedId = !isStreamRecoveryMessage(snapshotMessage)
    && isPersistedStreamInterruptionMessage(snapshotMessage);
  const mergedText = resolveMergedTextFields(snapshotMessage, liveMessage, segmentOverride);
  return {
    ...snapshotMessage,
    ...liveMessage,
    ...(adoptPersistedInterruptedId ? { id: snapshotMessage.id } : {}),
    content: mergedText.content,
    // live 草稿的时间戳是开轮时刻，落库那条是写入时刻；取晚的，轮次用时才覆盖到最终回复。
    timestamp: Math.max(snapshotMessage.timestamp, liveMessage.timestamp),
    reasoning: mergedText.reasoning,
    // live 草稿的 metadata 可能只有 correlation 一个键（turn_start 建的草稿就是），
    // 整体铺开会把 snapshot 落库的 agentError / turnQuality 等键抹掉——按键合并，
    // live 提供的键赢，snapshot 独有的键保留（ai-review #1706）。
    metadata: mergeMetadata(snapshotMessage, liveMessage),
    // 所有数组载荷统一处理，不逐个点名（见 mergeArrayPayloads 的注释）。
    ...mergeArrayPayloads(snapshotMessage, liveMessage, mergedText.content),
  };
}

/**
 * 运行中的恢复草稿合并后沿用直播呈现。已中断的快照保留标记，因为 live 尾也可能
 * 含有停止前的草稿，撤掉标记会把它与同轮已落库的部分回复各画一份。
 */
function mergeMetadata(snapshotMessage: Message, liveMessage: Message): Message['metadata'] {
  if (!snapshotMessage.metadata && !liveMessage.metadata) return undefined;
  const merged = { ...snapshotMessage.metadata, ...liveMessage.metadata };
  const snapshotCorrelation = snapshotMessage.metadata?.correlation;
  const liveCorrelation = liveMessage.metadata?.correlation;
  if (snapshotCorrelation && liveCorrelation) {
    // The live draft has a turnId but can omit the persisted run's traceId.
    merged.correlation = { ...snapshotCorrelation, ...liveCorrelation };
  }
  if (!isStreamRecoveryMessage(snapshotMessage)) return merged;
  if (snapshotMessage.metadata?.streamInterruptionReason) {
    return { ...merged, streamInterruptionReason: snapshotMessage.metadata.streamInterruptionReason };
  }
  const recoveryTurnId = snapshotMessage.metadata?.streamRecovery?.turnId?.trim();
  if (recoveryTurnId && !merged.correlation?.turnId) {
    merged.correlation = { ...merged.correlation, turnId: recoveryTurnId };
  }
  return stripStreamRecoveryMarker({ metadata: merged }).metadata;
}

/** Unpaired drafts still belong to their preceding user, even after later turns loaded. */
function mergeLiveTailMessages(merged: Message[], tail: Message[], live: Message[]): Message[] {
  const messages = [...merged];
  for (const message of tail) {
    const userId = message.role === 'assistant'
      ? precedingUserId(live, message) : undefined;
    const userIndex = userId === undefined ? -1 : messages.findIndex(item => item.id === userId);
    const nextUserIndex = userIndex < 0 ? -1
      : messages.findIndex((item, index) => index > userIndex && item.role === 'user');
    if (nextUserIndex < 0) messages.push(message);
    else messages.splice(nextUserIndex, 0, message);
  }

  // A single draft may overlap several persisted tool messages, so pairing whole
  // messages cannot deduplicate it. Keep the first carrier and retain live results.
  const callsById = new Map<string, NonNullable<Message['toolCalls']>[number]>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      const previous = callsById.get(call.id);
      callsById.set(call.id, previous
        ? { ...previous, ...call, result: call.result ?? previous.result }
        : call);
    }
  }
  const seen = new Set<string>();
  return messages.map(message => {
    if (message.role !== 'assistant' || !message.toolCalls?.length) return message;
    const toolCalls = message.toolCalls.filter(call => {
      if (seen.has(call.id)) return false;
      seen.add(call.id);
      return true;
    }).map(call => callsById.get(call.id) ?? call);
    const retained = new Set(toolCalls.map(call => call.id));
    const referenced = new Set<string>();
    const contentParts = message.contentParts?.filter(part => {
      if (part.type !== 'tool_call') return true;
      if (!retained.has(part.toolCallId) || referenced.has(part.toolCallId)) return false;
      referenced.add(part.toolCallId);
      return true;
    });
    return {
      ...message, toolCalls,
      contentParts: contentParts?.length === message.contentParts?.length ? message.contentParts : contentParts,
    };
  });
}

/**
 * A reload can return a stream snapshot that already holds text this page received but
 * has not flushed yet. Fold that buffer into the live drafts before the merge, so both
 * sides are compared whole and the buffer is not appended again after the longer body wins.
 */
function withBufferedStreamDeltas(live: Message[]): Message[] {
  const accumulator = useStreamingMessageAccumulatorStore.getState();
  return live.map((message) => {
    const entry = message.role === 'assistant' && accumulator.entries[message.id]
      ? accumulator.consumeDelta(message.id)
      : null;
    if (!entry) return message;
    return {
      ...message,
      content: (message.content || '') + entry.contentDelta,
      ...(entry.reasoningDelta ? { reasoning: (message.reasoning || '') + entry.reasoningDelta } : {}),
    };
  });
}

function buildFrozenPreRecoveryDraft(
  draft: Message,
  snapshotById: Map<string, Message>,
  liveById: Map<string, Message>,
): Message {
  let frozenId = `${draft.id}:pre-recovery`;
  let suffix = 2;
  while (snapshotById.has(frozenId) || liveById.has(frozenId)) {
    frozenId = `${draft.id}:pre-recovery:${String(suffix)}`;
    suffix += 1;
  }
  return { ...draft, id: frozenId };
}

function finalizeStandaloneNumberedRecoveryMessage(
  snapshotMessage: Message,
  targetSegment: number,
  segmentBaseDeltaSeq: number,
): Message {
  const recoveryMeta = snapshotMessage.metadata?.streamRecovery;
  const snapshotSeq = recoveryMeta?.deltaSeq;
  if (typeof snapshotSeq !== 'number' || !Number.isFinite(snapshotSeq)) {
    return snapshotMessage;
  }
  const recoveryTurnId = recoveryMeta?.turnId?.trim() || snapshotMessage.id;
  const sequenced = mergeSequencedSnapshotFields({
    turnId: recoveryTurnId,
    segment: targetSegment,
    segmentBaseDeltaSeq,
    snapshotWatermark: snapshotSeq,
    snapshotContent: snapshotMessage.content,
    snapshotReasoning: snapshotMessage.reasoning,
    preserveEmptyReasoning: snapshotMessage.reasoning !== undefined,
  });
  advanceTurnWatermarkOnMerge(
    recoveryTurnId,
    sequenced.watermark,
    sequenced.content.length,
    (sequenced.reasoning ?? '').length,
  );
  return {
    ...snapshotMessage,
    content: sequenced.content,
    ...(sequenced.reasoning !== undefined
      ? (sequenced.reasoning.length > 0 ? { reasoning: sequenced.reasoning } : {})
      : {}),
    ...(recoveryMeta
      ? {
          metadata: {
            ...snapshotMessage.metadata,
            streamRecovery: {
              ...recoveryMeta,
              deltaSeq: sequenced.watermark,
              streamSegment: targetSegment,
              segmentBaseDeltaSeq,
            },
          },
        }
      : {}),
  };
}

/** The live draft that holds a host segment: the primary draft, or the B2 draft split into it. */
function findLiveSegmentDraft(
  live: Message[],
  liveById: Map<string, Message>,
  turnId: string,
  segment: number,
): Message | undefined {
  const primary = liveById.get(turnId);
  if (primary?.role === 'assistant' && resolveLivePrimaryDraftSegment(primary, turnId) === segment) return primary;
  if (segment < 1) return undefined;
  return live.find((item) => (
    liveById.has(item.id)
    && item.role === 'assistant'
    && Boolean(item.metadata?.streamResumeNote)
    && liveMatchesTurnId(item, turnId)
    && resolveB2DraftSegment(item.id) === segment
  ));
}

/** A plain reply of this turn already committed under its DB id (the commit path's own rule). */
function findCommittedTurnReply(
  live: Message[],
  liveById: Map<string, Message>,
  snapshotById: Map<string, Message>,
  turnId: string,
): Message | undefined {
  return live.find((item) => (
    liveById.has(item.id)
    && !snapshotById.has(item.id)
    && item.role === 'assistant'
    && item.id !== turnId
    && correlationTurnId(item) === turnId
    && !item.toolCalls?.length
    && Boolean(item.content?.trim())
    && !item.metadata?.streamResumeNote
    && !item.metadata?.envAssist
    && !item.metadata?.agentError
    && resolveB2DraftSegment(item.id) === undefined
    && !isStreamRecoveryMessage(item)
    && streamInterruptionReasonFromContent(item.content) === null
  ));
}

function mergeNumberedRecoverySnapshotMessage(
  message: Message,
  context: {
    live: Message[];
    liveById: Map<string, Message>;
    snapshotById: Map<string, Message>;
    handedOffDraftId?: string;
  },
): Message[] {
  const { live, liveById, snapshotById, handedOffDraftId } = context;
  const recoveryMeta = message.metadata?.streamRecovery;
  const recoveryTurnId = recoveryMeta?.turnId?.trim() || message.id;
  // A forced reload that returns after the turn's reply was committed carries a stale
  // snapshot of that same reply; the committed message already holds all of it.
  if (findCommittedTurnReply(live, liveById, snapshotById, recoveryTurnId)) return [];
  const explicitSegment = recoveryMeta?.streamSegment;
  const segmentBaseDeltaSeq = typeof recoveryMeta?.segmentBaseDeltaSeq === 'number'
    && Number.isFinite(recoveryMeta.segmentBaseDeltaSeq)
    && recoveryMeta.segmentBaseDeltaSeq > 0
    ? Math.trunc(recoveryMeta.segmentBaseDeltaSeq)
    : 0;

  const b2Drafts = live.filter((item) => (
    liveById.has(item.id)
    && !snapshotById.has(item.id)
    && item.role === 'assistant'
    && Boolean(item.metadata?.streamResumeNote)
    && liveMatchesTurnId(item, recoveryTurnId)
  ));
  const targetSegment = typeof explicitSegment === 'number' && Number.isFinite(explicitSegment)
    ? Math.max(0, Math.trunc(explicitSegment))
    : (segmentBaseDeltaSeq > 0
      ? Math.max(1, b2Drafts.length)
      : (b2Drafts.length > 0 ? b2Drafts.length : 0));

  if (targetSegment > 0 || segmentBaseDeltaSeq > 0) {
    noteSnapshotSegmentBoundary(recoveryTurnId, targetSegment, segmentBaseDeltaSeq);
  }

  // Persisted earlier segments can already have consumed their drafts, so a draft's
  // position in b2Drafts is not its segment; use the ordinal recorded at the split.
  const draftSegment = (draft: Message, index: number): number => resolveB2DraftSegment(draft.id) ?? index + 1;
  const earlierB2Drafts = (): Message[] => b2Drafts.filter((draft, index) => (
    draftSegment(draft, index) < targetSegment && liveById.has(draft.id)
  ));
  const sameIdLive = liveById.get(message.id);
  const matchingB2Live = targetSegment >= 1
    ? b2Drafts.find((draft, index) => draftSegment(draft, index) === targetSegment)
    : undefined;

  if (matchingB2Live) {
    liveById.delete(matchingB2Live.id);
    const earlierSegments: Message[] = [];
    if (
      sameIdLive
      && sameIdLive.id !== matchingB2Live.id
      && resolveLivePrimaryDraftSegment(sameIdLive, recoveryTurnId) < targetSegment
    ) {
      liveById.delete(sameIdLive.id);
      earlierSegments.push(sameIdLive);
    }
    for (const priorB2 of earlierB2Drafts()) {
      liveById.delete(priorB2.id);
      earlierSegments.push(priorB2);
    }
    return [...earlierSegments, mergeAssistantPair(message, matchingB2Live, targetSegment)];
  }

  if (sameIdLive) {
    const liveSegment = resolveLivePrimaryDraftSegment(sameIdLive, recoveryTurnId);
    if (liveSegment === targetSegment) {
      liveById.delete(sameIdLive.id);
      setPrimaryDraftSegment(recoveryTurnId, targetSegment);
      return [mergeAssistantPair(message, sameIdLive, targetSegment)];
    }
    if (liveSegment < targetSegment) {
      liveById.delete(sameIdLive.id);
      const preBreak = freezeDraftThroughSequence(sameIdLive, recoveryTurnId, liveSegment, segmentBaseDeltaSeq);
      const frozenPreBreak = buildFrozenPreRecoveryDraft(preBreak, snapshotById, liveById);
      const earlierB2 = earlierB2Drafts();
      for (const priorB2 of earlierB2) liveById.delete(priorB2.id);
      setPrimaryDraftSegment(recoveryTurnId, targetSegment);
      return [
        frozenPreBreak,
        ...earlierB2,
        finalizeStandaloneNumberedRecoveryMessage(message, targetSegment, segmentBaseDeltaSeq),
      ];
    }
    liveById.delete(sameIdLive.id);
    return [sameIdLive];
  }

  const sharedToolCallLive = live.find((liveMessage) => (
    liveById.has(liveMessage.id)
    && !snapshotById.has(liveMessage.id)
    && liveMessage.role === 'assistant'
    && sharesToolCallId(message, liveMessage)
  ));
  if (sharedToolCallLive) {
    liveById.delete(sharedToolCallLive.id);
    setPrimaryDraftSegment(recoveryTurnId, targetSegment);
    return [mergeAssistantPair(message, sharedToolCallLive, targetSegment)];
  }

  setPrimaryDraftSegment(recoveryTurnId, targetSegment);
  const continuation = finalizeStandaloneNumberedRecoveryMessage(message, targetSegment, segmentBaseDeltaSeq);
  // The stream still routes this turn to the B2 draft a saved break just absorbed;
  // the continuation takes over that id so later deltas land in it.
  return [handedOffDraftId && !liveById.has(handedOffDraftId) && !snapshotById.has(handedOffDraftId)
    ? { ...continuation, id: handedOffDraftId }
    : continuation];
}

export function mergeSnapshotWithLiveTail(snapshot: Message[], live: Message[]) {
  const snapshotById = new Map(snapshot.map((message) => [message.id, message]));
  const hasLiveTail = live.some((message) => liveMessageExtendsSnapshot(snapshotById.get(message.id), message));
  const liveById = new Map(live.map((message) => [message.id, message]));
  const persistedBreaks = new Map<string, number>();
  const handedOffDrafts = new Map<string, string>();
  const merged = snapshot.flatMap((message): Message[] => {
    // A saved B2 partial has its own DB id. Pair it with the old draft
    // before processing the continuation, which owns the original turn id.
    const turnId = correlationTurnId(message);
    const continuation = turnId && snapshotById.get(turnId);
    if (turnId && continuation && isNumberedStreamRecoveryMessage(continuation)
      && message.role === 'assistant' && streamInterruptionReasonFromContent(message.content) === 'stream-break') {
      const segment = persistedBreaks.get(turnId) ?? 0;
      persistedBreaks.set(turnId, segment + 1);
      const meta = continuation.metadata?.streamRecovery;
      const draft = !liveById.has(message.id) && segment < (meta?.streamSegment ?? 0)
        ? findLiveSegmentDraft(live, liveById, turnId, segment)
        : undefined;
      if (draft) {
        liveById.delete(draft.id);
        if (draft.id !== turnId) handedOffDrafts.set(turnId, draft.id);
        const frozen = freezeDraftThroughSequence(draft, turnId, segment, meta?.segmentBaseDeltaSeq ?? 0);
        return [mergeAssistantPair(message, {
          ...frozen,
          ...stripStreamRecoveryMarker(frozen),
          content: message.content,
        })];
      }
    }
    if (isNumberedStreamRecoveryMessage(message)) {
      const recoveryTurnId = message.metadata?.streamRecovery?.turnId?.trim() || message.id;
      return mergeNumberedRecoverySnapshotMessage(message, {
        live, liveById, snapshotById, handedOffDraftId: handedOffDrafts.get(recoveryTurnId),
      });
    }

    const recoveryTurnId = isStreamRecoveryMessage(message)
      ? (message.metadata?.streamRecovery?.turnId?.trim() || message.id)
      : undefined;
    const b2ResumeLive = recoveryTurnId
      ? live.find((item) => (
          liveById.has(item.id)
          && !snapshotById.has(item.id)
          && item.role === 'assistant'
          && Boolean(item.metadata?.streamResumeNote)
          && liveMatchesTurnId(item, recoveryTurnId)
        ))
      : undefined;
    const sameIdLive = liveById.get(message.id);

    if (b2ResumeLive) {
      if (!canPairUnnumberedRecoveryMessageWithLive(message, b2ResumeLive)) {
        return [message];
      }
      liveById.delete(b2ResumeLive.id);
      const mergedContinuation = mergeAssistantPair(message, b2ResumeLive);
      if (sameIdLive && sameIdLive.id !== b2ResumeLive.id) {
        liveById.delete(sameIdLive.id);
        return [sameIdLive, mergedContinuation];
      }
      return [mergedContinuation];
    }

    const liveMessage = sameIdLive
      ?? findLiveCounterpart(message, snapshot, live, liveById, snapshotById);
    if (!liveMessage) return [message];
    // 跨 id 键配对只接前缀相关的正文：同一 turn 可以落多条 assistant（工具回复 A
    // 在先、最终回复 B 在后，messageProcessor :783 vs :956），分叉正文就是「这两条
    // 不是同一条」的信号——合并会让较早落库者覆盖用户已看到的最终回复
    // （ai-review #1706 第三轮），不配对则两条都保留，宁可多一条草稿也不少一条终版。
    if (
      !sameIdLive
      && (correlationTurnId(message) !== undefined || message.metadata?.streamRecovery?.turnId !== undefined)
      && !sharesToolCallId(message, liveMessage)
    ) {
      if (isStreamRecoveryMessage(message)) {
        if (!canPairUnnumberedRecoveryMessageWithLive(message, liveMessage)) {
          return [message];
        }
      } else {
        const snapshotBody = message.content ?? '';
        const liveBody = liveMessage.content ?? '';
        // 空正文快照（工具消息这类占位落库）不抢非空 live：'' 是任何正文的前缀，
        // 不挡就会先把 live 终版合并进工具消息，让快照里真正的终版落单再显示一遍
        // （ai-review #1706 第四轮）。live 为空草稿则照常合并（草稿占位找正文宿主）。
        if (!snapshotBody && liveBody) {
          return [message];
        }
        if (!hasStreamingBodyPrefix(snapshotBody, liveBody)) {
          return [message];
        }
      }
    }
    liveById.delete(liveMessage.id);
    return [mergeAssistantPair(message, liveMessage)];
  });
  return {
    messages: hydrateToolCallResults(mergeLiveTailMessages(merged, [...liveById.values()], live)),
    hasLiveTail,
  };
}

export function prepareLoadedSessionHydration(input: {
  sessionMessages: Message[] | undefined;
  streamSnapshot: StreamRecoverySnapshot | null;
  session: { activeRun?: boolean; status?: SessionStatus };
  liveMessages: Message[];
}): {
  rawSnapshotMessages: Message[];
  liveMessagesWithDeltas: Message[];
  bufferedRecoveryMessages: () => Message[];
} {
  const activeForRecovery = isSessionActiveForStreamRecovery(input.session);
  const hydratedBase = hydrateToolCallResults(input.sessionMessages || []);
  const rawSnapshotMessages = mergeStreamSnapshotIntoMessages(
    hydratedBase,
    input.streamSnapshot,
    activeForRecovery,
  );
  return {
    rawSnapshotMessages,
    liveMessagesWithDeltas: withBufferedStreamDeltas(input.liveMessages),
    bufferedRecoveryMessages: () => applyBufferedTurnDeltasToRecoveryMessages(
      rawSnapshotMessages,
      input.streamSnapshot,
      (nextSnapshot) => mergeStreamSnapshotIntoMessages(hydratedBase, nextSnapshot, activeForRecovery),
    ),
  };
}
