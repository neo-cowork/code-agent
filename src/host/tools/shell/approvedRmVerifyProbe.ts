import path from 'node:path';
import {
  matchesApprovedPathsCommand,
  PRINTF_STATE_WRITE_WORD,
} from '../../security/approvedRmCommandMatch';
import { createLogger } from '../../services/infra/logger';

export { PRINTF_STATE_WRITE_WORD };

const logger = createLogger('ApprovedRmGrant');
/** Short on purpose: the check this covers runs right after the delete the user just approved. */
const VERIFY_WINDOW_MS = 5 * 60 * 1000;

interface ApprovedRmGrantBatch {
  targets: ReadonlySet<string>;
  expiresAt: number;
}

const approvedRemovals = new Map<string, ApprovedRmGrantBatch[]>();

/** Remember the literal files a single user-approved rm just got a grant for (in memory, per session, isolated per approval batch). */
export function rememberApprovedRmTargets(sessionId: string | undefined, targets: readonly string[], now = Date.now()): void {
  const key = sessionId ?? '';
  const activeBatches = (approvedRemovals.get(key) ?? []).filter((batch) => batch.expiresAt > now);
  const resolvedTargets = new Set(targets.map((target) => path.resolve(target)));
  if (resolvedTargets.size > 0) {
    activeBatches.push({ targets: resolvedTargets, expiresAt: now + VERIFY_WINDOW_MS });
  }
  if (activeBatches.length > 0) {
    approvedRemovals.set(key, activeBatches);
  } else {
    approvedRemovals.delete(key);
  }
}

/** Compare only an already resolved path with an unexpired grant minted in this session. */
export function hasRecentApprovedRmTarget(sessionId: string, resolvedPath: string, now = Date.now()): boolean {
  const batches = approvedRemovals.get(sessionId);
  if (!batches) return false;
  return batches.some((batch) => batch.expiresAt > now && batch.targets.has(resolvedPath));
}

/**
 * True when `command` only checks (test / [ / ls / stat, plus echo/printf of text) files from a
 * single user-approved deletion grant minted earlier in this session. Separate approvals are never
 * merged into one allowed set, so files approved on different cards cannot be combined in one probe.
 * A `for` loop is covered only when every list item belongs to that same grant. Redirects to files,
 * expansions and any other path stay on the normal approval path.
 */
export function isApprovedRmVerifyProbe(command: string, workingDirectory: string, sessionId: string | undefined, now = Date.now()): boolean {
  const key = sessionId ?? '';
  const batches = approvedRemovals.get(key);
  if (!batches) return false;
  const activeBatches = batches.filter((batch) => batch.expiresAt > now);
  if (activeBatches.length === 0) {
    approvedRemovals.delete(key);
    return false;
  }
  if (activeBatches.length !== batches.length) approvedRemovals.set(key, activeBatches);
  for (let index = activeBatches.length - 1; index >= 0; index -= 1) {
    const result = matchesApprovedPathsCommand(command, workingDirectory, activeBatches[index].targets, { allowRm: false });
    if (result.matched) {
      logger.info(`APPROVED_RM_VERIFY_EXEMPTION ${JSON.stringify({ pathOperands: result.pathOperands, segments: result.segments })}`);
      return true;
    }
  }
  return false;
}
