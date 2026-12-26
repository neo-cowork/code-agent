import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const os = vi.hoisted(() => ({
  status: () => 0 as number,
  scripts: [] as string[],
  opens: [] as string[][],
  messages: [] as { id: number; arrived: string }[],
  failWideRead: false,
  fault: false,
}));

vi.mock('child_process', async (original) => ({
  ...await original<typeof import('child_process')>(),
  execFile(cmd: string, args: string[], _options: object, done: (error: Error | null, result?: { stdout: string; stderr: string }) => void) {
    if (cmd === '/usr/bin/open') {
      os.opens.push(args);
      done(null);
    } else if (cmd === 'osascript') {
      const script = args.join('\n');
      os.scripts.push(script);
      const scan = /set scanLimit to (\d+)/.exec(script);
      if (scan?.[1] === '100' && os.failWideRead) {
        done(new Error('wide read failed'));
        return {};
      }
      const stdout = scan
        ? os.messages.slice(0, Number(scan[1])).map(({ id, arrived }) => `${id}|Subject ${id}|Test sender|${arrived}|false`).join('\n')
        : 'Test account';
      done(null, { stdout, stderr: '' });
    } else {
      done(new Error(`unexpected command: ${cmd}`));
    }
    return {};
  },
}));

vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (original) => ({
  ...await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>(),
  resolveShellBridgeClientFromEnv: () => ({
    async post(path: string, body: unknown) {
      expect(path).toBe('/v1/passive/automation');
      expect(body).toEqual({ targetBundleId: 'com.apple.mail' });
      return { code: os.status() };
    },
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'en' } }) }),
}));
vi.mock('../../../src/host/services/infra/devFaultLoader', async (original) => ({
  ...await original<typeof import('../../../src/host/services/infra/devFaultLoader')>(),
  isAutomationDenialOverridden: (id: string) => os.fault && id === 'mail',
}));

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
const data = vi.hoisted(() => ({ db: null as import('better-sqlite3').Database | null }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => data.db }),
}));

import { createLogger } from '../../../src/host/services/infra/logger';
import { applyCronEventDecisionsSchema } from '../../../src/host/services/core/database/schemaCronEventDecisions';
import { CronEventTrigger, type CronEventChannelSource } from '../../../src/host/cron/cronEventTrigger';
import { createDefaultMailReader } from '../../../src/host/cron/cronMailPoller';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { CRON_EVENT_TRIGGER as limits } from '../../../src/shared/constants/cronEventTrigger';

const now = Date.UTC(2026, 0, 1, 12);
const job: CronJobDefinition = {
  id: 'mail-job', name: 'Summarize new mail', runsOn: 'local', enabled: true, scheduleType: 'event',
  schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: 'Test account', eventName: 'message' },
  action: { type: 'agent', agentType: 'default', prompt: 'Summarize new Mail' },
  createdAt: now, updatedAt: now,
};
const active: CronEventTrigger[] = [];
const advance = vi.advanceTimersByTimeAsync;
const cycle = () => advance(limits.DEFAULT_POLL_INTERVAL_SEC * 1_000);
const addMessage = (id: number, when: number) => {
  const local = when - new Date(when).getTimezoneOffset() * 60_000;
  os.messages.unshift({ id, arrived: new Date(local).toISOString().slice(0, 19) });
};
const watermark = () => data.db?.prepare('SELECT seen_keys FROM cron_mail_watermarks WHERE job_id = ?').pluck().get(job.id);

function start() {
  const received: string[] = [];
  const trigger = new CronEventTrigger({
    host: {
      getJobDefinitions: () => [job],
      isJobInFlight: () => false,
      executeEventJob: async (_job, run) => {
        expect(run.eventIds).toBeDefined();
        if (run.eventIds) received.push(...run.eventIds);
      },
    },
    channelSource: new EventEmitter() as unknown as CronEventChannelSource,
    now: Date.now,
  });
  active.push(trigger);
  trigger.start();
  return { trigger, received, issue: () => trigger.getMailSourceIssue(job.id) };
}

const platform = process.platform;
beforeEach(() => {
  // Load the actual host's SQLite binding before simulating macOS for Mail.
  data.db = new Database(':memory:');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.useFakeTimers();
  vi.setSystemTime(now);
  os.status = () => 0;
  os.opens = [];
  os.scripts = [];
  os.messages = [];
  os.fault = false;
  os.failWideRead = false;
  resetMailConnectorReadiness();
  getConnectorRegistry().register(mailConnector);
  data.db.exec("CREATE TABLE cron_jobs (id TEXT PRIMARY KEY, schedule_type TEXT); INSERT INTO cron_jobs VALUES ('mail-job', 'event');");
  applyCronEventDecisionsSchema(data.db, createLogger('CronMailAccessTest'));
});

afterEach(() => {
  for (const trigger of active.splice(0)) trigger.dispose();
  getConnectorRegistry().unregister('mail');
  data.db?.close();
  data.db = null;
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', { value: platform });
  vi.restoreAllMocks();
});

const key = (id: number) => `Test account|INBOX|${id}`;

