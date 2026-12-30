// @vitest-environment jsdom
// ============================================================================
// N-QA26-21-CRON-STALE — Real login-wall pause settlement & notification routing.
// Real file-backed production-schema SQLite, real CronService, real
// enforceBrowserLoginWallStop gate (local signed-out fixture), real
// notificationService (spied without replacement to count host calls before
// throttling/dedupe), and mounted useCronOsNotification hook in jsdom.
// ============================================================================

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { getPermissionModeManager } from '../../../src/host/permissions/modes';
import { takeUnattendedApprovalTimeout } from '../../../src/host/agent/unattendedApprovalTerminal';
import { enforceBrowserLoginWallStop } from '../../../src/host/tools/vision/browserLoginWallGate';
import {
  settleCronLoginWallPause,
  type CronLoginWallPauseHooks,
} from '../../../src/host/cron/cronLoginWallPause';
import { setBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { CRON_GUARDRAILS } from '../../../src/shared/constants/timeouts';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../src/shared/ipc';
import { CRON_LOGIN_WALL_STOP } from '../../../src/shared/utils/browserLoginWall';
import {
  CRON_LOGIN_WALL_PAUSE_REASON,
  CRON_LOGIN_WALL_PAUSED_CODE,
  getCronLoginWallPause,
  isCronJobLoginWallPaused,
} from '../../../src/shared/utils/cronLoginWallPause';

const hostState = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  language: 'zh' as 'zh' | 'en',
  broadcasts: [] as Array<{ channel: string; payload: unknown }>,
}));

const rendererHook = vi.hoisted(() => ({
  show: null as null | ((e: NotificationShowEvent) => void),
  click: null as null | ((e: { payload: { id: string; sessionId?: string; jobId?: string; failure?: boolean } }) => void),
  unlisten: vi.fn(),
  action: null as null | (() => void),
  parked: [] as Array<{ sessionId: string; status: string }>,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => hostState.db,
    getSession: () => null,
  }),
}));

vi.mock('../../../src/host/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/platform')>();
  return {
    ...actual,
    Notification: { isSupported: () => true },
    AppWindow: { getFocusedWindow: () => null },
    broadcastToRenderer: vi.fn((channel: string, payload: unknown) => {
      hostState.broadcasts.push({ channel, payload });
    }),
    ipcHost: { handle: vi.fn() },
  };
});

vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: hostState.language } }),
  }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));

vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => ({
    onJobCompleted: vi.fn(async () => undefined),
    onEvent: vi.fn(async () => undefined),
  }),
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({ on: vi.fn(), removeListener: vi.fn() }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, cb: (e: NotificationShowEvent) => void) => {
      if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) rendererHook.show = cb;
      return () => {
        if (channel === IPC_CHANNELS.NOTIFICATION_SHOW && rendererHook.show === cb) {
          rendererHook.show = null;
        }
      };
    },
    invokeDomain: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({
  listenTauriEvent: vi.fn(async (_name: string, cb: (e: { payload: { id: string; sessionId?: string; jobId?: string; failure?: boolean } }) => void) => {
    rendererHook.click = cb;
    return rendererHook.unlisten;
  }),
}));

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: { listParkedApprovals: vi.fn(async () => rendererHook.parked) },
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  default: { grantLoginPassThrough: vi.fn(async () => null) },
}));

vi.mock('../../../src/renderer/utils/osNotification', () => ({
  postOsNotification: vi.fn(async () => undefined),
  registerNotificationClick: vi.fn(async (cb: () => void) => {
    rendererHook.action = cb;
    return async () => {};
  }),
}));

import { CronService } from '../../../src/host/cron/cronService';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { languages } from '../../../src/renderer/i18n';

