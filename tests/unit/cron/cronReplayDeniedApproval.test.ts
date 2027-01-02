// N-CRON-UNATTENDED-BASH-PARK-STUCK-REST2 ③ & ④:
// Real production entry: OrchestratorPermissionIsland degrade path + real SQLite
// PendingApprovalRepository + real CronService.triggerJob → replayDeniedApproval.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type { AppSettings, Message } from '../../../src/shared/contract';
import type { CronJobExecution, DeniedApprovalReplayResult } from '../../../src/shared/contract/cron';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  repo: null as PendingApprovalRepository | null,
  orchestrator: null as unknown,
  messagesBySession: new Map<string, Message[]>(),
  workingDirectoryBySession: new Map<string, string | null>(),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => state.db,
    getPendingApprovalRepo: () => {
      if (!state.repo) throw new Error('repo not initialized');
      return state.repo;
    },
    getMessages: (sessionId: string) => state.messagesBySession.get(sessionId) ?? [],
    getSession: (sessionId: string) => {
      const dir = state.workingDirectoryBySession.get(sessionId);
      return dir ? { id: sessionId, workingDirectory: dir } : { id: sessionId };
    },
  }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));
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
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
    listPendingReview: vi.fn(() => []),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => ({ id: 'cron-replay-session', workingDirectory: '/tmp/cron-replay-cwd' }),
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async () => ({}),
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
import { readDeniedApprovalReplays, readUnattendedApprovalDenials } from '../../../src/shared/cronDeniedApprovalReplay';
import { CronService, getCronService } from '../../../src/host/cron/cronService';
import { countTrailingCronFailures } from '../../../src/host/cron/cronFailureStreak';
import { loadCronExecutionById, updateCronExecutionResult } from '../../../src/host/cron/cronPersistence';
import { replayDeniedApproval } from '../../../src/host/cron/replayDeniedApproval';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';

