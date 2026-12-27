import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import type { DatabaseService } from '../../../src/host/services/core/databaseService';
import {
  runSessionMessagesFtsCount,
  runSessionMessagesFtsSearch,
} from '../../../src/host/services/core/repositories/sessionRepositoryFtsSearch';
import { getSessionSearchMeta, searchSessionTitles } from '../../../src/host/services/core/repositories/sessionSearchMeta';
import { sanitizeLastWork } from '../../../src/host/ipc/roles.ipc';
import { getDefaultCache } from '../../../src/host/session/localCache';

vi.unmock('better-sqlite3');

let db: Database.Database;
let dir: string;

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: (): Pick<DatabaseService, 'isReady' | 'getDb' | 'getMessages' | 'getSessionSearchMeta'
    | 'searchSessionTitles' | 'searchSessionMessagesFts' | 'countSessionMessagesFts'> => ({
    isReady: true,
    getDb: () => db,
    getMessages: () => [],
    getSessionSearchMeta: (ids, userId, projectScope) => getSessionSearchMeta(db, ids, userId, projectScope),
    searchSessionTitles: (query, userId, limit, projectScope, includeArchived) =>
      searchSessionTitles(db, query, userId, limit, projectScope, includeArchived),
    searchSessionMessagesFts: (query, options) => runSessionMessagesFtsSearch(db, query, options),
    countSessionMessagesFts: (query, options) => runSessionMessagesFtsCount(db, query, options),
  }),
}));

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => ({ id: 'owner-1' }) }),
}));

import { performCrossSessionSearch } from '../../../src/host/ipc/session.ipc';

describe('⑤ counter-example for hidden internal text', () => {
  beforeEach(() => {
    getDefaultCache().clear();
    dir = mkdtempSync(join(tmpdir(), 'roster-hidden-'));
    db = new Database(join(dir, 'test.db'));
    applyTestSessionSchema(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('excludes internal wake instructions from sanitizeLastWork and excludes isMeta messages from performCrossSessionSearch while finding visible replies', async () => {
    const hiddenPhrase = 'WAKE_INTERNAL_DIRECTIVE_X992';
    const visiblePhrase = 'QUARTERLY_REVENUE_SUMMARY_7741';

    // 1. Role history line made from an internal wake instruction
    const sanitized = sanitizeLastWork(`- 2026-12-24 | 主动巡检(cadence) | ${hiddenPhrase} | why: internal`);
    expect(sanitized).not.toContain(hiddenPhrase);

    // 2. Real SQLite chat with an isMeta instruction and a visible reply
    db.prepare(`INSERT INTO sessions(
      id, title, user_id, status, is_deleted, metadata, origin, created_at, updated_at, model_provider, model_name
    ) VALUES (?, ?, ?, 'idle', 0, ?, ?, 100, 100, 'test', 'test')`).run(
      'wake-session-1',
      'Weekly check',
      'owner-1',
      JSON.stringify({ expertThread: { roleId: 'analyst', setAt: 100 } }),
      JSON.stringify({ kind: 'cron', name: 'role-proactivity', metadata: { roleId: 'analyst', trigger: 'cadence' } }),
    );

    db.prepare(`INSERT INTO messages(id, session_id, role, content, timestamp, is_meta, visibility) VALUES (?, ?, 'user', ?, 101, 1, 'active')`)
      .run('msg-meta', 'wake-session-1', `Internal wake prompt: ${hiddenPhrase}`);
    db.prepare(`INSERT INTO messages(id, session_id, role, content, timestamp, is_meta, visibility) VALUES (?, ?, 'assistant', ?, 102, 0, 'active')`)
      .run('msg-visible', 'wake-session-1', `Here is the ${visiblePhrase} for review.`);

    const hiddenSearch = await performCrossSessionSearch(hiddenPhrase, undefined);
    expect(hiddenSearch.results).toHaveLength(0);

    const visibleSearch = await performCrossSessionSearch(visiblePhrase, undefined);
    expect(visibleSearch.results).toHaveLength(1);
    expect(visibleSearch.results[0]).toMatchObject({
      sessionId: 'wake-session-1',
      messageId: 'msg-visible',
    });
  });
});
