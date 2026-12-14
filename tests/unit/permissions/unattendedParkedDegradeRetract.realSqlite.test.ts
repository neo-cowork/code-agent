// @vitest-environment jsdom
// Production-entry integration proof for N-FIX-PARKED-BANNER-STALE-AFTER-RESOLVE-FU2-REALRUN-FU1:
// Real OrchestratorPermissionIsland.requestPermission (Bash on unattended + approval-degrade session)
// + real SQLite PendingApprovalRepository + real notificationService singleton
// -> live NOTIFICATION_SHOW broadcasts fed into real useCronOsNotification with fake timers.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import type {
  AgentEvent,
  PermissionAskResult,
  PermissionRequest,
  Session,
} from '../../../src/shared/contract';
import { APPROVAL_NOTIFICATION_TEXT } from '../../../src/shared/i18n/approvalNotification';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../src/shared/ipc';

vi.unmock('better-sqlite3');

const rendererHandlers = vi.hoisted(() => ({
  show: null as null | ((event: NotificationShowEvent) => void),
  click: null as null | (() => void),
  parked: [] as Array<{ sessionId: string; status: string }>,
}));

const platformMocks = vi.hoisted(() => ({
  focusedWindow: {} as object | null,
  language: 'zh',
  broadcast: vi.fn((channel: string, payload: unknown) => {
    if (channel === IPC_CHANNELS.NOTIFICATION_SHOW && rendererHandlers.show) {
      rendererHandlers.show(payload as NotificationShowEvent);
    }
  }),
}));

const dbState = vi.hoisted(() => ({
  approvals: null as unknown,
  sessions: null as { getSession: (id: string) => { title?: string } | null } | null,
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/platform')>();
  return {
    ...actual,
    Notification: { isSupported: () => true },
    AppWindow: {
      ...actual.AppWindow,
      getFocusedWindow: () => platformMocks.focusedWindow,
      getAllWindows: () => (platformMocks.focusedWindow ? [platformMocks.focusedWindow as never] : []),
    },
    broadcastToRenderer: platformMocks.broadcast,
  };
});

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => ({ id: 'test-user' }) }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getPendingApprovalRepo: () => {
      if (!dbState.approvals) throw new Error('database not ready');
      return dbState.approvals;
    },
    getSession: (sessionId: string, options?: { userId?: string | null }) => {
      if (options?.userId && options.userId !== 'test-user') return null;
      return dbState.sessions?.getSession(sessionId) ?? null;
    },
    getRecentMessages: () => [],
  }),
}));

vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => loggerMocks),
  logger: loggerMocks,
  default: loggerMocks,
}));

vi.mock('../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/configService')>();
  return {
    ...actual,
    getConfigService: () => {
      const real = actual.getConfigService();
      return {
        ...real,
        getSettings: () => ({
          ...real.getSettings(),
          ui: { ...real.getSettings().ui, language: platformMocks.language as 'zh' | 'en' },
        }),
        onSettingsUpdated: real.onSettingsUpdated.bind(real),
        isDevModeAutoApproveEnabled: () => false,
      };
    },
  };
});

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: { listParkedApprovals: vi.fn(async () => rendererHandlers.parked) },
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, cb: (event: NotificationShowEvent) => void) => {
      if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) rendererHandlers.show = cb;
      return () => {
        if (rendererHandlers.show === cb) rendererHandlers.show = null;
      };
    },
  },
}));

vi.mock('../../../src/renderer/utils/osNotification', () => ({
  postOsNotification: vi.fn(),
  retractOsNotification: vi.fn(),
  registerNotificationClick: vi.fn(async (cb: () => void) => {
    rendererHandlers.click = cb;
  }),
  reportNotificationHandled: vi.fn(),
}));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import {
  takeUnattendedApprovalDenials,
  UNATTENDED_APPROVAL_TIMEOUT,
} from '../../../src/host/agent/unattendedApprovalTerminal';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
} from '../../../src/host/permissions/modes';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { cronCenterZh } from '../../../src/renderer/i18n/cronCenter';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import {
  postOsNotification,
  registerNotificationClick,
  reportNotificationHandled,
  retractOsNotification,
} from '../../../src/renderer/utils/osNotification';

interface RawPendingApprovalSqlRow {
  id: string;
  kind: string;
  status: string;
  submitted_at: number;
  resolved_at: number | null;
  feedback: string | null;
  payload_json: string;
}

const DEGRADE_MS = INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE;
const START_ISO = '2026-11-28T18:00:00.000Z';
const START_MS = Date.parse(START_ISO);
const CRON_SESSION_ID = 'sess-cron-degrade-a';
const CRON_SESSION_TITLE = '定时刷新公众号数据';
const CHANNEL_SESSION_ID = 'sess-channel-unattended-b';
const CHANNEL_SESSION_TITLE = '飞书频道值守会话';
const copy = cronCenterZh.cronCenter;
const originalOpenCronCenterRuns = useAppStore.getState().openCronCenterRuns;

