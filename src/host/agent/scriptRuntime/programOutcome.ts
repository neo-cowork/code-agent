import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { INTERACTIVE_SCRIPT } from '../../../shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
import { getUserConfigDir } from '../../config/configPaths';
import type {
  ProgramOutcome,
  ProgramOutcomeCheckedItem,
  ProgramOutcomeEvidence,
  ProgramOutcomeStatus,
  ProgramOutcomeUnresolvedItem,
} from '../../protocol/tools';
import { rewriteBusinessStrings, sanitizeBusinessValue } from '../../security/secretRedaction';
import { stripSpecialTokenLiterals } from '../../security/untrustedContentBoundary';
import {
  spillStrictToolResultArchive,
  type StrictSpillFailureCode,
} from '../../utils/toolResultSpill';
import { addRewriteScopes, compressProgramOutcomeToBudget, utf8Bytes } from './programOutcomePure';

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
  readonly usedTools?: readonly string[];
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

  const sourceTools = [...new Set([
    SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
    ...(input.trust?.usedTools ?? []),
  ].map((t) => t.trim()).filter(Boolean))];

  const evidence: ProgramOutcomeEvidence = {
    sourceRefs: [...(input.evidence?.sourceRefs ?? [])],
    sourceTools,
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

  const effectiveBudget = Math.min(
    INTERACTIVE_SCRIPT.outputBytes,
    Math.max(0, Math.floor(input.budgetBytes ?? INTERACTIVE_SCRIPT.outputBytes)),
  );

  if (!input.ok || sanitized.value === undefined) {
    const unavailableCandidate: ProgramOutcome = {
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
    return utf8Bytes(unavailableCandidate) <= Math.max(INTERACTIVE_SCRIPT.minEnvelopeBytes, effectiveBudget)
      ? unavailableCandidate
      : compressProgramOutcomeToBudget(unavailableCandidate, effectiveBudget, { archiveAvailable: false });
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

  if (utf8Bytes(fullCandidate) <= Math.max(INTERACTIVE_SCRIPT.minEnvelopeBytes, effectiveBudget)) {
    return fullCandidate;
  }

  return archiveAndCompressProgramOutcome(fullCandidate, effectiveBudget, input);
}

/**
 * Reading an archive back strips model control tokens, and later governance sees only the preview.
 * Report every such field while the whole value is at hand. The value keeps its tokens, because
 * content governance decides on them whether to block the result.
 */
function reportControlTokens(outcome: ProgramOutcome, json: string): ProgramOutcome {
  if (stripSpecialTokenLiterals(json).found.length === 0) return outcome;
  const scopes = new Map<string, NonNullable<ProgramOutcome['redactedScopes']>[number]>();
  rewriteBusinessStrings(outcome.value, (text) => stripSpecialTokenLiterals(text).text, (path, critical) => {
    scopes.set(path, { path, reason: 'input_sanitizer', critical: critical || scopes.get(path)?.critical === true });
  }, '$', true);
  return addRewriteScopes(outcome, [...scopes.values()]);
}

/** Archive a complete value before reducing it to a model preview. */
export function archiveAndCompressProgramOutcome(
  outcome: ProgramOutcome,
  budgetBytes: number,
  input: Pick<BuildProgramOutcomeInput, 'scope' | 'toolCallId' | 'sourceMessageId'>,
): ProgramOutcome {
  if (outcome.delivery !== 'full' || outcome.value === undefined || !outcome.evidence.sourceTools?.length) {
    return compressProgramOutcomeToBudget(outcome, budgetBytes);
  }
  const content = JSON.stringify(outcome.value);
  const spill = spillStrictToolResultArchive({
    content,
    toolName: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
    sessionId: input.scope?.sessionId,
    principalId: input.scope?.principalId,
    workspace: input.scope?.workspace,
    permissionScope: input.scope?.permissionScope,
    sourceTools: outcome.evidence.sourceTools,
    untrusted: true,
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

  return compressProgramOutcomeToBudget(reportControlTokens(outcome, content), budgetBytes, archiveInfo);
}