describe('CronEventTrigger background Mail permission', () => {
  it.each([
    [-1744, 'authorization-pending', false], [-1744, 'authorization-pending', true],
    [-1743, 'not-authorized', false], [-1743, 'not-authorized', true],
  ] as const)('① permission %i is quiet for 5 cycles (issue %s, cached ready %s)', async (status, issue, cachedReady) => {
    if (cachedReady) await mailConnector.execute('probe_access', {});
    expect(mailConnector.getCachedStatus?.().readiness).toBe(cachedReady ? 'ready' : 'unchecked');
    os.scripts = [];
    os.status = () => status;
    const poll = start();
    for (let n = 0; n < 5; n++) {
      await cycle();
      expect(os.scripts).toHaveLength(0);
      expect(poll.issue()).toBe(issue);
    }
    expect(watermark()).toBeUndefined();
    expect(os.opens).toEqual([]);
    await expect(createDefaultMailReader().readMessage('Test account', 'INBOX', 1)).rejects.toMatchObject({ cause: issue });
    expect(os.scripts).toHaveLength(0);
  });

  it('② opens a closed target without focus when there is no known refusal and uses the new answer', async () => {
    // Establish a fresh positive answer before closing (a process may have seen denial for a previous job).
    await createDefaultMailReader().listMessages('Test account', 'INBOX', 25);
    os.scripts = [];
    os.status = () => os.opens.length === 0 ? -600 : -1744;
    const poll = start();
    await cycle();
    expect(os.opens).toEqual([['-g', '-j', '-b', 'com.apple.mail']]);
    expect(poll.issue()).toBe('authorization-pending');
    expect(os.scripts).toEqual([]);
  });

  it.each([-1744, -1743])('② retains permission %i while Mail is closed, and does not run scripts on a failed passive read', async (status) => {
    os.status = () => status;
    const poll = start();
    await cycle();
    const issue = poll.issue();
    expect(issue).toBeDefined();
    os.status = () => -600;
    await cycle();
    expect(poll.issue()).toBe(issue);
    expect(os.opens).toEqual([]);
    os.status = () => { throw new Error('bridge down'); };
    await cycle();
    expect(os.scripts).toEqual([]);
    expect(poll.issue()).toBe(issue);
  });

  it('uses the Dev fault as a denial even when the system reports a grant', async () => {
    os.fault = true;
    const poll = start();
    await cycle();
    expect(os.scripts).toEqual([]);
    expect(poll.issue()).toBe('not-authorized');
  });

  it.each([true, false])('③ recovers with stored watermark=%s across restart and drains more than 25 waiting messages exactly once', async (seeded) => {
    addMessage(1, now - 1_000);
    const first = start();
    if (seeded) {
      await cycle();
      expect(watermark()).toBe(JSON.stringify([key(1)]));
    }
    os.status = () => -1744;
    await cycle();
    expect(first.issue()).toBe('authorization-pending');
    for (let id = 2; id <= 32; id++) addMessage(id, Date.now());
    expect(first.received).toEqual([]);
    first.trigger.dispose();

    const restarted = start();
    // Prove the process-local issue returns while still paused. Recovery also
    // works if Mail has already been allowed when the new trigger first polls.
    if (seeded) {
      await cycle();
      expect(restarted.issue()).toBe('authorization-pending');
    }
    os.status = () => 0;
    await advance(limits.MAIL_POLL_TICK_MS);
    if (seeded) await cycle();
    expect(restarted.issue()).toBeUndefined();
    expect(os.scripts.some((script) => script.includes('set scanLimit to 100'))).toBe(true);
    await cycle();
    await cycle();
    expect(restarted.received).toEqual(Array.from({ length: 31 }, (_, i) => key(32 - i)));
    expect(JSON.parse(String(watermark()))).toHaveLength(32);
    expect(data.db?.prepare('SELECT COUNT(*) FROM cron_mail_permission_catchup').pluck().get()).toBe(0);
  });

  it('never triggers historical mail outside the initial seed when a wider read expands a stored watermark', async () => {
    for (let id = 1; id <= 100; id++) addMessage(id, now - 1_000);
    const poll = start();
    await cycle();
    expect(JSON.parse(String(watermark()))).toHaveLength(25);
    os.status = () => -1744;
    await cycle();
    expect(poll.issue()).toBe('authorization-pending');
    addMessage(101, Date.now());
    os.status = () => 0;
    await cycle();
    await cycle();
    expect(poll.received).toEqual([key(101)]);
  });

  it('resumes draining a wide catch-up after quitting with more than a normal scan still pending', async () => {
    const first = start();
    os.status = () => -1744;
    await cycle();
    for (let id = 1; id <= 60; id++) addMessage(id, Date.now());
    os.status = () => 0;
    await advance(limits.MAIL_POLL_TICK_MS + limits.DEFAULT_BATCH_WINDOW_SEC * 1_000);
    expect(first.received).toHaveLength(limits.MAX_EVENTS_PER_RUN);
    first.trigger.dispose();

    const restarted = start();
    for (let n = 0; n < 4; n++) await cycle();
    const all = [...first.received, ...restarted.received];
    expect(all).toHaveLength(60);
    expect(new Set(all)).toEqual(new Set(Array.from({ length: 60 }, (_, i) => key(i + 1))));
    expect(data.db?.prepare('SELECT COUNT(*) FROM cron_mail_permission_catchup').pluck().get()).toBe(0);
  });

  it('logs a cut-short catch-up and retries with the normal limit while still using createdAt', async () => {
    addMessage(1, now - 1_000);
    addMessage(2, now + 1_000);
    os.status = () => -1744;
    const poll = start();
    await cycle();
    os.status = () => 0;
    os.failWideRead = true;
    await cycle();
    expect(poll.issue()).toBe('authorization-pending');
    expect(os.scripts.filter((script) => script.includes('set scanLimit to 100'))).toHaveLength(1);
    expect(watermark()).toBeUndefined();
    await cycle();
    expect(poll.issue()).toBeUndefined();
    expect(os.scripts.filter((script) => script.includes('set scanLimit to 50'))).toHaveLength(1);
    expect(poll.received).toEqual([key(2)]);
  });
});
