// Calendar denial reaches the card through listStatuses, and the card's button opens Privacy > Calendars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import {
  ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS,
  ENV_ASSIST_BRIDGE_TIMEOUT_MS,
  ENV_ASSIST_CALENDAR_POLL_MS,
} from '../../../src/shared/constants/envAssist';

const env = vi.hoisted(() => ({
  body: { status: 0, raw: 0, answer: null as boolean | null },
  list: [] as unknown[],
  canOpen: true,
  opened: [] as string[],
  posts: [] as string[],
  silent: false,
  grantRequested: true,
  delayMs: 0,
}));

vi.mock('../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    list: () => env.list,
    get: (id: string) => env.list.find((item) => (item as { id: string }).id === id),
    configure: vi.fn(),
    unregister: vi.fn(),
    listAvailableNativeIds: () => ['calendar', 'mail', 'reminders', 'photos'],
  }),
}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/core/databaseService', async (original) => ({
  ...await original<typeof import('../../../src/host/services/core/databaseService')>(),
  getDatabase: () => ({ getDb: () => null }),
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({
  canOpenEnvSettings: () => env.canOpen,
  openEnvSettings: async (pane: string) => { env.opened.push(pane); return true; },
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({
    post: async (path: string, _body?: unknown, timeoutMs = ENV_ASSIST_BRIDGE_TIMEOUT_MS) => {
      env.posts.push(path);
      if (path === '/v1/grant/calendar') return { requested: env.grantRequested };
      if (path === '/v1/read/calendars') return { calendars: [] };
      if (path !== '/v1/passive/calendar') throw new Error(`unexpected ${path}`);
      if (env.silent || env.delayMs >= timeoutMs) {
        return new Promise((_, reject) => setTimeout(() => reject(new Error('env_assist_bridge:bridge_unreachable')), timeoutMs));
      }
      if (env.delayMs) await new Promise<void>((resolve) => setTimeout(resolve, env.delayMs));
      return env.body;
    },
  }),
}));
vi.mock('../../../src/host/services/infra/logger', async (original) => ({
  ...await original<typeof import('../../../src/host/services/infra/logger')>(),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { calendarConnector, resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { registerConnectorHandlers, stopConnectorStatusWatcher } from '../../../src/host/ipc/connector.ipc';
import { broadcastToRenderer } from '../../../src/host/platform';
// Load the lazy grant module before measuring fake time; module loading is wall-clock work.
import '../../../src/host/ipc/envAssist.ipc';

type HandlerFn = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

const CJK = /[\u3400-\u9fff]/;

function register() {
  const handlers = new Map<string, HandlerFn>();
  registerConnectorHandlers(
    { handle: (ch: string, fn: HandlerFn) => handlers.set(ch, fn) } as never,
    () => null,
    () => ({ getSettings: () => ({ connectors: { enabledNative: ['calendar'] } }), updateSettings: async () => {} }) as never,
  );
  const handler = handlers.get(IPC_DOMAINS.CONNECTOR)!;
  return (action: string, payload?: unknown) => handler(null, { action, payload } as IPCRequest);
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform');

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  env.body = { status: 0, raw: 0, answer: null };
  env.canOpen = true;
  env.opened = [];
  env.posts = [];
  env.silent = false;
  env.grantRequested = true;
  env.delayMs = 0;
  vi.mocked(broadcastToRenderer).mockClear();
  env.list = [];
  resetCalendarConnectorReadiness();
});

afterEach(() => {
  stopConnectorStatusWatcher();
  vi.useRealTimers();
  if (platform) Object.defineProperty(process, 'platform', platform);
  resetCalendarConnectorReadiness();
});

/** Register while the status list is empty so the watcher's first poll cannot race the assertions. */
async function registerQuietly() {
  const call = register();
  await Promise.resolve();
  await Promise.resolve();
  stopConnectorStatusWatcher();
  env.list = [calendarConnector];
  return call;
}

describe('handleListStatuses + buildCalendarStatus', () => {
  it('denied keeps unchecked and names the calendars pane; undecided and granted do not', async () => {
    const call = await registerQuietly();

    env.body = { status: 0, raw: 0, answer: false };
    resetCalendarConnectorReadiness();
    const denied = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(denied).toMatchObject({
      id: 'calendar',
      readiness: 'unchecked',
      settingsPane: 'calendars',
      detailCode: 'calendar_denied',
    });
    expect(denied.readiness).not.toBe('failed');
    expect(typeof denied.checkedAt).toBe('number');

    env.body = { status: 4, raw: 4, answer: null };
    resetCalendarConnectorReadiness();
    const writeOnly = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(writeOnly).toMatchObject({
      readiness: 'unchecked',
      settingsPane: 'calendars',
      detailCode: 'calendar_write_only',
    });

    env.body = { status: 0, raw: 0, answer: null };
    resetCalendarConnectorReadiness();
    const undecided = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(undecided).toMatchObject({ readiness: 'unchecked', detailCode: 'calendar_undecided' });
    expect(undecided.settingsPane).toBeUndefined();
    expect(typeof undecided.checkedAt).toBe('number');

    env.body = { status: 3, raw: 0, answer: true };
    resetCalendarConnectorReadiness();
    const granted = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(granted).toMatchObject({ readiness: 'ready', detailCode: 'ready' });
    expect(granted.settingsPane).toBeUndefined();

    process.stdout.write(`③ denied=${JSON.stringify({ readiness: denied.readiness, settingsPane: denied.settingsPane, detailCode: denied.detailCode })} undecided.settingsPane=${String(undecided.settingsPane)} granted.settingsPane=${String(granted.settingsPane)} writeOnly.settingsPane=${String(writeOnly.settingsPane)}\n`);
  });
});

describe('calendar status states carry a code and no prose', () => {
  it.each([
    ['restricted', { status: 1, raw: 1, answer: null }, 'calendar_restricted'],
    ['unavailable', { status: 99, raw: 99, answer: null }, 'calendar_desktop_only'],
  ] as const)('%s', async (_name, body, detailCode) => {
    const call = await registerQuietly();
    env.body = { ...body };
    resetCalendarConnectorReadiness();
    const row = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(row.detailCode).toBe(detailCode);
    expect(row.detail).toBeUndefined();
    expect(row.error).toBeUndefined();
    expect(JSON.stringify(row)).not.toMatch(CJK);
  });

  it('enabled but never checked reports the unchecked code', () => {
    const status = calendarConnector.getCachedStatus!();
    expect(status).toMatchObject({ readiness: 'unchecked', detailCode: 'unchecked' });
    expect(status.detail).toBeUndefined();
    expect(JSON.stringify(status)).not.toMatch(CJK);
  });

  it('is unsupported off macOS', async () => {
    const call = await registerQuietly();
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const row = ((await call('listStatuses')).data as Array<Record<string, unknown>>)[0];
    expect(row).toMatchObject({ readiness: 'unavailable', detailCode: 'platform_unsupported' });
    expect(JSON.stringify(row)).not.toMatch(CJK);
  });
});

describe('Calendar connector page actions', () => {
  const payload = { connectorId: 'calendar' };
  const passive = '/v1/passive/calendar';
  const grant = '/v1/grant/calendar';

  it.each(['probe', 'repairPermission'])('%s settles within 5 seconds when the shell never answers', async (action) => {
    const call = await registerQuietly();
    env.silent = true;
    let response: IPCResponse | undefined;
    const clicked = call(action, payload).then((result) => { response = result; });

    await vi.advanceTimersByTimeAsync(5_000); // Ticket's end-to-end acceptance budget, not a production timeout.
    expect(response, `${action} must settle within the 5-second budget`).toMatchObject({
      success: true,
      data: [{ id: 'calendar', detailCode: 'calendar_desktop_only' }],
    });
    expect(env.posts).toEqual([passive]);
    expect(env.opened).toEqual([]);
    expect(broadcastToRenderer).toHaveBeenLastCalledWith(expect.any(String), { type: 'status_changed', data: response?.data });
    await clicked;
  });

  it('repair asks once when undecided and stays pending for the dialog answer', async () => {
    const call = await registerQuietly();
    let resolved = false;
    const clicked = call('repairPermission', payload).then((result) => { resolved = true; return result; });

    await vi.advanceTimersByTimeAsync(ENV_ASSIST_CALENDAR_POLL_MS * 2);
    expect(env.posts.filter((path) => path === grant)).toEqual([grant]);
    expect(resolved).toBe(false);
    env.body = { status: 3, raw: 3, answer: true };
    await vi.advanceTimersByTimeAsync(ENV_ASSIST_CALENDAR_POLL_MS);
    expect(await clicked).toMatchObject({ success: true, data: [{ id: 'calendar', detailCode: 'ready' }] });
    expect(env.posts.filter((path) => path === grant)).toEqual([grant]);
    expect(env.opened).toEqual([]);
  });

  it('repair still reports undecided when the reachable shell cannot raise the dialog', async () => {
    const call = await registerQuietly();
    env.grantRequested = false;
    expect(await call('repairPermission', payload)).toMatchObject({
      success: true, data: [{ id: 'calendar', detailCode: 'calendar_undecided' }],
    });
    expect(env.posts).toEqual([passive, grant, passive]);
    expect(env.opened).toEqual([]);
  });

  it('repair opens Privacy → Calendars when access was already denied', async () => {
    const call = await registerQuietly();
    env.body = { status: 2, raw: 2, answer: null };
    expect(await call('repairPermission', payload)).toMatchObject({
      success: true, data: [{ id: 'calendar', detailCode: 'calendar_denied', settingsPane: 'calendars' }],
    });
    expect(env.opened).toEqual(['calendars']);
    expect(env.posts).toEqual([passive]);
  });

  it.each(['probe', 'repairPermission'])('%s uses the real status just before the passive deadline', async (action) => {
    const call = await registerQuietly();
    env.body = { status: 3, raw: 3, answer: true };
    env.delayMs = ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS - 1;
    const clicked = call(action, payload);
    await vi.advanceTimersByTimeAsync(env.delayMs);
    expect(await clicked).toMatchObject({ success: true, data: [{ id: 'calendar', detailCode: 'ready' }] });
    expect(env.posts).toEqual([passive, '/v1/read/calendars']);
    expect(env.opened).toEqual([]);
  });
});

describe('openCalendarSettings', () => {
  it('opens the calendars pane, not automation', async () => {
    const call = await registerQuietly();
    const res = await call('openCalendarSettings');
    expect(res.data).toEqual({ opened: true });
    expect(env.opened).toEqual(['calendars']);
    process.stdout.write(`④ openEnvSettings pane=${env.opened[0]}\n`);
  });

  it('does not call openEnvSettings when the desktop cannot open settings', async () => {
    env.canOpen = false;
    const call = await registerQuietly();
    const res = await call('openCalendarSettings');
    expect(res.data).toEqual({ opened: false });
    expect(env.opened).toEqual([]);
  });
});
