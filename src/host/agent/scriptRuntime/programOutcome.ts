import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { INTERACTIVE_SCRIPT } from '../../../shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
import { getUserConfigDir } from '../../config/configPaths';
import type {
  ProgramOutcome,
  ProgramOutcomeCheckedItem,
  ProgramOutcomeDelivery,
  ProgramOutcomeEvidence,
  ProgramOutcomePreviewMeta,
  ProgramOutcomeStatus,
  ProgramOutcomeUnresolvedItem,
} from '../../protocol/tools';
import { sanitizeBusinessValue } from '../../security/secretRedaction';
import {
  spillStrictToolResultArchive,
  type StrictSpillFailureCode,
} from '../../utils/toolResultSpill';

const VALID_STATUSES = new Set<ProgramOutcomeStatus>(['complete', 'partial', 'failed', 'cancelled', 'unknown']);
const VALID_DELIVERIES = new Set<ProgramOutcomeDelivery>(['full', 'preview', 'unavailable']);
const UNKNOWN_TERMINALS = new Set(['UNFINISHED', 'PROCESS_EXIT', 'PIPE_FAILED', 'MONITOR_FAILED']);

export interface ProgramEvidenceSnapshot {
  readonly state: 'complete' | 'partial' | 'unknown';
  readonly calls: number;
  readonly sourceRefs: readonly string[];
  readonly checked: readonly ProgramOutcomeCheckedItem[];
  readonly unresolved: readonly ProgramOutcomeUnresolvedItem[];
}

interface ProgramTrustSnapshot {
  readonly untrusted: boolean;
  readonly untrustedSourceRefs: readonly string[];
  readonly unknownExecution: boolean;
}

interface ProgramOutcomeScope {
  readonly sessionId?: string;
  readonly principalId?: string;
  readonly workspace?: string;
  readonly permissionScope?: string;
}

interface BuildProgramOutcomeInput {
  readonly ok: boolean;
  readonly rawValue?: unknown;
  readonly errorCode?: string;
  readonly terminal?: string;
  readonly settled: boolean;
  readonly cancelled: boolean;
  readonly evidence?: ProgramEvidenceSnapshot;
  readonly trust?: ProgramTrustSnapshot;
  readonly scope?: ProgramOutcomeScope;
  readonly budgetBytes?: number;
  readonly toolCallId?: string;
  readonly sourceMessageId?: string;
  readonly hostPaths?: readonly string[];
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

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

function collectHostPaths(extra?: readonly string[]): string[] {
  const raw = [
    ...(extra ?? []),
    homedir(),
    getUserConfigDir(),
    tmpdir(),
  ];
  const expanded = new Set<string>();
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'string') continue;
    const resolved = resolvePath(candidate);
    if (resolved.length > 1) expanded.add(resolved);
    try {
      const real = realpathSync(resolved);
      if (real.length > 1) expanded.add(real);
    } catch {
      // Missing path is fine; resolved form is still scrubbed.
    }
  }
  return [...expanded].sort((a, b) => b.length - a.length);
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
  // First pass: capture all top-level numeric/boolean metrics (head and tail alike).
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number' || typeof val === 'boolean') recordStat(key, val);
  }
  // Second pass: capture shallow nested summary/totals objects and array lengths.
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
  // Always keep scalar metrics (including tail totals) before larger fields.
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
    // Try keeping only the extracted summaryStats as the preview value.
    if (summaryStats) {
      const statsOnly = buildEnvelope('preview', summaryStats, true);
      if (utf8Bytes(statsOnly) <= effectiveBudget) {
        return statsOnly;
      }
    }
  }

  // Value cannot fit within remaining budget: drop value and mark delivery unavailable,
  // while keeping status, evidence (sourceRefs + unresolved + calls), summaryStats, and valid artifactId.
  const minimal = buildEnvelope('unavailable', undefined, true);
  if (utf8Bytes(minimal) <= effectiveBudget) {
    return minimal;
  }
  // Extremely small budget: still never drop status, unresolved, calls, sourceRefs, or artifactId.
  return buildEnvelope('unavailable', undefined, true);
}

/**
 * Host-authoritative builder for `ProgramOutcome`.
 * Independently determines `status` and `delivery`, enforces business-value redaction
 * (preserving verified numeric metrics like `tokenCount`, flagging critical redactions),
 * enforces dual budget (`min(32 KiB, remainingContextBytes)`), and strictly binds archives.
 */
