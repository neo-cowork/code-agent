// A wake can read materials and then report into the conversation it came from. That conversation has no material read of
// its own, so the report itself has to say where its facts come from. Real database, search and wake wrapper.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import type { Message } from '../../../../src/shared/contract';
import type { RoleWakeResult } from '../../../../src/shared/contract/roleAssets';

const state = vi.hoisted(() => ({
  db: null as import('better-sqlite3').Database | null,
  addMessage: (_sessionId: string, _message: unknown): void => undefined,
}));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db, getSession: () => null }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: async (sessionId: string, message: Message) => state.addMessage(sessionId, message) }),
}));

import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { markMaterialRead } from '../../../../src/host/services/roleAssets/roleMaterialPrivacy';
import { withRoleWakeAutomation } from '../../../../src/host/services/roleAssets/roleWakeAutomation';

const report: RoleWakeResult = {
  decision: 'report', status: 'completed', summary: 'Willow loads at dock Cedar-731.', rationale: 'Loading starts today.', evidence: 'Arrival.pdf',
} as RoleWakeResult;

describe('a wake reports into its source conversation', () => {
  let repo: SessionRepository;
  beforeEach(() => {
    const db = new Database(':memory:');
    applyTestSessionSchema(db);
    for (const id of ['source', 'plain-source', 'wake-source', 'wake-plain-source']) {
      db.prepare('INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
        .run(id, id, 'provider', 'model');
    }
    state.db = db;
    repo = new SessionRepository(db);
    state.addMessage = (sessionId, message) => repo.addMessage(sessionId, message as Message);
  });
  afterEach(() => state.db?.close());

  const wake = (sourceSessionId: string, run: () => Promise<RoleWakeResult>) => withRoleWakeAutomation({
    sessionId: `wake-${sourceSessionId}`, roleId: '海港 物流', trigger: 'event', title: 'Follow up', sourceSessionId,
  }, run);
  const readsThenReports = async () => { markMaterialRead(); return report; };
  const lastIn = (sessionId: string) => repo.getMessages(sessionId).at(-1);
  const found = (query: string) => repo
    .searchSessionMessagesFts(query, { limit: 20, liveSessionsOnly: true, skipMaterialSessionsExcept: 'other-role-chat' })
    .map(({ sessionId }) => sessionId);

  it('shows the user the report, and no search of the other role finds it', async () => {
    repo.addMessage('source', { id: 'ask', role: 'user', content: 'Plan the harbor handover', timestamp: 1 });
    await wake('source', readsThenReports);
    await wake('plain-source', async () => report);

    expect(lastIn('source')?.content).toContain('Cedar-731');
    expect(lastIn('source')?.metadata?.automation).toMatchObject({ fromRoleMaterials: true, rationale: 'Loading starts today.' });
    expect(lastIn('plain-source')?.metadata?.automation).not.toHaveProperty('fromRoleMaterials');
    expect(found('Cedar')).toEqual([]);
    // The rest of the source conversation stays ordinary history.
    expect(found('handover')).toEqual(['source']);
  });

  it('marks the notice of a wake that failed after the read', async () => {
    const run = wake('source', async () => { markMaterialRead(); throw new Error('Willow: Cedar-731 is closed'); });
    await expect(run).rejects.toThrow('Cedar-731');
    expect(lastIn('source')?.metadata?.automation).toMatchObject({ event: 'failed', fromRoleMaterials: true });
  });
});
