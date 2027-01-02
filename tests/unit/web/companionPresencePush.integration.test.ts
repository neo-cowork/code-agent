import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { CompanionPushOutbox } from '../../../src/host/services/companion/CompanionPushOutbox';
import type { CompanionPushDispatchResult } from '../../../src/shared/contract/companionPush';

vi.unmock('better-sqlite3');
vi.unmock('electron');

const epoch = 1_800_000_000_000;
const deviceId = 'sandbox-phone';
const scope = ['setup', 'boundary', 'approval', 'error', 'blocker', 'viewed', 'other', 'blurred', 'minimized'];
const sends: string[] = [];
let respond: () => Promise<CompanionPushDispatchResult>;
let dataDir: string;
let shutdown: (() => Promise<void>) | undefined;
let closeDatabase: (() => void) | undefined;
let restoreHandlers: (() => void) | undefined;

function advance(ms = 1) {
  vi.setSystemTime(Date.now() + ms);
}

async function boot() {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'presence-push-'));
  vi.useFakeTimers({ toFake: ['Date'], now: epoch });
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  vi.stubEnv('CODE_AGENT_SKIP_CLOUD_SESSION_LIST', '1');
  const keyPath = path.join(dataDir, 'unused.p8');
  vi.stubEnv('NEO_APNS_KEY_PATH', keyPath);
  vi.stubEnv('NEO_APNS_KEY_ID', 'dummy-key');
  vi.stubEnv('NEO_APNS_TEAM_ID', 'dummy-team');
  vi.stubEnv('NEO_APNS_BUNDLE_ID', 'test.invalid.presence');
  vi.stubEnv('NEO_APNS_ENV', 'sandbox');

  const { app } = await import('../../../src/host/platform');
  expect(app.getPath('userData')).toBe(dataDir);
  const { handlers } = await import('../../../src/host/platform/ipcRegistry');
  const previous = new Map(handlers);
  restoreHandlers = () => {
    handlers.clear();
    previous.forEach((value, key) => handlers.set(key, value));
  };
  const { getDatabase } = await import('../../../src/host/services/core/databaseService');
  const database = getDatabase();
  expect(database.getDbPath()).toBe(path.join(dataDir, 'code-agent.db'));
  closeDatabase = () => database.close();
  await database.initialize();
  const db = database.getDb()!;
  expect(db.name).toBe(database.getDbPath());
  const { DEFAULT_MODEL, DEFAULT_PROVIDER } = await import('../../../src/shared/constants/defaults');
  for (const id of scope) {
    database.createSession({
      id, title: id, createdAt: Date.now(), updatedAt: Date.now(),
      modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    });
  }

  const provider = await import('../../../src/host/services/companion/companionApnsProvider');
  const realFactory = provider.companionApnsOutboxTransport;
  vi.spyOn(provider, 'companionApnsOutboxTransport').mockImplementation((...args) => {
    const transport = realFactory(...args);
    expect(transport.apnsKeyPath).toBe(keyPath);
    expect(transport.send).toBeTypeOf('function');
    return {
      ...transport,
      send: async ({ payload }) => {
        sends.push(payload.routeToken);
        return respond();
      },
    };
  });
  const router = await import('../../../src/web/routes/companion');
  const mount = vi.spyOn(router, 'createCompanionRouter');
  const { CompanionPushOutbox } = await import('../../../src/host/services/companion/CompanionPushOutbox');
  const flush = vi.spyOn(CompanionPushOutbox.prototype, 'flush');
  const { createApp } = await import('../../../src/web/app');
  const { getApplicationRunRegistry } = await import('../../../src/host/app/applicationRunRegistry');
  createApp({
    handlers,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    runRegistry: getApplicationRunRegistry(),
    pendingLocalToolCalls: new Map(),
    pendingDevPermissions: new Map(),
    resolveCodeAgentDataDir: () => dataDir,
    getAppVersion: () => '0.0.0-test',
    getBuildInfo: () => null,
    getDurableRunRollout: () => ({
      policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
      ready: false,
    }),
    getDurableRunReadService: () => undefined,
    internalFeatures: {
      runtime: { isLoaded: () => false, loadedHash: () => undefined },
      registry: { getPlugin: () => undefined },
      pluginsDir: path.join(dataDir, 'plugins'),
    },
    registerCompanionShutdown: stop => { shutdown = stop; },
  });
  expect(shutdown).toBeTypeOf('function');
  expect(mount).toHaveBeenCalledTimes(1);
  const { gateway } = mount.mock.calls[0][0];
  gateway.registerDevice({ deviceId, scope, scopeEpoch: 1, credentialHash: 'synthetic', revokedAt: null });
  const { registerNotificationHandlers } = await import('../../../src/host/ipc/notification.ipc');
  const { IPC_DOMAINS } = await import('../../../src/shared/ipc');
  const { desktopPresence } = await import('../../../src/host/services/companion/desktopPresence');
  registerNotificationHandlers();
  const notification = handlers.get(IPC_DOMAINS.NOTIFICATION)!;
  async function report(visible: boolean, focused: boolean, lastInputAt = Date.now(), viewingSessionId?: string) {
    const payload = { visible, focused, lastInputAt, ...(viewingSessionId ? { viewingSessionId } : {}) };
    expect(await notification(null, { action: 'reportPresence', payload })).toEqual({ success: true, data: null });
    console.info('reportPresence', JSON.stringify({ ...payload, lastInputAt: lastInputAt - epoch,
      at: Date.now() - epoch, viewed: viewingSessionId ? desktopPresence.lastViewedAt(viewingSessionId) === Date.now() : undefined }));
  }

  const ids = new Set<string>();
  let outbox: CompanionPushOutbox;
  function publish(sessionId: string, kind = 'agent_complete', payload: Record<string, unknown> = {}) {
    const index = flush.mock.calls.length;
    const { eventId } = gateway.publish(sessionId, kind, payload);
    expect(ids.has(eventId)).toBe(false);
    ids.add(eventId);
    expect(db.prepare('SELECT session_id, kind, created_at FROM companion_events WHERE event_id = ?').get(eventId))
      .toEqual({ session_id: sessionId, kind, created_at: Date.now() });
    expect(flush.mock.calls.length).toBe(index + 1);
    const receiver = flush.mock.contexts[index] as CompanionPushOutbox;
    expect(receiver).toBeInstanceOf(CompanionPushOutbox);
    outbox ??= receiver;
    expect(receiver === outbox).toBe(true);
    const done = flush.mock.results[index].value as Promise<void>;
    expect(done).toBeInstanceOf(Promise);

    function read() {
      const rows = db.prepare('SELECT device_id, kind, state, attempts, route_token FROM companion_push_outbox WHERE event_id = ?')
        .all(eventId) as { device_id: string; kind: string; state: string; attempts: number; route_token: string }[];
      expect(rows.length).toBeLessThanOrEqual(1);
      const row = rows[0];
      if (row) {
        expect(row.device_id).toBe(deviceId);
        expect(row.kind).toBe(kind);
      }
      const result = { state: row?.state ?? 'absent', attempts: row?.attempts ?? 0,
        calls: sends.filter(route => route === row?.route_token).length };
      console.info('push', JSON.stringify({ eventId, sessionId, kind, at: Date.now() - epoch, ...result, total: sends.length }));
      return result;
    }
    return { done, read };
  }
  const setup = publish('setup', 'message', { role: 'user' });
  await setup.done;
  expect(setup.read()).toEqual(absent);
  expect(sends).toHaveLength(0);
  const registration = { provider: 'apns', environment: 'sandbox' };
  expect(outbox!.register(deviceId, { ...registration, token: 'ab'.repeat(32) })).toEqual({ kind: 'registered', ...registration });
  for (const id of scope) expect(gateway.canAccessSession(deviceId, id)).toBe(true);
  return { publish, report, desktopPresence, outbox: outbox! };
}

