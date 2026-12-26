// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';
import { CRON_CONNECTOR_LOST } from '../../../src/shared/constants/cronErrors';
import failureClick from '../../../src-tauri/src/notification_click_fixtures/failure-click.json';
import ipcService from '../../../src/renderer/services/ipcService';
import { sessionAutomationClient } from '../../../src/renderer/services/sessionAutomationClient';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { CRON_FAILURE_CODE } from '../../../src/shared/utils/cronFailureClassification';

const h = vi.hoisted(() => ({
  show: null as null | ((e: unknown) => void),
  click: null as null | ((e: { payload: { id: string; sessionId?: string; jobId?: string; failure?: boolean } }) => void),
  unlisten: vi.fn(),
  action: null as null | (() => void),
  parked: [] as Array<{ sessionId: string; status: string; startedByFirstWake?: boolean }>,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, cb: (e: unknown) => void) => {
      if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) h.show = cb;
      return () => {};
    },
    invokeDomain: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({
  listenTauriEvent: vi.fn(async (_n: string, cb: (e: { payload: { id: string; sessionId?: string; jobId?: string; failure?: boolean } }) => void) => {
    h.click = cb;
    return h.unlisten;
  }),
}));
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: { listParkedApprovals: vi.fn(async () => h.parked) },
}));
vi.mock('../../../src/renderer/utils/osNotification', () => ({
  postOsNotification: vi.fn(async () => undefined),
  registerNotificationClick: vi.fn(async (cb: () => void) => {
    h.action = cb;
    return async () => {};
  }),
}));

import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { postOsNotification } from '../../../src/renderer/utils/osNotification';
import { toast } from '../../../src/renderer/hooks/useToast';
import { languages } from '../../../src/renderer/i18n';

const flush = () => new Promise((r) => setTimeout(r, 20));
const done = { id: 'a', title: 'done', body: 'ok', sessionId: 'sess-a' };
const ask = { id: 'b', title: 'ask', body: 'approve?', sessionId: 'sess-b', urgent: true };

const connectorLost = { ...ask, sessionId: '', jobId: 'job-connector', code: CRON_CONNECTOR_LOST };
const feishuFocus = { kind: 'connector', id: 'feishu', source: 'cron-connector-lost' };

const { openCapabilityHub: originalOpenCapabilityHub } = useAppStore.getState();

