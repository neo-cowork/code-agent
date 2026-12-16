import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { observeCloudRequest, observeCloudResponse, trackCloudRequest } from '../../../src/host/services/cloudRun/cloudObservation';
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
      // Each stop streamed 1000 output tokens; the estimate stands until its own provider usage arrives.
      const sent = { messages: [], streamed: () => ' token'.repeat(1000) };
      const request = () => {
        const controller = new AbortController();
        const pending = Promise.withResolvers<ReturnType<typeof usage>>();
        const result = observeCloudRequest('execution', route, controller.signal, pending.promise, sent);
        controller.abort();
        return { result, resolve: pending.resolve };
      };
      const costs = () => db.prepare('SELECT cost_usd FROM cloud_usage ORDER BY id').pluck().all();
      const first = request();
      const second = request();
      ledger.transition(run.runId, 'cancelled');
      expect(costs()).toEqual([0.01, 0.01]);
      expect(admit('waiting').state).toBe('running');
      second.resolve(usage(20000));
      await second.result;
      expect(costs()).toEqual([0.01, 0.2]);
      first.resolve(usage(10000));
      await first.result;
      expect(costs()).toEqual([0.1, 0.2]);
      expect(admit('recovered').state).toBe('running');
      const controller = new AbortController();
      await observeCloudRequest('execution', route, controller.signal, Promise.resolve(usage(70000)), sent);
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
      observeCloudResponse('local', config, response, []);
      expect(db.prepare('SELECT COUNT(*) n FROM cloud_usage').get()).toEqual({ n: 0 });
      owner = 'b';
      expect(await save('a', 0)).toMatchObject({ success: false });
      expect(await save('b', 0)).toMatchObject({ success: true, data: { limit: 0 } });
      observeCloudResponse('execution', config, response, []);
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

describe('estimated cloud request usage', () => {
  const route = { provider: 'openai', model: 'gpt-4o' };
  // ' token' is one cl100k token: 8000 input tokens plus 4 per-message overhead.
  const messages = [{ role: 'user', content: ' token'.repeat(8000) }];

  function open(limit: number) {
    const db = new Database(':memory:');
    applyCloudRunLedgerSchema(db, createLogger('test'));
    const ledger = createCloudRunLedger({ db, accountResolver: () => 'a' });
    getDatabase.mockReturnValue({ getDb: () => db });
    ledger.saveBudget('a', limit);
    const admit = (sessionId: string) => ledger.admit({ trigger: 'manual', sessionId, requestJson: '{}' }).record;
    ledger.bindExecutionRunId(admit('paid').runId, 'execution');
    const rows = () => db.prepare('SELECT cost_usd, fault FROM cloud_usage ORDER BY id').all();
    return { db, ledger, admit, rows };
  }

  it('(a) counts a request stopped mid-stream by estimate and admits the next run under the limit', async () => {
    const { db, ledger, admit, rows } = open(1);
    try {
      let streamed = '';
      const controller = new AbortController();
      const pending = Promise.withResolvers<{ content?: string }>();
      const result = observeCloudRequest('execution', route, controller.signal, pending.promise, {
        messages, streamed: () => streamed,
      });
      streamed += ' token'.repeat(5000);
      controller.abort();
      pending.reject(new DOMException('Stopped', 'AbortError'));
      await expect(result).rejects.toThrow('Stopped');
      expect(admit('next').state).toBe('running');
      // 8004 input tokens at $2.5/M plus 5000 streamed output tokens at $10/M.
      expect(rows()).toEqual([{ cost_usd: expect.closeTo(0.07001, 8), fault: null }]);
      ledger.saveBudget('a', 0.07);
      expect(() => admit('over')).toThrow(expect.objectContaining({ message: 'CLOUD_BUDGET_REACHED', reason: 'limit_reached' }));
    } finally {
      db.close();
    }
  });

  it('(b) counts a response without a usage block by estimate instead of reporting usage unavailable', async () => {
    const { db, admit, rows } = open(1);
    try {
      await observeCloudRequest('execution', route, undefined, Promise.resolve({ content: ' token'.repeat(2000) }), {
        messages, streamed: () => '',
      });
      observeCloudResponse('execution', route, { content: ' token'.repeat(3000) }, messages);
      expect(admit('next').state).toBe('running');
      expect(rows()).toEqual([
        { cost_usd: expect.closeTo(0.04001, 8), fault: null },
        { cost_usd: expect.closeTo(0.05001, 8), fault: null },
      ]);
    } finally {
      db.close();
    }
  });

  it('(c) still refuses with usage unavailable when the meter read throws', async () => {
    const { db, admit, rows } = open(1);
    try {
      await observeCloudRequest('execution', route, undefined, Promise.resolve({ usage: { inputTokens: 0, outputTokens: 1000 } }), {
        messages, streamed: () => '',
      });
      const prepare = db.prepare.bind(db);
      const read = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        if (sql.includes('SUM(u.cost_usd)')) throw new Error('disk I/O error');
        return prepare(sql);
      });
      expect(() => admit('next')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'read_failed' }));
      read.mockRestore();
      expect(db.prepare('SELECT session_id FROM cloud_runs').pluck().all()).toEqual(['paid']);
      expect(rows()).toEqual([{ cost_usd: 0.01, fault: null }]);
    } finally {
      db.close();
    }
  });

  it('tracks what a request streamed without changing the stream the provider receives', async () => {
    const seen: unknown[] = [];
    const request = trackCloudRequest(messages, (chunk) => { seen.push(chunk); });
    const chunks = [
      'a',
      { type: 'text' as const, content: ' b' },
      { type: 'reasoning' as const, content: ' c' },
      { type: 'tool_call_start' as const, toolCall: { index: 0, name: 'Read' } },
      { type: 'tool_call_delta' as const, toolCall: { index: 0, argumentsDelta: '{"x":1}' } },
      { type: 'token_estimate' as const, outputTokens: 9 },
      { type: 'usage' as const, inputTokens: 1 },
    ];
    for (const chunk of chunks) await request.onStream!(chunk);
    expect(seen).toEqual(chunks);
    expect(request.messages).toBe(messages);
    expect(request.streamed()).toBe('a b cRead{"x":1}');
    expect(trackCloudRequest(messages, undefined).onStream).toBeUndefined();
  });
});
