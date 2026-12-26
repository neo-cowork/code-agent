import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type { AppSettings } from '../../../src/shared/contract';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  configDir: '',
  orchestrator: null as unknown,
  sessionManager: {
    getCurrentSessionId: vi.fn(() => null),
    getSession: vi.fn(),
    createSession: vi.fn(),
    archiveSession: vi.fn(),
    updateMessage: vi.fn(),
  },
  settings: { roleAssets: { proactivity: { defaultLevel: 'daily' } }, ui: { language: 'zh' } } as Record<string, unknown>,
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => state.configDir,
  getAgentsMdDir: () => ({ user: path.join(state.configDir, 'agents') }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => false },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => state.logger,
  logger: state.logger,
  default: state.logger,
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => state.settings,
    getApiKey: () => '',
  }),
}));
vi.mock('../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({
    provider: 'xiaomi',
    model: 'mimo-v2.5-pro',
    apiKey: 'test',
    temperature: 0.7,
    maxTokens: 4096,
  }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => state.sessionManager,
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn(), notifyRoleWakeOutput: vi.fn() },
}));
vi.mock('../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: vi.fn(async () => ({ written: [], skipped: [], historyAppended: true })),
}));
vi.mock('../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));
vi.mock('../../../src/host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: async () => ({ items: [] }) }),
}));
vi.mock('../../../src/host/hooks', () => ({
  createHookManager: () => ({
    initialize: vi.fn(),
    hasHooksFor: () => false,
    triggerRoleWake: vi.fn(),
  }),
}));
vi.mock('@host/session/sessionEventService', () => ({
  getSessionEventService: () => ({ getEventsByType: () => [] }),
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => state.orchestrator,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { getCronService } from '../../../src/host/cron/cronService';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import {
  ensureRoleAssetDirs,
  appendRoleHistory,
  writeScopedMemory,
} from '../../../src/host/services/roleAssets/roleAssetService';

const ROLE_ID = 'reading-club-digest';
const TODAY = new Date().toISOString().slice(0, 10);

const PERMISSION_SETTINGS = (): AppSettings => ({
  permissions: {
    autoApprove: { read: false, write: false, execute: false, network: false },
    blockedCommands: [],
    devModeAutoApprove: false,
  },
} as unknown as AppSettings);

const SCHEMA = `
  CREATE TABLE cron_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    schedule_type TEXT NOT NULL, schedule TEXT NOT NULL, action TEXT NOT NULL,
    runs_on TEXT NOT NULL DEFAULT 'local', max_run_budget REAL, max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0, min_interval_seconds INTEGER NOT NULL DEFAULT 60,
    result_channel TEXT, cloud_job_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    max_retries INTEGER DEFAULT 0, retry_delay INTEGER DEFAULT 5000, timeout INTEGER DEFAULT 60000,
    tags TEXT, metadata TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE cron_executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER,
    result TEXT, error TEXT, retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER,
    trigger_json TEXT, cost_usd REAL, push_note TEXT, flat_fee INTEGER,
    FOREIGN KEY (job_id) REFERENCES cron_jobs(id) ON DELETE CASCADE
  );
`;

describe('CronService role-wake terminal status after unattended approval denial', () => {
  let releaseBlockedGoalRun: (() => void) | undefined;

  beforeEach(async () => {
    resetPermissionModeManager();
    state.configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cron-role-wake-denial-'));
    await ensureRoleAssetDirs(ROLE_ID);
    await appendRoleHistory(ROLE_ID, {
      date: TODAY,
      artifactLabel: '读书会纪要',
      artifactRef: '/tmp/notes.md',
      summary: '已完成上次纪要汇总',
    });
    await writeScopedMemory(
      { scope: 'role', roleId: ROLE_ID },
      {
        filename: 'reading-notes-todo-handling.md',
        name: 'Reading notes handling',
        description: 'Handling rules for reading notes',
        content: 'Summarize notes cleanly.',
      },
    );
    state.db = new Database(':memory:');
    state.db.pragma('foreign_keys = ON');
    state.db.exec(SCHEMA);
    releaseBlockedGoalRun = undefined;
    vi.clearAllMocks();
  });

  afterEach(async () => {
    releaseBlockedGoalRun?.();
    vi.useRealTimers();
    state.db?.close();
    state.db = null;
    resetPermissionModeManager();
    await fs.rm(state.configDir, { recursive: true, force: true });
  });

  it('role-wake with timed-out unattended approval ends terminal (status != running, completed_at non-null)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sessionId = 'cron-role-wake-denial-session';
    getPermissionModeManager().markUnattendedSession(sessionId);
    getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);

    state.sessionManager.createSession.mockResolvedValue({ id: sessionId, workingDirectory: undefined });
    state.sessionManager.getSession.mockResolvedValue({
      id: sessionId,
      messages: [
        { id: 'm1', role: 'user', content: 'wake prompt', timestamp: 1 },
        { id: 'm2', role: 'assistant', content: '写入外部摘要未获批准，已跳过。<decision>report</decision>', timestamp: 2 },
      ],
    });

    let signalParked: (() => void) | undefined;
    const parked = new Promise<void>((resolve) => {
      signalParked = resolve;
    });
    const repo = {
      insert: vi.fn(() => {
        signalParked?.();
      }),
      resolve: vi.fn(() => 1),
    } as unknown as PendingApprovalRepository;
    const island = new OrchestratorPermissionIsland({
      getSettings: () => PERMISSION_SETTINGS(),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => false,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: repo,
    });

    let signalGoalRunStarted: (() => void) | undefined;
    const goalRunStarted = new Promise<void>((resolve) => {
      signalGoalRunStarted = resolve;
    });
    const sendMessage = vi.fn(async (_prompt: string, _attachments?: unknown, options?: { goal?: unknown }) => {
      if (options?.goal) {
        signalGoalRunStarted?.();
        await new Promise<void>((resolve) => {
          releaseBlockedGoalRun = resolve;
        });
        return;
      }
      const verdict = await island.requestPermission({
        type: 'file_write',
        tool: 'Write',
        details: { filePath: '/tmp/outside-workspace/summary.md' },
        sessionId,
      });
      expect(verdict.approved).toBe(false);
      expect(verdict.message).toContain('UNATTENDED_APPROVAL_TIMEOUT');
    });
    state.orchestrator = {
      setExecutionTopology: vi.fn(),
      cancel: vi.fn(async () => {
        releaseBlockedGoalRun?.();
      }),
      sendMessage,
    };

    const service = getCronService();
    const job = await service.createJob({
      name: 'reading-club-digest cadence',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 24, unit: 'hours' },
      action: { type: 'role-wake', roleId: ROLE_ID },
      enabled: true,
    });

    const executionPromise = service.triggerJob(job.id);
    await parked;
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();

    const outcome = await Promise.race([
      executionPromise.then((execution) => ({ kind: 'finished' as const, execution })),
      goalRunStarted.then(() => ({ kind: 'stuck_in_goal_run' as const })),
    ]);

    const row = state.db!
      .prepare('SELECT status, completed_at FROM cron_executions WHERE job_id = ?')
      .get(job.id) as { status: string; completed_at: number | null };

    expect(outcome.kind).toBe('finished');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(row.status).not.toBe('running');
    expect(row.status).toBe('completed');
    expect(row.completed_at).not.toBeNull();
  });
});