function isStillPending(promise: Promise<PermissionAskResult>): Promise<boolean> {
  const pending = Symbol('pending');
  return Promise.race([promise, Promise.resolve(pending)]).then((result) => result === pending);
}

describe('unattended parked approval 30m degrade timeout banner retraction (real SQLite + notificationService + useCronOsNotification)', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let db: Database.Database;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let prevDryRun: string | undefined;
  let teardownCallbacks: Array<() => Promise<void>>;

  beforeEach(() => {
    prevDryRun = process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;

    tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'unattended-degrade-retract-')));
    workspaceDir = path.join(tmpRoot, 'workspace');
    mkdirSync(workspaceDir, { recursive: true });

    db = new Database(path.join(tmpRoot, 'code-agent.db'));
    db.pragma('foreign_keys = ON');
    const quietSchemaLogger = { debug() {}, info() {}, warn() {}, error() {} };
    applySchema(db, quietSchemaLogger as never);
    applySessionsMigrations(db, quietSchemaLogger as never);

    sessions = new SessionRepository(db);
    approvals = new PendingApprovalRepository(db);
    dbState.approvals = approvals;
    dbState.sessions = sessions;

    platformMocks.focusedWindow = {};
    platformMocks.language = 'zh';
    platformMocks.broadcast.mockClear();
    loggerMocks.info.mockClear();
    loggerMocks.debug.mockClear();
    loggerMocks.warn.mockClear();
    loggerMocks.error.mockClear();
    notificationService.clearRecentNotifications();

    resetPolicyEngine();
    resetPermissionModeManager();
    getPolicyEngine();
    takeUnattendedApprovalDenials(CRON_SESSION_ID);
    takeUnattendedApprovalDenials(CHANNEL_SESSION_ID);

    rendererHandlers.show = null;
    rendererHandlers.click = null;
    rendererHandlers.parked = [];
    vi.mocked(postOsNotification).mockClear();
    vi.mocked(retractOsNotification).mockClear();
    vi.mocked(reportNotificationHandled).mockClear();
    vi.mocked(registerNotificationClick).mockClear();
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({
      language: 'zh',
      showCronCenter: false,
      cronCenterRunsRequested: false,
      openCronCenterRuns: originalOpenCronCenterRuns,
    });

    teardownCallbacks = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START_ISO));
  });

  afterEach(async () => {
    for (const fn of teardownCallbacks.splice(0)) {
      await fn();
    }
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useToastStore.setState({ toasts: [] });
    notificationService.clearRecentNotifications();
    takeUnattendedApprovalDenials(CRON_SESSION_ID);
    takeUnattendedApprovalDenials(CHANNEL_SESSION_ID);
    resetPolicyEngine();
    resetPermissionModeManager();
    dbState.approvals = null;
    dbState.sessions = null;
    db.close();
    rmSync(tmpRoot, { recursive: true, force: true });
    if (prevDryRun === undefined) delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    else process.env.CODE_AGENT_NOTIFICATION_DRY_RUN = prevDryRun;
  });

  function readSqlRow(id: string): RawPendingApprovalSqlRow | undefined {
    return db
      .prepare(
        `SELECT id, kind, status, submitted_at, resolved_at, feedback, payload_json
           FROM pending_approvals
          WHERE id = ?`,
      )
      .get(id) as RawPendingApprovalSqlRow | undefined;
  }

  function createSessionRecord(id: string, title: string): Session {
    const session: Session = {
      id,
      title,
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: workspaceDir,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    sessions.createSession(session);
    return session;
  }

  function createUnattendedIsland(onPermissionRequest?: (req: PermissionRequest) => void) {
    return new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      isDetachedRun: () => false,
      hasApprovalUi: () => false,
      onEvent: (event: AgentEvent) => {
        if (event.type === 'permission_request' && !event.data.resolved) {
          onPermissionRequest?.(event.data);
        }
      },
      injectedPendingApprovalRepo: approvals,
    });
  }

  function collectNotificationPayloads(): NotificationShowEvent[] {
    return platformMocks.broadcast.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.NOTIFICATION_SHOW)
      .map(([, payload]) => payload as NotificationShowEvent);
  }

  async function parkBashRequest(
    sessionId: string,
    command: string,
  ): Promise<{
    island: OrchestratorPermissionIsland;
    request: PermissionRequest;
    verdictPromise: Promise<PermissionAskResult>;
  }> {
    let parkedRequest: PermissionRequest | null = null;
    const island = createUnattendedIsland((req) => {
      parkedRequest = req;
    });
    const verdictPromise = island.requestPermission({
      type: 'command',
      tool: 'Bash',
      details: { command },
      sessionId,
    });
    await vi.advanceTimersByTimeAsync(0);
    if (!parkedRequest) throw new Error('Expected parked permission_request event');
    return { island, request: parkedRequest, verdictPromise };
  }

  it('① Unattended parked approval sends a needs_input banner whose dedupeKey equals its requestId', async () => {
    createSessionRecord(CRON_SESSION_ID, CRON_SESSION_TITLE);
    const modes = getPermissionModeManager();
    modes.markUnattendedSession(CRON_SESSION_ID);
    modes.markUnattendedApprovalDegrade(CRON_SESSION_ID);

    const { island, request: requestA, verdictPromise } = await parkBashRequest(
      CRON_SESSION_ID,
      'node refresh-wechat.js',
    );

    teardownCallbacks.push(async () => {
      island.resolveParkedApproval(requestA.id, 'deny', 'teardown', 'cancelled');
      await verdictPromise;
    });

    const payloads = collectNotificationPayloads();
    expect(payloads).toHaveLength(1);
    const [notifyA] = payloads;
    expect(notifyA).toMatchObject({
      sessionId: CRON_SESSION_ID,
      title: `需要授权：${CRON_SESSION_TITLE}`,
      body: `等你确认：运行命令${APPROVAL_NOTIFICATION_TEXT.zh.parked}`,
      urgent: true,
      markSessionUnread: true,
      tool: 'Bash',
      dedupeKey: requestA.id,
    });
    expect(notifyA.retract).toBeUndefined();
    expect(readSqlRow(requestA.id)).toMatchObject({
      id: requestA.id,
      kind: 'tool_approval',
      status: 'pending',
      resolved_at: null,
    });
  });

  it('② After UNATTENDED_PARKED_APPROVAL_DEGRADE elapses the approval is settled as a timeout: verdict denied (denialSource timeout), pending_approvals row status rejected with resolved_at set, and it is still pending one millisecond earlier', async () => {
    createSessionRecord(CRON_SESSION_ID, CRON_SESSION_TITLE);
    const modes = getPermissionModeManager();
    modes.markUnattendedSession(CRON_SESSION_ID);
    modes.markUnattendedApprovalDegrade(CRON_SESSION_ID);

    const { request: requestA, verdictPromise } = await parkBashRequest(
      CRON_SESSION_ID,
      'node refresh-wechat.js',
    );

    await vi.advanceTimersByTimeAsync(DEGRADE_MS - 1);
    expect(await isStillPending(verdictPromise)).toBe(true);
    expect(readSqlRow(requestA.id)).toMatchObject({
      id: requestA.id,
      status: 'pending',
      resolved_at: null,
    });
    expect(collectNotificationPayloads().filter((p) => p.retract === true)).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    const verdictA = await verdictPromise;
    expect(verdictA).toMatchObject({
      approved: false,
      denialSource: 'timeout',
    });
    expect(verdictA.message).toContain(UNATTENDED_APPROVAL_TIMEOUT);

    const rowA = readSqlRow(requestA.id);
    expect(rowA).toBeDefined();
    expect(rowA!.status).toBe('rejected');
    expect(rowA!.resolved_at).toBe(START_MS + DEGRADE_MS);
    expect(rowA!.feedback).toContain(UNATTENDED_APPROVAL_TIMEOUT);
  });

  it('③ The same dedupeKey is retracted exactly once, the renderer reports reason=retract with retractedIds containing the original notification id, and an unrelated pending approval is neither settled nor retracted', async () => {
    const cronSession = createSessionRecord(CRON_SESSION_ID, CRON_SESSION_TITLE);
    const channelSession = createSessionRecord(CHANNEL_SESSION_ID, CHANNEL_SESSION_TITLE);

    const modes = getPermissionModeManager();
    modes.markUnattendedSession(CRON_SESSION_ID);
    modes.markUnattendedApprovalDegrade(CRON_SESSION_ID);
    modes.markUnattendedSession(CHANNEL_SESSION_ID);

    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    useSessionStore.setState({
      currentSessionId: 'other-foreground-session',
      sessions: [
        { ...cronSession, messageCount: 1, turnCount: 1 },
        { ...channelSession, messageCount: 1, turnCount: 1 },
      ],
    });
    const openSession = vi.fn();
    renderHook(() => useCronOsNotification(copy, openSession));
    expect(rendererHandlers.show).toBeTypeOf('function');

    let cronParked!: Awaited<ReturnType<typeof parkBashRequest>>;
    let channelParked!: Awaited<ReturnType<typeof parkBashRequest>>;
    await act(async () => {
      cronParked = await parkBashRequest(CRON_SESSION_ID, 'node refresh-wechat.js');
      channelParked = await parkBashRequest(CHANNEL_SESSION_ID, 'node sync-feishu-channel.js');
    });

    const { island: cronIsland, request: requestA, verdictPromise: verdictPromiseA } = cronParked;
    const {
      island: channelIsland,
      request: requestB,
      verdictPromise: verdictPromiseB,
    } = channelParked;
    expect(requestA.id).not.toBe(requestB.id);

    teardownCallbacks.push(async () => {
      channelIsland.resolveParkedApproval(requestB.id, 'deny', 'teardown', 'cancelled');
      await verdictPromiseB;
    });

    // Advance to 1 ms before the 30-minute degrade threshold: both OS banners have flushed
    // past the fold window, neither approval is settled, and zero retracts have fired.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADE_MS - 1);
    });
    expect(await isStillPending(verdictPromiseA)).toBe(true);
    expect(await isStillPending(verdictPromiseB)).toBe(true);
    expect(vi.mocked(postOsNotification)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(retractOsNotification)).not.toHaveBeenCalled();
    expect(vi.mocked(reportNotificationHandled)).not.toHaveBeenCalled();

    // Advance the final +1 ms across UNATTENDED_PARKED_APPROVAL_DEGRADE (1_800_000 ms).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    const verdictA = await verdictPromiseA;
    expect(verdictA).toMatchObject({ approved: false, denialSource: 'timeout' });
    expect(await isStillPending(verdictPromiseB)).toBe(true);

    // Late second responder must not emit a duplicate retract.
    expect(cronIsland.resolveParkedApproval(requestA.id, 'deny')).toBe(false);

    const payloads = collectNotificationPayloads();
    const retracts = payloads.filter((p) => p.retract === true);
    expect(retracts).toHaveLength(1);
    expect(payloads).toHaveLength(3);
    const [notifyA, notifyB, retractA] = payloads;

    expect(notifyA.dedupeKey).toBe(requestA.id);
    expect(notifyA.id).toMatch(/^notification_1795888800000_[a-z0-9]{1,6}$/);
    expect(notifyB.dedupeKey).toBe(requestB.id);

    expect(retractA).toMatchObject({
      title: '',
      body: '',
      sessionId: '',
      dedupeKey: requestA.id,
      retract: true,
    });
    expect(payloads.some((p) => p.retract === true && p.dedupeKey === requestB.id)).toBe(false);

    const retractLogCalls = loggerMocks.info.mock.calls.filter(
      ([msg]) => msg === 'Needs-input notification retracted',
    );
    expect(retractLogCalls).toEqual([
      ['Needs-input notification retracted', { dedupeKey: requestA.id }],
    ]);

    expect(vi.mocked(retractOsNotification)).toHaveBeenCalledExactlyOnceWith(notifyA.id);
    expect(vi.mocked(retractOsNotification)).not.toHaveBeenCalledWith(notifyB.id);
    expect(vi.mocked(reportNotificationHandled)).toHaveBeenCalledExactlyOnceWith({
      mode: 'renderer-early-return',
      reason: 'retract',
      dispatched: false,
      dedupeKey: requestA.id,
      retractedIds: [notifyA.id],
    });

    const rowA = readSqlRow(requestA.id);
    const rowB = readSqlRow(requestB.id);
    expect(rowA).toMatchObject({
      id: requestA.id,
      status: 'rejected',
      resolved_at: START_MS + DEGRADE_MS,
    });
    expect(rowB).toMatchObject({
      id: requestB.id,
      status: 'pending',
      resolved_at: null,
      feedback: null,
    });

    // Returning focus flushes missed urgent catch-up only for B, never for timed-out A.
    focus.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toContain(CHANNEL_SESSION_TITLE);
    expect(toasts[0].message).not.toContain(CRON_SESSION_TITLE);
    expect(JSON.stringify(toasts)).not.toContain(requestA.id);
    expect(JSON.stringify(toasts)).not.toContain(notifyA.id);

    const captureDir = process.env.CAPTURE_RETRACT_EVIDENCE_DIR;
    if (captureDir) {
      writeFileSync(
        path.join(captureDir, 'unattended-degrade-retract.json'),
        JSON.stringify(
          {
            requestAId: requestA.id,
            requestBId: requestB.id,
            notifyAId: notifyA.id,
            notifyBId: notifyB.id,
            retractA,
            retractOsCalls: vi.mocked(retractOsNotification).mock.calls.map(([id]) => id),
            handledCalls: vi.mocked(reportNotificationHandled).mock.calls.map(([arg]) => arg),
            rowA,
            rowB,
          },
          null,
          2,
        ),
      );
    }
  });
});
