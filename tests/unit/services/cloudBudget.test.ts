import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyCloudRunLedgerSchema } from '../../../src/host/services/core/database/schemaCloudRunLedger';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { CLOUD_UNATTENDED_WINDOW_MS } from '../../../src/shared/constants/cloudRun';

vi.unmock('better-sqlite3');

describe('cloud account daily admission', () => {
  let dir: string;
  let db: Database.Database;
  let ledger: ReturnType<typeof createCloudRunLedger>;
  let now: number;
  let owner: string;

  function open() {
    db = new Database(join(dir, 'cloud.db'));
    applyCloudRunLedgerSchema(db, console as unknown as Parameters<typeof applyCloudRunLedgerSchema>[1]);
    ledger = createCloudRunLedger({ db, accountResolver: () => owner, clock: () => now });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloud-budget-'));
    now = 1000;
    owner = 'a';
    open();
    ledger.saveBudget(owner, 1);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });

  function admit(sessionId: string) {
    return ledger.admit({ trigger: 'manual', sessionId, requestJson: '{}', clientMessageId: sessionId });
  }
  function start(session: string) {
    const { record } = admit(session);
    expect(record.state).toBe('running');
    ledger.bindExecutionRunId(record.runId, session);
    return record.runId;
  }
  function post(id: string, outputTokens: number, model = 'gpt-4o') {
    ledger.recordUsage(id, { provider: 'openai', model, inputTokens: 0, outputTokens, timestamp: now, sessionId: 'same' });
  }

  it.each(['succeeded', 'failed', 'cancelled'] as const)('combines %s and live spend after restart', state => {
    post('local', 200000);
    const first = start('same');
    post('same', 55000);
    start('live');
    const queued = admit('third').record;
    expect(queued.state).toBe('queued');
    post('live', 60000);
    ledger.transition(first, state);
    db.close();
    open();
    expect(() => admit('fresh')).toThrow('CLOUD_BUDGET_REACHED');
    expect(ledger.promoteNext(owner)).toBeNull();
    expect(ledger.getRun(queued.runId)?.state).toBe('queued');
    expect(ledger.listTransitions().some(t => t.runId === queued.runId && t.toState === 'running')).toBe(false);
    expect(admit('live').duplicate).toBe(true);
    expect(ledger.countInFlight(owner)).toBe(1);
    owner = 'b';
    start('other');
    post('other', 400000);
    expect(ledger.getBudget().limit).toBe(3);
    expect(() => ledger.saveBudget('a', 0)).toThrow();
    owner = 'a';
    expect(ledger.getBudget().limit).toBe(1);
    ledger.saveBudget(owner, 2);
    expect(ledger.promoteNext(owner)?.runId).toBe(queued.runId);
  });

  it('charges cache at equality and resets on the persisted boundary', () => {
    start('paid');
    ledger.recordUsage('paid', { provider: 'openai', model: 'gpt-4o', timestamp: now,
      inputTokens: 200000, outputTokens: 0, cacheReadTokens: 400000 });
    expect(() => admit('next')).toThrow('CLOUD_BUDGET_REACHED');
    now += CLOUD_UNATTENDED_WINDOW_MS;
    start('next');
  });

  it.each(['missing', 'incomplete', 'unpriced', 'read_failed', 'write_failed', 'stale', 'limit_reached'])(
    'blocks all grants and both channel reclaims for %s', reason => {
      const channel = { trigger: 'channel' as const, channelDeliveryId: 'delivery', sessionId: 'ch', requestJson: '{}' };
      const id = ledger.admit(channel).record.runId;
      ledger.transition(id, 'interrupted');
      const first = start('one');
      start('two');
      const waiting = admit('wait').record;
      if (reason === 'write_failed') db.exec("CREATE TRIGGER fail BEFORE INSERT ON cloud_usage BEGIN SELECT RAISE(ABORT,'fault'); END");
      post('one', reason === 'limit_reached' ? 100000 : 100, reason === 'unpriced' ? 'no-price' : 'gpt-4o');
      ledger.transition(first, 'failed');
      if (reason === 'incomplete') db.exec('DELETE FROM cloud_usage');
      if (reason === 'missing') db.exec('DELETE FROM cloud_budget');
      if (reason === 'read_failed') db.exec('DROP TABLE cloud_usage');
      if (reason === 'stale') now--;
      const code = reason === 'limit_reached' ? 'CLOUD_BUDGET_REACHED' : 'CLOUD_USAGE_UNAVAILABLE';
      expect(() => admit('new')).toThrow(expect.objectContaining({ message: code, reason }));
      expect(() => ledger.reclaimChannelRun(id)).toThrow(code);
      expect(() => ledger.admit(channel)).toThrow(code);
      expect(ledger.promoteNext(owner)).toBeNull();
      expect(ledger.queuedSnapshot()[0]).toMatchObject({ runId: waiting.runId, budgetBlock: { code } });
      expect(ledger.getRun(id)?.state).toBe('interrupted');
      expect(ledger.countInFlight(owner)).toBe(1);
    });

  it.each(['reset', 'save'])('resumes a blocked queue exactly once on %s', action => {
    vi.useFakeTimers();
    try {
      const first = start('paid');
      start('busy');
      const head = admit('head').record;
      const resume = vi.fn((account: string) => ledger.promoteNext(account));
      ledger.setPromotionEligibility(() => true, resume);
      post('paid', 100000);
      ledger.transition(first, 'succeeded');
      expect(ledger.promoteNext(owner)).toBeNull();
      expect(ledger.promoteNext(owner)).toBeNull();
      expect(resume).not.toHaveBeenCalled();
      if (action === 'save') ledger.saveBudget(owner, 2);
      now += CLOUD_UNATTENDED_WINDOW_MS;
      vi.advanceTimersByTime(CLOUD_UNATTENDED_WINDOW_MS);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(ledger.getRun(head.runId)?.state).toBe('running');
      expect(ledger.queuedSnapshot()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps free usage known and explicit unlimited skips metering reads', () => {
    start('free');
    ledger.recordUsage('free', { provider: 'local', model: 'offline', inputTokens: 100, outputTokens: 100, source: 'estimated', timestamp: now });
    expect(db.prepare('SELECT cost_usd, fault FROM cloud_usage').get()).toEqual({ cost_usd: 0, fault: null });
    const second = start('other');
    ledger.transition(second, 'succeeded');
    ledger.saveBudget(owner, 0);
    db.exec('DROP TABLE cloud_usage');
    start('unlimited');
  });

  it('rejects non-zero estimated finalized usage on paid routes as incomplete', () => {
    const first = start('est-paid');
    ledger.recordUsage('est-paid', {
      provider: 'openai', model: 'gpt-4o', inputTokens: 8000, outputTokens: 2000, source: 'estimated', timestamp: now,
    });
    ledger.transition(first, 'succeeded');
    expect(() => admit('next')).toThrow(expect.objectContaining({ message: 'CLOUD_USAGE_UNAVAILABLE', reason: 'incomplete' }));
  });
});
