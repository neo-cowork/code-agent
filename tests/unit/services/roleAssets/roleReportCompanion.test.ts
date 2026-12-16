import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createApp } from '../../../../src/web/app';
import * as agent from '../../../../src/web/routes/agent';
import * as provider from '../../../../src/host/services/companion/companionApnsProvider';
import { CompanionGateway } from '../../../../src/host/services/companion/CompanionGateway';
import { CompanionPushOutbox, loadPushWrapKeySync } from '../../../../src/host/services/companion/CompanionPushOutbox';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { beginReportRouting, installReportDelivery, settleReport } from '../../../../src/host/services/roleAssets/roleReportRouting';
import { reportHarness } from './reportHarness';

vi.unmock('better-sqlite3');
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => db, getSession: (id: string) => ({ id, title: 'Brief' }) }),
}));
let db: Database.Database;

it('createApp holds early completion and suppresses late duplicate for Telegram, ordinary completion reaches APNS', async () => {
  db = new Database(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const send = vi.fn(async () => ({ accepted: true as const }));
  vi.spyOn(provider, 'companionApnsOutboxTransport').mockReturnValue({ apnsKeyPath: join(dir, 'stub.p8'), send });
  const router = vi.spyOn(agent, 'createAgentRouter');
  let stop: (() => Promise<void>) | undefined;
  try {
    const h = await reportHarness(db);
    h.enable();
    createApp({
      handlers: new Map(), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, runRegistry: new RunRegistry(),
      pendingLocalToolCalls: new Map(), pendingDevPermissions: new Map(), resolveCodeAgentDataDir: () => dir,
      registerCompanionShutdown: fn => { stop = fn; },
      getAppVersion: () => 'test', getBuildInfo: () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
      getDurableRunReadService: () => undefined,
      internalFeatures: {
        runtime: { isLoaded: () => false, loadedHash: () => undefined },
        registry: { getPlugin: () => undefined }, pluginsDir: join(dir, 'plugins'),
      },
    });
    const gateway = new CompanionGateway(db, {});
    gateway.registerDevice({ deviceId: 'device', credentialHash: 'fixture', scopeEpoch: 1, scope: ['report', 'ordinary'], revokedAt: null });
    const push = new CompanionPushOutbox(db, gateway, { wrapKey: loadPushWrapKeySync(dir) });
    expect(push.register('device', { provider: 'apns', token: 'device-token-aaaaaaaa', environment: 'production' }).kind).toBe('registered');
    const publish = router.mock.calls[0][0].publishCompanionEvent;
    const finish = beginReportRouting('report', 'editor');
    publish?.('report', 'agent_complete', { event: {} });
    expect(push.rowsFor('device')).toEqual([]);
    settleReport('editor', 'report', 'report', 'Full brief.\n<decision>report</decision>');
    finish();
    publish?.('report', 'agent_complete', { event: {} });
    expect(push.rowsFor('device')).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    publish?.('ordinary', 'agent_complete', { event: {} });
    await vi.waitFor(() => expect(db.prepare('SELECT session_id,state FROM companion_push_outbox').all()).toEqual([{ session_id: 'ordinary', state: 'sent' }]));
    expect(send).toHaveBeenCalledTimes(1);
    publish?.('report', 'run_started', { runId: 'next', event: {} });
    publish?.('report', 'agent_complete', { runId: 'next', event: {} });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  } finally {
    await stop?.();
    installReportDelivery();
    vi.restoreAllMocks();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
