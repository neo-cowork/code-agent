import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applySchema } from '../../../src/host/services/core/database/schema';
import { createCloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { CloudQueueSchemas } from '../../../src/shared/ipc/schemas/cloudQueue';

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof applySchema>[1];

const MINUTE = 60_000;

function request(sessionId: string, clientMessageId?: string) {
  return {
    sessionId,
    trigger: 'manual' as const,
    requestJson: JSON.stringify({ prompt: `work ${sessionId}`, sessionId }),
    clientMessageId,
  };
}

describe('CloudRunLedger queue ETA derivation (ADR-087 §7)', () => {
  let db: BetterSqlite3.Database;
  let now: number;
  let accountId: string;

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, logger);
    now = 1_800_000_000_000;
    accountId = 'acct_eta';
  });

  afterEach(() => {
    if (db.open) db.close();
  });

  function makeLedger() {
    return createCloudRunLedger({
      db,
      clock: () => now,
      accountResolver: () => accountId,
    });
  }

  function recordCompletedRun(
    ledger: ReturnType<typeof makeLedger>,
    sessionId: string,
    durationMs: number,
    options?: { viaQueue?: boolean; finalState?: 'succeeded' | 'failed' | 'cancelled' },
  ) {
    if (options?.viaQueue) {
      const run = ledger.createRun({ sessionId, trigger: 'manual' });
      now += 10_000;
      ledger.transition(run.runId, 'running');
      now += durationMs;
      ledger.transition(run.runId, options.finalState ?? 'succeeded');
      return run.runId;
    }
    const admitted = ledger.admit(request(sessionId));
    expect(admitted.record.state).toBe('running');
    now += durationMs;
    ledger.transition(admitted.record.runId, options?.finalState ?? 'succeeded');
    return admitted.record.runId;
  }

  it('omits estimatedStartAt when fewer than 3 succeeded runs exist, then derives from median at 3+', () => {
    const ledger = makeLedger();

    // 2 succeeded runs -> still under 3 samples -> omitted
    recordCompletedRun(ledger, 'hist_1', 6 * MINUTE);
    recordCompletedRun(ledger, 'hist_2', 10 * MINUTE, { viaQueue: true });
    // Failed runs must not count as succeeded samples
    recordCompletedRun(ledger, 'hist_failed', 2 * MINUTE, { finalState: 'failed' });

    const r1 = ledger.admit(request('run_1'));
    now += MINUTE;
    const r2 = ledger.admit(request('run_2'));
    now += MINUTE;
    const q1 = ledger.admit(request('queued_1'));

    expect(q1.position).toEqual({ queuePosition: 1, ahead: 0 });
    expect('estimatedStartAt' in q1.position!).toBe(false);
    const snapBefore = ledger.queuedSnapshot();
    expect(snapBefore).toHaveLength(1);
    expect('estimatedStartAt' in snapBefore[0]).toBe(false);
    const responseSchema = CloudQueueSchemas.REQUEST.response;
    if (!responseSchema) throw new Error('Expected CloudQueueSchemas.REQUEST.response');
    expect(responseSchema.parse({ success: true, data: snapBefore }).success).toBe(true);

    // Finish r1 as 3rd succeeded run (duration = 14m; samples = [6m, 10m, 14m] -> median = 10m)
    now = r1.record.createdAt + 14 * MINUTE;
    ledger.transition(r1.record.runId, 'succeeded');
    // r2 started at r1.createdAt + 1m, so r2 expected end = r1.createdAt + 11m <= now -> settle r2 too, then test fresh pair
    ledger.transition(r2.record.runId, 'cancelled');
    ledger.transition(q1.record.runId, 'cancelled');

    const startA = now;
    ledger.admit(request('live_a'));
    now += 2 * MINUTE;
    const startB = now;
    ledger.admit(request('live_b'));
    now += MINUTE;
    const queuedFirst = ledger.admit(request('q_first'));
    const queuedSecond = ledger.admit(request('q_second'));
    const queuedThird = ledger.admit(request('q_third'));

    const median = 10 * MINUTE;
    expect(queuedFirst.position).toEqual({
      queuePosition: 1,
      ahead: 0,
      estimatedStartAt: startA + median,
    });
    expect(queuedSecond.position).toEqual({
      queuePosition: 2,
      ahead: 1,
      estimatedStartAt: startB + median,
    });
    expect(queuedThird.position).toEqual({
      queuePosition: 3,
      ahead: 2,
      estimatedStartAt: startA + 2 * median,
    });

    const snapshot = ledger.queuedSnapshot();
    expect(snapshot.map((row) => ({
      sessionId: row.sessionId,
      queuePosition: row.queuePosition,
      ahead: row.ahead,
      estimatedStartAt: row.estimatedStartAt,
    }))).toEqual([
      { sessionId: 'q_first', queuePosition: 1, ahead: 0, estimatedStartAt: startA + median },
      { sessionId: 'q_second', queuePosition: 2, ahead: 1, estimatedStartAt: startB + median },
      { sessionId: 'q_third', queuePosition: 3, ahead: 2, estimatedStartAt: startA + 2 * median },
    ]);
    expect(responseSchema.parse({ success: true, data: snapshot }).success).toBe(true);
    expect(ledger.readRun(queuedFirst.record.runId)?.position?.estimatedStartAt).toBe(startA + median);
  });

  it('uses only the account latest 20 succeeded runs for the median and isolates accounts', () => {
    const ledger = makeLedger();
    // 5 old slow runs (60m) followed by 20 recent fast runs (4m) -> latest 20 are all 4m
    for (let i = 0; i < 5; i++) {
      recordCompletedRun(ledger, `old_${i}`, 60 * MINUTE);
    }
    for (let i = 0; i < 20; i++) {
      recordCompletedRun(ledger, `recent_${i}`, 4 * MINUTE);
    }
    // Another account has no history
    accountId = 'acct_other';
    const otherStart = now;
    ledger.admit(request('other_1'));
    ledger.admit(request('other_2'));
    const otherQueued = ledger.admit(request('other_q'));
    expect('estimatedStartAt' in otherQueued.position!).toBe(false);

    // Original account gets median = 4m
    accountId = 'acct_eta';
    const start1 = now;
    ledger.admit(request('live_1'));
    now += MINUTE;
    ledger.admit(request('live_2'));
    now += 10_000;
    const queued = ledger.admit(request('q_1'));
    expect(start1).toBe(otherStart);
    expect(queued.position?.estimatedStartAt).toBe(start1 + 4 * MINUTE);
  });

  it('omits for all queued rows when any in-flight row is waiting-approval or waiting-reconnect', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    const runA = ledger.admit(request('sess_a'));
    now += MINUTE;
    ledger.admit(request('sess_b'));
    now += MINUTE;
    const q1 = ledger.admit(request('sess_c'));
    expect(q1.position?.estimatedStartAt).toBe(runA.record.createdAt + 10 * MINUTE);

    // Park runA in waiting-approval -> omit for all queued rows
    ledger.transition(runA.record.runId, 'waiting-approval');
    expect('estimatedStartAt' in ledger.queuedSnapshot()[0]).toBe(false);
    expect('estimatedStartAt' in ledger.readRun(q1.record.runId)!.position!).toBe(false);

    // Resume back to running -> uses first-running time (runA.createdAt), not resume time
    now += MINUTE;
    ledger.transition(runA.record.runId, 'running');
    expect(ledger.queuedSnapshot()[0].estimatedStartAt).toBe(runA.record.createdAt + 10 * MINUTE);

    // waiting-reconnect -> omit again
    ledger.transition(runA.record.runId, 'waiting-reconnect');
    expect('estimatedStartAt' in ledger.queuedSnapshot()[0]).toBe(false);
  });

  it('omits for all queued rows when any running row has overrun firstRunningAt + median', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    const runA = ledger.admit(request('sess_a'));
    now += 2 * MINUTE;
    ledger.admit(request('sess_b'));
    now += MINUTE;
    ledger.admit(request('sess_c'));

    expect(ledger.queuedSnapshot()[0].estimatedStartAt).toBe(runA.record.createdAt + 10 * MINUTE);

    // Advance clock to exact overrun boundary (firstRunningAt + median === now)
    now = runA.record.createdAt + 10 * MINUTE;
    expect('estimatedStartAt' in ledger.queuedSnapshot()[0]).toBe(false);

    // Past boundary
    now += MINUTE;
    expect('estimatedStartAt' in ledger.queuedSnapshot()[0]).toBe(false);
  });

  it('respects same-session serialization when a queued row waits behind its own running run', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    // Case 1: Only 1 running run on sess_same (slot 2 is free), queued row on sess_same still waits for sess_same to finish
    const solo = ledger.admit(request('sess_same'));
    now += MINUTE;
    const sameQueued = ledger.admit(request('sess_same'));
    expect(sameQueued.record.state).toBe('queued');
    expect(sameQueued.position).toEqual({
      queuePosition: 1,
      ahead: 0,
      estimatedStartAt: solo.record.createdAt + 10 * MINUTE,
    });

    // Case 2: Fill slot 2 with sess_fast (ends later), then queue sess_other behind sess_same
    // Actually make sess_a start LATER than sess_b so sess_b frees first:
    ledger.transition(solo.record.runId, 'cancelled');
    ledger.transition(sameQueued.record.runId, 'cancelled');

    const runEarlier = ledger.admit(request('sess_earlier')); // ends at t0 + 10m
    now += 3 * MINUTE;
    const runLater = ledger.admit(request('sess_later')); // ends at t0 + 13m
    now += MINUTE;
    const blockedHead = ledger.admit(request('sess_later')); // #1 in queue, blocked by runLater until t0 + 13m
    const unblockedSecond = ledger.admit(request('sess_other')); // #2 in queue, can take runEarlier's slot at t0 + 10m

    const snap = ledger.queuedSnapshot();
    expect(snap).toEqual([
      {
        sessionId: 'sess_later',
        runId: blockedHead.record.runId,
        queuePosition: 1,
        ahead: 0,
        estimatedStartAt: runLater.record.createdAt + 10 * MINUTE,
      },
      {
        sessionId: 'sess_other',
        runId: unblockedSecond.record.runId,
        queuePosition: 2,
        ahead: 1,
        estimatedStartAt: runEarlier.record.createdAt + 10 * MINUTE,
      },
    ]);
  });

  it('updates expected start time earlier when a run ahead finishes early and promotes the next queued row', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    const runD = ledger.admit(request('sess_d')); // started t0, expected end t0 + 10m
    now += 2 * MINUTE;
    const runC = ledger.admit(request('sess_c')); // started t0 + 2m, expected end t0 + 12m
    now += MINUTE;
    const runB = ledger.admit(request('sess_b')); // queued #1 -> t0 + 10m
    const runE = ledger.admit(request('sess_e')); // queued #2 -> t0 + 12m

    const before = ledger.queuedSnapshot();
    expect(before.find((r) => r.runId === runB.record.runId)?.estimatedStartAt).toBe(runD.record.createdAt + 10 * MINUTE);
    expect(before.find((r) => r.runId === runE.record.runId)?.estimatedStartAt).toBe(runC.record.createdAt + 10 * MINUTE);

    // Run C ends early (cancelled or succeeded after 3m -> median of [3m, 10m, 10m, 10m] stays 10m), B is promoted
    now += MINUTE; // t0 + 4m
    ledger.transition(runC.record.runId, 'succeeded');
    const promoted = ledger.promoteNext(accountId);
    expect(promoted?.runId).toBe(runB.record.runId);

    const after = ledger.queuedSnapshot();
    expect(after).toEqual([
      {
        sessionId: 'sess_e',
        runId: runE.record.runId,
        queuePosition: 1,
        ahead: 0,
        estimatedStartAt: runD.record.createdAt + 10 * MINUTE,
      },
    ]);
    // E moved earlier from t0 + 12m to t0 + 10m
    expect(after[0].estimatedStartAt!).toBeLessThan(before.find((r) => r.runId === runE.record.runId)!.estimatedStartAt!);
  });

  it('uses the latest non-pause running entry for deferred and reclaimed channel runs', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    // Channel run admitted directly into running at T0, deferred to queued, then promoted at T2 (> T0 + 10m)
    const chDeferred = ledger.admit({
      sessionId: 'sess_ch_defer',
      trigger: 'channel',
      requestJson: JSON.stringify({ prompt: 'channel msg' }),
      channelDeliveryId: 'delivery_defer_1',
    });
    expect(chDeferred.record.state).toBe('running');
    now += MINUTE;
    ledger.deferUnstartedChannelRun(chDeferred.record.runId);
    // Advance well past T0 + 10m before the channel run actually starts running
    now += 15 * MINUTE;
    const deferredRealStart = now;
    const promoted = ledger.promoteNext(accountId);
    expect(promoted?.runId).toBe(chDeferred.record.runId);

    // Channel run admitted directly into running at T_reclaim0, interrupted, then reclaimed into running at T_reclaim2
    const chReclaimed = ledger.admit({
      sessionId: 'sess_ch_reclaim',
      trigger: 'channel',
      requestJson: JSON.stringify({ prompt: 'channel reclaim' }),
      channelDeliveryId: 'delivery_reclaim_1',
    });
    now += MINUTE;
    ledger.transition(chReclaimed.record.runId, 'interrupted');
    now += MINUTE;
    const reclaimedRealStart = now;
    const reclaimed = ledger.reclaimChannelRun(chReclaimed.record.runId);
    expect(reclaimed?.state).toBe('running');

    now += MINUTE;
    const q1 = ledger.admit(request('sess_after_channel'));
    const q2 = ledger.admit(request('sess_after_channel_2'));

    // Neither deferred nor reclaimed run is treated as overrun from T0; both anchor at their real start
    expect(q1.position?.estimatedStartAt).toBe(deferredRealStart + 10 * MINUTE);
    expect(q2.position?.estimatedStartAt).toBe(reclaimedRealStart + 10 * MINUTE);
  });

  it('skips unpromotable queued channel rows so downstream user runs get the actual slot time', () => {
    const ledger = makeLedger();
    recordCompletedRun(ledger, 'h1', 10 * MINUTE);
    recordCompletedRun(ledger, 'h2', 10 * MINUTE);
    recordCompletedRun(ledger, 'h3', 10 * MINUTE);

    let channelReady = false;
    ledger.setPromotionEligibility((record) => record.trigger !== 'channel' || channelReady);

    const run1Start = now;
    ledger.admit(request('sess_live_1'));
    now += 2 * MINUTE;
    const run2Start = now;
    ledger.admit(request('sess_live_2'));
    now += MINUTE;

    const blockedChannel = ledger.admit({
      sessionId: 'sess_channel',
      trigger: 'channel',
      requestJson: JSON.stringify({ prompt: 'channel queued' }),
      channelDeliveryId: 'delivery_unready_1',
    });
    const userRun = ledger.admit(request('sess_user'));
    const sameChannelSession = ledger.admit(request('sess_channel'));

    // Channel callback not ready: channel row omitted, user run gets run1Start + 10m (not +20m), same-session row omitted
    const snapUnready = ledger.queuedSnapshot();
    const chRow = snapUnready.find((r) => r.runId === blockedChannel.record.runId)!;
    const userRow = snapUnready.find((r) => r.runId === userRun.record.runId)!;
    const sameSessionRow = snapUnready.find((r) => r.runId === sameChannelSession.record.runId)!;
    expect('estimatedStartAt' in chRow).toBe(false);
    expect(userRow.estimatedStartAt).toBe(run1Start + 10 * MINUTE);
    expect('estimatedStartAt' in sameSessionRow).toBe(false);

    // Once channel callback is ready, channel row takes run1Start + 10m, user takes run2Start + 10m, same-session takes run1Start + 20m
    channelReady = true;
    const snapReady = ledger.queuedSnapshot();
    expect(snapReady.find((r) => r.runId === blockedChannel.record.runId)?.estimatedStartAt).toBe(run1Start + 10 * MINUTE);
    expect(snapReady.find((r) => r.runId === userRun.record.runId)?.estimatedStartAt).toBe(run2Start + 10 * MINUTE);
    expect(snapReady.find((r) => r.runId === sameChannelSession.record.runId)?.estimatedStartAt).toBe(run1Start + 20 * MINUTE);
  });
});
