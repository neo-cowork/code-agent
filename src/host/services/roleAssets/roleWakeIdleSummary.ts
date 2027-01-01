import { readPersistedExpertThread } from '../../../shared/contract/expertThread';
import type { RoleIdleWakeSummary, RoleWakeSource, RoleWakeTrigger } from '../../../shared/contract/roleAssets';
import { createLogger } from '../infra/logger';
import type { WakeLedgerStoredRow } from './roleWakeLedger';

const logger = createLogger('RoleWakeIdleSummary');

export async function resolveWakeSource(
  roleId: string,
  trigger: RoleWakeTrigger,
  source?: { wakeSource?: RoleWakeSource; sourceSessionId?: string },
): Promise<RoleWakeSource> {
  if (source?.wakeSource) return source.wakeSource;
  if (trigger === 'cadence') return 'schedule';
  if (source?.sourceSessionId) {
    try {
      const { getSessionManager } = await import('../infra/sessionManager');
      const session = await getSessionManager().getSession(source.sourceSessionId, 1);
      const thread = readPersistedExpertThread(session?.metadata);
      if (thread && thread.roleId !== roleId) return { kind: 'role', roleId: thread.roleId };
    } catch (error) {
      // A missing or inaccessible source session still represents an event wake.
      logger.warn('Wake source session unreadable, recorded as an event', { roleId, error: String(error) });
    }
  }
  return 'event';
}

export function summarizeIdleWakes(
  rows: WakeLedgerStoredRow[],
  cutoff: number,
  now: number,
): RoleIdleWakeSummary {
  const sources = new Map<string, { source: RoleWakeSource; count: number; latestAt: number }>();
  let count = 0;
  for (const row of rows) {
    if (row.decision !== 'silent' || row.at < cutoff || row.at > now) continue;
    count++;
    const source = row.wakeSource;
    if (!source) continue;
    const key = typeof source === 'string' ? source : `role:${source.roleId}`;
    const entry = sources.get(key);
    sources.set(key, { source, count: (entry?.count ?? 0) + 1, latestAt: Math.max(entry?.latestAt ?? row.at, row.at) });
  }
  const topSource = [...sources.values()].sort((a, b) => b.count - a.count || b.latestAt - a.latestAt)[0]?.source;
  return topSource ? { count, topSource } : { count };
}
