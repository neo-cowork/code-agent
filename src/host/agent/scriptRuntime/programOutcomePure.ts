import { INTERACTIVE_SCRIPT } from '../../../shared/constants/interactiveScript';
import { isCriticalBusinessKey, splitKeyWords } from '../../security/secretRedaction';
import type {
  ProgramOutcome,
  ProgramOutcomeDelivery,
  ProgramOutcomeEvidence,
  ProgramOutcomePreviewMeta,
  ProgramOutcomeStatus,
} from '../../protocol/tools';

const VALID_STATUSES = new Set<ProgramOutcomeStatus>(['complete', 'partial', 'failed', 'cancelled', 'unknown']);
const VALID_DELIVERIES = new Set<ProgramOutcomeDelivery>(['full', 'preview', 'unavailable']);
const MAX_CANCELLED_OUTCOME_ENTRIES = 64;

const cancelledProgramOutcomes = new Map<string, ProgramOutcome>();

function cancelledOutcomeKey(toolCallId: string, sessionId?: string): string {
  return `${sessionId ?? ''}::${toolCallId}`;
}

export function recordCancelledProgramOutcome(toolCallId: string, outcome: ProgramOutcome, sessionId?: string): void {
  const key = cancelledOutcomeKey(toolCallId, sessionId);
  if (cancelledProgramOutcomes.has(key)) cancelledProgramOutcomes.delete(key);
  cancelledProgramOutcomes.set(key, outcome);
  while (cancelledProgramOutcomes.size > MAX_CANCELLED_OUTCOME_ENTRIES) {
    const oldest = cancelledProgramOutcomes.keys().next().value;
    if (oldest === undefined) break;
    cancelledProgramOutcomes.delete(oldest);
  }
}

export function consumeCancelledProgramOutcome(toolCallId: string, sessionId?: string): ProgramOutcome | undefined {
  const key = cancelledOutcomeKey(toolCallId, sessionId);
  const outcome = cancelledProgramOutcomes.get(key);
  if (outcome) cancelledProgramOutcomes.delete(key);
  return outcome;
}

export function buildSimpleCancelledProgramOutcome(isInterrupted: boolean): ProgramOutcome {
  const code = isInterrupted ? 'INTERRUPTED' : 'CANCELLED';
  return {
    kind: 'program_outcome',
    version: 1,
    status: isInterrupted ? 'unknown' : 'cancelled',
    evidence: {
      sourceRefs: [],
      unresolved: [code],
      calls: 0,
    },
    redacted: false,
    delivery: 'unavailable',
    untrusted: false,
    errorCode: code,
  };
}

export function isProgramOutcome(value: unknown): value is ProgramOutcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind !== 'program_outcome' || candidate.version !== 1) return false;
  if (typeof candidate.status !== 'string' || !VALID_STATUSES.has(candidate.status as ProgramOutcomeStatus)) return false;
  if (typeof candidate.delivery !== 'string' || !VALID_DELIVERIES.has(candidate.delivery as ProgramOutcomeDelivery)) return false;
  if (typeof candidate.redacted !== 'boolean' || typeof candidate.untrusted !== 'boolean') return false;
  const evidence = candidate.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  const ev = evidence as Record<string, unknown>;
  const strings = (list: unknown): boolean => Array.isArray(list) && list.every((entry) => typeof entry === 'string');
  if (!strings(ev.sourceRefs) || !strings(ev.unresolved) || typeof ev.calls !== 'number') return false;
  if (ev.sourceTools !== undefined && !strings(ev.sourceTools)) return false;
  if (candidate.untrustedSourceRefs !== undefined && !strings(candidate.untrustedSourceRefs)) return false;
  if (candidate.redactedScopes !== undefined && !Array.isArray(candidate.redactedScopes)) return false;
  const preview = candidate.previewMeta;
  if (preview === undefined) return true;
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return false;
  const stats = (preview as Record<string, unknown>).summaryStats;
  return stats === undefined || (stats !== null && typeof stats === 'object' && !Array.isArray(stats)
    && Object.values(stats).every((stat) => ['number', 'string', 'boolean'].includes(typeof stat)));
}