const FIXTURE_ORIGIN_A = 'http://127.0.0.1:41234';
const FIXTURE_ORIGIN_B = 'http://127.0.0.1:41235';
const noopLogger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('N-QA26-21-CRON-STALE login-wall pause threshold, idempotency, and notification click routing', () => {
  let dbDir: string;
  let dbPath: string;
  let activeService: CronService | null = null;
  let sessionSeq = 0;
  let notifySpy: ReturnType<typeof vi.spyOn<typeof notificationService, 'notifyTaskComplete'>>;
  let openSession: Mock<(sessionId: string) => void>;
  let prevAppState: ReturnType<typeof useAppStore.getState>;
  let prevCronState: ReturnType<typeof useCronStore.getState>;
  let prevSessionState: ReturnType<typeof useSessionStore.getState>;

  const openDb = () => {
    hostState.db?.close();
    hostState.db = new Database(dbPath);
    hostState.db.pragma('foreign_keys = ON');
  };

  const startService = async () => {
    const service = new CronService();
    await service.initialize();
    activeService = service;
    return service;
  };

  const restartService = async (service: CronService) => {
    await service.shutdown();
    activeService = null;
    openDb();
    return startService();
  };

  const createRecurringBrowserJob = async (service: CronService, name: string, origin: string) => (
    service.createJob({
      name,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '*/5 * * * *' },
      action: {
        type: 'agent',
        agentType: 'default',
        prompt: `Use Browser to open ${origin}/ and report whether migration is complete.`,
      },
      enabled: true,
      maxRetries: 0,
    })
  );

  const runThroughRealLoginWallGate = async (origin: string, tag: string) => {
    sessionSeq += 1;
    const sessionId = `cron-lw-${tag}-sess-${sessionSeq}`;
    const now = Date.now();
    hostState.db!.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, origin, created_at, updated_at)
      VALUES (?, ?, 'openai', 'gpt-5', ?, ?, ?)
    `).run(sessionId, `Scheduled ${tag} run ${sessionSeq}`, JSON.stringify({ kind: 'cron', name: tag }), now, now);
    getPermissionModeManager().markUnattendedSession(sessionId);
    const gated = await enforceBrowserLoginWallStop({
      browserService: {
        getPageContent: async () => ({
          url: `${origin}/`,
          title: 'Please sign in to continue',
          text: 'Please sign in to continue',
          passwordInputPresent: true,
          loginFormPresent: true,
        }),
      },
      context: { sessionId, forceFinalResponse: vi.fn() },
    });
    if (gated && !gated.success) {
      const terminal = takeUnattendedApprovalTimeout(sessionId);
      throw Object.assign(new Error(terminal ?? gated.error ?? 'login wall'), { cronSessionId: sessionId });
    }
    return { sessionId, response: 'unexpected sign-in' };
  };

  const patchExecuteAction = (service: CronService, origin: string, tag: string) => {
    let calls = 0;
    vi.spyOn(service as unknown as { executeAction: () => Promise<unknown> }, 'executeAction')
      .mockImplementation(async () => {
        calls += 1;
        return runThroughRealLoginWallGate(origin, tag);
      });
    return { calls: () => calls };
  };

  const runScheduledTick = async (service: CronService, jobId: string) => {
    await (service as unknown as { runScheduledJob: (id: string) => Promise<void> }).runScheduledJob(jobId);
  };

  const hostNotices = () => notifySpy.mock.calls.map((call) => call[0]);
  const emittedShowEvents = () => hostState.broadcasts
    .filter((b) => b.channel === IPC_CHANNELS.NOTIFICATION_SHOW)
    .map((b) => b.payload as NotificationShowEvent);
  const emittedSettledEvents = () => hostState.broadcasts
    .filter((b) => b.channel === IPC_CHANNELS.CRON_EXECUTION_SETTLED)
    .map((b) => b.payload as { sessionId: string; executionId: string; status: string });

  const mountHook = async () => {
    openSession = vi.fn<(sessionId: string) => void>();
    renderHook(() => useCronOsNotification(languages[useAppStore.getState().language].cronCenter, openSession));
    await flush();
  };

  const clickNotification = async (id: string) => {
    rendererHook.click!({ payload: { id } });
    await flush();
  };

  beforeEach(() => {
    sessionSeq = 0;
    hostState.language = 'zh';
    hostState.broadcasts = [];
    rendererHook.show = null;
    rendererHook.click = null;
    rendererHook.action = null;
    rendererHook.parked = [];
    rendererHook.unlisten.mockClear();
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '0');
    notificationService.setNativeNotificationSender(null);
    notificationService.clearRecentNotifications();
    setBrowserWindowInteractionProbe(() => true);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    prevAppState = useAppStore.getState();
    prevCronState = useCronStore.getState();
    prevSessionState = useSessionStore.getState();
    useCronStore.setState({ selectedJobId: null, isEditorOpen: false, editingJobId: null });
    useAppStore.setState({
      showCronCenter: false,
      cronCenterRunsRequested: false,
      cronCenterJobDetailRequested: null,
      language: 'zh',
    });
    useSessionStore.setState({ sessions: [] as never, currentSessionId: null, unreadSessionIds: new Set() });

    dbDir = realpathSync(mkdtempSync(join(tmpdir(), 'qa26-21-lw-db-')));
    dbPath = join(dbDir, 'code-agent.db');
    const initDb = new Database(dbPath);
    initDb.pragma('foreign_keys = ON');
    applySchema(initDb, noopLogger as never);
    applySessionsMigrations(initDb, noopLogger as never);
    applyConversationBranchSchema(initDb, { backfillLegacy: false });
    initDb.close();
    openDb();

    // Spy on the real notificationService WITHOUT replacing it so we count host
    // calls before downstream throttling/dedupe AND capture actual emitted events.
    notifySpy = vi.spyOn(notificationService, 'notifyTaskComplete');
  });

  afterEach(async () => {
    cleanup();
    await activeService?.shutdown();
    activeService = null;
    hostState.db?.close();
    hostState.db = null;
    notificationService.clearRecentNotifications();
    notificationService.setNativeNotificationSender(null);
    setBrowserWindowInteractionProbe(null);
    useAppStore.setState({
      showCronCenter: prevAppState.showCronCenter,
      cronCenterRunsRequested: prevAppState.cronCenterRunsRequested,
      cronCenterJobDetailRequested: prevAppState.cronCenterJobDetailRequested,
      language: prevAppState.language,
    });
    useCronStore.setState({
      selectedJobId: prevCronState.selectedJobId,
      isEditorOpen: prevCronState.isEditorOpen,
      editingJobId: prevCronState.editingJobId,
    });
    useSessionStore.setState({
      sessions: prevSessionState.sessions,
      currentSessionId: prevSessionState.currentSessionId,
      unreadSessionIds: prevSessionState.unreadSessionIds,
    });
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dbDir, { recursive: true, force: true });
  });

  it('pauses on stop 3 after reopen, emits exactly one pause event routed to the originating session, and still notifies a second job', async () => {
    expect(CRON_GUARDRAILS.MAX_CONSECUTIVE_LOGIN_WALL_STOPS).toBe(3);

    let service = await startService();
    const jobA = await createRecurringBrowserJob(service, 'Billing check A', FIXTURE_ORIGIN_A);
    patchExecuteAction(service, FIXTURE_ORIGIN_A, 'jobA');

    // Stops 1 & 2: must NOT pause; schedule & enabled stay intact.
    await runScheduledTick(service, jobA.id);
    expect(isCronJobLoginWallPaused(service.getJob(jobA.id))).toBe(false);
    expect(service.getJob(jobA.id)?.enabled).toBe(true);
    expect(service.getJob(jobA.id)?.schedule).toEqual(jobA.schedule);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_STOP && n.jobId === jobA.id)).toHaveLength(1);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE)).toHaveLength(0);

    await runScheduledTick(service, jobA.id);
    expect(isCronJobLoginWallPaused(service.getJob(jobA.id))).toBe(false);
    expect(service.getJob(jobA.id)?.enabled).toBe(true);
    expect(service.getJob(jobA.id)?.schedule).toEqual(jobA.schedule);
    // Cooldown suppresses duplicate ordinary reminder on stop 2.
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_STOP && n.jobId === jobA.id)).toHaveLength(1);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE)).toHaveLength(0);

    // Reopen SQLite and restart CronService between stop 2 and stop 3.
    service = await restartService(service);
    const execPatchA = patchExecuteAction(service, FIXTURE_ORIGIN_A, 'jobA');

    // Stop 3: pauses Job A, preserves schedule & enabled flag, suppresses ordinary reminder.
    await runScheduledTick(service, jobA.id);
    const pausedA = service.getJob(jobA.id)!;
    const execsA = service.getJobExecutions(jobA.id, 20);
    const exec3A = execsA.at(-1)!;
    expect(execsA).toHaveLength(3);
    expect(pausedA.enabled).toBe(true);
    expect(pausedA.schedule).toEqual(jobA.schedule);
    expect(pausedA.nextRunAt).toBeUndefined();
    expect(getCronLoginWallPause(pausedA)).toMatchObject({
      reason: CRON_LOGIN_WALL_PAUSE_REASON,
      siteOrigin: FIXTURE_ORIGIN_A,
      executionId: exec3A.id,
    });

    // Count host calls BEFORE downstream delivery throttling or click deduplication.
    const jobAHostNotices = hostNotices().filter((n) => n.jobId === jobA.id);
    expect(jobAHostNotices.map((n) => n.code)).toEqual([
      CRON_LOGIN_WALL_STOP,
      CRON_LOGIN_WALL_PAUSED_CODE,
    ]);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE && n.jobId === jobA.id)).toHaveLength(1);

    // Verify settlement event and emitted real NOTIFICATION_SHOW event match persisted exec3A.
    const settledA = emittedSettledEvents().filter((e) => e.status === 'paused' && e.executionId === exec3A.id);
    expect(settledA).toEqual([{
      sessionId: exec3A.sessionId ?? '',
      executionId: exec3A.id,
      status: 'paused',
    }]);

    const pauseEventsA = emittedShowEvents().filter(
      (e) => e.code === CRON_LOGIN_WALL_PAUSED_CODE && e.jobId === jobA.id,
    );
    expect(pauseEventsA).toHaveLength(1);
    const actualPauseEventA = pauseEventsA[0];
    expect(actualPauseEventA).toMatchObject({
      jobId: jobA.id,
      sessionId: exec3A.sessionId,
      code: CRON_LOGIN_WALL_PAUSED_CODE,
      siteOrigin: FIXTURE_ORIGIN_A,
      failure: true,
    });

    // Re-invoke settleCronLoginWallPause directly against the already-paused job with the same execution.
    const pauseHooks = (service as unknown as { loginWallPauseHooks: () => CronLoginWallPauseHooks }).loginWallPauseHooks();
    const reinvoked = await settleCronLoginWallPause(jobA.id, exec3A, false, pauseHooks, Date.now());
    expect(reinvoked).toBe(false);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE && n.jobId === jobA.id)).toHaveLength(1);
    expect(emittedSettledEvents().filter((e) => e.status === 'paused' && e.executionId === exec3A.id)).toHaveLength(1);

    // Restart while paused with backdated execution history and trigger a tick: no extra run or alert.
    const twoMinutesAgo = Date.now() - 120_000;
    hostState.db!.prepare('UPDATE cron_executions SET started_at = ?, scheduled_at = ? WHERE job_id = ?')
      .run(twoMinutesAgo, twoMinutesAgo, jobA.id);
    const callsBeforeRestart = execPatchA.calls();
    service = await restartService(service);
    const afterRestartPatchA = patchExecuteAction(service, FIXTURE_ORIGIN_A, 'jobA-after');
    await flush();
    await runScheduledTick(service, jobA.id);
    expect(callsBeforeRestart).toBe(1);
    expect(afterRestartPatchA.calls()).toBe(0);
    expect(service.getJobExecutions(jobA.id, 20)).toHaveLength(3);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE && n.jobId === jobA.id)).toHaveLength(1);

    // Pass the ACTUAL emitted pause NOTIFICATION_SHOW event through the mounted hook,
    // followed by a newer decoy from another session, then click the original event ID twice.
    await mountHook();
    rendererHook.show!(actualPauseEventA);
    rendererHook.show!({
      id: 'decoy-newer-notif',
      title: 'Decoy completion',
      body: 'Another session finished',
      sessionId: 'decoy-other-session',
    });
    await clickNotification(actualPauseEventA.id);
    expect(openSession).toHaveBeenCalledExactlyOnceWith(exec3A.sessionId);

    // Second click on the same ID must be ignored.
    await clickNotification(actualPauseEventA.id);
    expect(openSession).toHaveBeenCalledTimes(1);

    // A different job reaching its threshold must still pause and emit its own pause notification.
    const jobB = await createRecurringBrowserJob(service, 'Inventory check B', FIXTURE_ORIGIN_B);
    patchExecuteAction(service, FIXTURE_ORIGIN_B, 'jobB');
    await runScheduledTick(service, jobB.id);
    await runScheduledTick(service, jobB.id);
    expect(isCronJobLoginWallPaused(service.getJob(jobB.id))).toBe(false);
    await runScheduledTick(service, jobB.id);
    expect(isCronJobLoginWallPaused(service.getJob(jobB.id))).toBe(true);

    const exec3B = service.getJobExecutions(jobB.id, 20).at(-1)!;
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE && n.jobId === jobB.id)).toHaveLength(1);
    expect(hostNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE).map((n) => n.jobId)).toEqual([jobA.id, jobB.id]);

    const pauseEventsB = emittedShowEvents().filter(
      (e) => e.code === CRON_LOGIN_WALL_PAUSED_CODE && e.jobId === jobB.id,
    );
    expect(pauseEventsB).toHaveLength(1);
    expect(pauseEventsB[0]).toMatchObject({
      jobId: jobB.id,
      sessionId: exec3B.sessionId,
      code: CRON_LOGIN_WALL_PAUSED_CODE,
      siteOrigin: FIXTURE_ORIGIN_B,
      failure: true,
    });

    rendererHook.show!(pauseEventsB[0]);
    await clickNotification(pauseEventsB[0].id);
    expect(openSession).toHaveBeenCalledTimes(2);
    expect(openSession).toHaveBeenNthCalledWith(2, exec3B.sessionId);
  });
});
