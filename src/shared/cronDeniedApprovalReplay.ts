// ============================================================================
// Shared guards and readers for unattended-timeout approval denials & replays.
// Single source of truth used by host replay, automation bridge, and renderer UI.
// ============================================================================

import type {
  DeniedApprovalReplayResult,
  UnattendedApprovalDenial,
} from './contract/cron';

/** Reason code written when an unattended parked approval degrades to deny on timeout. */
export const UNATTENDED_APPROVAL_TIMEOUT_CODE = 'UNATTENDED_APPROVAL_TIMEOUT';

const EXCLUDED_REPLAY_TOOLS = new Set(['mail_send']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isExcludedDeniedReplayTool(tool: string): boolean {
  return EXCLUDED_REPLAY_TOOLS.has(tool.trim().toLowerCase());
}

function isUnattendedApprovalDenial(value: unknown): value is UnattendedApprovalDenial {
  if (!isRecord(value)) return false;
  if (typeof value.tool !== 'string' || !value.tool.trim()) return false;
  if (typeof value.code !== 'string' || !value.code.trim()) return false;
  if (typeof value.requestedAt !== 'number' || !Number.isFinite(value.requestedAt)) return false;
  if (value.approvalId !== undefined && typeof value.approvalId !== 'string') return false;
  if (value.displayAction !== undefined && typeof value.displayAction !== 'string') return false;
  if (value.argsPreview !== undefined && typeof value.argsPreview !== 'string') return false;
  return true;
}

export function isReplayableUnattendedDenial(
  denial: UnattendedApprovalDenial,
): denial is UnattendedApprovalDenial & { approvalId: string } {
  return typeof denial.approvalId === 'string'
    && denial.approvalId.trim().length > 0
    && denial.code === UNATTENDED_APPROVAL_TIMEOUT_CODE
    && !isExcludedDeniedReplayTool(denial.tool);
}

const VALID_REPLAY_STATUSES = new Set([
  'waiting_for_run',
  'continuing',
  'succeeded',
  'failed',
  'declined',
]);

function isDeniedApprovalReplayResult(value: unknown): value is DeniedApprovalReplayResult {
  if (!isRecord(value)) return false;
  if (typeof value.approvalId !== 'string' || !value.approvalId.trim()) return false;
  if (typeof value.tool !== 'string' || !value.tool.trim()) return false;
  if (typeof value.status !== 'string' || !VALID_REPLAY_STATUSES.has(value.status)) return false;
  if (typeof value.executedAt !== 'number' || !Number.isFinite(value.executedAt)) return false;
  if (value.output !== undefined && typeof value.output !== 'string') return false;
  if (value.error !== undefined && typeof value.error !== 'string') return false;
  if (value.continuationState !== undefined && typeof value.continuationState !== 'string') return false;
  if (value.continuationSummary !== undefined && typeof value.continuationSummary !== 'string') return false;
  if (value.continuationReason !== undefined && typeof value.continuationReason !== 'string') return false;
  return true;
}

export function readUnattendedApprovalDenials(result: unknown): UnattendedApprovalDenial[] {
  if (!isRecord(result) || !Array.isArray(result.unattendedApprovalDenials)) return [];
  return result.unattendedApprovalDenials.filter(isUnattendedApprovalDenial);
}

export function readDeniedApprovalReplays(result: unknown): DeniedApprovalReplayResult[] {
  if (!isRecord(result) || !Array.isArray(result.deniedApprovalReplays)) return [];
  return result.deniedApprovalReplays.filter(isDeniedApprovalReplayResult);
}

/** A run with a late approval has more than one report: what each one said and the files it could name. */
export interface CronRunReport {
  text: string;
  artifacts: string[];
}

/** Oldest first: the report from before the approval, then one per continuation that wrote its own. */
export function readCronRunReports(result: unknown): CronRunReport[] {
  if (!isRecord(result) || !Array.isArray(result.continuationReports)) return [];
  return result.continuationReports.filter((item): item is CronRunReport => isRecord(item)
    && typeof item.text === 'string' && Array.isArray(item.artifacts)
    && item.artifacts.every((artifact) => typeof artifact === 'string'));
}

/** Without a current report the last continuation ended before it could write one. */
export function splitCronRunReports(result: unknown): { earlier: CronRunReport[]; current?: CronRunReport } {
  const reports = readCronRunReports(result);
  return reports.length > 1 ? { earlier: reports.slice(0, -1), current: reports.at(-1) } : { earlier: reports };
}

/** Where the steps that timed out stand: 'open' while the user can still approve one of them. */
export function readLateApprovalStage(result: unknown): 'open' | 'declined' | 'continuing' | 'unfinished' {
  const replayable = readUnattendedApprovalDenials(result).filter(isReplayableUnattendedDenial);
  const replays = readDeniedApprovalReplays(result);
  const answers = replayable.map((denial) => replays.find((replay) => replay.approvalId === denial.approvalId));
  if (answers.length === 0 || answers.includes(undefined)) return 'open';
  if (answers.some((answer) => answer?.status === 'continuing' || answer?.status === 'waiting_for_run')) return 'continuing';
  return answers.some((answer) => answer?.status === 'declined') ? 'declined' : 'unfinished';
}
