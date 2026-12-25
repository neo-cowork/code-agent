// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';
import { IPC_DOMAINS, type ConnectorStatusSummary, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

interface ScriptPlan {
  delayMs?: number;
  stdout?: string;
  error?: Error;
  onSettle?: () => void;
}

const seam = vi.hoisted(() => ({
  locale: 'zh' as 'zh' | 'en',
  enabledNative: ['calendar', 'mail', 'reminders'] as string[],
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
  ipcCalls: [] as Array<{ domain: string; action: string; payload?: unknown }>,
  invokeDomainImpl: null as ((domain: string, action: string, payload?: unknown) => Promise<unknown>) | null,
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
    const joined = args.join('\n');
    const app: 'Mail' | 'Reminders' = joined.includes('tell application "Mail"') ? 'Mail' : 'Reminders';
    const timeout = options.timeout;
    seam.observedExec.push({ cmd: 'osascript', app, timeout });
    const plan = seam.scripts[app];
    const delayMs = plan.delayMs ?? 0;

    if (timeout !== undefined && delayMs >= timeout) {
      setTimeout(() => {
        plan.onSettle?.();
        cb(
          Object.assign(new Error(`Command failed: osascript ${args.join(' ')}`), {
            killed: true,
            signal: 'SIGTERM',
          }),
        );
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
  return {
    ...actual,
    execFile: seam.execFileBoundary,
    default: { ...actual, execFile: seam.execFileBoundary },
  };
});
vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: seam.execFileBoundary,
    default: { ...actual, execFile: seam.execFileBoundary },
  };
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
        const target = String(body?.targetBundleId ?? '');
        return { code: seam.automation[target] ?? -600 };
      }
      throw new Error(`Unexpected bridge path: ${path}`);
    },
  }),
}));

vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: seam.locale } }) }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => (seam.locale === 'zh' ? { t: zh, language: 'zh' } : { t: en, language: 'en' }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (domain: string, action: string, payload?: unknown) => {
      seam.ipcCalls.push({ domain, action, payload });
      if (!seam.invokeDomainImpl) throw new Error('connector IPC route not registered');
      return seam.invokeDomainImpl(domain, action, payload);
    },
  },
}));

import { getConnectorRegistry } from '../../../src/host/connectors';
import { calendarConnector, resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { registerConnectorHandlers, stopConnectorStatusWatcher } from '../../../src/host/ipc/connector.ipc';
import {
  NativeConnectorsSection,
  getNativeConnectorReadiness,
} from '../../../src/renderer/components/features/settings/sections/NativeConnectorsSection';

type HandlerFn = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

function appleEventsDenied(app: 'Mail' | 'Reminders'): Error {
  const stderr = `0:5: execution error: ${app} got an error: Not authorized to send Apple events to ${app}. (-1743)`;
  return Object.assign(new Error(`Command failed: osascript -e ...\n${stderr}`), { code: 1, stderr });
}

function wireProductionConnectorRoute(): (action: string, payload?: unknown) => Promise<IPCResponse> {
  const registry = getConnectorRegistry();
  registry.configure(seam.enabledNative);

  const handlers = new Map<string, HandlerFn>();
  registerConnectorHandlers(
    { handle: (ch: string, fn: HandlerFn) => handlers.set(ch, fn) } as never,
    () => null,
    () => ({
      getSettings: () => ({
        ui: { language: seam.locale },
        connectors: { enabledNative: seam.enabledNative },
      }),
      updateSettings: async (patch: { connectors?: { enabledNative?: string[] } }) => {
        if (patch.connectors?.enabledNative) {
          seam.enabledNative = [...patch.connectors.enabledNative];
        }
      },
    }) as never,
  );
  stopConnectorStatusWatcher();

  const route = handlers.get(IPC_DOMAINS.CONNECTOR)!;
  seam.invokeDomainImpl = async (_domain: string, action: string, payload?: unknown) => {
    const res = await route(null, { action, payload } as IPCRequest);
    if (!res.success) {
      throw new Error(res.error?.message ?? `IPC ${action} failed`);
    }
    return res.data;
  };
  return (action: string, payload?: unknown) => route(null, { action, payload } as IPCRequest);
}

const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  seam.locale = 'zh';
  seam.enabledNative = ['calendar', 'mail', 'reminders'];
  seam.calendar = { status: 3, raw: 3, answer: true };
  seam.calendars = [{ id: 'c-work', title: 'Work', writable: true }];
  seam.automation = {
    [AUTOMATION_BUNDLE_IDS.mail]: 0,
    [AUTOMATION_BUNDLE_IDS.reminders]: 0,
  };
  seam.scripts = {
    Mail: { stdout: 'Work\nPersonal' },
    Reminders: { stdout: 'Work\nHome' },
  };
  seam.observedExec = [];
  seam.ipcCalls = [];
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
  getConnectorRegistry().configure([]);
});

