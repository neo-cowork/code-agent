import { INTERACTIVE_SCRIPT } from '../../../shared/constants/interactiveScript';
import type {
  ProgramOutcome,
  ProgramOutcomeDelivery,
  ProgramOutcomeEvidence,
  ProgramOutcomePreviewMeta,
  ProgramOutcomeStatus,
} from '../../protocol/tools';

const VALID_STATUSES = new Set<ProgramOutcomeStatus>(['complete', 'partial', 'failed', 'cancelled', 'unknown']);
const VALID_DELIVERIES = new Set<ProgramOutcomeDelivery>(['full', 'preview', 'unavailable']);

const cancelledProgramOutcomes = new Map<string, ProgramOutcome>();

export function recordCancelledProgramOutcome(toolCallId: string, outcome: ProgramOutcome): void {
  cancelledProgramOutcomes.set(toolCallId, outcome);
}

export function consumeCancelledProgramOutcome(toolCallId: string): ProgramOutcome | undefined {
  const outcome = cancelledProgramOutcomes.get(toolCallId);
  if (outcome) cancelledProgramOutcomes.delete(toolCallId);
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
  return Array.isArray(ev.sourceRefs) && Array.isArray(ev.unresolved) && typeof ev.calls === 'number';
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

/**
 * Extract key numeric/boolean/short-scalar summary statistics from a program value,
 * including fields placed at the tail of a large single-line JSON payload.
 */
function extractSummaryStats(value: unknown): Record<string, number | string | boolean> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const stats: Record<string, number | string | boolean> = {};
  const MAX_STATS = 16;

  const recordStat = (key: string, val: unknown) => {
    if (Object.keys(stats).length >= MAX_STATS) return;
    if (typeof val === 'number' && Number.isFinite(val)) {
      stats[key] = val;
    } else if (typeof val === 'boolean') {
      stats[key] = val;
    } else if (typeof val === 'string' && val.length > 0 && val.length <= 64 && !val.includes('\n')) {
      stats[key] = val;
    }
  };

  if (Array.isArray(value)) {
    stats.itemCount = value.length;
    return stats;
  }

  const obj = value as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number' || typeof val === 'boolean') recordStat(key, val);
  }
  for (const [key, val] of Object.entries(obj)) {
    if (Object.keys(stats).length >= MAX_STATS) break;
    if (Array.isArray(val)) {
      recordStat(`${key}.length`, val.length);
    } else if (val && typeof val === 'object') {
      for (const [nestedKey, nestedVal] of Object.entries(val as Record<string, unknown>)) {
        if (typeof nestedVal === 'number' || typeof nestedVal === 'boolean') {
          recordStat(`${key}.${nestedKey}`, nestedVal);
        }
      }
    } else if (typeof val === 'string' && val.length > 0 && val.length <= 64) {
      recordStat(key, val);
    }
  }

  return Object.keys(stats).length > 0 ? stats : undefined;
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
  const out: Record<string, unknown> = {};
  const scalarEntries = entries.filter(([, v]) => typeof v === 'number' || typeof v === 'boolean' || v === null);
  const complexEntries = entries.filter(([, v]) => !(typeof v === 'number' || typeof v === 'boolean' || v === null));
  for (const [k, v] of scalarEntries) {
    out[k] = v;
  }
  const maxComplex = Math.max(4, maxArrayItems * 2);
  let included = 0;
  for (const [k, v] of complexEntries) {
    if (included >= maxComplex) {
      out._omittedKeys = complexEntries.length - included;
      break;
    }
    out[k] = compactValueAtLevel(v, maxStringChars, maxArrayItems, maxDepth, depth + 1);
    included += 1;
  }
  return out;
}

/**
 * Compress a host-issued ProgramOutcome so its serialized UTF-8 byte length fits
 * inside `budgetBytes` (capped at 32 KiB) while preserving status, key stats,
 * unresolved items, sourceRefs, redaction scopes, untrusted flag, and valid artifactId.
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
  const effectiveBudget = Math.min(INTERACTIVE_SCRIPT.outputBytes, Math.max(0, Math.floor(budgetBytes)));
  const originalBytes = outcome.previewMeta?.originalBytes ?? utf8Bytes(outcome);
  const summaryStats = outcome.previewMeta?.summaryStats ?? extractSummaryStats(outcome.value);
  const archiveAvailable = archive ? archive.archiveAvailable : outcome.previewMeta?.archiveAvailable === true;
  const artifactId = archiveAvailable ? (archive?.artifactId ?? outcome.artifactId) : undefined;
  const archiveFailureCode = archiveAvailable
    ? undefined
    : (archive?.archiveFailureCode ?? outcome.previewMeta?.archiveFailureCode);

  const buildEnvelope = (
    delivery: ProgramOutcomeDelivery,
    value: unknown | undefined,
    compactEvidence: boolean,
  ): ProgramOutcome => {
    const evidence: ProgramOutcomeEvidence = compactEvidence
      ? {
          sourceRefs: outcome.evidence.sourceRefs,
          unresolved: outcome.evidence.unresolved,
          calls: outcome.evidence.calls,
          ...(outcome.evidence.coverageState ? { coverageState: outcome.evidence.coverageState } : {}),
        }
      : outcome.evidence;
    const previewMeta: ProgramOutcomePreviewMeta = {
      originalBytes,
      deliveredBytes: 0,
      budgetBytes: effectiveBudget,
      archiveAvailable,
      ...(archiveFailureCode ? { archiveFailureCode } : {}),
      ...(summaryStats ? { summaryStats } : {}),
    };
    const draft: ProgramOutcome = {
      kind: 'program_outcome',
      version: 1,
      status: outcome.status,
      ...(value !== undefined ? { value } : {}),
      evidence,
      redacted: outcome.redacted,
      ...(outcome.redactedScopes?.length ? { redactedScopes: outcome.redactedScopes } : {}),
      delivery,
      ...(artifactId ? { artifactId } : {}),
      untrusted: outcome.untrusted,
      ...(outcome.untrustedSourceRefs?.length ? { untrustedSourceRefs: outcome.untrustedSourceRefs } : {}),
      ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      previewMeta,
    };
    const deliveredBytes = utf8Bytes(draft);
    return {
      ...draft,
      previewMeta: { ...previewMeta, deliveredBytes },
    };
  };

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
      const candidate = buildEnvelope('preview', compacted, compactEv);
      if (utf8Bytes(candidate) <= effectiveBudget) {
        return candidate;
      }
    }
    if (summaryStats) {
      const statsOnly = buildEnvelope('preview', summaryStats, true);
      if (utf8Bytes(statsOnly) <= effectiveBudget) {
        return statsOnly;
      }
    }
  }

  return buildEnvelope('unavailable', undefined, true);
}
