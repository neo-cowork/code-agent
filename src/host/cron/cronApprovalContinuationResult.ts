// ============================================================================
// What a late-approval continuation writes back into the run record it belongs to.
// ============================================================================
import path from 'node:path';
import type {
  DeniedApprovalReplayResult,
  UnattendedApprovalDenial,
} from '../../shared/contract/cron';
import type { Message } from '../../shared/contract/message';
import type { CronPermissionDeniedMarker, CronUrgency } from '../../shared/contract/sessionAutomation';
import { resolveCronArtifactsForReview } from '../../shared/cronArtifactPath';
import {
  readCronRunReports,
  readDeniedApprovalReplays,
  readUnattendedApprovalDenials,
  type CronRunReport,
} from '../../shared/cronDeniedApprovalReplay';
import { isIncompleteCronResult, readCronDigestReason, type parseCronRunDigest } from '../../shared/cronRunDigest';
import { addCronRunCostUsd } from '../../shared/cronRunLedger';
import { declaresCronUrgencyQuiet, isCronUrgency, parseUrgencyHeader } from '../../shared/cronUrgency';
import { truncateSummaryAtBoundary } from '../../shared/truncateSummary';
import type { bindEventReplySession } from '../tools/eventReplySession';
import { isRecord, readCronPermissionDenied } from './cronNormalizers';
import { deriveCronPermissionDenied } from './cronPermissionDenied';

export interface CronApprovalContinuationScope {
  jobId: string; jobName: string; prompt: string; roleId?: string;
  workingDirectory?: string; taskFolder?: string;
  optInPersonalSkillIds?: string[]; allowedConnectorIds?: string[];
  allowedToolNames?: string[]; deniedToolNames?: string[];
  observeMode?: { enabled: boolean; chatName?: string; accountName?: string };
  eventReply?: { accountId: string; targets: Parameters<typeof bindEventReplySession>[2] };
  timeZone?: string; timeoutMs?: number; maxRunBudget?: number; remainingBudgetUsd?: number;
  sourceChatContextReadOnly?: boolean; isHeartbeat?: boolean; isMailForward?: boolean;
}

export function readContinuationScope(result: unknown): CronApprovalContinuationScope | null {
  if (!isRecord(result) || !isRecord(result.continuationScope)) return null;
  const raw = result.continuationScope;
  return typeof raw.jobId === 'string' && typeof raw.prompt === 'string'
    ? (raw as unknown as CronApprovalContinuationScope)
    : null;
}

export const mergeReplayList = (existing: readonly DeniedApprovalReplayResult[], replay: DeniedApprovalReplayResult) => [
  ...existing.filter((item) => item.approvalId !== replay.approvalId),
  replay,
];

export function mergeDenialList(existing: readonly UnattendedApprovalDenial[], added: readonly UnattendedApprovalDenial[]) {
  if (added.length === 0) return [...existing];
  const seen = new Set(existing.map((d) => d.approvalId).filter(Boolean));
  const merged = [...existing];
  for (const item of added) {
    if (item.approvalId && seen.has(item.approvalId)) continue;
    if (item.approvalId) seen.add(item.approvalId);
    merged.push(item);
  }
  return merged;
}

/** What the continuation spent counts for the run and against its budget, however the turn ended. */
export function bookContinuationCost(base: Record<string, unknown>, spentUsd: number): Record<string, unknown> {
  const costUsd = addCronRunCostUsd(typeof base.costUsd === 'number' ? base.costUsd : undefined, spentUsd);
  const scope = readContinuationScope(base);
  const budgetUsd = scope?.maxRunBudget !== undefined && scope.maxRunBudget > 0
    ? scope.remainingBudgetUsd ?? scope.maxRunBudget
    : undefined;
  return {
    ...(costUsd !== undefined && costUsd > 0 ? { costUsd } : {}),
    ...(scope && budgetUsd !== undefined
      ? { continuationScope: { ...scope, remainingBudgetUsd: Math.max(0, Math.round((budgetUsd - spentUsd) * 1e6) / 1e6) } }
      : {}),
  };
}

