import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { observeCloudRequest, observeCloudResponse } from '../../../src/host/services/cloudRun/cloudObservation';
import { applyCloudRunLedgerSchema } from '../../../src/host/services/core/database/schemaCloudRunLedger';
import { createLogger } from '../../../src/host/services/infra/logger';

vi.unmock('better-sqlite3');
const getDatabase = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase }));

describe('verified unattended cloud settings', () => {
  it('reconciles only the interrupted request when its provider returns after cancellation', async () => {
    const db = new Database(':memory:');
    try {
      applyCloudRunLedgerSchema(db, createLogger('test'));
      const ledger = createCloudRunLedger({ db, accountResolver: () => 'a' });
      getDatabase.mockReturnValue({ getDb: () => db });
      ledger.saveBudget('a', 1);
      const admit = (sessionId: string) => ledger.admit({ trigger: 'manual', sessionId, requestJson: '{}' }).record;
      const run = admit('original');
      ledger.bindExecutionRunId(run.runId, 'execution');
      const route = { provider: 'openai', model: 'gpt-4o' };
      const usage = (outputTokens: number) => ({ usage: { inputTokens: 0, outputTokens } });
      const request = () => {
        const controller = new AbortController();
        const pending = Promise.withResolvers<ReturnType<typeof usage>>();
        const result = observeCloudRequest('execution', route, controller.signal, pending.promise);
        controller.abort();
        return { result, resolve: pending.resolve };
      };
      const first = request();
      const second = request();
      ledger.transition(run.runId, 'cancelled');
      expect(() => admit('waiting')).toThrow('CLOUD_USAGE_UNAVAILABLE');
      second.resolve(usage(20000));
      await second.result;
      expect(() => admit('still-waiting')).toThrow('CLOUD_USAGE_UNAVAILABLE');
      first.resolve(usage(10000));
      await first.result;
      expect(db.prepare('SELECT cost_usd FROM cloud_usage ORDER BY id').pluck().all()).toEqual([0.1, 0.2]);
      expect(admit('recovered').state).toBe('running');
      const controller = new AbortController();
      await observeCloudRequest('execution', route, controller.signal, Promise.resolve(usage(70000)));
      controller.abort();
      expect(() => admit('at-limit')).toThrow('CLOUD_BUDGET_REACHED');
      expect(db.prepare('SELECT expected FROM cloud_budget').pluck().get()).toBe(3);
    } finally {
      db.close();
    }
  });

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
