import express from 'express';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { WebRouteHandler } from '../../../src/web/routes/routeTypes';

vi.unmock('electron');
vi.unmock('better-sqlite3');
const user = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({ getCurrentUser: () => user, hasVerifiedSession: () => true }),
}));

const dir = mkdtempSync(join(tmpdir(), 'settings-use-'));
vi.stubEnv('CODE_AGENT_CLI_MODE', 'true');
vi.stubEnv('CODE_AGENT_WEB_MODE', 'false');
vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
const { getConfigService } = await import('../../../src/host/services/core/configService');
const { registerSettingsHandlers } = await import('../../../src/host/ipc/settings.ipc');
const { authMiddleware, SERVER_AUTH_TOKEN } = await import('../../../src/web/middleware/auth');
const { createDomainRouter } = await import('../../../src/web/routes/domain');
const config = getConfigService();
const handlers = new Map<string, WebRouteHandler>();
registerSettingsHandlers({
  handle: (channel: string, handler: WebRouteHandler) => handlers.set(channel, handler),
} as never, getConfigService);
const app = express();
app.use('/api', authMiddleware, express.json(), createDomainRouter({ handlers, logger: console }));
const http = fetch;
const server = app.listen(0, '127.0.0.1');
let base: string;
beforeAll(async () => {
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  base = `http://127.0.0.1:${address.port}/api/`;
  await config.initialize();
});
afterEach(() => {
  user.isAdmin = true;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function post(path: string, body: unknown, page = 'owner') {
  return http(base + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: {
      authorization: `Bearer ${SERVER_AUTH_TOKEN}`, 'content-type': 'application/json', 'user-agent': page,
    },
  });
}

const service = 'neo-cron-cloud';
const setKey = 'domain/settings/setServiceApiKey';
const setMailbox = 'settings/set-integration';
const keyBody = (apiKey: string) => ({ payload: { service, apiKey } });
const mailBody = (authCode: string) => [{
  integration: 'mailbox',
  config: {
    authCode, address: 'user@example.test', imapHost: 'imap.example.test', imapPort: '993',
    smtpHost: 'smtp.example.test', smtpPort: '465',
  },
}];
const encrypted = () => readFileSync(join(dir, 'secure-storage.json'), 'utf8');

async function saveKey(key: string) {
  expect(await (await post(setKey, keyBody(key))).json()).toMatchObject({ success: true });
  expect(config.getServiceApiKey(service)).toBe(key);
  expect(encrypted()).not.toContain(key);
}

async function saveMailbox(code: string) {
  expect((await post(setMailbox, mailBody(code))).ok).toBe(true);
  expect(config.getIntegration('mailbox')?.authCode).toBe(code);
  expect(encrypted()).not.toContain(code);
}

it('uses only the current saved Bearer key for each cloud trigger after replacement', async () => {
  const { CronService } = await import('../../../src/host/cron/cronService');
  const { getDatabase } = await import('../../../src/host/services/core/databaseService');
  const db = getDatabase();
  const baseUrl = 'https://scheduler.example.test';
  const transport = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ ok: true, result: { id: 'remote', runId: randomUUID() } }));
  vi.stubGlobal('fetch', transport);
  const cron = new CronService();
  try {
    await db.initialize();
    await config.updateSettings({ cronCloud: { baseUrl } });
    const job = await cron.createJob({
      name: 'test', enabled: false, runsOn: 'cloud', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' },
      action: { type: 'agent', agentType: 'default', prompt: 'Test' }, maxRetries: 0,
    });
    for (const key of [randomUUID(), randomUUID()]) {
      await saveKey(key);
      transport.mockClear();
      await cron.triggerJob(job.id);
      const calls = transport.mock.calls;
      expect(calls.filter(([url]) => url === baseUrl + '/api/cron/run')).toHaveLength(1);
      for (const [, init] of calls) {
        expect(new Headers(init.headers).get('Authorization') === `Bearer ${key}`).toBe(true);
      }
    }
  } finally {
    await cron.shutdown();
    db.close();
  }
}, 30000);

it('passes only the current saved mailbox authCode to listInbox after replacement', async () => {
  const imap = await import('../../../src/host/connectors/mailbox/imap');
  const inbox = vi.spyOn(imap, 'listInbox').mockResolvedValue({ messages: [], uidValidity: 1, uidValidityChanged: false, total: 0, scanned: 0 });
  const { createMailboxConnector } = await import('../../../src/host/connectors/mailbox/mailboxConnector');
  const connector = createMailboxConnector();
  for (const code of [randomUUID(), randomUUID()]) {
    await saveMailbox(code);
    inbox.mockClear();
    await connector.execute('list_messages', {});
    expect(inbox).toHaveBeenCalledTimes(1);
    expect(inbox.mock.calls[0][0].authCode).toBe(code);
  }
});

it('rejects both removed reads from a second page with no stored fragments', async () => {
  const key = randomUUID();
  const code = randomUUID();
  await saveKey(key);
  await saveMailbox(code);
  const domain = await post('domain/settings/getServiceApiKey', { payload: { service } }, 'second');
  const legacy = await post('settings/get-integration', ['mailbox'], 'second');
  const bodies = [await domain.text(), await legacy.text()];
  for (const fragment of [...key.split('-'), ...code.split('-')]) {
    expect(bodies.every(body => !body.includes(fragment))).toBe(true);
  }
  expect(JSON.parse(bodies[0])).toEqual({
    success: false, error: { code: 'INVALID_ACTION', message: 'Unknown action: getServiceApiKey' },
  });
  expect(legacy.status).toBe(404);
  expect(JSON.parse(bodies[1])).toEqual({ error: 'Unknown channel: settings:get-integration' });
});

it('denies both writes and status to a verified non-admin without altering storage', async () => {
  const key = randomUUID();
  const code = randomUUID();
  await saveKey(key);
  await saveMailbox(code);
  const before = encrypted();
  user.isAdmin = false;
  for (const [path, body] of [
    [setKey, keyBody(randomUUID())], ['domain/settings/getAllServiceKeys', {}], [setMailbox, mailBody(randomUUID())],
  ] as const) {
    const response = await post(path, body);
    expect(await response.json()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(encrypted()).toBe(before);
  }
  expect(config.getServiceApiKey(service)).toBe(key);
  expect(config.getIntegration('mailbox')?.authCode).toBe(code);
});