export function mergeContinuationIntoExecutionResult(input: {
  existingResult: unknown;
  replay: DeniedApprovalReplayResult;
  finalAssistantText: string;
  digest: ReturnType<typeof parseCronRunDigest>;
  messages: Message[];
  refusedSteps?: CronPermissionDeniedMarker;
  newDenials: UnattendedApprovalDenial[];
  addedCostUsd: number;
  continuationFinished: boolean;
}) {
  const base: Record<string, unknown> = isRecord(input.existingResult)
    ? { ...input.existingResult }
    : { result: input.existingResult };
  const existingDigest = isRecord(base.digest) ? base.digest : undefined;
  const originalSummary = typeof base.originalSummary === 'string'
    ? base.originalSummary
    : (typeof existingDigest?.fullSummary === 'string' ? existingDigest.fullSummary
      : typeof existingDigest?.summary === 'string' ? existingDigest.summary : undefined);

  const contSummary = (input.digest.fullSummary ?? input.digest.summary ?? input.finalAssistantText).trim();
  const existingArtifacts = Array.isArray(existingDigest?.artifacts)
    ? existingDigest.artifacts.filter((a): a is string => typeof a === 'string')
    : [];
  // The report before the approval may name a file relative to the task folder, the one after it in full.
  const workingDirectory = readContinuationScope(base)?.workingDirectory;
  const listed = new Set<string>();
  const mergedArtifacts = [...existingArtifacts, ...input.digest.artifacts].filter((name) => {
    const file = path.resolve(workingDirectory ?? '.', name);
    return !listed.has(file) && listed.add(file);
  });
  // The report from before the approval still says the step was not done and nothing was made, so it is
  // kept apart from the outcome, with the files it could name.
  const storedReports = readCronRunReports(base);
  const continuationReports: CronRunReport[] = [
    ...(storedReports.length > 0 ? storedReports : [{ text: originalSummary ?? '', artifacts: existingArtifacts }]),
    ...(input.finalAssistantText ? [{ text: input.finalAssistantText, artifacts: mergedArtifacts }] : []),
  ];
  const continuationNotDone = !input.continuationFinished;
  const stated = parseUrgencyHeader(contSummary).urgency;
  const urgency: CronUrgency | undefined = stated !== 'fyi' || declaresCronUrgencyQuiet(contSummary) || !continuationNotDone
    ? stated
    : (isCronUrgency(base.urgency) ? base.urgency : undefined);

  const nextDigest: Record<string, unknown> = {
    summary: originalSummary ?? '',
    ...(existingDigest ?? {}),
    ...(contSummary ? { summary: contSummary, fullSummary: contSummary } : {}),
    artifacts: mergedArtifacts,
    ...(continuationNotDone ? { notDone: true as const } : {}),
  };
  if (!continuationNotDone) delete nextDigest.notDone;

  const nextReplays = mergeReplayList(readDeniedApprovalReplays(base), input.replay);
  const nextDenials = mergeDenialList(readUnattendedApprovalDenials(base), input.newDenials);
  const permissionDenied = input.newDenials.length > 0
    ? (deriveCronPermissionDenied(input.messages, mergedArtifacts.length > 0) ?? readCronPermissionDenied(base))
    : input.refusedSteps ?? (continuationNotDone ? readCronPermissionDenied(base) : undefined);

  const nextResult: Record<string, unknown> = {
    ...base,
    ...(originalSummary ? { originalSummary } : {}),
    continuationReports,
    ...(urgency ? { urgency } : {}),
    digest: nextDigest,
    deniedApprovalReplays: nextReplays,
    ...(nextDenials.length > 0 ? { unattendedApprovalDenials: nextDenials } : {}),
    ...bookContinuationCost(base, input.addedCostUsd),
  };
  if (permissionDenied) nextResult.permissionDenied = permissionDenied;
  else delete nextResult.permissionDenied;

  const nextStatus: 'completed' | 'incomplete' = !continuationNotDone && !isIncompleteCronResult(nextResult) ? 'completed' : 'incomplete';
  const summaryText = readCronDigestReason(nextDigest);
  const summaryLine = summaryText ? truncateSummaryAtBoundary(summaryText.split(/\r?\n/, 1)[0].trim(), 120) : undefined;
  // Same shape as the entry a live run writes: without the files it shows a count that opens nothing.
  const reviewFiles = resolveCronArtifactsForReview(mergedArtifacts, workingDirectory);
  return {
    nextResult,
    nextStatus,
    reviewDigest: {
      artifactCount: reviewFiles.length || mergedArtifacts.length,
      ...(reviewFiles.length > 0 ? { artifacts: reviewFiles } : {}),
      ...(summaryLine ? { summaryLine } : {}),
      ...(summaryText && summaryText !== summaryLine ? { summaryText } : {}),
      ...(nextStatus === 'incomplete' ? { notDone: true as const } : {}),
    },
    clearPermissionDenied: !permissionDenied,
    urgency,
  };
}
