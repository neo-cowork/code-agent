import type { Session } from '../../shared/contract';
import { getPermissionModeManager } from './modes';

// These in-memory marks must follow the persisted origin on every cold load.
export async function applySessionOriginPermissionMarks(session: Pick<Session, 'id' | 'origin'>): Promise<void> {
  const { id, origin } = session;
  if (origin?.kind !== 'cron' && origin?.kind !== 'heartbeat' && origin?.kind !== 'channel') return;

  const { markShortTierSession } = await import('../tools/shell/foregroundTier');
  const modes = getPermissionModeManager();
  modes.markUnattendedSession(id);
  markShortTierSession(id);
  if (origin.kind !== 'channel') modes.markUnattendedApprovalDegrade(id);
  if (origin.kind === 'cron' && origin.metadata?.trigger === 'first_wake') modes.markFirstWakeSession(id);
}