let open: Mock<(sessionId: string) => void>;
const mount = async () => {
  open = vi.fn<(sessionId: string) => void>();
  renderHook(() => useCronOsNotification(languages[useAppStore.getState().language].cronCenter, open));
  await flush();
};
const click = async (id: string) => { h.click!({ payload: { id } }); await flush(); };

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  h.parked = [];
  vi.mocked(ipcService.invokeDomain).mockClear();
  vi.mocked(sessionAutomationClient.listParkedApprovals).mockClear();
  h.click = null;
  h.unlisten.mockClear();
  vi.mocked(postOsNotification).mockClear();
  useCronStore.setState({ selectedJobId: null, isEditorOpen: false, editingJobId: null });
  useAppStore.setState({
    openCapabilityHub: originalOpenCapabilityHub,
    settingsCapabilityFocus: null, showCapabilityHub: false, capabilityHubTab: 'skills',
    showSettings: false, settingsReturnTo: null, showCronCenter: false,
    cronCenterRunsRequested: false, cronCenterJobDetailRequested: null,
  });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('notification-clicked 路由', () => {
  it('完成事件 → 打开该 run 的会话', async () => {
    await mount();
    h.show!(done);
    await click('a');
    expect(open).toHaveBeenCalledWith('sess-a');
  });

  it('opens the only distinct session in a digest', async () => {
    await mount();
    h.show!({ ...done, sessionId: '', sessionIds: ['sess-a', 'sess-a'] });
    await click(done.id);
    expect(open).toHaveBeenCalledExactlyOnceWith('sess-a');
  });

  it('expands the sidebar and marks every folded session unread without switching views', async () => {
    const { currentSessionId, unreadSessionIds } = useSessionStore.getState();
    const { sidebarCollapsed } = useAppStore.getState();
    useSessionStore.setState({ currentSessionId: 'sess-a', unreadSessionIds: new Set() });
    useAppStore.setState({ sidebarCollapsed: true, showCronCenter: true });
    try {
      await mount();
      h.show!({ ...done, sessionId: '', sessionIds: ['sess-a', 'sess-b', 'sess-a'] });
      vi.mocked(postOsNotification).mock.lastCall?.[1]?.onOpen?.();
      expect(useAppStore.getState().sidebarCollapsed).toBe(false);
      expect(useAppStore.getState().showCronCenter).toBe(true);
      expect(useSessionStore.getState().unreadSessionIds).toEqual(new Set(['sess-a']));
      expect(open).toHaveBeenCalledExactlyOnceWith('sess-b');
    } finally {
      useSessionStore.setState({ currentSessionId, unreadSessionIds });
      useAppStore.setState({ sidebarCollapsed });
    }
  });

  it('notification-clicked for a digest id routes through clickById to the newest session', async () => {
    const { currentSessionId, unreadSessionIds } = useSessionStore.getState();
    const { sidebarCollapsed } = useAppStore.getState();
    useSessionStore.setState({ currentSessionId: 'sess-outside', unreadSessionIds: new Set() });
    useAppStore.setState({ sidebarCollapsed: true });
    try {
      await mount();
      h.show!({
        id: 'digest-click',
        title: '3 more notifications',
        body: 'folded completions',
        sessionId: '',
        sessionIds: ['sess-a', 'sess-b', 'sess-c'],
      });
      await click('digest-click');
      expect(open).toHaveBeenCalledExactlyOnceWith('sess-c');
      expect(useSessionStore.getState().unreadSessionIds).toEqual(new Set(['sess-a', 'sess-b']));
      expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    } finally {
      useSessionStore.setState({ currentSessionId, unreadSessionIds });
      useAppStore.setState({ sidebarCollapsed });
    }
  });

  it('needs-input 且有 pending 待审批 → 自动化中心 runs 页（中心已开在 jobs 也行）', async () => {
    h.parked = [{ sessionId: 'sess-b', status: 'pending' }];
    useAppStore.setState({ showCronCenter: true });
    await mount();
    h.show!(ask);
    await click('b');
    expect(open).not.toHaveBeenCalled();
    expect(useAppStore.getState().showCronCenter).toBe(true);
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(true);
  });

  it.each([
    ['用户自己发起的会话 → 回该会话（卡在聊天里原位）', { id: 'sess-b' }, 'session'],
    ['定时运行会话 → 运行记录页', { id: 'sess-b', origin: { kind: 'cron', id: 'job-1', name: 'Daily brief' } }, 'runs'],
    ['专家首次见面 → 回该会话', { id: 'sess-b', origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'calendar-expert', trigger: 'first_wake' } } }, 'session'],
  ])('needs-input 有 pending 停车行：%s', async (_n, session, dest) => {
    h.parked = [{ sessionId: 'sess-b', status: 'pending' }];
    const prev = useSessionStore.getState().sessions;
    useSessionStore.setState({ sessions: [session] as never });
    try {
      await mount();
      h.show!(ask);
      await click('b');
      if (dest === 'session') expect(open).toHaveBeenCalledWith('sess-b');
      else expect(open).not.toHaveBeenCalled();
      expect(useAppStore.getState().cronCenterRunsRequested).toBe(dest === 'runs');
    } finally {
      useSessionStore.setState({ sessions: prev });
    }
  });

  it('needs-input 无待审批项（或仅 orphaned）→ 会话', async () => {
    h.parked = [{ sessionId: 'sess-b', status: 'orphaned' }];
    await mount();
    h.show!(ask);
    await click('b');
    expect(open).toHaveBeenCalledWith('sess-b');
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
  });

  it('仅 jobId → 自动化中心并选中该任务', async () => {
    await mount();
    h.show!({ id: 'j', title: 't', body: 'b', jobId: 'job-9', urgent: true });
    await click('j');
    expect(open).not.toHaveBeenCalled();
    expect(useCronStore.getState().selectedJobId).toBe('job-9');
    expect(useAppStore.getState().showCronCenter).toBe(true);
  });

  it.each(['banner', 'toast'])('project-folder failure opens its job from the %s', async (surface) => {
    await mount();
    useAppStore.getState().openSettingsWithReturn('model', 'chat');
    useCronStore.getState().openEditEditor('job-other');
    h.show!({ ...ask, code: CRON_FAILURE_CODE, failure: true, failureKind: 'project_trust', jobId: 'job-trust' });

    if (surface === 'banner') await click(ask.id);
    else vi.mocked(postOsNotification).mock.lastCall?.[1]?.onOpen?.();

    expect(open).not.toHaveBeenCalled();
    expect(useCronStore.getState().selectedJobId).toBe('job-trust');
    expect(useCronStore.getState().isEditorOpen).toBe(false);
    expect(useAppStore.getState().showCronCenter).toBe(true);
    expect(useAppStore.getState().showSettings).toBe(false);
    expect(useAppStore.getState().settingsReturnTo).toBeNull();
    expect(useAppStore.getState().cronCenterJobDetailRequested).toEqual({ jobId: 'job-trust', sessionId: ask.sessionId });

    useAppStore.getState().closeSecondaryPages();
    expect(useAppStore.getState().cronCenterJobDetailRequested).toBeNull();
  });

  it.each([
    { failureKind: 'quota', jobId: 'job-quota' },
    { failureKind: 'project_trust' },
  ])('failure still opens the session when the job route does not apply (%j)', async (fields) => {
    await mount();
    h.show!({ ...ask, code: CRON_FAILURE_CODE, failure: true, ...fields });
    await click(ask.id);

    expect(open).toHaveBeenCalledExactlyOnceWith(ask.sessionId);
    expect(useCronStore.getState().selectedJobId).toBeNull();
    expect(useAppStore.getState().showCronCenter).toBe(false);
  });

  it('native click on a signed-out connector notification focuses the Feishu card', async () => {
    const selectJob = vi.spyOn(useCronStore.getState(), 'selectJob');
    await mount();
    h.show!({ ...connectorLost, connectorId: 'feishu' });
    await click(ask.id);

    expect(useAppStore.getState().settingsCapabilityFocus).toMatchObject(feishuFocus);
    expect(useAppStore.getState().capabilityHubTab).toBe('connectors');
    expect(useAppStore.getState().showCapabilityHub).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(selectJob).not.toHaveBeenCalled();
    expect(useAppStore.getState().showCronCenter).toBe(false);
  });

  it('missed-alert toast action focuses the signed-out connector card', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('missed-connector');
    await mount();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    h.show!({ ...connectorLost, connectorId: 'feishu' });
    expect(warning).not.toHaveBeenCalled();

    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));
    expect(warning).toHaveBeenCalledTimes(1);
    const action = warning.mock.calls[0][1];
    expect(action?.label).toBe(languages[useAppStore.getState().language].cronCenter.failureToastView);
    action!.onClick();

    expect(useAppStore.getState().settingsCapabilityFocus).toMatchObject(feishuFocus);
  });

  it.each([undefined, ''])('opens the Connectors tab and warns once when connectorId is %j', async (connectorId) => {
    const openCapabilityHub = vi.spyOn(useAppStore.getState(), 'openCapabilityHub');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mount();
    h.show!({ ...connectorLost, connectorId });
    await click(ask.id);

    expect(openCapabilityHub).toHaveBeenCalledExactlyOnceWith('connectors');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[useCronOsNotification] connector-lost notification without connectorId; opening Connectors page',
    );
    expect(useAppStore.getState().settingsCapabilityFocus).toBeNull();
  });

  it.each([
    ['完成', { id: 'jc', title: 't', body: 'b', jobId: 'job-c' }, 'job-c'],
    ['失败', { id: 'jf', title: 't', body: 'b', jobId: 'job-f', failure: true }, 'job-f'],
  ])('%s事件仅 jobId → 自动化中心并选中该任务', async (_n, ev, jobId) => {
    await mount();
    h.show!(ev);
    await click(ev.id);
    expect(open).not.toHaveBeenCalled();
    expect(useCronStore.getState().selectedJobId).toBe(jobId);
    expect(useAppStore.getState().showCronCenter).toBe(true);
  });

  it('重复事件、事件+旧 onAction 只路由一次', async () => {
    await mount();
    h.show!(done);
    await click('a');
    await click('a');
    h.action!();
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('两条待处理，点第一条 → 打开第一条', async () => {
    await mount();
    h.show!(done);
    h.show!({ id: 'c', title: 't', body: 'b', sessionId: 'sess-c' });
    await click('a');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('sess-a');
  });

  it('卸载时取消 notification-clicked 监听', async () => {
    open = vi.fn<(sessionId: string) => void>();
    const view = renderHook(() => useCronOsNotification({} as never, open as never));
    await flush();
    expect(h.unlisten).not.toHaveBeenCalled();
    view.unmount();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
  });

  it('failure banner keeps the session and job for a cold click after restart', async () => {
    await mount();
    h.show!({ id: 'fail-1', title: 't', body: 'b', sessionId: 'sess-f', jobId: 'job-f', urgent: true, failure: true });
    expect(postOsNotification).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ id: 'fail-1', sessionId: 'sess-f', jobId: 'job-f', failure: true }),
    );
  });

  it('cold failure click opens the session instead of the pending-approval runs page', async () => {
    h.parked = [{ sessionId: 'cold-session', status: 'pending' }];
    await mount();
    h.click!({ payload: { id: 'cold-fail', sessionId: 'cold-session', jobId: 'job-f', failure: true } });
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith('cold-session');
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
    expect(useAppStore.getState().showCronCenter).toBe(false);
  });

  it('cold failure click with only a job opens that automation', async () => {
    await mount();
    h.click!({ payload: { id: 'cold-job', jobId: 'job-9', failure: true } });
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(useCronStore.getState().selectedJobId).toBe('job-9');
    expect(useAppStore.getState().showCronCenter).toBe(true);
  });

  it('cold failure fixture opens the run chat even with a pending approval', async () => {
    const { sessionId } = failureClick.payload;
    h.parked = [{ sessionId, status: 'pending' }];
    await mount();
    vi.mocked(ipcService.invokeDomain).mockResolvedValueOnce({ id: sessionId });
    h.click!(failureClick);
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(ipcService.invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'load', { sessionId });
    expect(sessionAutomationClient.listParkedApprovals).not.toHaveBeenCalled();
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
    expect(useAppStore.getState().showCronCenter).toBe(false);
  });

  it.each([failureClick.payload.sessionId, undefined, ''])('cold failure lands on job for deleted or absent session %s', async (sessionId) => {
    await mount();
    const selectJob = vi.spyOn(useCronStore.getState(), 'selectJob');
    if (sessionId) vi.mocked(ipcService.invokeDomain).mockResolvedValueOnce(null);
    h.click!({ payload: { ...failureClick.payload, sessionId } });
    await flush();
    expect(ipcService.invokeDomain).toHaveBeenCalledTimes(sessionId ? 1 : 0);
    expect(selectJob).toHaveBeenCalledWith(failureClick.payload.jobId);
    expect(useCronStore.getState().selectedJobId).toBe(failureClick.payload.jobId);
    expect(useAppStore.getState().showCronCenter).toBe(true);
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('cold failure lands on the job when desktop load reports the requested session missing', async () => {
    await mount();
    const { sessionId, jobId } = failureClick.payload;
    vi.mocked(ipcService.invokeDomain).mockRejectedValueOnce(new Error(`Session ${sessionId} not found`));
    h.click!(failureClick);
    await flush();
    expect(ipcService.invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'load', { sessionId });
    expect(useCronStore.getState().selectedJobId).toBe(jobId);
    expect(useAppStore.getState().showCronCenter).toBe(true);
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['offline', 'Session another-run not found'])('cold failure still opens the session if load throws %s', async (message) => {
    await mount();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error(message);
    vi.mocked(ipcService.invokeDomain).mockRejectedValueOnce(error);
    h.click!(failureClick);
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session load failed'), error);
    expect(open).toHaveBeenCalledExactlyOnceWith(failureClick.payload.sessionId);
  });

  it('cold failure with no usable destination only warns', async () => {
    await mount();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(ipcService.invokeDomain).mockResolvedValueOnce(null);
    h.click!({ payload: { ...failureClick.payload, jobId: undefined } });
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no session or job'), failureClick.payload.id);
    expect(open).not.toHaveBeenCalled();
    expect(useAppStore.getState().showCronCenter).toBe(false);
  });

  it('hot failure click uses the remembered event without loading the session', async () => {
    await mount();
    h.show!({ ...done, ...failureClick.payload, sessionId: 'remembered', urgent: true });
    h.click!(failureClick);
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith('remembered');
    expect(ipcService.invokeDomain).not.toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'load', expect.anything());
    expect(sessionAutomationClient.listParkedApprovals).not.toHaveBeenCalled();
  });

  it('cold notification-clicked unknown id with sessionId and pending approval → Automation Run records', async () => {
    h.parked = [{ sessionId: 'cold-session', status: 'pending' }];
    await mount();
    h.click!({ payload: { id: 'cold-id', sessionId: 'cold-session' } });
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(useAppStore.getState().showCronCenter).toBe(true);
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(true);
    h.click!({ payload: { id: 'cold-id', sessionId: 'cold-session' } });
    await flush();
  });

  it('cold first-meeting click uses the parked origin before sessions are loaded', async () => {
    h.parked = [{ sessionId: 'cold-session', status: 'pending', startedByFirstWake: true }];
    const openRuns = vi.spyOn(useAppStore.getState(), 'openCronCenterRuns');
    await mount();
    h.click!({ payload: { id: 'cold-id', sessionId: 'cold-session' } });
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith('cold-session');
    expect(openRuns).not.toHaveBeenCalled();
  });

  it.each(['none', 'orphaned', 'other-session'])('cold notification-clicked unknown id without matching pending approval (%s) → session', async (kind) => {
    h.parked = kind === 'none' ? [] : [{ sessionId: kind === 'other-session' ? 'another' : 'cold-session', status: kind === 'orphaned' ? 'orphaned' : 'pending' }];
    await mount();
    h.click!({ payload: { id: 'cold-id', sessionId: 'cold-session' } });
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith('cold-session');
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
  });

  it('未知 id → 不导航并 warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mount();
    h.show!(done);
    await click('nope');
    expect(open).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown notification id'), 'nope');
  });
});
