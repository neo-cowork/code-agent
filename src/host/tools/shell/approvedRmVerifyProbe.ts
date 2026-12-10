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
const approvedRemovals = new Map<string, Map<string, number>>();

/** Remember the literal files a user-approved rm just got a grant for (in memory, per session). */
export function rememberApprovedRmTargets(sessionId: string | undefined, targets: readonly string[], now = Date.now()): void {
  const bucket = approvedRemovals.get(sessionId ?? '') ?? new Map<string, number>();
  for (const target of targets) bucket.set(path.resolve(target), now + VERIFY_WINDOW_MS);
  approvedRemovals.set(sessionId ?? '', bucket);
}

/** Compare only an already resolved path with a grant minted in this session. */
export function hasRecentApprovedRmTarget(sessionId: string, resolvedPath: string, now = Date.now()): boolean {
  return (approvedRemovals.get(sessionId)?.get(resolvedPath) ?? 0) > now;
}

/**
 * True when `command` only checks (test / [ / ls / stat, plus echo/printf of text) files that the
 * user approved for deletion earlier in this session. A `for` loop is covered only when every list item is such a file. Redirects to files, expansions and any
 * other path stay on the normal approval path.
 */
export function isApprovedRmVerifyProbe(command: string, workingDirectory: string, sessionId: string | undefined, now = Date.now()): boolean {
  const bucket = approvedRemovals.get(sessionId ?? '');
  if (!bucket) return false;
  for (const [target, expiry] of bucket) if (expiry <= now) bucket.delete(target);
  if (bucket.size === 0) return false;
  const result = matchesApprovedPathsCommand(command, workingDirectory, new Set(bucket.keys()), { allowRm: false });
  if (!result.matched) return false;
  logger.info(`APPROVED_RM_VERIFY_EXEMPTION ${JSON.stringify({ pathOperands: result.pathOperands, segments: result.segments })}`);
  return true;
}
