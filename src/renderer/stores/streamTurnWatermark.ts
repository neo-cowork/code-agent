// ============================================================================
// streamTurnWatermark - 本页按 host deltaSeq 记的「每轮流式正文账本」。
//
// 恢复快照带它覆盖到的 deltaSeq 与 host 段号。重载时不拿快照去「配对」本页草稿
// （按前缀、全等、下标、交接表配对都试过：漏收一次分段信号或同一快照重载两次就配错），
// 而是用账本重建这一轮：账本只追加（收到的增量按序号记、快照按 (base, deltaSeq] 记成一段），
// 任一段的正文都是账本在该段序号区间里的内容，所以同一快照重载几次结果都一样。
// ============================================================================

type StreamTextPath = 'content' | 'reasoning';

interface LedgerEntry {
  /** host deltaSeq；无序号的补发记在到达时本页已持有的最大序号之后。 */
  seq: number;
  unsequenced: boolean;
  path: StreamTextPath;
  op: 'append' | 'replace';
  text: string;
}

/** 一份恢复快照：正文与思考覆盖序号区间 (from, to]。 */
interface HydratedSpan {
  from: number;
  to: number;
  content: string;
  reasoning: string;
}

interface TurnLedger {
  entries: LedgerEntry[];
  spans: HydratedSpan[];
  /** 本页这一轮的草稿 id → 它承载的 host 段号（漏收分段信号时只会偏小）。 */
  drafts: Map<string, number>;
  /** host 段号 → 该段从哪个序号之后开始（0 段恒为 0）。 */
  segmentStarts: Map<number, number>;
  /** 流目前把这一轮的增量送到哪条草稿（与 segmentRedirectByTurn 同步）。 */
  routeId?: string;
  /** 恢复快照已覆盖到的序号：不超过它的增量是重放。 */
  coveredSeq: number;
  /** 本页已持有正文的最大序号（收到的增量或快照）。 */
  heldSeq: number;
  committed: boolean;
}

const MAX_TRACKED_TURNS = 64;
const MAX_ENTRIES_PER_TURN = 8192;

const ledgers = new Map<string, TurnLedger>();

function ledgerFor(turnId: string): TurnLedger {
  const existing = ledgers.get(turnId);
  if (existing) {
    ledgers.delete(turnId);
    ledgers.set(turnId, existing);
    return existing;
  }
  const created: TurnLedger = {
    entries: [],
    spans: [],
    drafts: new Map(),
    segmentStarts: new Map(),
    coveredSeq: 0,
    heldSeq: 0,
    committed: false,
  };
  ledgers.set(turnId, created);
  while (ledgers.size > MAX_TRACKED_TURNS) {
    const oldest = ledgers.keys().next().value;
    if (oldest === undefined) break;
    ledgers.delete(oldest);
  }
  return created;
}

function isSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 换会话时清空：账本只服务当前会话还在流的轮次。 */
export function clearAllTurnSequencedDeltaBuffers(): void {
  ledgers.clear();
}

/** 事件按哪一轮计序号：显式 turnId，否则把续答段 id 还原成它所属的轮。 */
export function turnKeyForStreamEvent(
  state: { currentTurnMessageId: string | null; segmentRedirectByTurn: Map<string, { segmentId: string }> },
  turnId?: string | null,
  messageId?: string | null,
): string | null {
  const explicit = turnId?.trim();
  if (explicit) return explicit;
  const candidate = messageId?.trim() || state.currentTurnMessageId?.trim();
  if (!candidate) return null;
  for (const [turn, redirect] of state.segmentRedirectByTurn) {
    if (redirect.segmentId === candidate) return turn;
  }
  for (const [turn, ledger] of ledgers) {
    if (ledger.drafts.has(candidate)) return turn;
  }
  return candidate;
}

/**
 * 序号去重（与 host messageDeltaAccumulator.acceptDelta 同口径）。恢复快照覆盖到的序号
 * 在这里并进本轮的 lastDeltaSeqByTurn：之后序号不超过它的增量一律当重放丢弃。
 */
export function acceptTurnDeltaSeq(
  lastDeltaSeqByTurn: Map<string, number>,
  turnKey: string | null | undefined,
  deltaSeq: unknown,
): boolean {
  if (!isSeq(deltaSeq) || !turnKey) return true;
  const covered = ledgers.get(turnKey)?.coveredSeq ?? 0;
  const last = lastDeltaSeqByTurn.get(turnKey);
  if (covered > 0 && (last === undefined || last < covered)) lastDeltaSeqByTurn.set(turnKey, covered);
  const seen = lastDeltaSeqByTurn.get(turnKey);
  if (seen !== undefined && deltaSeq <= seen) return false;
  lastDeltaSeqByTurn.set(turnKey, deltaSeq);
  return true;
}

/** 记一段已接受的增量；无序号的补发（如结局标记缓冲在收尾时放出的尾巴）记在当前最大序号之后。 */
export function recordTurnSequencedDelta(
  turnKey: string | null | undefined,
  deltaSeq: unknown,
  delta: { content?: string; reasoning?: string },
  op: 'append' | 'replace' = 'append',
): void {
  if (!turnKey) return;
  const ledger = ledgerFor(turnKey);
  if (ledger.committed) return;
  const sequenced = isSeq(deltaSeq);
  const seq = sequenced ? deltaSeq : ledger.heldSeq;
  for (const path of ['content', 'reasoning'] as const) {
    const text = delta[path];
    if (text === undefined || (op === 'append' && !text)) continue;
    if (sequenced && ledger.entries.some((entry) => !entry.unsequenced && entry.seq === seq && entry.path === path)) continue;
    ledger.entries.push({ seq, unsequenced: !sequenced, path, op, text });
  }
  if (ledger.entries.length > MAX_ENTRIES_PER_TURN) ledger.entries.splice(0, ledger.entries.length - MAX_ENTRIES_PER_TURN);
  ledger.heldSeq = Math.max(ledger.heldSeq, seq);
}