export function parseProgramOutcome(content: string): ProgramOutcome | null {
  if (!content?.includes('"program_outcome"')) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return isProgramOutcome(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

type SummaryStat = number | string | boolean;

const AGGREGATE_WORD = /^(?:totals?|sum|subtotal|合计|总计)$/;
const OVERALL_WORD = /^(?:grand|overall|summary|totals|汇总|总体)$/;
const NUMERIC_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
/** Lowest rank that still names an overall figure rather than one row's figure. */
const LAST_OVERALL_TIER = 1;
const DETAIL_TIER = 4;

/**
 * Order statistics by how likely they summarize the whole result. A key inside an array
 * item or a numbered group is a detail, so it can never outrank a figure outside one.
 * Only key and value are used: L1 ranks the flattened, already serialized statistics again.
 */
function summaryRank(key: string, value: SummaryStat): { tier: number; depth: number; size: number } {
  const segments = key.replace(/#\d+$/, '').split(/[./]/);
  const depth = segments.length;
  if (typeof value === 'boolean' || (typeof value === 'string' && !NUMERIC_TEXT.test(value.trim()))) {
    return { tier: 2 * DETAIL_TIER, depth, size: 0 };
  }
  const leaf = splitKeyWords(segments.at(-1) ?? '');
  const parents = segments.slice(0, -1);
  const aggregate = leaf.some((word) => AGGREGATE_WORD.test(word));
  const overall = [...leaf, ...splitKeyWords(parents.at(-1) ?? '')].some((word) => OVERALL_WORD.test(word));
  const detail = parents.some((part) => /\d$/.test(part)) || leaf.some((word) => /^\d+$/.test(word));
  let tier = 3;
  if (aggregate) tier = overall ? 0 : LAST_OVERALL_TIER;
  else if (isCriticalBusinessKey(key, undefined)) tier = 2;
  // Among equally named aggregates the overall figure is the one the others add up to.
  return { tier: detail ? DETAIL_TIER + tier : tier, depth, size: aggregate ? Math.abs(Number(value)) : 0 };
}

/** Scan the whole sanitized value before capping the summary, not just a prefix. */
function collectSummaryStats(value: unknown): Array<[string, SummaryStat]> {
  if (!value || typeof value !== 'object') return [];
  const stats = new Map<string, SummaryStat>();
  const recordStat = (key: string, val: unknown) => {
    if ((typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean'
      || (typeof val === 'string' && val.length > 0
        && val.length <= INTERACTIVE_SCRIPT.summaryStringChars && !val.includes('\n'))) {
      let unique = key;
      for (let suffix = 2; stats.has(unique); suffix++) unique = `${key}#${suffix}`;
      stats.set(unique, val);
    }
  };
  const walk = (node: object, prefix: string) => {
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (Array.isArray(child)) recordStat(`${path}.length`, child.length);
      if (child && typeof child === 'object') walk(child, path);
      else recordStat(path, child);
    }
  };
  if (Array.isArray(value)) recordStat('itemCount', value.length);
  walk(value, '');
  return [...stats];
}

function truncateStringValue(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 32) return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
  const marker = `...[truncated ${text.length} chars]...`;
  const available = Math.max(8, maxChars - marker.length);
  const headLen = Math.ceil(available * 0.65);
  const tailLen = Math.max(0, available - headLen);
  return `${text.slice(0, headLen)}${marker}${tailLen > 0 ? text.slice(text.length - tailLen) : ''}`;
}

function compactValueAtLevel(
  value: unknown,
  maxStringChars: number,
  maxArrayItems: number,
  maxDepth: number,
  depth = 0,
): unknown {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return truncateStringValue(value, maxStringChars);
  }
  if (depth >= maxDepth) {
    if (Array.isArray(value)) return { _truncatedArray: value.length };
    return { _truncatedObjectKeys: Object.keys(value as Record<string, unknown>).length };
  }
  if (Array.isArray(value)) {
    if (value.length <= maxArrayItems) {
      return value.map((item) => compactValueAtLevel(item, maxStringChars, maxArrayItems, maxDepth, depth + 1));
    }
    const headCount = Math.max(1, maxArrayItems - 1);
    const head = value.slice(0, headCount)
      .map((item) => compactValueAtLevel(item, maxStringChars, maxArrayItems, maxDepth, depth + 1));
    const tail = compactValueAtLevel(value[value.length - 1], maxStringChars, maxArrayItems, maxDepth, depth + 1);
    return [...head, { _omittedItems: value.length - headCount - 1 }, tail];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const scalarEntries = entries.filter(([, v]) => typeof v === 'number' || typeof v === 'boolean' || v === null);
  const complexEntries = entries.filter(([, v]) => !(typeof v === 'number' || typeof v === 'boolean' || v === null));
  // Object.fromEntries keeps an own `__proto__` key; assignment would drop it.
  const out: Array<[string, unknown]> = [...scalarEntries];
  const maxComplex = Math.max(4, maxArrayItems * 2);
  let included = 0;
  for (const [k, v] of complexEntries) {
    if (included >= maxComplex) {
      out.push(['_omittedKeys', complexEntries.length - included]);
      break;
    }
    out.push([k, compactValueAtLevel(v, maxStringChars, maxArrayItems, maxDepth, depth + 1)]);
    included += 1;
  }
  return Object.fromEntries(out);
}

type RedactionScope = NonNullable<ProgramOutcome['redactedScopes']>[number];

/** Merge the paths a content rewrite changed. A rewritten critical value cannot stay complete. */
export function addRewriteScopes(outcome: ProgramOutcome, rewrites: readonly RedactionScope[]): ProgramOutcome {
  const rewritten = new Set(rewrites.map((scope) => scope.path));
  // The same rewrite may already be reported for the whole value before it was reduced to a preview.
  const prior = (outcome.redactedScopes ?? [])
    .filter((scope) => scope.reason !== 'input_sanitizer' || !rewritten.has(scope.path));
  const scopes = [...prior, ...rewrites].sort((a, b) => Number(b.critical) - Number(a.critical));
  const critical = rewrites.some((scope) => scope.critical);
  return {
    ...outcome,
    ...(scopes.length ? { redactedScopes: scopes } : {}),
    redacted: outcome.redacted || rewrites.length > 0,
    status: critical && outcome.status === 'complete' ? 'partial' : outcome.status,
    evidence: critical ? {
      ...outcome.evidence,
      unresolved: [...new Set([...outcome.evidence.unresolved, 'CRITICAL_VALUE_REDACTED'])],
    } : outcome.evidence,
  };
}

/**
 * Compress a host-issued ProgramOutcome so its serialized UTF-8 byte length fits
 * inside `min(32 KiB, budgetBytes)` (floored at `INTERACTIVE_SCRIPT.minEnvelopeBytes`)
 * while preserving status, unresolved codes (or how many were dropped), key stats, redaction/untrusted flags,
 * valid artifactId, and as many sourceRefs as fit (explicitly stating `omittedSourceRefs`
 * whenever any refs must be omitted).
 */
export function compressProgramOutcomeToBudget(
  outcome: ProgramOutcome,
  budgetBytes: number,
  archive?: {
    artifactId?: string;
    archiveAvailable: boolean;
    archiveFailureCode?: string;
  },
): ProgramOutcome {
  const clamped = Math.min(INTERACTIVE_SCRIPT.outputBytes, Math.max(0, Math.floor(budgetBytes)));
  const effectiveBudget = Math.max(INTERACTIVE_SCRIPT.minEnvelopeBytes, clamped);
  const originalBytes = outcome.previewMeta?.originalBytes ?? utf8Bytes(outcome);
  const allStats = outcome.previewMeta
    ? Object.entries(outcome.previewMeta.summaryStats ?? {})
    : collectSummaryStats(outcome.value);
  const tailKey = outcome.previewMeta ? outcome.previewMeta.summaryTailKey : allStats.at(-1)?.[0];
  const head = allStats[0];
  const tail = allStats.find(([key]) => key === tailKey);
  // Stable ranking protects named metrics; reserve the edges independently of naming.
  const ranked = allStats.filter((stat) => stat !== tail)
    .map((stat) => ({ stat, rank: summaryRank(...stat) }))
    .sort((a, b) => a.rank.tier - b.rank.tier || a.rank.depth - b.rank.depth || b.rank.size - a.rank.size);
  const [best] = ranked;
  // The tightest budgets keep one statistic: a named overall figure beats a trailing flag or detail.
  const bestFirst = best && best.rank.tier <= LAST_OVERALL_TIER && !(tail && summaryRank(...tail).tier <= best.rank.tier);
  const edges = bestFirst ? [best.stat, tail, head] : [tail, best?.stat, head];
  const summaryStats = [...new Set([...edges, ...ranked.map(({ stat }) => stat)])]
    .filter((stat): stat is [string, SummaryStat] => stat !== undefined)
    .slice(0, INTERACTIVE_SCRIPT.summaryStatsLimit);
  const statsCount = allStats.length + (outcome.evidence.omittedSummaryStats ?? 0);
  const originalStatOrder = new Map(allStats.map(([key], index) => [key, index]));
  const redactedScopes = outcome.redactedScopes ?? [];
  const priorOmittedScopes = outcome.evidence.omittedRedactedScopes ?? 0;
  const archiveAvailable = archive ? archive.archiveAvailable : outcome.previewMeta?.archiveAvailable === true;
  const artifactId = archiveAvailable ? (archive?.artifactId ?? outcome.artifactId) : undefined;
  const archiveFailureCode = archiveAvailable
    ? undefined
    : (archive?.archiveFailureCode ?? outcome.previewMeta?.archiveFailureCode);
  const allSourceRefs = outcome.evidence.sourceRefs;
  const priorOmitted = outcome.evidence.omittedSourceRefs ?? 0;

  const buildEnvelope = (opts: {
    delivery: ProgramOutcomeDelivery;
    value: unknown | undefined;
    compactEvidence: boolean;
    sourceRefLimit?: number;
    includeUntrustedRefs?: boolean;
    scopeLimit?: number;
    statsLimit?: number;
    includePreviewMeta?: boolean;
    minimal?: boolean;
    /** Set only by the last resort: keep this many codes and count source and code gaps only. */
    unresolvedLimit?: number;
  }): ProgramOutcome => {
    const keptRefs = opts.sourceRefLimit !== undefined
      ? allSourceRefs.slice(0, opts.sourceRefLimit)
      : allSourceRefs;
    const keptStats = opts.includePreviewMeta === false ? [] : summaryStats.slice(0, opts.statsLimit)
      .sort(([a], [b]) => (originalStatOrder.get(a) ?? 0) - (originalStatOrder.get(b) ?? 0));
    const keptScopes = redactedScopes.slice(0, opts.scopeLimit);
    const omittedRefCount = priorOmitted + allSourceRefs.length - keptRefs.length;
    const omittedStatsCount = statsCount - keptStats.length;
    const omittedScopeCount = priorOmittedScopes + redactedScopes.length - keptScopes.length;
    const lastResort = opts.unresolvedLimit !== undefined;
    const unresolved = outcome.evidence.unresolved.slice(0, opts.unresolvedLimit);
    const omittedUnresolvedCount = (outcome.evidence.omittedUnresolved ?? 0)
      + outcome.evidence.unresolved.length - unresolved.length;
    const omissions = {
      ...(omittedRefCount > 0 ? { omittedSourceRefs: omittedRefCount } : {}),
      ...(omittedStatsCount > 0 && !lastResort ? { omittedSummaryStats: omittedStatsCount } : {}),
      ...(omittedScopeCount > 0 && !lastResort ? { omittedRedactedScopes: omittedScopeCount } : {}),
      ...(omittedUnresolvedCount > 0 ? { omittedUnresolved: omittedUnresolvedCount } : {}),
    };
    const evidence: ProgramOutcomeEvidence = opts.compactEvidence
      ? {
          sourceRefs: keptRefs,
          ...omissions,
          ...(opts.includePreviewMeta !== false && outcome.evidence.sourceTools?.length
            ? { sourceTools: outcome.evidence.sourceTools }
            : {}),
          unresolved,
          calls: outcome.evidence.calls,
          ...(!opts.minimal && outcome.evidence.coverageState ? { coverageState: outcome.evidence.coverageState } : {}),
        }
      : {
          ...outcome.evidence,
          sourceRefs: keptRefs,
          ...omissions,
        };
    const previewMeta: ProgramOutcomePreviewMeta | undefined = opts.includePreviewMeta === false
      ? undefined
      : {
          originalBytes,
          deliveredBytes: 0,
          budgetBytes: effectiveBudget,
          archiveAvailable,
          ...(archiveFailureCode ? { archiveFailureCode } : {}),
          ...(keptStats.length ? { summaryStats: Object.fromEntries(keptStats) } : {}),
          ...(keptStats.some(([key]) => key === tailKey) ? { summaryTailKey: tailKey } : {}),
        };
    const draft: ProgramOutcome = {
      kind: 'program_outcome',
      version: 1,
      status: outcome.status,
      ...(opts.value !== undefined ? { value: opts.value } : {}),
      evidence,
      redacted: outcome.redacted,
      ...(keptScopes.length ? { redactedScopes: keptScopes } : {}),
      delivery: opts.delivery,
      ...(artifactId && !opts.minimal ? { artifactId } : {}),
      untrusted: outcome.untrusted,
      ...(opts.includeUntrustedRefs !== false && outcome.untrustedSourceRefs?.length
        ? { untrustedSourceRefs: outcome.untrustedSourceRefs }
        : {}),
      ...(outcome.errorCode && !opts.minimal ? { errorCode: outcome.errorCode } : {}),
      ...(previewMeta ? { previewMeta } : {}),
    };
    if (!previewMeta) return draft;
    // Measure final serialized size with the actual deliveredBytes digit length.
    const firstPass = utf8Bytes(draft);
    const updated: ProgramOutcome = {
      ...draft,
      previewMeta: { ...previewMeta, deliveredBytes: firstPass },
    };
    const finalBytes = utf8Bytes(updated);
    return finalBytes === firstPass
      ? updated
      : { ...draft, previewMeta: { ...previewMeta, deliveredBytes: finalBytes } };
  };

  // If the value is present, try progressively tighter structured previews first.
  if (outcome.value !== undefined) {
    const schedules: Array<[number, number, number, boolean]> = [
      [2048, 8, 4, false],
      [512, 4, 3, false],
      [160, 2, 2, false],
      [64, 1, 2, true],
      [24, 1, 1, true],
    ];
    for (const [maxStr, maxArr, maxDepth, compactEv] of schedules) {
      const compacted = compactValueAtLevel(outcome.value, maxStr, maxArr, maxDepth);
      const candidate = buildEnvelope({ delivery: 'preview', value: compacted, compactEvidence: compactEv });
      if (utf8Bytes(candidate) <= effectiveBudget) return candidate;
    }
    if (summaryStats.length) {
      const statsOnly = buildEnvelope({ delivery: 'preview', value: Object.fromEntries(summaryStats), compactEvidence: true });
      if (utf8Bytes(statsOnly) <= effectiveBudget) return statsOnly;
    }
  }

  // Value omitted (or absent for failed/cancelled/unknown): fit the envelope itself inside effectiveBudget.
  const fitEnvelope = (
    includeUntrustedRefs: boolean,
    scopeLimit: number | undefined,
    statsLimit: number | undefined,
    includePreviewMeta: boolean,
  ): ProgramOutcome | null => {
    const fullRefs = buildEnvelope({
      delivery: 'unavailable',
      value: undefined,
      compactEvidence: true,
      includeUntrustedRefs,
      scopeLimit,
      statsLimit,
      includePreviewMeta,
    });
    if (utf8Bytes(fullRefs) <= effectiveBudget) return fullRefs;
    if (allSourceRefs.length === 0) return null;
    // Binary search for the maximum prefix of sourceRefs that fits, stating omittedSourceRefs explicitly.
    let lo = 0;
    let hi = allSourceRefs.length;
    let best: ProgramOutcome | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const probe = buildEnvelope({
        delivery: 'unavailable',
        value: undefined,
        compactEvidence: true,
        sourceRefLimit: mid,
        includeUntrustedRefs,
        scopeLimit,
        statsLimit,
        includePreviewMeta,
      });
      if (utf8Bytes(probe) <= effectiveBudget) {
        best = probe;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  };

  // Progressive shedding order: keep status, unresolved, calls, summaryStats, artifactId, and max fitting sourceRefs.
  const steps: Array<[boolean, number | undefined, number | undefined, boolean]> = [
    [true, undefined, undefined, true],
    [false, undefined, undefined, true],
    [false, undefined, 4, true],
    [false, undefined, 2, true],
    [false, 1, 2, true],
    [false, 1, 1, true],
    [false, 0, 1, true],
    [false, 0, 0, true],
    [false, 0, 0, false],
  ];
  for (const [incUntrusted, scopeLimit, statsLimit, incMeta] of steps) {
    const fitted = fitEnvelope(incUntrusted, scopeLimit, statsLimit, incMeta);
    if (fitted) return fitted;
  }

  const smallest = (unresolvedLimit?: number): ProgramOutcome => buildEnvelope({
    delivery: 'unavailable',
    value: undefined,
    compactEvidence: true,
    sourceRefLimit: 0,
    includeUntrustedRefs: false,
    scopeLimit: 0,
    statsLimit: 0,
    includePreviewMeta: false,
    minimal: true,
    unresolvedLimit,
  });
  let envelope = smallest();
  // Statistic and scope counters go first, then trailing gap codes, whose number stays stated.
  for (let kept = outcome.evidence.unresolved.length; kept >= 0 && utf8Bytes(envelope) > effectiveBudget; kept--) {
    envelope = smallest(kept);
  }
  return envelope;
}
