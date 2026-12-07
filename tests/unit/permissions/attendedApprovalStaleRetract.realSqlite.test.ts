// @vitest-environment jsdom
// Headless end-to-end integration proof for N-NOTIFY-FAILURE-FOREGROUND-BANNER-FU3-FU1-FU1-REST2:
// Real OrchestratorPermissionIsland + real ToolExecutor (Write outside workspace) + real SQLite
// PendingApprovalRepository + real AgentRunController.emitAgentEvent + real notificationService
// singleton -> live NOTIFICATION_SHOW payloads fed into real useCronOsNotification while blurred.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../src/shared/ipc';
import { NEEDS_INPUT_NATIVE_FALLBACK } from '../../../src/shared/constants';
import type { PermissionRequest, Session } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const platformMocks = vi.hoisted(() => ({
  focusedWindow: {} as object | null,
  language: 'zh',
  broadcast: vi.fn(),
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

const rendererHandlers = vi.hoisted(() => ({
  show: null as null | ((event: NotificationShowEvent) => void),
  click: null as null | (() => void),
  parked: [] as Array<{ sessionId: string; status: string }>,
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
      return () => {};
    },
  },
}));

vi.mock('../../../src/renderer/utils/osNotification', () => ({
  postOsNotification: vi.fn(),
  retractOsNotification: vi.fn(),
  registerNotificationClick: vi.fn(async (cb: () => void) => { rendererHandlers.click = cb; }),
  reportNotificationHandled: vi.fn(),
}));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { AgentRunController } from '../../../src/web/routes/agentRunController';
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

const USER_TASK_PROMPT = 'save the weekly meeting notes to ~/Documents/notes/weekly.md';
const SESSION_TITLE = '保存周会纪要';
const copy = cronCenterZh.cronCenter;
const originalOpenCronCenterRuns = useAppStore.getState().openCronCenterRuns;

function createSink(): Response {
  return {
    writableEnded: false,
    destroyed: false,
    write: () => true,
    end: () => undefined,
    once: () => undefined,
    off: () => undefined,
  } as unknown as Response;
}

describe('attended foreground approval stale-reminder retraction (real SQLite + live controller + renderer catch-up)', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideNotesPath: string;
  let db: Database.Database;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let prevDryRun: string | undefined;
  let teardownCallbacks: Array<() => Promise<void>>;

  beforeEach(() => {
    prevDryRun = process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;

    tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'attended-stale-retract-')));
    workspaceDir = path.join(tmpRoot, 'workspace');
    // Outside both workspaceDir and os.tmpdir() (system temp is scratch-allowed by W1/W2),
    // and never written because A settles rejected and B is drained in teardown.
    outsideNotesPath = '/opt/neo-notes-fixture/Documents/notes/weekly.md';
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

    getProtocolRegistry();
    resetPolicyEngine();
    resetPermissionModeManager();
    getPolicyEngine();
    getToolCache().clear();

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

  async function runHostVariant(variant: 'timeout' | 'superseded') {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-11-28T18:00:00.000Z'));

    const sessionId = `sess-weekly-${variant}`;
    const toolCallA = `call-write-${variant}-a`;
    const toolCallB = `call-write-${variant}-b`;

    const session: Session = {
      id: sessionId,
      title: SESSION_TITLE,
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: workspaceDir,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    sessions.createSession(session);
    sessions.addMessage(sessionId, {
      id: `user-${variant}`,
      role: 'user',
      content: USER_TASK_PROMPT,
      timestamp: Date.now(),
    });
    sessions.addMessage(sessionId, {
      id: `assistant-${variant}`,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: toolCallA, name: 'Write', arguments: { file_path: outsideNotesPath, content: '# Weekly notes v1\n' } },
        { id: toolCallB, name: 'Write', arguments: { file_path: outsideNotesPath, content: '# Weekly notes v2\n' } },
      ],
    });

    const controller = new AgentRunController({
      res: createSink(),
      runId: `run-${variant}`,
      sessionId,
      logger: loggerMocks,
      tryGetSessionManager: async () => null,
    });

    let pendingRaiseResolver: ((req: PermissionRequest) => void) | null = null;
    const hasUi = variant === 'superseded';

    const island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      isDetachedRun: () => false,
      hasApprovalUi: () => hasUi,
      onEvent: (event) => {
        controller.emitAgentEvent(event);
        if (event.type === 'permission_request' && !event.data.resolved && pendingRaiseResolver) {
          const resolve = pendingRaiseResolver;
          pendingRaiseResolver = null;
          resolve(event.data);
        }
      },
      injectedPendingApprovalRepo: approvals,
    });

    const executor = new ToolExecutor({
      workingDirectory: workspaceDir,
      requestPermission: (request) => island.requestPermission(request),
    });
    executor.setAuditEnabled(false);

    const raiseWriteOutsideWorkspace = async (toolCallId: string, content: string) => {
      const raised = Promise.withResolvers<PermissionRequest>();
      pendingRaiseResolver = raised.resolve;
      const execution = executor.execute(
        'Write',
        { file_path: outsideNotesPath, content },
        { sessionId, currentToolCallId: toolCallId },
      );
      const request = await Promise.race([
        raised.promise,
        execution.then((res) => {
          throw new Error(`Write finished without asking permission: ${res.error ?? res.output}`);
        }),
      ]);
      return { request, execution };
    };

    // 1. Raise request A (Write outside workspace, with sessionId + parentToolUseId)
    const { request: requestA, execution: executionA } = await raiseWriteOutsideWorkspace(
      toolCallA,
      '# Weekly notes v1\n',
    );
    expect(requestA.sessionId).toBe(sessionId);
    expect(requestA.parentToolUseId).toBe(toolCallA);
    expect(requestA.tool).toBe('Write');
    expect(loggerMocks.info).toHaveBeenCalledWith('Attended approval mirrored to ledger', {
      requestId: requestA.id,
      sessionId,
      tool: 'Write',
    });
    expect(readSqlRow(requestA.id)).toMatchObject({
      id: requestA.id,
      kind: 'tool_approval',
      status: 'pending',
      resolved_at: null,
      feedback: null,
    });
    expect(JSON.parse(readSqlRow(requestA.id)!.payload_json)).toMatchObject({
      sessionId,
      toolCallId: toolCallA,
      tool: 'Write',
    });

    // 2. Expire A (Variant T) or supersede A via supersedeInteractivePendingApprovals (Variant S)
    if (variant === 'timeout') {
      await vi.advanceTimersByTimeAsync(59_999);
      expect(readSqlRow(requestA.id)?.status).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
    } else {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(readSqlRow(requestA.id)?.status).toBe('pending');
      island.supersedeInteractivePendingApprovals();
    }
    const resultA = await executionA;
    expect(resultA.success).toBe(false);

    // 3. Raise request B in the same session; leave B pending until test teardown
    vi.advanceTimersByTime(1_000);
    const { request: requestB, execution: executionB } = await raiseWriteOutsideWorkspace(
      toolCallB,
      '# Weekly notes v2\n',
    );
    teardownCallbacks.push(async () => {
      island.drainPendingPermissions();
      await executionB;
    });

    expect(requestB.sessionId).toBe(sessionId);
    expect(requestB.parentToolUseId).toBe(toolCallB);
    expect(requestB.id).not.toBe(requestA.id);
    expect(island.listPendingRequests().map((r) => r.id)).toEqual([requestB.id]);

    const notificationPayloads = platformMocks.broadcast.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.NOTIFICATION_SHOW)
      .map(([, payload]) => payload as NotificationShowEvent);

    const rowA = readSqlRow(requestA.id);
    const rowB = readSqlRow(requestB.id);

    return {
      session,
      sessionId,
      requestA,
      requestB,
      notificationPayloads,
      rowA,
      rowB,
    };
  }

  it('① Variant T (timeout): notifies A, retracts A once with logger record, settles row A as timed out, and keeps B pending without retract', async () => {
    const { sessionId, requestA, requestB, notificationPayloads, rowA, rowB } = await runHostVariant('timeout');

    expect(notificationPayloads).toHaveLength(3);
    const [notifyA, retractA, notifyB] = notificationPayloads;

    expect(notifyA).toMatchObject({
      sessionId,
      title: '需要授权：保存周会纪要',
      body: '等你确认：写入文件',
      urgent: true,
      markSessionUnread: true,
      dedupeKey: requestA.id,
    });
    expect(notifyA.retract).toBeUndefined();

    const retracts = notificationPayloads.filter((payload) => payload.retract === true);
    expect(retracts).toHaveLength(1);
    expect(retractA).toMatchObject({
      title: '',
      body: '',
      sessionId: '',
      dedupeKey: requestA.id,
      retract: true,
    });

    const retractLogCalls = loggerMocks.info.mock.calls.filter(
      ([msg]) => msg === 'Needs-input notification retracted',
    );
    expect(retractLogCalls).toEqual([['Needs-input notification retracted', { dedupeKey: requestA.id }]]);

    expect(notifyB).toMatchObject({
      sessionId,
      title: '需要授权：保存周会纪要',
      body: '等你确认：写入文件',
      urgent: true,
      markSessionUnread: true,
      dedupeKey: requestB.id,
    });
    expect(notifyB.retract).toBeUndefined();
    expect(notificationPayloads.some((p) => p.retract === true && p.dedupeKey === requestB.id)).toBe(false);

    expect(rowA).toBeDefined();
    expect(rowA!.status).toBe('rejected');
    expect(rowA!.resolved_at).not.toBeNull();
    expect(rowA!.feedback).toBe('attended approval timed out');

    expect(rowB).toBeDefined();
    expect(rowB!.status).toBe('pending');
    expect(rowB!.resolved_at).toBeNull();
    expect(rowB!.feedback).toBeNull();

    const captureDir = process.env.CAPTURE_RETRACT_EVIDENCE_DIR;
    if (captureDir) {
      writeFileSync(
        path.join(captureDir, `variant-timeout.json`),
        JSON.stringify({ notificationPayloads, retractLogCalls, rowA, rowB }, null, 2),
      );
    }
  });

  it('② Variant S (superseded via supersedeInteractivePendingApprovals): notifies A, retracts A once with logger record, settles row A as superseded, and keeps B pending without retract', async () => {
    const { sessionId, requestA, requestB, notificationPayloads, rowA, rowB } = await runHostVariant('superseded');

    expect(notificationPayloads).toHaveLength(3);
    const [notifyA, retractA, notifyB] = notificationPayloads;

    expect(notifyA).toMatchObject({
      sessionId,
      title: '需要授权：保存周会纪要',
      body: '等你确认：写入文件',
      urgent: true,
      markSessionUnread: true,
      dedupeKey: requestA.id,
    });
    expect(notifyA.retract).toBeUndefined();

    const retracts = notificationPayloads.filter((payload) => payload.retract === true);
    expect(retracts).toHaveLength(1);
    expect(retractA).toMatchObject({
      title: '',
      body: '',
      sessionId: '',
      dedupeKey: requestA.id,
      retract: true,
    });

    const retractLogCalls = loggerMocks.info.mock.calls.filter(
      ([msg]) => msg === 'Needs-input notification retracted',
    );
    expect(retractLogCalls).toEqual([['Needs-input notification retracted', { dedupeKey: requestA.id }]]);

    expect(notifyB).toMatchObject({
      sessionId,
      title: '需要授权：保存周会纪要',
      body: '等你确认：写入文件',
      urgent: true,
      markSessionUnread: true,
      dedupeKey: requestB.id,
    });
    expect(notifyB.retract).toBeUndefined();
    expect(notificationPayloads.some((p) => p.retract === true && p.dedupeKey === requestB.id)).toBe(false);

    expect(rowA).toBeDefined();
    expect(rowA!.status).toBe('rejected');
    expect(rowA!.resolved_at).not.toBeNull();
    expect(rowA!.feedback).toBe('superseded');

    expect(rowB).toBeDefined();
    expect(rowB!.status).toBe('pending');
    expect(rowB!.resolved_at).toBeNull();
    expect(rowB!.feedback).toBeNull();

    const captureDir = process.env.CAPTURE_RETRACT_EVIDENCE_DIR;
    if (captureDir) {
      writeFileSync(
        path.join(captureDir, 'variant-superseded.json'),
        JSON.stringify({ notificationPayloads, retractLogCalls, rowA, rowB }, null, 2),
      );
    }
  });

  it.each(['timeout', 'superseded'] as const)(
    '③ Renderer (%s): blurred replay of live [notify A, retract A, notify B] flushes one needs-input catch-up for B only on focus',
    async (variant) => {
      const { session, sessionId, requestA, requestB, notificationPayloads } = await runHostVariant(variant);
      expect(notificationPayloads.map((p) => ({
        dedupeKey: p.dedupeKey,
        retract: p.retract ?? false,
      }))).toEqual([
        { dedupeKey: requestA.id, retract: false },
        { dedupeKey: requestA.id, retract: true },
        { dedupeKey: requestB.id, retract: false },
      ]);
      const [notifyA, retractA, notifyB] = notificationPayloads;

      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      useSessionStore.setState({
        currentSessionId: 'other-foreground-session',
        sessions: [{ ...session, messageCount: 2, turnCount: 1 }],
      });
      const openSession = vi.fn();
      const openCronCenterRuns = vi.spyOn(useAppStore.getState(), 'openCronCenterRuns');

      renderHook(() => useCronOsNotification(copy, openSession));
      expect(rendererHandlers.show).toBeTypeOf('function');

      // needs-input banners fold per session for FOLD_WINDOW_MS: replay with live spacing —
      // A's banner is out before A is resolved (timeout / superseded), then B gets its own window.
      const now = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'], now });
      await act(async () => {
        rendererHandlers.show!(notifyA);
        await vi.advanceTimersByTimeAsync(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
        rendererHandlers.show!(retractA);
        rendererHandlers.show!(notifyB);
        await vi.advanceTimersByTimeAsync(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      });
      const replayedAt = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: replayedAt });

      expect(vi.mocked(retractOsNotification)).toHaveBeenCalledExactlyOnceWith(notifyA.id);
      expect(vi.mocked(retractOsNotification)).not.toHaveBeenCalledWith(notifyB.id);
      expect(vi.mocked(reportNotificationHandled)).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'retract',
          dedupeKey: requestA.id,
          retractedIds: [notifyA.id],
        }),
      );
      expect(vi.mocked(postOsNotification)).toHaveBeenCalledTimes(2);
      expect(useToastStore.getState().toasts).toHaveLength(0);

      focus.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });

      const toasts = useToastStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].type).toBe('warning');
      expect(toasts[0].message).toBe('需要授权：保存周会纪要: 等你确认：写入文件');
      expect(toasts[0].message).not.toContain('2');
      expect(JSON.stringify(toasts)).not.toContain(requestA.id);
      expect(JSON.stringify(toasts)).not.toContain(notifyA.id);
      expect(toasts[0].action?.label).toBe('查看');

      toasts[0].action!.onClick();
      await waitFor(() => expect(openSession).toHaveBeenCalledExactlyOnceWith(sessionId));
      expect(openCronCenterRuns).not.toHaveBeenCalled();
      expect(notifyB.dedupeKey).toBe(requestB.id);
    },
  );
});