/** turn_start 新建的草稿承载 0 段。 */
export function noteTurnDraftStarted(turnId: string): void {
  const ledger = ledgerFor(turnId);
  if (!ledger.drafts.has(turnId)) ledger.drafts.set(turnId, 0);
}

/** B2 分段：续答草稿承载下一段，从本页已持有的最大序号之后开始。 */
export function noteTurnSegmentSplit(turnId: string, segmentDraftId: string): void {
  const ledger = ledgerFor(turnId);
  const ordinal = Math.max(0, ...ledger.drafts.values()) + 1;
  if (!ledger.segmentStarts.has(ordinal)) ledger.segmentStarts.set(ordinal, ledger.heldSeq);
  ledger.drafts.set(segmentDraftId, ordinal);
  ledger.routeId = segmentDraftId;
}

/** 这一轮已提交终稿：之后读到的同轮非终态快照都是旧的。 */
export function noteTurnCommitted(turnId: string | null | undefined): void {
  const key = turnId?.trim();
  if (!key) return;
  const ledger = ledgerFor(key);
  ledger.committed = true;
  ledger.entries = [];
  ledger.spans = [];
}

function spanCovers(span: HydratedSpan, key: number): boolean {
  return key > span.from && key <= span.to;
}

/** 账本在 (lo, hi] 里的正文：快照段整段取，段外的增量按序号接上。 */
function textBetween(ledger: TurnLedger, lo: number, hi: number, path: StreamTextPath): string {
  const spans = ledger.spans.filter((span) => span.from >= lo && span.to <= hi);
  const pieces: Array<{ key: number; order: number; op: 'append' | 'replace'; text: string }> = spans.map((span, index) => ({
    // 快照段排在它起点处的无序号尾巴之后（那截尾巴属于上一段缓冲）。
    key: span.from + 0.75, order: index, op: 'append', text: span[path],
  }));
  ledger.entries.forEach((entry, index) => {
    if (entry.path !== path) return;
    const key = entry.unsequenced ? entry.seq + 0.5 : entry.seq;
    const inRange = entry.unsequenced ? entry.seq >= lo && entry.seq < hi : entry.seq > lo && entry.seq <= hi;
    // 落在快照段内部的无序号尾巴已在快照正文里；落在快照末序号之后的不在（存盘时剥掉了）。
    const covered = spans.some((span) => (entry.unsequenced ? entry.seq > span.from && entry.seq < span.to : spanCovers(span, entry.seq)));
    if (inRange && !covered) pieces.push({ key, order: spans.length + index, op: entry.op, text: entry.text });
  });
  pieces.sort((a, b) => a.key - b.key || a.order - b.order);
  let text = '';
  for (const piece of pieces) text = piece.op === 'replace' ? piece.text : text + piece.text;
  return text;
}

/** 重载时一轮的账本视图：读草稿段号与各段正文，并在重建后写回新的草稿归属。 */
export interface TurnRecoveryLedger {
  readonly committed: boolean;
  readonly routeId: string | undefined;
  readonly heldSeq: number;
  ordinalOf(draftId: string): number | undefined;
  segmentStart(ordinal: number): number | undefined;
  /** 记下快照覆盖的区间与序号水位（只进不退）。 */
  hydrate(span: HydratedSpan): void;
  text(lo: number, hi: number): { content: string; reasoning: string };
  adopt(drafts: Array<[string, number]>, segment: number, start: number | undefined): void;
}

export function openTurnRecoveryLedger(turnId: string): TurnRecoveryLedger {
  const ledger = ledgerFor(turnId);
  return {
    get committed() { return ledger.committed; },
    get routeId() { return ledger.routeId; },
    get heldSeq() { return ledger.heldSeq; },
    ordinalOf: (draftId) => ledger.drafts.get(draftId),
    segmentStart: (ordinal) => (ordinal === 0 ? 0 : ledger.segmentStarts.get(ordinal)),
    hydrate(span) {
      const sameBase = ledger.spans.find((existing) => existing.from === span.from);
      // 同一段较新的快照（覆盖得更远）留着：晚到的旧快照不让已补齐的字退回去。
      if ((span.to > span.from || span.content || span.reasoning) && !(sameBase && sameBase.to >= span.to)) {
        ledger.spans = ledger.spans.filter((existing) => !(existing.from >= span.from && existing.to <= span.to));
        ledger.spans.push(span);
      }
      ledger.coveredSeq = Math.max(ledger.coveredSeq, span.to);
      ledger.heldSeq = Math.max(ledger.heldSeq, span.to);
    },
    text: (lo, hi) => ({ content: textBetween(ledger, lo, hi, 'content'), reasoning: textBetween(ledger, lo, hi, 'reasoning') }),
    adopt(drafts, segment, start) {
      ledger.drafts = new Map(drafts);
      if (segment > 0 && start !== undefined && !ledger.segmentStarts.has(segment)) ledger.segmentStarts.set(segment, start);
    },
  };
}