afterEach(() => {
  cleanup();
  stopConnectorStatusWatcher();
  vi.useRealTimers();
  if (platformDesc) Object.defineProperty(process, 'platform', platformDesc);
  getConnectorRegistry().configure([]);
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
});

describe('NativeConnectorsSection truthful authorization status via production connector route', () => {
  it.each(['probe', 'repair_permissions'] as const)('Calendar %s renders the action result without refreshing statuses', async (action) => {
    await import('../../../src/host/ipc/envAssist.ipc');
    seam.enabledNative = ['calendar'];
    seam.calendar = { status: 2, raw: 2, answer: false };
    wireProductionConnectorRoute();
    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));

    const card = within(await screen.findByTestId('native-connector-card-calendar'));
    const copy = zh.settings.nativeConnectors;
    const button = card.getByRole('button', { name: copy.actions[action].label, exact: true });
    seam.ipcCalls = [];
    seam.calendar = { status: 99, raw: 99, answer: null };
    fireEvent.click(button);

    await card.findByText(copy.grid.detailCode.calendar_desktop_only);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(seam.ipcCalls.map(({ action: calledAction }) => calledAction)).toEqual([
      action === 'probe' ? 'probe' : 'repairPermission',
    ]);
  });

  it('① matches Calendar explicit denial badge, reason and Open System Settings button with Mail and Reminders denial while keeping unasked Calendar unchecked', async () => {
    seam.calendar = { status: 2, raw: 2, answer: false };
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1743;
    seam.scripts.Mail = { error: appleEventsDenied('Mail') };
    seam.scripts.Reminders = { error: appleEventsDenied('Reminders') };

    const callRoute = wireProductionConnectorRoute();

    // Never-checked cached Calendar control before any passive read:
    expect(calendarConnector.getCachedStatus!()).toMatchObject({
      readiness: 'unchecked',
      detailCode: 'unchecked',
    });

    const rawListResponse = await callRoute('listStatuses');
    const rawStatuses = rawListResponse.data as ConnectorStatusSummary[];
    process.stdout.write(`① raw listStatuses=${JSON.stringify(rawStatuses)}\n`);

    expect(rawStatuses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'calendar',
          connected: false,
          readiness: 'unchecked',
          detailCode: 'calendar_denied',
          settingsPane: 'calendars',
        }),
        expect.objectContaining({
          id: 'mail',
          connected: false,
          readiness: 'failed',
          detailCode: 'automation_not_authorized',
          errorCode: 'not_authorized',
        }),
        expect.objectContaining({
          id: 'reminders',
          connected: false,
          readiness: 'failed',
          detailCode: 'automation_not_authorized',
          errorCode: 'not_authorized',
        }),
      ]),
    );

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));

    const calCard = await screen.findByTestId('native-connector-card-calendar');
    const mailCard = await screen.findByTestId('native-connector-card-mail');
    const remCard = await screen.findByTestId('native-connector-card-reminders');
    const copy = zh.settings.nativeConnectors;

    for (const [id, card, expectedReason] of [
      ['calendar', calCard, copy.grid.detailCode.calendar_denied],
      ['mail', mailCard, copy.grid.detailCode.automation_not_authorized.replaceAll('{name}', copy.grid.labels.mail)],
      ['reminders', remCard, copy.grid.detailCode.automation_not_authorized.replaceAll('{name}', copy.grid.labels.reminders)],
    ] as const) {
      const badge = card.querySelector('span.text-badge-danger');
      expect(badge?.textContent, `${id} badge`).toBe('检查失败');
      expect(card.querySelector('p')?.textContent, `${id} reason`).toBe(expectedReason);
      expect(within(card).getByRole('button', { name: '打开系统设置' }), `${id} settings button`).toBeTruthy();
      process.stdout.write(`① zh card[${id}]=${card.textContent}\n`);
    }

    seam.ipcCalls = [];
    seam.observedExec = [];
    fireEvent.click(within(calCard).getByRole('button', { name: '打开系统设置' }));
    await act(async () => { await Promise.resolve(); });
    expect(seam.ipcCalls).toEqual([{ domain: 'domain:connector', action: 'openCalendarSettings', payload: undefined }]);
    expect(seam.observedExec).toEqual([{
      cmd: 'open',
      url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars',
    }]);

    seam.ipcCalls = [];
    seam.observedExec = [];
    fireEvent.click(within(mailCard).getByRole('button', { name: '打开系统设置' }));
    await act(async () => { await Promise.resolve(); });
    expect(seam.ipcCalls).toEqual([{ domain: 'domain:connector', action: 'openAutomationSettings', payload: undefined }]);
    expect(seam.observedExec).toEqual([{
      cmd: 'open',
      url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    }]);

    seam.ipcCalls = [];
    seam.observedExec = [];
    fireEvent.click(within(remCard).getByRole('button', { name: '打开系统设置' }));
    await act(async () => { await Promise.resolve(); });
    expect(seam.ipcCalls).toEqual([{ domain: 'domain:connector', action: 'openAutomationSettings', payload: undefined }]);
    expect(seam.observedExec).toEqual([{
      cmd: 'open',
      url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    }]);
    process.stdout.write('① settings destinations verified: calendar->openCalendarSettings, mail->openAutomationSettings, reminders->openAutomationSettings\n');

    // Unchecked / unasked Calendar control stays sky-blue 未检查 with no settings button; write_only also keeps 未检查:
    cleanup();
    seam.calendar = { status: 0, raw: 0, answer: null };
    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    const undecidedCalCard = await screen.findByTestId('native-connector-card-calendar');
    expect(undecidedCalCard.querySelector('span.text-badge-info')?.textContent).toBe('未检查');
    expect(undecidedCalCard.querySelector('span.text-badge-danger')).toBeNull();
    expect(undecidedCalCard.querySelector('p')?.textContent).toBe(copy.grid.detailCode.calendar_undecided);
    expect(within(undecidedCalCard).queryByRole('button', { name: '打开系统设置' })).toBeNull();
    expect(
      getNativeConnectorReadiness({
        id: 'calendar',
        label: 'Calendar',
        enabled: true,
        status: {
          id: 'calendar',
          label: 'Calendar',
          connected: false,
          readiness: 'unchecked',
          detailCode: 'calendar_write_only',
          settingsPane: 'calendars',
          capabilities: [],
        },
      }).label,
    ).toBe('未检查');
  });

  it('② invalidates stale Available · Access allowed cache after system authorization is revoked or reset in the same process, while retaining a still-granted control', async () => {
    seam.locale = 'en';
    const callRoute = wireProductionConnectorRoute();

    await callRoute('probe', { connectorId: 'calendar' });
    await callRoute('probe', { connectorId: 'mail' });
    await callRoute('probe', { connectorId: 'reminders' });

    const priorStatuses = (await callRoute('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`② prior granted listStatuses=${JSON.stringify(priorStatuses)}\n`);
    for (const id of ['calendar', 'mail', 'reminders']) {
      expect(priorStatuses.find((s) => s.id === id)).toMatchObject({
        id,
        connected: true,
        readiness: 'ready',
        detailCode: 'ready',
      });
    }

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    for (const [id, name] of [['calendar', 'Calendar'], ['mail', 'Mail'], ['reminders', 'Reminders']] as const) {
      const card = await screen.findByTestId(`native-connector-card-${id}`);
      expect(card.querySelector('.text-badge-success')?.textContent).toBe('Available');
      expect(card.querySelector('p')?.textContent).toBe(`${name} access allowed.`);
      process.stdout.write(`② visible before[${id}]=${card.textContent}\n`);
    }

    // Phase A: granted -> denied on Calendar + Mail in the same process; Reminders remains granted (control).
    cleanup();
    seam.observedExec = [];
    seam.calendar = { status: 2, raw: 2, answer: false };
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    seam.scripts.Mail = { error: appleEventsDenied('Mail') };
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;

    const revokedStatuses = (await callRoute('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`② after revoke listStatuses=${JSON.stringify(revokedStatuses)}\n`);
    expect(seam.observedExec).toEqual([]); // Returning to cards is strictly passive!

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    const revokedCal = await screen.findByTestId('native-connector-card-calendar');
    const revokedMail = await screen.findByTestId('native-connector-card-mail');
    const stillGrantedRem = await screen.findByTestId('native-connector-card-reminders');

    expect(revokedCal.querySelector('.text-badge-danger')?.textContent).toBe('Check failed');
    expect(revokedCal.querySelector('p')?.textContent).toBe(en.settings.nativeConnectors.grid.detailCode.calendar_denied);
    expect(within(revokedCal).getByRole('button', { name: 'Open System Settings' })).toBeTruthy();

    expect(revokedMail.querySelector('.text-badge-danger')?.textContent).toBe('Check failed');
    expect(revokedMail.querySelector('p')?.textContent).toBe(
      en.settings.nativeConnectors.grid.detailCode.automation_not_authorized.replaceAll('{name}', 'Mail'),
    );
    expect(within(revokedMail).getByRole('button', { name: 'Open System Settings' })).toBeTruthy();

    expect(stillGrantedRem.querySelector('.text-badge-success')?.textContent).toBe('Available');
    expect(stillGrantedRem.querySelector('p')?.textContent).toBe('Reminders access allowed.');
    process.stdout.write(`② visible after revoke: cal=${revokedCal.textContent} | mail=${revokedMail.textContent} | remControl=${stillGrantedRem.textContent}\n`);

    // Clicking Check on revoked Mail also stays failed/not_authorized without showing a duplicate banner:
    await act(async () => {
      fireEvent.click(within(revokedMail).getByRole('button', { name: 'Check' }));
    });
    expect(revokedMail.querySelector('.text-badge-danger')?.textContent).toBe('Check failed');

    // Phase B: re-grant Mail so all are ready, then exercise granted -> reset on Calendar + Reminders while Mail stays granted (control).
    cleanup();
    seam.calendar = { status: 3, raw: 3, answer: true };
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
    seam.scripts.Mail = { stdout: 'Work\nPersonal' };
    await callRoute('probe', { connectorId: 'calendar' });
    await callRoute('probe', { connectorId: 'mail' });

    seam.observedExec = [];
    seam.calendar = { status: 0, raw: 0, answer: null };
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;

    const resetStatuses = (await callRoute('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`② after reset listStatuses=${JSON.stringify(resetStatuses)}\n`);
    expect(seam.observedExec).toEqual([]);

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    const resetCal = await screen.findByTestId('native-connector-card-calendar');
    const resetRem = await screen.findByTestId('native-connector-card-reminders');
    const stillGrantedMail = await screen.findByTestId('native-connector-card-mail');

    expect(resetCal.querySelector('.text-badge-info')?.textContent).toBe('Unchecked');
    expect(resetCal.querySelector('p')?.textContent).toBe(en.settings.nativeConnectors.grid.detailCode.calendar_undecided);
    expect(within(resetCal).queryByRole('button', { name: 'Open System Settings' })).toBeNull();

    expect(resetRem.querySelector('.text-badge-info')?.textContent).toBe('Unchecked');
    expect(resetRem.querySelector('p')?.textContent).toBe(
      en.settings.nativeConnectors.grid.detailCode.unchecked.replaceAll('{name}', 'Reminders'),
    );
    expect(within(resetRem).queryByRole('button', { name: 'Open System Settings' })).toBeNull();

    expect(stillGrantedMail.querySelector('.text-badge-success')?.textContent).toBe('Available');
    expect(stillGrantedMail.querySelector('p')?.textContent).toBe('Mail access allowed.');
    process.stdout.write(`② visible after reset: cal=${resetCal.textContent} | rem=${resetRem.textContent} | mailControl=${stillGrantedMail.textContent}\n`);
  });

  it('② (r1) replaces the previous Available · access allowed with Unchecked once the Mail and Reminders targets answer -600, on return to the cards and through Check, keeping a confirmed-grant control and running no script on refresh', async () => {
    seam.locale = 'zh';
    const callRoute = wireProductionConnectorRoute();

    // Earlier successful check through the production probe route:
    await callRoute('probe', { connectorId: 'mail' });
    await callRoute('probe', { connectorId: 'reminders' });

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    for (const [id, name] of [['mail', '邮件'], ['reminders', '提醒事项']] as const) {
      const card = await screen.findByTestId(`native-connector-card-${id}`);
      expect(card.querySelector('.text-badge-success')?.textContent).toBe('可用');
      expect(card.querySelector('p')?.textContent).toBe(`已允许访问${name}。`);
      process.stdout.write(`②(r1) zh visible before[${id}]=${card.textContent}\n`);
    }

    // Both targets have quit, so the bridge can only answer -600 whether or not the grant still stands.
    cleanup();
    seam.observedExec = [];
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -600;
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600;
    const quitStatuses = (await callRoute('listStatuses')).data as ConnectorStatusSummary[];
    process.stdout.write(`②(r1) zh listStatuses after -600=${JSON.stringify(quitStatuses)}\n`);
    expect(seam.observedExec).toEqual([]);

    // Returning to the cards remounts the real section; its refresh() is strictly passive.
    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    for (const [id, name] of [['mail', '邮件'], ['reminders', '提醒事项']] as const) {
      const card = await screen.findByTestId(`native-connector-card-${id}`);
      expect(card.querySelector('.text-badge-info')?.textContent, `${id} badge`).toBe('未检查');
      expect(card.querySelector('.text-badge-success')).toBeNull();
      expect(card.querySelector('span.text-badge-danger'), `${id} failure badge`).toBeNull();
      expect(card.querySelector('p')?.textContent, `${id} reason`).toBe(
        zh.settings.nativeConnectors.grid.detailCode.unchecked.replaceAll('{name}', name),
      );
      expect(within(card).queryByRole('button', { name: '打开系统设置' }), `${id} settings button`).toBeNull();
      process.stdout.write(`②(r1) zh visible after target quit[${id}]=${card.textContent}\n`);
    }
    expect(seam.observedExec).toEqual([]);

    // Check launches Mail for real (dialog budget, since the answer is still pending) and restores Available;
    // Reminders stays withheld, and Mail is now the confirmed-grant control.
    seam.scripts.Mail = {
      stdout: 'Work\nPersonal',
      onSettle: () => {
        seam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
      },
    };
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('native-connector-card-mail')).getByRole('button', { name: '检查' }));
    });
    expect(seam.observedExec).toEqual([{ cmd: 'osascript', app: 'Mail', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);
    const checkedMail = screen.getByTestId('native-connector-card-mail');
    expect(checkedMail.querySelector('.text-badge-success')?.textContent).toBe('可用');
    expect(checkedMail.querySelector('p')?.textContent).toBe('已允许访问邮件。');
    const withheldReminders = screen.getByTestId('native-connector-card-reminders');
    expect(withheldReminders.querySelector('.text-badge-info')?.textContent).toBe('未检查');
    expect(withheldReminders.querySelector('p')?.textContent).toBe(
      zh.settings.nativeConnectors.grid.detailCode.unchecked.replaceAll('{name}', '提醒事项'),
    );
    process.stdout.write(`②(r1) zh visible after Mail Check: mail=${checkedMail.textContent} | rem=${withheldReminders.textContent}\n`);

    // Same withheld state in English.
    cleanup();
    seam.locale = 'en';
    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    const enMail = await screen.findByTestId('native-connector-card-mail');
    const enReminders = screen.getByTestId('native-connector-card-reminders');
    expect(enMail.querySelector('.text-badge-success')?.textContent).toBe('Available');
    expect(enMail.querySelector('p')?.textContent).toBe('Mail access allowed.');
    expect(enReminders.querySelector('.text-badge-info')?.textContent).toBe('Unchecked');
    expect(enReminders.querySelector('p')?.textContent).toBe(
      en.settings.nativeConnectors.grid.detailCode.unchecked.replaceAll('{name}', 'Reminders'),
    );
    expect(within(enReminders).queryByRole('button', { name: 'Open System Settings' })).toBeNull();
    process.stdout.write(`②(r1) en visible: mailControl=${enMail.textContent} | rem=${enReminders.textContent}\n`);

    // The Reminders target runs again and the system confirms the grant: the card returns to Available on refresh.
    cleanup();
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;
    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    const restoredReminders = await screen.findByTestId('native-connector-card-reminders');
    expect(restoredReminders.querySelector('.text-badge-success')?.textContent).toBe('Available');
    expect(restoredReminders.querySelector('p')?.textContent).toBe('Reminders access allowed.');
    process.stdout.write(`②(r1) en visible after grant confirmed again: rem=${restoredReminders.textContent}\n`);
    expect(seam.observedExec).toEqual([{ cmd: 'osascript', app: 'Mail', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);
  });

  it('③ classifies the first Reminders Don\'t Allow after the 15s ordinary deadline as not_authorized under the dialog budget, contrasting with an unconfirmed timeout', async () => {
    vi.useFakeTimers();
    seam.locale = 'zh';
    seam.enabledNative = ['reminders'];
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    seam.scripts.Reminders = {
      delayMs: 20_000,
      error: appleEventsDenied('Reminders'),
      onSettle: () => {
        seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1743;
      },
    };

    const callRoute = wireProductionConnectorRoute();
    const probeResPromise = callRoute('probe', { connectorId: 'reminders' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    const probeRes = await probeResPromise;
    expect(probeRes.success).toBe(false);

    expect(seam.observedExec).toEqual([
      { cmd: 'osascript', app: 'Reminders', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS },
    ]);

    const afterFirstDeny = ((await callRoute('listStatuses')).data as ConnectorStatusSummary[])[0];
    process.stdout.write(`③ first Don't Allow observedExec=${JSON.stringify(seam.observedExec)} status=${JSON.stringify(afterFirstDeny)}\n`);
    expect(afterFirstDeny).toMatchObject({
      id: 'reminders',
      connected: false,
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    await act(async () => { await Promise.resolve(); });
    const deniedCard = screen.getByTestId('native-connector-card-reminders');
    expect(deniedCard.querySelector('.text-badge-danger')?.textContent).toBe('检查失败');
    expect(deniedCard.querySelector('p')?.textContent).toBe(
      zh.settings.nativeConnectors.grid.detailCode.automation_not_authorized.replaceAll('{name}', '提醒事项'),
    );
    expect(within(deniedCard).getByRole('button', { name: '打开系统设置' })).toBeTruthy();

    // Ordinary timeout control: after the kill the target is not running, so there is no proof of an unanswered dialog.
    cleanup();
    resetRemindersConnectorReadiness();
    seam.observedExec = [];
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    seam.scripts.Reminders = {
      delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000,
      onSettle: () => { seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600; },
    };

    const timeoutResPromise = callRoute('probe', { connectorId: 'reminders' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    });
    const timeoutRes = await timeoutResPromise;
    expect(timeoutRes.success).toBe(false);
    expect(seam.observedExec).toEqual([
      { cmd: 'osascript', app: 'Reminders', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS },
    ]);

    const afterTimeout = ((await callRoute('listStatuses')).data as ConnectorStatusSummary[])[0];
    process.stdout.write(`③ true timeout observedExec=${JSON.stringify(seam.observedExec)} status=${JSON.stringify(afterTimeout)}\n`);
    expect(afterTimeout).toMatchObject({
      id: 'reminders',
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
      errorCode: undefined,
    });

    render(React.createElement(NativeConnectorsSection, { presentation: 'grid' }));
    await act(async () => { await Promise.resolve(); });
    const timeoutCard = screen.getByTestId('native-connector-card-reminders');
    expect(timeoutCard.querySelector('.text-badge-danger')?.textContent).toBe('检查失败');
    expect(timeoutCard.querySelector('p')?.textContent).toBe(
      zh.settings.nativeConnectors.grid.detailCode.timeout.replaceAll('{name}', '提醒事项'),
    );
    expect(within(timeoutCard).queryByRole('button', { name: '打开系统设置' })).toBeNull();
  });
});