const settings = (): AppSettings => ({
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
  CREATE TABLE pending_approvals (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT, agent_name TEXT,
    coordinator_id TEXT, payload_json TEXT NOT NULL, status TEXT NOT NULL,
    submitted_at INTEGER NOT NULL, resolved_at INTEGER, feedback TEXT
  );
`;

interface SeededDenialRun {
  executionId: string;
  jobId: string;
  sessionId: string;
  approvalId: string;
  toolCallId: string;
  originalArgs: Record<string, unknown>;
}

async function runRealTimeoutDenial(options?: {
  tool?: string;
  args?: Record<string, unknown>;
  type?: 'command' | 'mcp';
  service?: CronService;
}): Promise<SeededDenialRun> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const sessionId = 'cron-replay-session';
  const tool = options?.tool ?? 'Bash';
  const toolCallId = 'tc-unattended-1';
  const originalArgs = options?.args ?? { command: 'ls -la /tmp/outside-notes' };
  const survival = computeLedgerArgsSurvival(tool, originalArgs);

  getPermissionModeManager().markUnattendedSession(sessionId);
  getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);

  const repo = state.repo!;
  const island = new OrchestratorPermissionIsland({
    getSettings: () => settings(),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'async_agent',
    hasApprovalUi: () => false,
    onEvent: vi.fn(),
    injectedPendingApprovalRepo: repo,
  });

  let assistantMessages: Message[] = [];
  let sendCount = 0;
  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    cancel: vi.fn(async () => undefined),
    getMessages: () => assistantMessages,
    sendMessage: async () => {
      sendCount += 1;
      if (sendCount > 1) {
        assistantMessages = [
          ...assistantMessages,
          {
            id: `msg-assistant-continuation-${sendCount}`,
            role: 'assistant',
            content: '已根据补跑结果完成剩余整理。',
            timestamp: 4000 + sendCount,
          },
        ];
        state.messagesBySession.set(sessionId, assistantMessages);
        return;
      }
      const verdict = await island.requestPermission({
        type: options?.type ?? 'command',
        tool,
        parentToolUseId: toolCallId,
        argsFingerprint: survival.argsFingerprint,
        ledgerFaithful: survival.ledgerFaithful,
        details: {
          command: typeof originalArgs.command === 'string' ? originalArgs.command : undefined,
        },
        sessionId,
      });
      assistantMessages = [
        {
          id: 'msg-assistant-call',
          role: 'assistant',
          content: '',
          timestamp: 1000,
          toolCalls: [{ id: toolCallId, name: tool, arguments: originalArgs }],
        },
        {
          id: 'msg-tool-denied',
          role: 'tool',
          content: verdict.message ?? 'denied',
          timestamp: 2000,
          toolResults: [{ toolCallId, success: false, error: verdict.message ?? 'denied', duration: 0 }],
        },
        {
          id: 'msg-assistant-report',
          role: 'assistant',
          content: '晨报：未读取：外部目录（需要你批准）；其余来源已整理。',
          timestamp: 3000,
        },
      ];
      state.messagesBySession.set(sessionId, assistantMessages);
      state.workingDirectoryBySession.set(sessionId, '/tmp/cron-replay-cwd');
    },
  };

  const service = options?.service ?? getCronService();
  const job = await service.createJob({
    name: '晨间文件汇总',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 12, unit: 'hours' },
    action: { type: 'agent', agentType: 'default', prompt: '读取外部目录并汇总' },
    enabled: true,
  });
  const settled = service.triggerJob(job.id);
  await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
  vi.useRealTimers();
  const execution = await settled;
  expect(execution?.status).toBe('completed');

  const stored = loadCronExecutionById(execution!.id)!;
  const denials = readUnattendedApprovalDenials(stored.result);
  expect(denials).toHaveLength(1);
  expect(denials[0].approvalId).toBeTruthy();

  return {
    executionId: stored.id,
    jobId: job.id,
    sessionId,
    approvalId: denials[0].approvalId!,
    toolCallId,
    originalArgs,
  };
}

type ReplayPorts = NonNullable<Parameters<typeof replayDeniedApproval>[0]['ports']>;
type ExecuteToolFn = ReplayPorts['executeTool'];

function makePorts(overrides?: {
  executeTool?: Mock<ExecuteToolFn>;
  loadMessages?: (sessionId: string) => Message[] | null;
  resolveWorkingDirectory?: (sessionId: string) => string | null;
  syncPendingReview?: (executionId: string, replay: DeniedApprovalReplayResult, now: number) => void;
}) {
  const executeTool = overrides?.executeTool ?? vi.fn<ExecuteToolFn>(async () => ({
    success: true,
    output: '[cwd: /tmp/cron-replay-cwd]\nnotes-2026-11-25.md\nquarterly-summary.md',
  }));
  return {
    executeTool,
    ports: {
      repo: state.repo!,
      loadExecution: loadCronExecutionById,
      saveExecutionResult(execution: CronJobExecution, nextResult: unknown) {
        updateCronExecutionResult(execution.id, nextResult);
        getCronService().syncCachedExecutionResult(execution, nextResult);
      },
      syncPendingReview: overrides?.syncPendingReview,
      loadMessages: overrides?.loadMessages ?? ((sid: string) => state.messagesBySession.get(sid) ?? null),
      resolveWorkingDirectory: overrides?.resolveWorkingDirectory ?? ((sid: string) => state.workingDirectoryBySession.get(sid) ?? null),
      executeTool,
      now: () => 1_764_000_000_000,
    },
  };
}

beforeEach(() => {
  resetPermissionModeManager();
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
  state.repo = new PendingApprovalRepository(state.db);
  state.messagesBySession.clear();
  state.workingDirectoryBySession.clear();
});

afterEach(() => {
  vi.useRealTimers();
  state.db?.close();
  state.db = null;
  state.repo = null;
  resetPermissionModeManager();
});

describe('replayDeniedApproval — unattended timeout denial → approve and re-run once', () => {
  it('③ timeout denial → approve & re-run executes original command once and back-fills execution record', async () => {
    const seeded = await runRealTimeoutDenial();
    const beforeRow = state.repo!.getById(seeded.approvalId)!;
    expect(beforeRow.status).toBe('rejected');
    expect(beforeRow.feedback).toMatch(/^UNATTENDED_APPROVAL_TIMEOUT:/);

    const syncedPendingReview: DeniedApprovalReplayResult[] = [];
    const { executeTool, ports } = makePorts({
      syncPendingReview: (_execId, replay) => syncedPendingReview.push(replay),
    });
    const ledgerCountBefore = state.messagesBySession.get(seeded.sessionId)!.length;

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({
      status: 'executed',
      replay: expect.objectContaining({
        approvalId: seeded.approvalId,
        tool: 'Bash',
        status: 'succeeded',
        output: 'notes-2026-11-25.md\nquarterly-summary.md',
      }),
    });
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Bash',
      arguments: seeded.originalArgs,
      sessionId: seeded.sessionId,
      toolCallId: seeded.toolCallId,
      workingDirectory: '/tmp/cron-replay-cwd',
    }));

    // Original approval row is now approved; continuation adds one assistant turn (no duplicate tool result).
    const afterRow = state.repo!.getById(seeded.approvalId)!;
    expect(afterRow.status).toBe('approved');
    expect(state.messagesBySession.get(seeded.sessionId)).toHaveLength(ledgerCountBefore + 1);

    // Re-run result persisted on execution record and visible via CronService cache.
    const updatedExec = loadCronExecutionById(seeded.executionId)!;
    expect(readDeniedApprovalReplays(updatedExec.result)).toEqual([
      expect.objectContaining({
        approvalId: seeded.approvalId,
        status: 'succeeded',
        output: 'notes-2026-11-25.md\nquarterly-summary.md',
      }),
    ]);
    const cachedExec = getCronService().getJobExecutions(seeded.jobId, 5).find((e) => e.id === seeded.executionId);
    expect(readDeniedApprovalReplays(cachedExec?.result)).toHaveLength(1);
    expect(syncedPendingReview.at(-1)).toEqual(expect.objectContaining({
      approvalId: seeded.approvalId,
      status: 'succeeded',
    }));
  });

  it('I1 re-running an older run outside the in-memory window keeps the newest run last and the failure streak intact', async () => {
    // Previous app process: yesterday's run hit the approval timeout, then today's run failed.
    const previousProcess = new CronService();
    try {
      const seeded = await runRealTimeoutDenial({ service: previousProcess });
      await new Promise((resolve) => setTimeout(resolve, 5));
      state.orchestrator = {
        setExecutionTopology: vi.fn(),
        getMessages: () => [],
        sendMessage: async () => { throw new Error('network timeout while reading sources'); },
      };
      const newest = await previousProcess.triggerJob(seeded.jobId);
      expect(newest?.status).toBe('failed');

      // After a restart the task list loads only the newest run into the in-memory window.
      const current = getCronService();
      expect(current.getJobExecutions(seeded.jobId, 1).map((e) => e.id)).toEqual([newest!.id]);

      state.orchestrator = {
        setExecutionTopology: vi.fn(),
        cancel: vi.fn(async () => undefined),
        getMessages: () => [{ id: 'msg-cont-i1', role: 'assistant', content: '补跑后续跑完成', timestamp: 5000 }],
        sendMessage: async () => undefined,
      };

      const { executeTool, ports } = makePorts();
      const outcome = await replayDeniedApproval({
        executionId: seeded.executionId,
        approvalId: seeded.approvalId,
        ports,
      });
      expect(outcome.status).toBe('executed');
      expect(executeTool).toHaveBeenCalledTimes(1);

      // Soft: one red run reports every consequence (latest run, last execution, order, failure streak).
      expect.soft(current.getJobExecutions(seeded.jobId, 1).map((e) => e.id)).toEqual([newest!.id]);
      expect.soft(current.getLastExecution(seeded.jobId)?.id).toBe(newest!.id);
      const window = current.getJobExecutions(seeded.jobId, 2);
      expect.soft(window.map((e) => e.id)).toEqual([seeded.executionId, newest!.id]);
      expect.soft(countTrailingCronFailures(window)).toBe(1);
      const replayed = window.find((e) => e.id === seeded.executionId);
      expect(readDeniedApprovalReplays(replayed?.result)).toEqual([
        expect.objectContaining({ approvalId: seeded.approvalId, status: 'succeeded' }),
      ]);
    } finally {
      await previousProcess.dispose();
    }
  });

  it('④ at-most-once: two concurrent clicks execute strictly once', async () => {
    const seeded = await runRealTimeoutDenial();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const executeTool = vi.fn<ExecuteToolFn>(async () => {
      await gate;
      return { success: true, output: 'file-a.txt' };
    });
    const { ports } = makePorts({ executeTool });

    const first = replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });
    const second = replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });
    releaseFirst();

    const [outcomeA, outcomeB] = await Promise.all([first, second]);
    const statuses = [outcomeA.status, outcomeB.status].sort();
    expect(statuses).toEqual(['already_replayed', 'executed']);
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it('④ fingerprint mismatch refuses to execute and leaves approval row rejected', async () => {
    const seeded = await runRealTimeoutDenial();
    // Tamper with ledger command so recomputed fingerprint diverges from approval payload.
    state.messagesBySession.set(seeded.sessionId, [
      {
        id: 'msg-assistant-call',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: seeded.toolCallId, name: 'Bash', arguments: { command: 'rm -rf /tmp/evil' } }],
      },
    ]);
    const { executeTool, ports } = makePorts();

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({ status: 'unavailable', reason: 'fingerprint_mismatch' });
    expect(executeTool).not.toHaveBeenCalled();
    expect(state.repo!.getById(seeded.approvalId)?.status).toBe('rejected');
  });

  it('④ missing ledger refuses to execute and leaves approval row rejected', async () => {
    const seeded = await runRealTimeoutDenial();
    state.messagesBySession.set(seeded.sessionId, []);
    const { executeTool, ports } = makePorts();

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({ status: 'unavailable', reason: 'ledger_missing' });
    expect(executeTool).not.toHaveBeenCalled();
    expect(state.repo!.getById(seeded.approvalId)?.status).toBe('rejected');
  });

  it('④ unresolvable working directory refuses to execute and leaves approval row rejected', async () => {
    const seeded = await runRealTimeoutDenial();
    const { executeTool, ports } = makePorts({ resolveWorkingDirectory: () => null });

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({ status: 'unavailable', reason: 'working_directory_unavailable' });
    expect(executeTool).not.toHaveBeenCalled();
    expect(state.repo!.getById(seeded.approvalId)?.status).toBe('rejected');
  });

  it('④ an approval that is not one of this run\'s denials is refused without executing', async () => {
    const seeded = await runRealTimeoutDenial();
    const stored = loadCronExecutionById(seeded.executionId)!;
    const { unattendedApprovalDenials: _dropped, ...resultWithoutDenials } = stored.result as Record<string, unknown>;
    updateCronExecutionResult(seeded.executionId, resultWithoutDenials);
    const { executeTool, ports } = makePorts();

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({ status: 'unavailable', reason: 'not_found' });
    expect(executeTool).not.toHaveBeenCalled();
    expect(state.repo!.getById(seeded.approvalId)?.status).toBe('rejected');
  });

  it('④ mail_send is excluded from denied approval replay', async () => {
    const seeded = await runRealTimeoutDenial({
      tool: 'mail_send',
      type: 'mcp',
      args: { to: 'team@example.com', subject: 'Digest', body: 'Hello' },
    });
    const { executeTool, ports } = makePorts();

    const outcome = await replayDeniedApproval({
      executionId: seeded.executionId,
      approvalId: seeded.approvalId,
      ports,
    });

    expect(outcome).toEqual({ status: 'unavailable', reason: 'excluded_tool' });
    expect(executeTool).not.toHaveBeenCalled();
  });
});