const absent = { state: 'absent', attempts: 0, calls: 0 };
const sent = { state: 'sent', attempts: 1, calls: 1 };
let fixture: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { fixture = await boot(); }, 60_000);
beforeEach(() => {
  advance();
  sends.length = 0;
  respond = async () => ({ accepted: true });
});
afterAll(async () => {
  try {
    await shutdown?.();
  } finally {
    try {
      closeDatabase?.();
    } finally {
      restoreHandlers?.();
      vi.restoreAllMocks();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

it('active desktop suppresses completion', async () => {
  const { report, publish } = fixture;
  const input = Date.now();
  const results = [];
  for (const age of [0, 45_000, 45_001]) {
    vi.setSystemTime(input + age);
    await report(true, true, input);
    const event = publish('boundary');
    await event.done;
    results.push({ age, ...event.read(), total: sends.length });
  }
  expect(results).toEqual([
    { age: 0, ...absent, total: 0 },
    { age: 45_000, ...absent, total: 0 },
    { age: 45_001, ...sent, total: 1 },
  ]);
});

it('keeps urgent alerts while active', async () => {
  await fixture.report(true, true);
  const approval = fixture.publish('approval', 'approval', { status: 'pending' });
  await approval.done;
  advance();
  const error = fixture.publish('error', 'error');
  await error.done;
  expect([approval.read(), error.read()]).toEqual([sent, sent]);
  expect(sends).toHaveLength(2);
});

it('skips only the session viewed while queued behind an error', async () => {
  const { report, publish, desktopPresence } = fixture;
  await report(false, false);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  respond = async () => {
    started.resolve();
    await release.promise;
    return { accepted: true };
  };
  const blocker = publish('blocker', 'error');
  const completions: ReturnType<typeof publish>[] = [];
  try {
    await Promise.race([started.promise, blocker.done.then(() => { throw new Error('No error send'); })]);
    for (const id of ['viewed', 'other']) {
      advance();
      completions.push(publish(id));
    }
    for (const event of completions) expect(event.read()).toEqual({ state: 'pending', attempts: 0, calls: 0 });
    advance();
    await report(true, true, Date.now(), 'viewed');
    expect(desktopPresence.lastViewedAt('viewed')).toBe(Date.now());
  } finally {
    release.resolve();
    await Promise.all([blocker.done, ...completions.map(event => event.done)]);
  }
  expect(blocker.read()).toEqual(sent);
  expect(completions[0].read()).toEqual({ state: 'skipped', attempts: 1, calls: 0 });
  expect(completions[1].read()).toEqual(sent);
  expect(sends).toHaveLength(2);
});

it.each([
  { id: 'blurred', visible: true, focused: false },
  { id: 'minimized', visible: false, focused: true },
])('retries after a $id heartbeat during backoff', async ({ id, visible, focused }) => {
  const { report, publish, desktopPresence, outbox } = fixture;
  await report(false, false);
  respond = async () => sends.length === 1
    ? { accepted: false, code: 'PROVIDER_RETRY', retryAfterMs: 5000 }
    : { accepted: true };
  const event = publish(id);
  await event.done;
  const waiting = { state: 'pending', attempts: 1, calls: 1 };
  expect(event.read()).toEqual(waiting);
  expect(sends).toHaveLength(1);
  expect(desktopPresence.lastViewedAt(id)).toBeNull();
  advance(2500);
  await report(visible, focused, Date.now(), id);
  expect(desktopPresence.lastViewedAt(id)).toBeNull();
  advance(2499);
  await outbox.flush();
  expect(event.read()).toEqual(waiting);
  expect(sends).toHaveLength(1);
  advance();
  await outbox.flush();
  expect(event.read()).toEqual({ state: 'sent', attempts: 2, calls: 2 });
  expect(sends).toHaveLength(2);
});
