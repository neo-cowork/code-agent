// Evidence class: hermetic-protocol (production registerEnvAssistHandlers route, fake native bridges). A headless run cannot trigger real TCC.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';

const logs = vi.hoisted(() => ({ warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createLogger: () => logs,
}));
vi.mock('../../../../../src/host/runtime/envResumeWaiter', () => ({
  armEnvResumeOnSessionReturn: vi.fn(),
  clearEnvResumeWaiter: vi.fn(),
  continueParkedEnvRun: vi.fn(async () => undefined),
  recheckOfflineRun: vi.fn(async () => false),
}));
vi.mock('../../../../../src/host/app/applicationRunRegistry', () => ({ getApplicationRunRegistry: () => ({}) }));

import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';

const native = { automation: -1744 as 0 | -1743 | -1744 | -600, calendar: 0 as 0 | 1 | 2 | 3 | 4 };
const passiveBridge = {
  AXIsProcessTrusted: async () => false,
  CGPreflightScreenCaptureAccess: async () => false,
  IOHIDCheckAccess: async () => 2 as const,
  AEDeterminePermissionToAutomateTarget: async (_targetBundleId: string, askUserIfNeeded: false) => {
    expect(askUserIfNeeded).toBe(false);
    return native.automation;
  },
  EKAuthorizationStatusForEvents: async () => native.calendar,
} satisfies PassiveBridge;
const grantBridge = {
  requestAccessibility: async () => undefined,
  CGRequestScreenCaptureAccess: async () => undefined,
  IOHIDRequestAccess: async () => undefined,
  AEDeterminePermissionToAutomateTarget: async (_targetBundleId: string, askUserIfNeeded: true) => {
    expect(askUserIfNeeded).toBe(true);
    native.automation = 0;
  },
  requestFullAccessToEvents: async () => { native.calendar = 3; },
} satisfies PromptingBridge;

function grantNotice(id: string, klass: EnvAssistNotice['class'], target: string, pane: 'automation' | 'calendars' | 'screenCapture'): EnvAssistNotice {
  return {
    id, sessionId: 's', runId: `run-${id}`, class: klass,
    target: { id: target, labelKey: `env.target.${target}` }, phase: 'needs_user', sentenceKey: 'env.sentence.test',
    action: { kind: 'request_grant', labelKey: 'env.allow.test', payload: { pane } },
    resume: { mode: 'manual' }, updatedAt: 1,
  };
}

let handler: HandlerFn | undefined;
let notices: Map<string, EnvAssistNotice>;
let helperGrant: ReturnType<typeof vi.fn<() => Promise<'requested'>>>;

function actLogCalls(): unknown[][] {
  return logs.info.mock.calls.filter(([message]) => message === 'Env-assist act settled');
}

async function click(payload: unknown): Promise<{ status: string; outcome?: { status: string } }> {
  const response = await handler!({} as never, { action: 'act', payload }) as { success: boolean; data: { status: string; outcome?: { status: string } } };
  expect(response.success).toBe(true);
  return response.data;
}

function expectOneActLog(label: string, expected: Record<string, unknown>): void {
  const calls = actLogCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toEqual(expected);
  process.stdout.write(`[env-assist-act-log ${label}] ${JSON.stringify({ message: calls[0][0], ...(calls[0][1] as Record<string, unknown>) })}\n`);
}

beforeEach(() => {
  logs.info.mockClear(); logs.warn.mockClear(); logs.debug.mockClear(); logs.error.mockClear();
  native.automation = -1744; native.calendar = 0;
  notices = new Map([
    ['helper-click', grantNotice('helper-click', 'perm_screen_recording', 'helperScreen', 'screenCapture')],
    ['automation-click', grantNotice('automation-click', 'perm_automation', 'mail', 'automation')],
    ['calendar-click', grantNotice('calendar-click', 'perm_calendars', 'calendar', 'calendars')],
  ]);
  helperGrant = vi.fn(async () => 'requested' as const);
  vi.spyOn(ipcHost, 'handle').mockImplementation((_channel, fn) => { handler = fn; });
  registerEnvAssistHandlers({
    available: () => true,
    open: vi.fn(async () => true),
    findNotice: async (id) => notices.get(id),
    passiveBridge,
    grantBridge,
    cuaHelperGrantBridge: { requestHelperGrant: helperGrant },
    cuaHelperState: async () => ({ status: 'known', accessibility: true, screenRecording: true }),
    resolve: async () => undefined,
    calendarGranted: async () => undefined,
    sleep: async () => undefined,
    now: () => 0,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('envAssist act click logging through the production IPC entry', () => {
  it('helper click logs pane, noticeId, checked status and granted outcome once', async () => {
    const result = await click({ noticeId: 'helper-click', actionKind: 'request_grant', payload: { pane: 'screenCapture' } });
    expect(result).toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    expect(helperGrant).toHaveBeenCalledTimes(1);
    expectOneActLog('helper', {
      noticeId: 'helper-click', actionKind: 'request_grant', pane: 'screenCapture', noticeClass: 'perm_screen_recording',
      status: 'checked', outcome: 'granted', route: 'helper',
    });
  });

  it('automation click logs pane, noticeId, checked status and granted outcome once', async () => {
    const result = await click({ noticeId: 'automation-click', actionKind: 'request_grant', payload: { pane: 'automation' } });
    expect(result).toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    expectOneActLog('automation', {
      noticeId: 'automation-click', actionKind: 'request_grant', pane: 'automation', noticeClass: 'perm_automation',
      status: 'checked', outcome: 'granted', route: 'grant',
    });
  });

  it('calendar click logs pane, noticeId, checked status and granted outcome once', async () => {
    const result = await click({ noticeId: 'calendar-click', actionKind: 'request_grant', payload: { pane: 'calendars' } });
    expect(result).toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    expectOneActLog('calendar', {
      noticeId: 'calendar-click', actionKind: 'request_grant', pane: 'calendars', noticeClass: 'perm_calendars',
      status: 'checked', outcome: 'granted', route: 'calendar',
    });
  });

  it('bad payload logs pane, noticeId, rejected status and null outcome once', async () => {
    const result = await click({ noticeId: 'bad-click', actionKind: 'request_grant', payload: { pane: 'automation', unexpected: true } });
    expect(result).toEqual({ status: 'rejected' });
    expectOneActLog('rejected', {
      noticeId: 'bad-click', actionKind: 'request_grant', pane: 'automation', noticeClass: null,
      status: 'rejected', outcome: null, route: 'rejected_input',
    });
  });
});