export function buildProgramOutcome(input: BuildProgramOutcomeInput): ProgramOutcome {
  const hostPaths = collectHostPaths(input.hostPaths);
  const sanitized = input.ok && input.rawValue !== undefined
    ? sanitizeBusinessValue(input.rawValue, { hostPaths })
    : { value: undefined, redacted: false, redactedScopes: [], criticalRedacted: false };

  const unresolvedCodes = new Set<string>();
  for (const item of input.evidence?.unresolved ?? []) {
    unresolvedCodes.add(item.code);
  }
  if (sanitized.criticalRedacted) {
    unresolvedCodes.add('CRITICAL_VALUE_REDACTED');
  }
  if (!input.ok) {
    const code = input.terminal ?? input.errorCode;
    if (code) unresolvedCodes.add(code);
  }

  const evidence: ProgramOutcomeEvidence = {
    sourceRefs: [...(input.evidence?.sourceRefs ?? [])],
    unresolved: [...unresolvedCodes],
    ...(input.evidence?.unresolved?.length ? { unresolvedDetails: [...input.evidence.unresolved] } : {}),
    calls: input.evidence?.calls ?? 0,
    ...(input.evidence?.checked?.length ? { checked: [...input.evidence.checked] } : {}),
    ...(input.evidence?.state ? { coverageState: input.evidence.state } : {}),
  };

  // Status determination: strictly host-owned, never overridden by script return values.
  let status: ProgramOutcomeStatus;
  if (input.cancelled) {
    status = 'cancelled';
  } else if (!input.settled || input.trust?.unknownExecution
      || (input.terminal !== undefined && UNKNOWN_TERMINALS.has(input.terminal))) {
    status = 'unknown';
  } else if (!input.ok) {
    status = 'failed';
  } else if (evidence.unresolved.length > 0 || input.evidence?.state === 'partial' || sanitized.criticalRedacted) {
    status = 'partial';
  } else if (input.evidence?.state === 'complete') {
    status = 'complete';
  } else {
    status = 'unknown';
  }

  const untrusted = Boolean(input.trust?.untrusted);
  const untrustedSourceRefs = input.trust?.untrustedSourceRefs?.length
    ? [...new Set(input.trust.untrustedSourceRefs)]
    : undefined;
  const errorCode = !input.ok ? (input.terminal ?? input.errorCode) : undefined;

  if (!input.ok || sanitized.value === undefined) {
    return {
      kind: 'program_outcome',
      version: 1,
      status,
      evidence,
      redacted: sanitized.redacted,
      ...(sanitized.redactedScopes.length ? { redactedScopes: sanitized.redactedScopes } : {}),
      delivery: 'unavailable',
      untrusted,
      ...(untrustedSourceRefs ? { untrustedSourceRefs } : {}),
      ...(errorCode ? { errorCode } : {}),
    };
  }

  const fullCandidate: ProgramOutcome = {
    kind: 'program_outcome',
    version: 1,
    status,
    value: sanitized.value,
    evidence,
    redacted: sanitized.redacted,
    ...(sanitized.redactedScopes.length ? { redactedScopes: sanitized.redactedScopes } : {}),
    delivery: 'full',
    untrusted,
    ...(untrustedSourceRefs ? { untrustedSourceRefs } : {}),
  };

  const effectiveBudget = Math.min(
    INTERACTIVE_SCRIPT.outputBytes,
    Math.max(0, Math.floor(input.budgetBytes ?? INTERACTIVE_SCRIPT.outputBytes)),
  );
  if (utf8Bytes(fullCandidate) <= effectiveBudget) {
    return fullCandidate;
  }

  // Value exceeds inline budget: attempt strict scoped archive of full sanitized value.
  // Never falls back to shared; failure must never promise retrievability.
  const fullValueJson = JSON.stringify(sanitized.value);
  const spill = spillStrictToolResultArchive({
    content: fullValueJson,
    toolName: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
    sessionId: input.scope?.sessionId,
    principalId: input.scope?.principalId,
    workspace: input.scope?.workspace,
    permissionScope: input.scope?.permissionScope,
    toolCallId: input.toolCallId,
    sourceMessageId: input.sourceMessageId,
    reason: 'program-outcome-oversize',
  });

  const archiveInfo: {
    artifactId?: string;
    archiveAvailable: boolean;
    archiveFailureCode?: StrictSpillFailureCode;
  } = spill.ok
    ? { artifactId: spill.archiveRef.artifactId, archiveAvailable: true }
    : { archiveAvailable: false, archiveFailureCode: spill.code };

  return compressProgramOutcomeToBudget(fullCandidate, effectiveBudget, archiveInfo);
}
