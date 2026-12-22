import type BetterSqlite3 from 'better-sqlite3';
import type { SessionAutomationConfig } from '../../../shared/contract/sessionAutomation';
import { parseLoopOwnerStamp, resolveLoopOwnerLiveness } from '../../loop/loopOwnership';
import { getDatabase } from '../core/databaseService';

/** CLI and desktop share a DB. Only close wakes whose original owner is gone. */
export function markInterruptedRoleWakes(db: BetterSqlite3.Database | null = getDatabase().getDb(), now?: number): number {
  if (!db) return 0;
  const rows = db.prepare<[], { id: string; config_json: string | null }>(`
    SELECT id, config_json FROM session_automations
    WHERE type = 'role_wake' AND status = 'running'
  `).all();
  const settle = db.prepare(`
    UPDATE session_automations SET status = 'failed', config_json = ?, updated_at = ?
    WHERE id = ? AND status = 'running' AND config_json IS ? AND type = 'role_wake'
  `);
  let count = 0;
  for (const row of rows) {
    const owner = parseLoopOwnerStamp(row.config_json);
    if (resolveLoopOwnerLiveness(owner) !== 'dead') continue;
    const config = JSON.parse(row.config_json ?? '{}') as SessionAutomationConfig;
    delete config.ownerProcess;
    config.interruptedByRestart = true;
    count += settle.run(JSON.stringify(config), now ?? Date.now(), row.id, row.config_json).changes;
  }
  return count;
}
