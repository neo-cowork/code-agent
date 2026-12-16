import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { observeCloudResponse } from '../../../src/host/services/cloudRun/cloudObservation';
import { applyCloudRunLedgerSchema } from '../../../src/host/services/core/database/schemaCloudRunLedger';
import { createLogger } from '../../../src/host/services/infra/logger';

vi.unmock('better-sqlite3');
const getDatabase = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase }));

describe('verified unattended cloud settings', () => {
  it('isolates account writes, rejects stale forms and prices the actual response independently of local config', async () => {
    const db = new Database(':memory:');
    try {
      applyCloudRunLedgerSchema(db, createLogger('test'));
      let owner: string | null = 'a';
      const ledger = createCloudRunLedger({ db, accountResolver: () => owner });
      getDatabase.mockReturnValue({ getCloudRunLedger: () => ledger, getDb: () => db });
      const setBudgetConfig = vi.fn();
      type Handler = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;
      const handlers = new Map<string, Handler>();
      registerSettingsHandlers({ handle: (ch: string, fn: Handler) => handlers.set(ch, fn) } as never,
        () => ({ setBudgetConfig }) as never);
      const call = (action: string, payload?: unknown) =>
        handlers.get(IPC_DOMAINS.SETTINGS)!(null, { action, payload } as IPCRequest);
      const save = (accountId: string, limit: number) => call('setCloudBudget', { accountId, limit });
      expect(await save('a', 1)).toMatchObject({ success: true, data: { limit: 1 } });
      const request = { trigger: 'manual' as const, sessionId: 'mixed', requestJson: '{}' };
      const first = ledger.admit(request).record;
      ledger.bindExecutionRunId(first.runId, 'execution');
      const config = { model: 'offline', provider: 'local' };
      const response = { actualModel: 'gpt-4o', actualProvider: 'openai', usage: { inputTokens: 0, outputTokens: 100000 } };
      observeCloudResponse('local', config, response);
      expect(db.prepare('SELECT COUNT(*) n FROM cloud_usage').get()).toEqual({ n: 0 });
      owner = 'b';
      expect(await save('a', 0)).toMatchObject({ success: false });
      expect(await save('b', 0)).toMatchObject({ success: true, data: { limit: 0 } });
      observeCloudResponse('execution', config, response);
      expect(ledger.admit(request).record.state).toBe('running');
      owner = 'a';
      expect(await call('getCloudBudget')).toMatchObject({ data: { limit: 1 } });
      expect(() => ledger.admit(request)).toThrow('CLOUD_BUDGET_REACHED');
      expect(await save('a', 0)).toMatchObject({ success: true });
      expect(ledger.admit(request).record.state).toBe('queued');
      owner = null;
      expect(await call('getCloudBudget')).toMatchObject({ data: null });
      expect(await save('a', 2)).toMatchObject({ success: false });
      expect(setBudgetConfig).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
});
