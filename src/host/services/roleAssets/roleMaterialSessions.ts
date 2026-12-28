import type BetterSqlite3 from 'better-sqlite3';
import { isRoleMaterialRead } from './roleMaterialPaths';

/**
 * A conversation in which a role read its materials holds them verbatim, also after they were deleted. Roles and
 * the automatic memory writers therefore never get such a conversation back from history. The value names the one
 * conversation that stays readable: the caller's own. Leave the option out for the user's own searches.
 */
export interface MaterialSessionFilter {
  skipMaterialSessionsExcept?: string;
}

/** Did a role read its background materials in this conversation? Rows that cannot be parsed count as a read. */
function sessionReadMaterials(db: BetterSqlite3.Database, sessionId: string): boolean {
  const rows = db.prepare(`
    SELECT tool_calls FROM messages WHERE session_id = ? AND tool_calls LIKE '%memory%read%'
  `).all(sessionId) as Array<{ tool_calls: string }>;
  return rows.some((row) => {
    try {
      const calls: unknown = JSON.parse(row.tool_calls);
      return !Array.isArray(calls) || calls.some(isRoleMaterialRead);
    } catch {
      return true;
    }
  });
}

export function hidesMaterialSession(db: BetterSqlite3.Database, sessionId: string, filter: MaterialSessionFilter): boolean {
  return filter.skipMaterialSessionsExcept !== undefined
    && filter.skipMaterialSessionsExcept !== sessionId
    && sessionReadMaterials(db, sessionId);
}

/**
 * Run a history search until none of its hits comes from a hidden conversation. Excluding them inside the query,
 * not from its result, keeps them from using up the limit.
 */
export function searchWithoutMaterialSessions<T extends { sessionId: string }>(
  db: BetterSqlite3.Database,
  filter: MaterialSessionFilter,
  search: (excludedSessionIds: string[]) => T[],
): T[] {
  const excluded = new Set<string>();
  for (;;) {
    const hits = search([...excluded]);
    const hidden = [...new Set(hits.map((hit) => hit.sessionId))]
      .filter((sessionId) => !excluded.has(sessionId) && hidesMaterialSession(db, sessionId, filter));
    if (!hidden.length) return hits;
    for (const sessionId of hidden) excluded.add(sessionId);
  }
}

/** SQL condition for the sessions excluded above; bind the same IDs in the same order. */
export function notInSessions(sessionColumn: string, excludedSessionIds: readonly string[]): string {
  return `${sessionColumn} NOT IN (${excludedSessionIds.map(() => '?').join(', ')})`;
}
