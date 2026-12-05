import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';
import { IPC_DOMAINS, type ConnectorStatusSummary, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

interface ScriptPlan {
  delayMs?: number;
  stdout?: string;
  error?: Error;
  onSettle?: () => void;
}

const seam = vi.hoisted(() => ({
  calendar: { status: 3 as number, raw: 3 as number, answer: true as boolean | null },
  calendars: [{ id: 'c-work', title: 'Work', writable: true }],
  automation: {
    'com.apple.mail': 0 as 0 | -1743 | -1744 | -600,
    'com.apple.reminders': 0 as 0 | -1743 | -1744 | -600,
  } as Record<string, 0 | -1743 | -1744 | -600>,
  scripts: {
    Mail: { stdout: 'Work\nPersonal' } as ScriptPlan,
    Reminders: { stdout: 'Work\nHome' } as ScriptPlan,
  } as Record<'Mail' | 'Reminders', ScriptPlan>,
  observedExec: [] as Array<{ cmd: string; app?: string; timeout?: number; url?: string }>,
  execFileBoundary(
    cmd: string,
    args: string[],
    optionsOrCb: { timeout?: number } | ((err: unknown, res?: { stdout: string; stderr: string }) => void),
    maybeCb?: (err: unknown, res?: { stdout: string; stderr: string }) => void,
  ) {
    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!;
    const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb;
    if (cmd === 'open') {
      seam.observedExec.push({ cmd: 'open', url: args[0] });
      (cb as (err: Error | null) => void)(null);
      return {};
    }
    if (cmd !== 'osascript') {
      cb(null, { stdout: '', stderr: '' });
      return {};
    }
    const app: 'Mail' | 'Reminders' = args.join('\n').includes('tell application "Mail"') ? 'Mail' : 'Reminders';
    const timeout = options.timeout;
    seam.observedExec.push({ cmd: 'osascript', app, timeout });
    const plan = seam.scripts[app];
    const delayMs = plan.delayMs ?? 0;

    if (timeout !== undefined && delayMs >= timeout) {
      setTimeout(() => {
        cb(Object.assign(new Error(`Command failed: osascript ${args.join(' ')}`), { killed: true, signal: 'SIGTERM' }));
      }, timeout);
      return {};
    }

    const settle = () => {
      plan.onSettle?.();
      if (plan.error) cb(plan.error);
      else cb(null, { stdout: plan.stdout ?? '', stderr: '' });
    };
    if (delayMs > 0) setTimeout(settle, delayMs);
    else settle();
    return {};
  },
}));

vi.mock('child_process', async (orig) => {
  const actual = await orig<typeof import('child_process')>();
  return { ...actual, execFile: seam.execFileBoundary, default: { ...actual, execFile: seam.execFileBoundary } };
});
vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  return { ...actual, execFile: seam.execFileBoundary, default: { ...actual, execFile: seam.execFileBoundary } };
});
vi.mock('../../../src/host/permissions/envAssist/settingsPane', async (orig) => ({
  ...(await orig<typeof import('../../../src/host/permissions/envAssist/settingsPane')>()),
  canOpenEnvSettings: () => process.platform === 'darwin',
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({
    post: async (path: string, body?: Record<string, unknown>) => {
      if (path === '/v1/passive/calendar') return seam.calendar;
      if (path === '/v1/read/calendars') return { calendars: seam.calendars };
      if (path === '/v1/passive/automation') {
        return { code: seam.automation[String(body?.targetBundleId ?? '')] ?? -600 };
      }
      throw new Error(`Unexpected bridge path: ${path}`);
    },
  }),
}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

import { getConnectorRegistry } from '../../../src/host/connectors';
import { resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { registerConnectorHandlers, stopConnectorStatusWatcher } from '../../../src/host/ipc/connector.ipc';

type HandlerFn = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

function appleEventsDenied(app: 'Mail' | 'Reminders'): Error {
  const stderr = `0:5: execution error: ${app} got an error: Not authorized to send Apple events to ${app}. (-1743)`;
  return Object.assign(new Error(`Command failed: osascript -e ...\n${stderr}`), { code: 1, stderr });
}

function registerRoute(enabled = ['calendar', 'mail', 'reminders']) {
  getConnectorRegistry().configure(enabled);
  const handlers = new Map<string, HandlerFn>();
  registerConnectorHandlers(
    { handle: (ch: string, fn: HandlerFn) => handlers.set(ch, fn) } as never,
    () => null,
    () => ({
      getSettings: () => ({ connectors: { enabledNative: enabled } }),
      updateSettings: async () => {},
    }) as never,
  );
  stopConnectorStatusWatcher();
  const route = handlers.get(IPC_DOMAINS.CONNECTOR)!;
  return (action: string, payload?: unknown) => route(null, { action, payload } as IPCRequest);
}

const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  seam.calendar = { status: 3, raw: 3, answer: true };
  seam.calendars = [{ id: 'c-work', title: 'Work', writable: true }];
  seam.automation = { [AUTOMATION_BUNDLE_IDS.mail]: 0, [AUTOMATION_BUNDLE_IDS.reminders]: 0 };
  seam.scripts = { Mail: { stdout: 'Work\nPersonal' }, Reminders: { stdout: 'Work\nHome' } };
  seam.observedExec = [];
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
  getConnectorRegistry().configure([]);
});

afterEach(() => {
  stopConnectorStatusWatcher();
  vi.useRealTimers();
  if (platformDesc) Object.defineProperty(process, 'platform', platformDesc);
  getConnectorRegistry().configure([]);
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
});

describe('connector.ipc handleListStatuses + handleProbeConnector truthful native authorization', () => {
  it('reports detailCode parity across denied Calendar/Mail/Reminders, invalidates revoked/reset ready caches, and classifies delayed first Reminders -1743 as not_authorized', async () => {
    const call = registerRoute();
    await call('probe', { connectorId: 'calendar' });
    await call('probe', { connectorId: 'mail' });
    await call('probe', { connectorId: 'reminders' });

    const granted = (await call('listStatuses')).data as ConnectorStatusSummary[];
    expect(granted.map((s) => ({ id: s.id, readiness: s.readiness, detailCode: s.detailCode }))).toEqual([
      { id: 'calendar', readiness: 'ready', detailCode: 'ready' },
      { id: 'mail', readiness: 'ready', detailCode: 'ready' },
      { id: 'reminders', readiness: 'ready', detailCode: 'ready' },
    ]);

    // Revoke Calendar + Mail; Reminders stays granted:
    seam.observedExec = [];
    seam.calendar = { status: 2, raw: 2, answer: false };
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    const afterRevoke = (await call('listStatuses')).data as ConnectorStatusSummary[];
    expect(seam.observedExec).toEqual([]);
    expect(afterRevoke.find((s) => s.id === 'calendar')).toMatchObject({
      readiness: 'unchecked',
      detailCode: 'calendar_denied',
      settingsPane: 'calendars',
    });
    expect(afterRevoke.find((s) => s.id === 'mail')).toMatchObject({
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });
    expect(afterRevoke.find((s) => s.id === 'reminders')).toMatchObject({
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Reset Reminders to undecided -> invalidated to unchecked, then first Check Don't Allow at 20s uses 90s dialog budget:
    vi.useFakeTimers();
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    const afterReset = (await call('listStatuses')).data as ConnectorStatusSummary[];
    expect(afterReset.find((s) => s.id === 'reminders')).toMatchObject({
      connected: false,
      readiness: 'unchecked',
      detailCode: 'unchecked',
    });

    seam.observedExec = [];
    seam.scripts.Reminders = {
      delayMs: 20_000,
      error: appleEventsDenied('Reminders'),
      onSettle: () => {
        seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1743;
      },
    };
    const probePromise = call('probe', { connectorId: 'reminders' });
    await vi.advanceTimersByTimeAsync(20_000);
    const probeRes = await probePromise;
    expect(probeRes.success).toBe(false);
    expect(seam.observedExec).toEqual([
      { cmd: 'osascript', app: 'Reminders', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS },
    ]);
    const afterFirstDeny = (await call('listStatuses')).data as ConnectorStatusSummary[];
    expect(afterFirstDeny.find((s) => s.id === 'reminders')).toMatchObject({
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });
  });

  it('withholds the previous ready state through listStatuses once the Mail and Reminders targets answer -600 after an earlier successful probe, keeping a confirmed-grant control and running no script on refresh', async () => {
    const call = registerRoute();

    // Earlier successful check through handleProbeConnector:
    await call('probe', { connectorId: 'mail' });
    await call('probe', { connectorId: 'reminders' });
    const priorStatuses = (await call('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`②(r1) prior listStatuses after successful Check=${JSON.stringify(priorStatuses)}\n`);
    for (const id of ['mail', 'reminders']) {
      expect(priorStatuses.find((s) => s.id === id)).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    }

    // Mail's target has quit (-600); Reminders keeps its grant confirmed by the system (control).
    seam.observedExec = [];
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -600;
    const mailQuitStatuses = (await call('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`②(r1) listStatuses after Mail target -600=${JSON.stringify(mailQuitStatuses)}\n`);
    expect(seam.observedExec).toEqual([]);
    const quitMail = mailQuitStatuses.find((s) => s.id === 'mail');
    expect(quitMail).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(quitMail?.checkedAt).toBeUndefined();
    expect(quitMail?.errorCode).toBeUndefined();
    expect(mailQuitStatuses.find((s) => s.id === 'reminders')).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    // Check launches Mail for real; then the Reminders target quits with Mail as the confirmed-grant control.
    seam.scripts.Mail = {
      stdout: 'Work\nPersonal',
      onSettle: () => {
        seam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
      },
    };
    await call('probe', { connectorId: 'mail' });
    seam.observedExec = [];
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600;
    const remindersQuitStatuses = (await call('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`②(r1) listStatuses after Reminders target -600=${JSON.stringify(remindersQuitStatuses)}\n`);
    expect(seam.observedExec).toEqual([]);
    const quitReminders = remindersQuitStatuses.find((s) => s.id === 'reminders');
    expect(quitReminders).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(quitReminders?.checkedAt).toBeUndefined();
    expect(remindersQuitStatuses.find((s) => s.id === 'mail')).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    // The Reminders target runs again and the system confirms the grant: ready again through the list route, no script.
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;
    const restoredStatuses = (await call('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`②(r1) listStatuses after grant confirmed again=${JSON.stringify(restoredStatuses)}\n`);
    expect(restoredStatuses.find((s) => s.id === 'reminders')).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(seam.observedExec).toEqual([]);
  });
});
