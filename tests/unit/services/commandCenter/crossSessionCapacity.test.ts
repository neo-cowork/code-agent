import { expect, it, vi } from 'vitest';
import { SessionTaskConcurrencyPool, SessionTaskSlotLedger } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';

it('starts an unrelated queued session once when the shared pool frees up', async () => {
  const pool = new SessionTaskConcurrencyPool();
  const notify = vi.fn();
  const ledger = new SessionTaskSlotLedger('b', pool, { onCapacityAvailable: notify });
  try {
    for (let i = 0; i < pool.globalLimit; i++) pool.acquire('a' + i);
    const input = { sessionId: 'b', workItemId: 'b', submissionKey: 'b', laneKey: 'b' };
    expect(ledger.admit(input, { queueWhenFull: true }).outcome).toBe('queued');
    pool.release('a0');
    pool.release('a0');
    await Promise.resolve();
    expect(notify).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ status: 'running', workItemId: 'b' })]);
    expect(pool.runningCount()).toBe(pool.globalLimit);
  } finally {
    ledger.dispose();
  }
});
