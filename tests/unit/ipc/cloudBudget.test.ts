import { ModelRouter } from '../../../src/host/model/modelRouter';
import { toolModelCallback } from '../../../src/host/agent/runtime/toolModelCallback';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ClaudeProvider } from '../../../src/host/model/providers/claudeProvider';
import { openAISSEStream } from '../../../src/host/model/providers/sseStream';
import type { StreamChunk } from '../../../src/host/model/types';
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { observeCloudRequest, trackCloudRequest } from '../../../src/host/services/cloudRun/cloudObservation';
import { applyCloudRunLedgerSchema } from '../../../src/host/services/core/database/schemaCloudRunLedger';
import { createLogger } from '../../../src/host/services/infra/logger';

import { normalizeOpenAIUsage, normalizeAiSdkUsage, normalizeClaudeUsage } from '../../../src/host/model/providers/wrappers/usageNormalization';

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
      const sent = { messages: [], streamed: () => ' token'.repeat(1000) };
      const request = () => {
        const controller = new AbortController();
        const pending = Promise.withResolvers<ReturnType<typeof usage>>();
        const result = observeCloudRequest('execution', route, controller.signal, pending.promise, sent);
        controller.abort();
        return { result, resolve: pending.resolve };
      };
      const rows = () => db.prepare('SELECT cost_usd, fault, in_flight FROM cloud_usage ORDER BY id').all();
      const first = request();
      const second = request();
      ledger.transition(run.runId, 'cancelled');
      expect(rows()).toEqual([
        { cost_usd: null, fault: 'incomplete', in_flight: 0 },
        { cost_usd: null, fault: 'incomplete', in_flight: 0 },
      ]);
      expect(() => admit('waiting')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
      second.resolve(usage(20000));
      await second.result;
      expect(rows()).toEqual([
        { cost_usd: null, fault: 'incomplete', in_flight: 0 },
        { cost_usd: 0.2, fault: null, in_flight: 0 },
      ]);
      expect(() => admit('still-waiting')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
      first.resolve(usage(10000));
      await first.result;
      expect(rows()).toEqual([
        { cost_usd: 0.1, fault: null, in_flight: 0 },
        { cost_usd: 0.2, fault: null, in_flight: 0 },
      ]);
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
      await observeCloudRequest('local', config, undefined, Promise.resolve(response), trackCloudRequest([], undefined));
      expect(db.prepare('SELECT COUNT(*) n FROM cloud_usage').get()).toEqual({ n: 0 });
      owner = 'b';
      expect(await save('a', 0)).toMatchObject({ success: false });
      expect(await save('b', 0)).toMatchObject({ success: true, data: { limit: 0 } });
      await observeCloudRequest('execution', config, undefined, Promise.resolve(response), trackCloudRequest([], undefined));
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

describe('live streaming cloud spend and fail-closed missing usage', () => {
  const route = { provider: 'openai', model: 'gpt-4o' };
  // ' token' is one cl100k token: 8000 input tokens plus 4 per-message overhead (~$0.02001).
  const messages = [{ role: 'user', content: ' token'.repeat(8000) }];

  function open(limit: number, clock = Date.now) {
    const db = new Database(':memory:');
    applyCloudRunLedgerSchema(db, createLogger('test'));
    const ledger = createCloudRunLedger({ db, clock, accountResolver: () => 'a' });
    getDatabase.mockReturnValue({ getDb: () => db });
    ledger.saveBudget('a', limit);
    const admit = (sessionId: string) => ledger.admit({ trigger: 'manual', sessionId, requestJson: '{}' }).record;
    const start = (sessionId: string) => {
      const run = admit(sessionId);
      expect(run.state).toBe('running');
      ledger.bindExecutionRunId(run.runId, sessionId);
      return run;
    };
    const rows = () => db.prepare('SELECT cost_usd, fault, in_flight FROM cloud_usage ORDER BY id').all();
    return { db, ledger, admit, start, rows };
  }

  it('reserves before dispatch: concurrent $0.55 + $0.60 requests are limited to $1 including live output', async () => {
    const { db, ledger, start, admit, rows } = open(1);
    try {
      const a = start('first');
      start('second');
      const queued = admit('waiting');
      expect(queued.state).toBe('queued');
      const caps: number[] = [];
      const launch = (id: string, wanted: number) => {
        const stream = trackCloudRequest([], () => {});
        const pending = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
        const response = observeCloudRequest(id, { ...route, maxTokens: wanted }, undefined, cap => {
          caps.push(cap ?? wanted);
          return pending.promise;
        }, stream);
        return { response, stream, finish: (outputTokens: number) => pending.resolve({ usage: { inputTokens: 0, outputTokens } }) };
      };
      const first = launch('first', 55000);
      const second = launch('second', 60000);
      expect(caps).toEqual([55000, 45000]);
      const holds = () => db.prepare('SELECT reserved_usd FROM cloud_usage ORDER BY id').pluck().all();
      console.info('isolated cloud reservation', { requested: [55000, 60000], caps, holds: holds() });
      expect(holds()).toEqual([0.55, 0.45]);
      expect(() => admit('no-slot')).toThrow('CLOUD_BUDGET_REACHED');
      first.stream.onStream!({ type: 'usage', inputTokens: 0, outputTokens: 30000 });
      expect(rows()[0]).toMatchObject({ cost_usd: 0.3, in_flight: 1 });
      first.finish(caps[0]);
      await first.response;
      ledger.transition(a.runId, 'succeeded');
      expect(ledger.promoteNext('a')).toBeNull();
      expect(holds()).toEqual([null, 0.45]);
      second.finish(caps[1]);
      await second.response;
      console.info('isolated cloud settlement', { rows: rows(), holds: holds(), queued: ledger.getRun(queued.runId)?.state });
      expect(holds()).toEqual([null, null]);
      expect(rows()).toEqual([
        { cost_usd: 0.55, fault: null, in_flight: 0 },
        { cost_usd: 0.45, fault: null, in_flight: 0 },
      ]);
      expect(ledger.promoteNext('a')).toBeNull();
      expect(() => admit('equality')).toThrow('CLOUD_BUDGET_REACHED');
      ledger.saveBudget('a', 2);
      expect(ledger.promoteNext('a')?.runId).toBe(queued.runId);
    } finally { db.close(); }
  });

  it('carries only the unused hold across reset and releases unused capacity after a short response', async () => {
    let now = 1000;
    const { db, start, ledger, admit } = open(1, () => now);
    try {
      start('boundary');
      const stream = trackCloudRequest([], () => {});
      const pending = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const result = observeCloudRequest('boundary', { ...route, maxTokens: 100000 }, undefined, () => pending.promise, stream);
      stream.onStream!({ type: 'usage', inputTokens: 0, outputTokens: 40000 });
      expect(() => admit('before')).toThrow('CLOUD_BUDGET_REACHED');
      now = ledger.getBudget().resetAt;
      start('new-day');
      const dispatch = vi.fn(async (maxTokens?: number) => ({ usage: { inputTokens: 0, outputTokens: maxTokens! } }));
      await observeCloudRequest('new-day', { ...route, maxTokens: 100000 }, undefined, dispatch, trackCloudRequest([], undefined));
      expect(dispatch).toHaveBeenCalledWith(40000);
      stream.onStream!({ type: 'usage', inputTokens: 0, outputTokens: 50000 });
      expect(() => admit('still-held')).toThrow('CLOUD_BUDGET_REACHED');
      pending.resolve({ usage: { inputTokens: 0, outputTokens: 50000 } });
      await result;
      await observeCloudRequest('new-day', { ...route, maxTokens: 100000 }, undefined, dispatch, trackCloudRequest([], undefined));
      expect(dispatch).toHaveBeenLastCalledWith(50000);
      expect(() => admit('full')).toThrow('CLOUD_BUDGET_REACHED');
    } finally { db.close(); }
  });

  it('fences interrupted paid requests, reconciles once, and refuses unknown prices or missing reads before dispatch', async () => {
    const { db, start, rows, ledger } = open(1);
    try {
      start('bounded');
      const send = vi.fn(async () => ({ usage: { inputTokens: 0, outputTokens: 1 } }));
      const retry = (model = route.model) => observeCloudRequest('bounded', { ...route, model }, undefined, send,
        trackCloudRequest([], undefined));
      await expect(retry('unknown-no-rate')).rejects.toMatchObject({ reason: 'unpriced' });
      const controller = new AbortController();
      const pending = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const interrupted = observeCloudRequest('bounded', { ...route, maxTokens: 60000 }, controller.signal,
        () => pending.promise, trackCloudRequest([], undefined));
      controller.abort();
      await expect(retry()).rejects.toMatchObject({ reason: 'incomplete' });
      pending.resolve({ usage: { inputTokens: 0, outputTokens: 55000 } });
      await interrupted;
      expect(rows()).toEqual([{ cost_usd: 0.55, fault: null, in_flight: 0 }]);
      await expect(observeCloudRequest('bounded', route, undefined, async () => { throw new Error('disconnect'); },
        trackCloudRequest([], undefined))).rejects.toThrow('disconnect');
      await expect(retry()).rejects.toMatchObject({ reason: 'incomplete' });
      expect(rows()).toHaveLength(2);
      db.exec('DROP TABLE cloud_usage');
      await expect(retry()).rejects.toMatchObject({ reason: 'read_failed' });
      expect(send).not.toHaveBeenCalled();
      ledger.saveBudget('a', 0);
      await retry();
      expect(send).toHaveBeenCalledExactlyOnceWith(undefined);
    } finally { db.close(); }
  });

  it('caps the nested tool model before invocation and resumes FIFO only when unused funds return', async () => {
    const { db, start, admit, ledger } = open(1);
    try {
      const first = start('release-slot');
      start('nested');
      const queued = admit('queued-nested');
      const pending = Promise.withResolvers<{ content: string; usage: { inputTokens: number; outputTokens: number } }>();
      const config = { ...route, maxTokens: 100000 };
      const inference = vi.fn((_messages: unknown, _tools: unknown, model: typeof config) => {
        expect(model.maxTokens).toBeLessThan(config.maxTokens);
        expect(model.maxTokens).toBeGreaterThan(0);
        expect(db.inTransaction).toBe(false);
        expect(db.prepare('SELECT reserved_usd FROM cloud_usage').pluck().get()).toBeGreaterThan(0.99);
        return pending.promise;
      });
      const callback = toolModelCallback({ runId: 'nested', modelConfig: config, modelRouter: { inference } } as never);
      const response = callback('fixture');
      expect(inference).toHaveBeenCalledTimes(1);
      await expect(callback('second fixture')).rejects.toMatchObject({ reason: 'limit_reached' });
      expect(inference).toHaveBeenCalledTimes(1);
      const resume = vi.fn((account: string) => ledger.promoteNext(account));
      ledger.setPromotionEligibility(() => true, resume);
      ledger.transition(first.runId, 'succeeded');
      // The remaining fraction of a token cannot fund another request.
      const held = db.prepare('SELECT reserved_usd FROM cloud_usage').pluck().get() as number;
      ledger.saveBudget('a', held);
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');
      resume.mockClear();
      pending.resolve({ content: 'ok', usage: { inputTokens: 4, outputTokens: 1000 } });
      expect(await response).toBe('ok');
      expect(resume).toHaveBeenCalledExactlyOnceWith('a');
      expect(ledger.getRun(queued.runId)?.state).toBe('running');
      expect(config.maxTokens).toBe(100000);
    } finally { db.close(); }
  });

  it('refuses a lost reservation write and keeps a local turn independent of the cloud limit', async () => {
    const { db, start, rows } = open(1);
    try {
      start('broken-write');
      const send = vi.fn(async () => ({ usage: { inputTokens: 0, outputTokens: 1 } }));
      const run = (id: string) => observeCloudRequest(id, route, undefined, send, trackCloudRequest([], undefined));
      db.exec("CREATE TRIGGER fail BEFORE INSERT ON cloud_usage BEGIN SELECT RAISE(ABORT,'fault'); END");
      await expect(run('broken-write')).rejects.toMatchObject({ reason: 'write_failed' });
      expect(send).not.toHaveBeenCalled();
      expect(rows()).toEqual([]);
      await run('local-unbound');
      expect(send).toHaveBeenCalledExactlyOnceWith(undefined);
      getDatabase.mockReturnValue({ getDb: () => null });
      await expect(run('broken-write')).rejects.toMatchObject({ reason: 'missing' });
      expect(send).toHaveBeenCalledTimes(1);
    } finally { db.close(); }
  });

  it('keeps the remaining cloud ceiling on the Claude wire even when thinking would expand it', async () => {
    const { db, start, rows } = open(1);
    const bodies: Array<{ max_tokens: number; thinking?: { budget_tokens: number } }> = [];
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      bodies.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
        usage: { input_tokens: 4, output_tokens: body.max_tokens } }));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing fixture address');
      start('holding');
      start('claude-wire');
      const pending = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const first = observeCloudRequest('holding', { ...route, maxTokens: 97000 }, undefined,
        () => pending.promise, trackCloudRequest([], undefined));
      const modelConfig = { provider: 'claude', model: 'claude-sonnet-4-6', maxTokens: 8000,
        baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture', reasoningEffort: 'low' };
      const callback = toolModelCallback({ runId: 'claude-wire', modelConfig, modelRouter: new ModelRouter() } as never);
      expect(await callback('fixture')).toBe('ok');
      expect(rows()[0]).toMatchObject({ in_flight: 1 });
      pending.resolve({ usage: { inputTokens: 0, outputTokens: 97000 } });
      await first;
      const total = db.prepare('SELECT sum(cost_usd) FROM cloud_usage').pluck().get();
      console.info('Claude wire fixture', JSON.stringify({ bodies, rows: rows(), total }));
      expect(bodies).toHaveLength(1);
      expect(bodies[0].max_tokens).toBeGreaterThan(0);
      expect(bodies[0].max_tokens).toBeLessThanOrEqual(2000);
      expect(bodies[0].thinking).toBeUndefined();
      expect(rows()).toHaveLength(2);
      expect(rows().every(row => (row as { fault: unknown }).fault === null)).toBe(true);
      expect(total).toBeLessThanOrEqual(1);
    } finally {
      server.closeAllConnections();
      server.close();
      db.close();
    }
  });

  it('reserves for image and thinking history without treating encoded bytes as text', async () => {
    const { db, start, rows } = open(1);
    try {
      start('visual');
      const stream = trackCloudRequest([{ role: 'user', content: [
        { type: 'image', source: { data: 'A'.repeat(500000) } },
        { type: 'thinking', text: 'prior' }, { type: 'compaction', text: 'summary' },
      ] }], undefined);
      const send = vi.fn(async () => ({ usage: { inputTokens: 1600, outputTokens: 100 } }));
      await observeCloudRequest('visual', { ...route, maxTokens: 10000 }, undefined, send, stream);
      expect(send).toHaveBeenCalledExactlyOnceWith(10000);
      expect(rows()).toEqual([{ cost_usd: 0.005, fault: null, in_flight: 0 }]);
    } finally { db.close(); }
  });

  it('aborts a Claude SSE socket on a failed live write without throwing from its data listener', async () => {
    const { db, start, admit } = open(1);
    const closed = vi.fn();
    const server = createServer((_req, res) => {
      res.on('close', closed);
      db.exec("CREATE TRIGGER fail BEFORE UPDATE ON cloud_usage BEGIN SELECT RAISE(ABORT,'fault'); END");
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":40,"output_tokens":1}}}\n\n');
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"fixture"}}\n\n');
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing fixture address');
      start('socket');
      const config = { provider: 'claude' as const, model: 'claude-sonnet-4-6', maxTokens: 2000,
        baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture' };
      const input = [{ role: 'user' as const, content: 'fixture' }];
      const stream = trackCloudRequest(input, () => {});
      const response = observeCloudRequest('socket', config, undefined, (maxTokens, signal) =>
        new ClaudeProvider().inference(input, [], { ...config, maxTokens }, stream.onStream, signal), stream);
      await expect(response).rejects.toMatchObject({ reason: 'write_failed' });
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      expect(() => admit('blocked')).toThrow('CLOUD_USAGE_UNAVAILABLE');
      console.info('Claude SSE fixture', { socketsClosed: closed.mock.calls.length, next: 'CLOUD_USAGE_UNAVAILABLE' });
    } finally {
      server.closeAllConnections();
      server.close();
      db.close();
    }
  });

  function crossing() {
    let now = 1000;
    const fixture = open(1, () => now);
    const { ledger, start, admit } = fixture;
    const reset = ledger.getBudget().resetAt;
    start('stream');
    const other = start('other');
    const queued = admit('waiting');
    expect(queued.state).toBe('queued');
    const begin = () => {
      const stream = trackCloudRequest([], () => {});
      const controller = new AbortController();
      const pending = Promise.withResolvers<{ content?: string; usage?: { inputTokens: number; outputTokens: number } }>();
      const result = observeCloudRequest('stream', route, controller.signal, pending.promise, stream);
      return { stream, controller, pending, result };
    };
    const deny = (reason: 'incomplete' | 'limit_reached') => {
      const code = reason === 'incomplete' ? 'CLOUD_USAGE_UNAVAILABLE' : 'CLOUD_BUDGET_REACHED';
      expect.soft(ledger.promoteNext('a')).toBeNull();
      expect.soft(() => admit('fresh')).toThrow(expect.objectContaining({ message: code, reason }));
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');
      expect(ledger.queuedSnapshot()[0]).toMatchObject({ runId: queued.runId, budgetBlock: { code } });
    };
    return { ...fixture, begin, deny, queued, reset: () => { now = reset; }, release: () => ledger.transition(other.runId, 'succeeded') };
  }

  it('charges only post-reset output alongside another run, live and after completion', async () => {
    const { db, ledger, begin, reset, release, deny, rows, queued } = crossing();
    try {
      const { stream, pending, result } = begin();
      await stream.onStream!({ type: 'token_estimate', outputTokens: 30000 });
      reset();
      await stream.onStream!({ type: 'token_estimate', outputTokens: 80000 });
      await observeCloudRequest('other', route, undefined, Promise.resolve({ usage: { inputTokens: 0, outputTokens: 55000 } }),
        trackCloudRequest([], undefined));
      release();
      deny('limit_reached');
      expect(rows()).toEqual([
        { cost_usd: 0.3, fault: null, in_flight: 0 },
        { cost_usd: expect.closeTo(0.5, 8), fault: null, in_flight: 1 },
        { cost_usd: 0.55, fault: null, in_flight: 0 },
      ]);
      pending.resolve({ usage: { inputTokens: 0, outputTokens: 90000 } });
      await result;
      deny('limit_reached');
      expect(rows()[1]).toEqual({ cost_usd: expect.closeTo(0.6, 8), fault: null, in_flight: 0 });
      expect(db.prepare('SELECT expected FROM cloud_budget').pluck().get()).toBe(2);
      ledger.saveBudget('a', 1.16);
      expect(ledger.promoteNext('a')?.runId).toBe(queued.runId);
    } finally {
      db.close();
    }
  });

  it.each([
    ['claude', 'EOF'], ['claude', 'message_stop'], ['claude', 'input-only'],
    ['claude', 'final'], ['claude', 'zero'], ['claude', 'overtaken'],
    ['openai', 'EOF'], ['openai', 'done'], ['openai', 'final'],
  ])('meters %s SSE with cached start counts then text and %s', async (provider, ending) => {
    const { db, ledger, release, deny, rows, queued } = crossing();
    const claude = provider === 'claude';
    const model = claude ? 'claude-sonnet-4-20250514' : 'gpt-4o';
    const fresh = ending === 'final' || ending === 'zero';
    const text = ' token'.repeat(1000);
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      if (claude) {
        send('message_start', { message: { usage: {
          input_tokens: 400, output_tokens: ending === 'zero' ? 0 : 1, cache_read_input_tokens: 100,
        } } });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        const delta = { index: 0, delta: { type: 'text_delta', text } };
        send('content_block_delta', delta);
        if (ending === 'overtaken') {
          send('message_delta', { delta: {}, usage: { output_tokens: 12 } });
          send('content_block_delta', delta);
        }
        send('content_block_stop', { index: 0 });
        if (fresh || ending === 'input-only') {
          send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: fresh
            ? { output_tokens: ending === 'zero' ? 0 : 1200 }
            : { input_tokens: 500 } });
        }
        if (ending !== 'EOF') send('message_stop', {});
      } else {
        const report = (completion_tokens: number) => res.write('data: ' + JSON.stringify({
          choices: [], usage: { prompt_tokens: 400, completion_tokens },
        }) + '\n\n');
        report(1);
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] }) + '\n\n');
        if (fresh) report(1200);
        if (ending !== 'EOF') res.write('data: [DONE]\n\n');
      }
      res.end();
    });
    try {
      if (!fresh) ledger.saveBudget('a', 0.005);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing loopback address');
      const baseUrl = `http://127.0.0.1:${address.port}/v1`;
      let live: unknown;
      const reports: StreamChunk[] = [];
      const stream = trackCloudRequest([], chunk => {
        if (typeof chunk === 'string') return;
        if (chunk.type === 'text') live = rows()[0];
        if (chunk.type === 'usage') reports.push(chunk);
      });
      const pending = claude
        ? new ClaudeProvider().inference([{ role: 'user', content: 'test' }], [],
          { provider: 'claude', model, apiKey: 'fixture', baseUrl }, stream.onStream)
        : openAISSEStream({ providerName: provider, baseUrl, apiKey: 'fixture', requestBody: { model }, onStream: stream.onStream });
      const response = await observeCloudRequest('stream', { provider, model }, undefined, pending, stream);
      release();
      console.info('SSE meter', { provider, ending, live, final: rows()[0], usage: response.usage });
      expect(live).toMatchObject({ in_flight: 1, fault: null, cost_usd: expect.any(Number) });
      expect((live as { cost_usd: number }).cost_usd).toBeGreaterThan(0.005);
      expect(reports).toHaveLength(1);
      if (fresh) {
        const count = ending === 'zero' ? 0 : 1200;
        expect(response.usage).toMatchObject({ inputTokens: 400, outputTokens: count });
        expect(response.usage?.usageIncomplete).toBeFalsy();
        expect(reports.at(-1)?.outputTokens).toBe(count);
        expect(rows()).toEqual([{ cost_usd: expect.closeTo(claude ? 0.00123 + count * 0.000015 : 0.013, 8),
          fault: null, in_flight: 0 }]);
        expect(ledger.promoteNext('a')?.runId).toBe(queued.runId);
      } else {
        expect.soft(response.usage?.usageIncomplete).toBe(true);
        expect.soft(reports.at(-1)?.usageIncomplete).toBe(true);
        expect.soft(rows()).toEqual([{ cost_usd: null, fault: 'incomplete', in_flight: 0 }]);
        deny('incomplete');
        console.info('SSE queue', { state: ledger.getRun(queued.runId)?.state, queue: ledger.queuedSnapshot() });
        expect(ledger.listTransitions().some(t => t.runId === queued.runId && t.toState === 'running')).toBe(false);
      }
    } finally {
      server.close();
      db.close();
    }
  });

  it.each(['completion', 'abort'])('denies both grants after input-only usage on %s', async mode => {
    const { db, begin, release, deny, rows } = crossing();
    try {
      const { stream, pending, controller, result } = begin();
      await stream.onStream!({ type: 'text', content: ' token' });
      await stream.onStream!({ type: 'token_estimate', outputTokens: 60000 });
      await stream.onStream!({ type: 'usage', inputTokens: 400 });
      expect(rows()).toEqual([{ cost_usd: expect.closeTo(0.601, 6), fault: null, in_flight: 1 }]);
      release();
      if (mode === 'abort') {
        controller.abort();
        pending.reject(new Error('stopped'));
        await expect(result).rejects.toThrow('stopped');
      } else {
        pending.resolve({ content: 'done' });
        await result;
      }
      deny('incomplete');
      expect(rows()).toEqual([{ cost_usd: null, fault: 'incomplete', in_flight: 0 }]);
    } finally {
      db.close();
    }
  });

  it('distinguishes explicit zero from an absent count and invalidates a report overtaken by output', async () => {
    const { db, begin, release, rows, deny } = crossing();
    try {
      const zero = begin();
      await zero.stream.onStream!({ type: 'usage', inputTokens: 0 });
      await zero.stream.onStream!({ type: 'usage', outputTokens: 0 });
      zero.pending.resolve({});
      await zero.result;
      expect(rows()).toEqual([{ cost_usd: 0, fault: null, in_flight: 0 }]);

      const partial = begin();
      await partial.stream.onStream!({ type: 'usage', inputTokens: 100, outputTokens: 0 });
      await partial.stream.onStream!('more');
      await partial.stream.onStream!({ type: 'usage', inputTokens: 110 });
      partial.pending.resolve({});
      await partial.result;
      release();
      deny('incomplete');
    } finally {
      db.close();
    }
  });

  it.each([
    normalizeOpenAIUsage({ prompt_tokens: 400 }),
    normalizeAiSdkUsage({ inputTokens: 400 }),
    normalizeClaudeUsage({ input_tokens: 400 }),
  ])('does not settle missing output from a normalized provider response %#', async usage => {
    const { db, release, deny, begin } = crossing();
    try {
      const { stream, pending, result } = begin();
      await stream.onStream!('paid output');
      await stream.onStream!({ type: 'usage', ...usage });
      await stream.onStream!({ type: 'usage', inputTokens: 400 });
      pending.resolve({ usage });
      await result;
      release();
      deny('incomplete');
    } finally {
      db.close();
    }
  });

  it('isolates post-reset final faults and late corrections per request', async () => {
    const { db, begin, release, reset, deny, rows, ledger, queued } = crossing();
    try {
      const requests = [begin(), begin()];
      for (const { stream } of requests) {
        await stream.onStream!({ type: 'token_estimate', outputTokens: 20000 });
        await stream.onStream!({ type: 'usage', inputTokens: 0 });
      }
      reset();
      release();
      for (const { controller } of requests) controller.abort();
      deny('incomplete');
      requests[1].pending.resolve({ usage: { inputTokens: 0, outputTokens: 70000 } });
      await requests[1].result;
      deny('incomplete');
      expect(rows().slice(2)).toEqual([
        { cost_usd: null, fault: 'incomplete', in_flight: 0 },
        { cost_usd: expect.closeTo(0.5, 8), fault: null, in_flight: 0 },
      ]);
      requests[0].pending.resolve({ usage: { inputTokens: 0, outputTokens: 60000 } });
      await requests[0].result;
      expect(db.prepare('SELECT expected FROM cloud_budget').pluck().get()).toBe(2);
      expect(ledger.promoteNext('a')?.runId).toBe(queued.runId);
    } finally {
      db.close();
    }
  });

  it('persists live in-flight streaming spend and blocks fresh admission and queued promotion before the request ends', async () => {
    const { db, ledger, admit, start, rows } = open(1);
    try {
      const done = start('done');
      await observeCloudRequest('done', route, undefined, Promise.resolve({ usage: { inputTokens: 0, outputTokens: 55000 } }),
        trackCloudRequest([], undefined));
      ledger.transition(done.runId, 'succeeded');

      const streaming = start('streaming');
      const stream = trackCloudRequest(messages, () => {});
      const pending = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const observed = observeCloudRequest('streaming', route, undefined, pending.promise, stream);

      // Immediately after dispatch, input tokens are already persisted as in_flight=1.
      expect(rows()).toEqual([
        { cost_usd: 0.55, fault: null, in_flight: 0 },
        { cost_usd: expect.closeTo(0.02001, 8), fault: null, in_flight: 1 },
      ]);
      // Combined spend is $0.57001 (< $1), so a second run can still be admitted and a third queues.
      const second = start('second');
      const queued = admit('queued');
      expect(queued.state).toBe('queued');

      // While streaming is still in progress (pending NOT resolved), output deltas push spend over $1.
      await stream.onStream!({ type: 'text', content: ' token'.repeat(45000) });
      const liveRows = rows() as Array<{ cost_usd: number | null; fault: string | null; in_flight: number }>;
      expect(liveRows).toEqual([
        { cost_usd: 0.55, fault: null, in_flight: 0 },
        { cost_usd: expect.any(Number), fault: null, in_flight: 1 },
      ]);
      expect(liveRows[1].cost_usd).toBeGreaterThanOrEqual(0.47);

      // Free the second slot so promoteNext has capacity, while `streaming` is still mid-stream.
      ledger.transition(second.runId, 'succeeded');
      expect(() => admit('fresh')).toThrow(expect.objectContaining({ message: 'CLOUD_BUDGET_REACHED', reason: 'limit_reached' }));
      expect(ledger.promoteNext('a')).toBeNull();
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');
      expect(ledger.queuedSnapshot()[0]).toMatchObject({ runId: queued.runId, budgetBlock: { code: 'CLOUD_BUDGET_REACHED' } });

      // When the stream finishes with authoritative provider usage, the same row finalizes in place.
      pending.resolve({ usage: { inputTokens: 8004, outputTokens: 50000 } });
      await observed;
      ledger.transition(streaming.runId, 'succeeded');
      expect(rows()).toEqual([
        { cost_usd: 0.55, fault: null, in_flight: 0 },
        { cost_usd: expect.closeTo(0.52001, 8), fault: null, in_flight: 0 },
      ]);
      expect(db.prepare('SELECT expected FROM cloud_budget').pluck().get()).toBe(2);

      // Increasing the cap releases the blocked queued run.
      ledger.saveBudget('a', 2);
      expect(ledger.promoteNext('a')?.runId).toBe(queued.runId);
    } finally {
      db.close();
    }
  });

  it('blocks when two concurrent streaming runs are each below the limit but exceed it in aggregate', async () => {
    const { db, ledger, admit, start } = open(1);
    try {
      const run1 = start('stream-1');
      const s1 = trackCloudRequest([], () => {});
      const p1 = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const o1 = observeCloudRequest('stream-1', route, undefined, p1.promise, s1);
      await s1.onStream!({ type: 'token_estimate', inputTokens: 0, outputTokens: 55000 });

      // Run 1 alone is $0.55 < $1 -> Run 2 is admitted concurrently, Run 3 queues behind capacity.
      start('stream-2');
      const queued = admit('queued-3');
      expect(queued.state).toBe('queued');

      const s2 = trackCloudRequest([], () => {});
      const p2 = Promise.withResolvers<{ usage: { inputTokens: number; outputTokens: number } }>();
      const o2 = observeCloudRequest('stream-2', route, undefined, p2.promise, s2);
      await s2.onStream!({ type: 'text', content: ' token'.repeat(60000) });

      // Run 1 finishes ($0.55) and frees a slot while Run 2 is still streaming ($0.60 in-flight).
      p1.resolve({ usage: { inputTokens: 0, outputTokens: 55000 } });
      await o1;
      ledger.transition(run1.runId, 'succeeded');

      expect(() => admit('fresh-4')).toThrow(expect.objectContaining({ message: 'CLOUD_BUDGET_REACHED', reason: 'limit_reached' }));
      expect(ledger.promoteNext('a')).toBeNull();
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');

      p2.resolve({ usage: { inputTokens: 0, outputTokens: 60000 } });
      await o2;
    } finally {
      db.close();
    }
  });

  it('uses authoritative stream usage chunks live and keeps them authoritative on completion', async () => {
    const { db, admit, start, rows } = open(1);
    try {
      start('usage-stream');
      const stream = trackCloudRequest([], () => {});
      const pending = Promise.withResolvers<{ content: string }>();
      const observed = observeCloudRequest('usage-stream', route, undefined, pending.promise, stream);

      await stream.onStream!({ type: 'usage', inputTokens: 0, outputTokens: 100000 });
      expect(() => admit('over-live')).toThrow(expect.objectContaining({ message: 'CLOUD_BUDGET_REACHED', reason: 'limit_reached' }));

      // Even if the final ModelResponse omits usage, the authoritative stream usage chunk stands.
      pending.resolve({ content: 'done' });
      await observed;
      expect(rows()).toEqual([{ cost_usd: 1, fault: null, in_flight: 0 }]);
      expect(() => admit('over-final')).toThrow(expect.objectContaining({ message: 'CLOUD_BUDGET_REACHED', reason: 'limit_reached' }));
    } finally {
      db.close();
    }
  });

  it('fails closed with CLOUD_USAGE_UNAVAILABLE when a paid provider response omits usage, while preserving known free routes', async () => {
    const { db, ledger, admit, start, rows } = open(1);
    try {
      const free = start('free-run');
      await observeCloudRequest('free-run', { provider: 'local', model: 'offline' }, undefined,
        Promise.resolve({ content: 'free reply without usage' }), trackCloudRequest(messages, undefined));
      ledger.transition(free.runId, 'succeeded');
      expect(rows()).toEqual([{ cost_usd: 0, fault: null, in_flight: 0 }]);

      const paid = start('paid-no-usage');
      start('busy');
      const queued = admit('queued');
      expect(queued.state).toBe('queued');

      // Paid model finishes with non-empty prompt and output but NO provider usage block.
      await observeCloudRequest('paid-no-usage', route, undefined,
        Promise.resolve({ content: ' token'.repeat(2000) }), trackCloudRequest(messages, undefined));
      ledger.transition(paid.runId, 'succeeded');

      expect(rows()).toEqual([
        { cost_usd: 0, fault: null, in_flight: 0 },
        { cost_usd: null, fault: 'incomplete', in_flight: 0 },
      ]);
      expect(() => admit('fresh')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
      expect(ledger.promoteNext('a')).toBeNull();
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');
      expect(ledger.queuedSnapshot()[0]).toMatchObject({ runId: queued.runId, budgetBlock: { code: 'CLOUD_USAGE_UNAVAILABLE' } });
    } finally {
      db.close();
    }
  });

  it('fails closed when a paid request is aborted mid-stream without provider usage and when a process restarts mid-stream', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloud-live-restart-'));
    let db = new Database(join(dir, 'cloud.db'));
    try {
      const openDisk = () => {
        db = new Database(join(dir, 'cloud.db'));
        applyCloudRunLedgerSchema(db, createLogger('test'));
        const ledger = createCloudRunLedger({ db, accountResolver: () => 'a' });
        getDatabase.mockReturnValue({ getDb: () => db });
        return ledger;
      };
      let ledger = openDisk();
      ledger.saveBudget('a', 1);
      const first = ledger.admit({ trigger: 'manual', sessionId: 'crashed', requestJson: '{}' }).record;
      ledger.bindExecutionRunId(first.runId, 'crashed');
      const stream = trackCloudRequest(messages, () => {});
      const pending = Promise.withResolvers<{ content?: string }>();
      void observeCloudRequest('crashed', route, undefined, pending.promise, stream).catch(() => {});
      await stream.onStream!({ type: 'text', content: ' token'.repeat(5000) });
      // Simulate process crash & restart while the in_flight=1 row was never finalized.
      db.close();
      ledger = openDisk();
      expect(() => ledger.admit({ trigger: 'manual', sessionId: 'after-crash', requestJson: '{}' }))
        .toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
      pending.resolve({});
    } finally {
      db.close();
      rmSync(dir, { recursive: true });
    }

    const { db: memDb, admit, start, rows } = open(1);
    try {
      start('aborted');
      const controller = new AbortController();
      const pending = Promise.withResolvers<{ content?: string }>();
      const stream = trackCloudRequest(messages, () => {});
      const result = observeCloudRequest('aborted', route, controller.signal, pending.promise, stream);
      await stream.onStream!({ type: 'text', content: ' token'.repeat(5000) });
      controller.abort();
      pending.reject(new DOMException('Stopped', 'AbortError'));
      await expect(result).rejects.toThrow('Stopped');
      expect(rows()).toEqual([{ cost_usd: null, fault: 'incomplete', in_flight: 0 }]);
      expect(() => admit('after-abort')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
    } finally {
      memDb.close();
    }
  });

  it('still refuses with usage unavailable when the meter read throws', async () => {
    const { db, admit, start, rows } = open(1);
    try {
      start('paid');
      await observeCloudRequest('paid', route, undefined, Promise.resolve({ usage: { inputTokens: 0, outputTokens: 1000 } }),
        trackCloudRequest(messages, undefined));
      const prepare = db.prepare.bind(db);
      const read = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        if (sql.includes('SUM(u.cost_usd)')) throw new Error('disk I/O error');
        return prepare(sql);
      });
      expect(() => admit('next')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'read_failed' }));
      read.mockRestore();
      expect(db.prepare('SELECT session_id FROM cloud_runs').pluck().all()).toEqual(['paid']);
      expect(rows()).toEqual([{ cost_usd: 0.01, fault: null, in_flight: 0 }]);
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
    expect(request.liveOutputTokens()).toBeGreaterThanOrEqual(9);
    expect(request.streamUsage()).toStrictEqual({ inputTokens: 1, outputTokens: undefined, cacheReadTokens: undefined, cacheCreationTokens: undefined });
    expect(trackCloudRequest(messages, undefined).onStream).toBeUndefined();
  });
});
