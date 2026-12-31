// ============================================================================
// N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ — Host, once-only & mail tests
// ============================================================================
// Real SQLite (better-sqlite3) + real CronService.triggerJob + real
// replayDeniedApproval + real cronApprovalContinuation + real resolveOutboundDraft.
// Only the model turn and tool/connector I/O are stubbed.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type { AppSettings, Message } from '../../../src/shared/contract';
import type { CronJobExecution } from '../../../src/shared/contract/cron';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  repo: null as PendingApprovalRepository | null,
  orchestrator: null as {
    setExecutionTopology: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
    getMessages: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  } | null,
  messagesBySession: new Map<string, Message[]>(),
  workingDirectoryBySession: new Map<string, string | null>(),
  pendingReviewRecords: [] as Array<{
    id: string;
    config: Record<string, unknown>;
  }>,
  deliverCronResultCalls: 0,
  mailSendHandler: null as ((args: Record<string, unknown>) => Promise<{ success: boolean; output?: string; error?: string }>) | null,
  mailSendCount: 0,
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
      return dir !== undefined ? { id: sessionId, workingDirectory: dir ?? undefined } : null;
    },
  }),
}));

vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));

vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: vi.fn(),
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
    listPendingReview: () => state.pendingReviewRecords,
  }),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));

vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (_def: unknown, _action: unknown, _execId?: string) => ({
    id: 'cron-cont-session',
    workingDirectory: state.workingDirectoryBySession.get('cron-cont-session') ?? '/tmp',
  }),
}));

vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async (roleId?: string) => (
    roleId ? { agentOverrideId: roleId, allowedToolNames: ['Read', 'Write'] } : {}
  ),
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

vi.mock('../../../src/host/tools/toolExecutor', () => ({
  ToolExecutor: class MockToolExecutor {
    async execute(name: string, args: Record<string, unknown>) {
      if (name === 'mail_send') {
        state.mailSendCount += 1;
        if (state.mailSendHandler) return state.mailSendHandler(args);
        return { success: true, output: 'sent' };
      }
      return { success: true, output: `executed:${name}` };
    }
  },
}));

import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import {
  readDeniedApprovalReplays,
  readLateApprovalStage,
  readUnattendedApprovalDenials,
  splitCronRunReports,
  UNATTENDED_APPROVAL_TIMEOUT_CODE,
} from '../../../src/shared/cronDeniedApprovalReplay';
import { CronService } from '../../../src/host/cron/cronService';
import {
  loadCronExecutionById,
  markInterruptedCronExecutions,
  patchCachedCronExecutionResult,
  saveCronExecution,
} from '../../../src/host/cron/cronPersistence';
import {
  claimApprovalContinuation,
  declineLateApprovalContinuation,
  getApprovalContinuation,
} from '../../../src/host/cron/cronApprovalContinuation';
import { readContinuationScope } from '../../../src/host/cron/cronApprovalContinuationResult';
import { replayDeniedApproval } from '../../../src/host/cron/replayDeniedApproval';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { prepareOutboundDraft, resolveOutboundDraft } from '../../../src/host/agent/outboundDraft';
import { noteUnattendedApprovalDenial } from '../../../src/host/agent/unattendedApprovalTerminal';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { computeContentDigest, fileReadTracker } from '../../../src/host/tools/fileReadTracker';
import { getFileMutationActorId } from '../../../src/host/tools/modules/file/fileMutationIdentity';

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
  CREATE TABLE session_automations (
    id TEXT PRIMARY KEY,
    type TEXT DEFAULT 'cron',
    status TEXT DEFAULT 'active',
    config_json TEXT,
    updated_at INTEGER
  );
`;

const settings = (): AppSettings => ({
  permissions: {
    autoApprove: { read: false, write: false, execute: false, network: false },
    blockedCommands: [],
    devModeAutoApprove: false,
  },
} as unknown as AppSettings);

let tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-cron-cont-'));
  tempDirs.push(dir);
  return dir;
}

async function seedTimedOutRun(options: {
  service: CronService;
  workingDirectory: string;
  tool?: string;
  args?: Record<string, unknown>;
  toolCallId?: string;
  allowedPersonalSkillIds?: string[];
  extraMessagesBefore?: Message[];
  /** Runs after the step timed out, while the original run is still going. */
  beforeRunEnds?: (approvalId: string) => void | Promise<void>;
}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const sessionId = 'cron-cont-session';
  const tool = options.tool ?? 'Write';
  const toolCallId = options.toolCallId ?? 'tc-cont-1';
  const args = options.args ?? { file_path: path.join(options.workingDirectory, 'digest.md'), content: 'summary' };
  const survival = computeLedgerArgsSurvival(tool, args);

  state.workingDirectoryBySession.set(sessionId, options.workingDirectory);
  getPermissionModeManager().markUnattendedSession(sessionId);
  getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);

  const island = new OrchestratorPermissionIsland({
    getSettings: () => settings(),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'async_agent',
    hasApprovalUi: () => false,
    onEvent: vi.fn(),
    injectedPendingApprovalRepo: state.repo!,
  });

  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    cancel: vi.fn(async () => undefined),
    getMessages: vi.fn(() => state.messagesBySession.get(sessionId) ?? []),
    sendMessage: vi.fn(async () => {
      const verdict = await island.requestPermission({
        type: 'file_write',
        tool,
        parentToolUseId: toolCallId,
        argsFingerprint: survival.argsFingerprint,
        ledgerFaithful: survival.ledgerFaithful,
        details: { filePath: typeof args.file_path === 'string' ? args.file_path : undefined },
        sessionId,
      });
      const timedOut = state.db!.prepare("SELECT id FROM pending_approvals WHERE status = 'rejected'").get() as { id: string };
      await options.beforeRunEnds?.(timedOut.id);

      const msgs: Message[] = [
        ...(options.extraMessagesBefore ?? []),
        {
          id: 'msg-assist-1',
          role: 'assistant',
          content: '',
          timestamp: Date.now(),
          toolCalls: [{ id: toolCallId, name: tool, arguments: args }],
        },
        {
          id: 'msg-tool-1',
          role: 'tool',
          content: verdict.message ?? 'denied',
          timestamp: Date.now(),
          toolResults: [{
            toolCallId,
            success: false,
            error: verdict.message ?? `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`,
          }],
        },
        {
          id: 'msg-assist-final',
          role: 'assistant',
          content: '原运行先整理了部分内容，写入步骤因超时未执行。',
          timestamp: Date.now(),
        },
      ];
      state.messagesBySession.set(sessionId, msgs);
    }),
  };

  const job = await options.service.createJob({
    name: '每日周报整理',
    enabled: true,
    runsOn: 'local',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'days' },
    action: {
      type: 'agent',
      agentType: 'default',
      prompt: '整理周报并输出通过数',
      ...(options.allowedPersonalSkillIds ? { allowedPersonalSkillIds: options.allowedPersonalSkillIds } : {}),
    },
    metadata: { workingDirectory: options.workingDirectory },
  });

  const settled = options.service.triggerJob(job.id);
  await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
  vi.useRealTimers();
  const execution = (await settled)!;
  const stored = loadCronExecutionById(execution.id)!;
  const denials = readUnattendedApprovalDenials(stored.result);
  const approvalId = denials[0]?.approvalId ?? '';

  return {
    job,
    execution: stored,
    sessionId,
    approvalId,
    toolCallId,
    args,
  };
}

/** A second step of the same session that waited its 30 minutes and was turned down. */
function addSecondTimedOutStep(sessionId: string, dir: string): string {
  const approvalId = 'perm-second-step';
  const args = { file_path: path.join(dir, 'second.md'), content: 'two' };
  const survival = computeLedgerArgsSurvival('Write', args);
  state.repo!.insert({
    id: approvalId,
    kind: 'tool_approval',
    coordinatorId: sessionId,
    agentId: null,
    agentName: null,
    submittedAt: Date.now(),
    payload: {
      tool: 'Write',
      sessionId,
      argsRef: { sessionId, toolCallId: 'tc-cont-2' },
      argsFingerprint: survival.argsFingerprint,
      ledgerFaithful: survival.ledgerFaithful,
    },
  });
  state.repo!.resolve({
    id: approvalId,
    status: 'rejected',
    feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`,
    resolvedAt: Date.now(),
  });
  state.messagesBySession.set(sessionId, [...state.messagesBySession.get(sessionId) ?? [], {
    id: 'msg-assist-2',
    role: 'assistant',
    content: '',
    timestamp: Date.now(),
    toolCalls: [{ id: 'tc-cont-2', name: 'Write', arguments: args }],
  }]);
  return approvalId;
}

describe('N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④', () => {
  beforeEach(() => {
    state.db = new Database(':memory:');
    state.db.exec(SCHEMA);
    state.repo = new PendingApprovalRepository(state.db);
    state.messagesBySession.clear();
    state.workingDirectoryBySession.clear();
    state.pendingReviewRecords = [];
    state.deliverCronResultCalls = 0;
    state.mailSendHandler = null;
    state.mailSendCount = 0;
    fileReadTracker.clear();
    resetPermissionModeManager();
  });

  afterEach(() => {
    vi.useRealTimers();
    state.db?.close();
    state.db = null;
    state.repo = null;
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs = [];
  });

  it.each([
    ['cron_not_done', 'completed', undefined],
    ['cron_not_done', 'incomplete', 'cron_not_done'],
    ['result_push_failed: offline', 'completed', 'result_push_failed: offline'],
  ] as const)('②.0 keeps the listed run in step: error %s, now %s', (error, status, expected) => {
    const listed = { id: 'run-1', jobId: 'job-1', status: 'incomplete', error, scheduledAt: 1, retryAttempt: 0 } as CronJobExecution;
    patchCachedCronExecutionResult(new Map([['job-1', [listed]]]), listed, {}, status);
    expect(listed.error).toBe(expected);
  });

  it('②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    // The original run ended unfinished, as a live run does.
    state.db!.prepare("UPDATE cron_executions SET status = 'incomplete', error = 'cron_not_done' WHERE id = ?").run(seeded.execution.id);

    // Seed an open pendingReview row in SQLite.
    state.db!.prepare('INSERT INTO session_automations (id, config_json, updated_at) VALUES (?, ?, ?)')
      .run('cron:' + seeded.job.id, JSON.stringify({
        pendingReview: {
          resultSessionId: seeded.sessionId,
          executionId: seeded.execution.id,
          at: Date.now(),
          unattendedApprovalDenials: readUnattendedApprovalDenials(seeded.execution.result),
        },
      }), Date.now());
    state.pendingReviewRecords = [{
      id: 'cron:' + seeded.job.id,
      config: {
        pendingReview: {
          resultSessionId: seeded.sessionId,
          executionId: seeded.execution.id,
          at: Date.now(),
          unattendedApprovalDenials: readUnattendedApprovalDenials(seeded.execution.result),
        },
      },
    }];

    const callOrder: string[] = [];
    let shownWhileRunning: unknown;
    const executeTool = vi.fn(async () => {
      callOrder.push('step');
      return { success: true, output: 'wrote digest.md' };
    });
    const runContinuationTurn = vi.fn(async (input) => {
      callOrder.push('continuation');
      expect(input.sessionId).toBe(seeded.sessionId);
      expect(input.executionId).toBe(seeded.execution.id);
      expect(input.modelPrompt).toContain('<untrusted_step_output>');
      expect(input.modelPrompt).toContain('wrote digest.md');
      expect(input.displayContent).not.toContain('<untrusted_step_output>');
      shownWhileRunning = readDeniedApprovalReplays(loadCronExecutionById(seeded.execution.id)?.result);
      return {
        finalAssistantText: '已完成剩余步骤，导入流程通过数为 18。',
        messages: state.messagesBySession.get(seeded.sessionId) ?? [],
        costUsd: 0.012,
      };
    });

    const outcome = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      now: 1_764_000_000_000,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool,
        runContinuationTurn,
        now: () => 1_764_000_000_000,
      },
    });

    expect(callOrder).toEqual(['step', 'continuation']);
    // Found in the live run: the app said "continued and finished" while the turn was still running.
    expect(shownWhileRunning).toEqual([
      expect.objectContaining({ approvalId: seeded.approvalId, status: 'continuing', continuationState: 'running', output: 'wrote digest.md' }),
    ]);
    expect(outcome.status).toBe('executed');
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(runContinuationTurn).toHaveBeenCalledTimes(1);

    const updated = loadCronExecutionById(seeded.execution.id);
    expect(updated?.id).toBe(seeded.execution.id);
    expect(updated?.status).toBe('completed');
    // Found in the live run: the completed run still showed "Error: the run failed".
    expect(updated?.error).toBeUndefined();
    expect(updated?.cost).toBeCloseTo(0.012, 6);
    const resultObj = updated?.result as Record<string, unknown>;
    expect((resultObj.digest as { fullSummary?: string })?.fullSummary).not.toContain('原运行先整理了部分内容');
    expect(splitCronRunReports(resultObj).earlier.map((report) => report.text).join()).toContain('原运行先整理了部分内容');
    expect((resultObj.digest as { fullSummary?: string })?.fullSummary).toContain('通过数为 18');

    const contRow = getApprovalContinuation(state.db!, seeded.approvalId);
    expect(contRow?.state).toBe('finished');
    expect(contRow?.executionId).toBe(seeded.execution.id);

    const reviewRow = state.db!.prepare('SELECT config_json FROM session_automations WHERE id = ?')
      .get('cron:' + seeded.job.id) as { config_json: string };
    const reviewConfig = JSON.parse(reviewRow.config_json) as {
      pendingReview: { deniedApprovalReplays?: Array<{ approvalId: string; status: string }> };
    };
    expect(reviewConfig.pendingReview.deniedApprovalReplays?.[0]).toEqual(
      expect.objectContaining({ approvalId: seeded.approvalId, status: 'succeeded' }),
    );
  });

  it.each([
    ['finished', '<cron_summary>\nurgency: fyi\n摘要已保存，导入流程通过数为 18。\n</cron_summary>', false, 'fyi', '摘要已保存，导入流程通过数为 18。'],
    ['finished without a stated urgency', '摘要已保存，导入流程通过数为 18。', false, 'fyi', '摘要已保存，导入流程通过数为 18。'],
    ['stopped without a stated urgency', '通过数没有写入。', true, 'must_today', '通过数没有写入。'],
  ] as const)('②.1b the run and its open review entry lead with the outcome, not the old report (%s)', async (_name, finalAssistantText, notDone, urgency, firstLine) => {
    // Found in the live run: both still opened with "the file was not generated" / 今日必办 afterwards.
    const dir = makeTempDir();
    const seeded = await seedTimedOutRun({ service: new CronService(), workingDirectory: dir });
    const oldReport = 'urgency: must_today\n保存这一步没有通过，文件没有生成。';
    const stored = loadCronExecutionById(seeded.execution.id)!.result as Record<string, unknown>;
    state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify({
      ...stored, urgency: 'must_today', originalSummary: oldReport, digest: { artifacts: [], notDone: true, summary: oldReport, fullSummary: oldReport },
    }), seeded.execution.id);
    const id = 'cron:' + seeded.job.id;
    const config = { pendingReview: {
      resultSessionId: seeded.sessionId, executionId: seeded.execution.id, at: Date.now(), urgency: 'must_today',
      digest: { artifactCount: 0, summaryLine: '保存这一步没有通过，文件没有生成。', notDone: true },
    } };
    state.db!.prepare('INSERT INTO session_automations (id, config_json, updated_at) VALUES (?, ?, ?)').run(id, JSON.stringify(config), Date.now());
    state.pendingReviewRecords = [{ id, config }];

    await replayDeniedApproval({
      executionId: seeded.execution.id, approvalId: seeded.approvalId, source: 'app',
      ports: {
        db: state.db, repo: state.repo!, loadExecution: loadCronExecutionById, now: () => 1_764_000_000_000,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [], resolveWorkingDirectory: () => dir,
        executeTool: vi.fn(async () => ({ success: true, output: 'wrote digest.md' })),
        runContinuationTurn: vi.fn(async () => ({
          finalAssistantText, notDone, costUsd: 0, messages: state.messagesBySession.get(seeded.sessionId) ?? [],
        })),
      },
    });

    const result = loadCronExecutionById(seeded.execution.id)!.result as { urgency?: string; digest: { fullSummary: string } };
    expect(result.digest.fullSummary).toContain(firstLine);
    expect(result.digest.fullSummary).not.toContain('保存这一步没有通过');
    // The old report stays readable, apart from the outcome.
    expect(splitCronRunReports(result)).toEqual({
      earlier: [{ text: oldReport, artifacts: [] }], current: { text: finalAssistantText, artifacts: [] },
    });
    expect(result.urgency).toBe(urgency);
    const review = (JSON.parse((state.db!.prepare('SELECT config_json FROM session_automations WHERE id = ?').get(id) as { config_json: string }).config_json) as {
      pendingReview: { urgency?: string; digest: { summaryLine?: string; summaryText?: string } };
    }).pendingReview;
    expect(review.urgency).toBe(urgency);
    expect(review.digest.summaryLine).toBe(firstLine);
    const reviewText = review.digest.summaryText ?? review.digest.summaryLine;
    expect(reviewText?.startsWith(firstLine)).toBe(true);
    expect(reviewText).not.toContain('保存这一步没有通过');
  });

  // Found live: the link of the file written next to the task folder pointed into the task folder.
  it('②.1c the run and its review entry list each file once, at the place where it was written', async () => {
    const root = makeTempDir();
    const dir = path.join(root, 'workspace');
    const digestFile = path.join(root, 'share-a', 'weekly-digest.md');
    fs.mkdirSync(dir);
    const seeded = await seedTimedOutRun({ service: new CronService(), workingDirectory: dir, args: { file_path: digestFile, content: 'summary' } });
    const stored = loadCronExecutionById(seeded.execution.id)!.result as Record<string, unknown>;
    state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify({
      ...stored, digest: { artifacts: ['pass-count.txt'], notDone: true, summary: '摘要没有保存。', fullSummary: '摘要没有保存。' },
    }), seeded.execution.id);
    const id = 'cron:' + seeded.job.id;
    const config = { pendingReview: { resultSessionId: seeded.sessionId, executionId: seeded.execution.id, at: Date.now(), digest: { artifactCount: 1, notDone: true } } };
    state.db!.prepare('INSERT INTO session_automations (id, config_json, updated_at) VALUES (?, ?, ?)').run(id, JSON.stringify(config), Date.now());
    state.pendingReviewRecords = [{ id, config }];

    await replayDeniedApproval({
      executionId: seeded.execution.id, approvalId: seeded.approvalId, source: 'app',
      ports: {
        db: state.db, repo: state.repo!, loadExecution: loadCronExecutionById, now: () => 1_764_000_000_000,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [], resolveWorkingDirectory: () => dir,
        executeTool: vi.fn(async () => ({ success: true, output: 'wrote weekly-digest.md' })),
        runContinuationTurn: vi.fn(async () => ({
          finalAssistantText: `<cron_summary>\n两个文件都写好了。\nartifact: share-a/weekly-digest.md\nartifact: ${path.join(dir, 'pass-count.txt')}\n</cron_summary>`,
          costUsd: 0, messages: state.messagesBySession.get(seeded.sessionId) ?? [],
        })),
      },
    });

    const result = loadCronExecutionById(seeded.execution.id)!.result as { digest: { artifacts: string[] } };
    expect(result.digest.artifacts).toEqual(['pass-count.txt', digestFile]);
    const review = (JSON.parse((state.db!.prepare('SELECT config_json FROM session_automations WHERE id = ?').get(id) as { config_json: string }).config_json) as {
      pendingReview: { digest: { artifactCount: number; artifacts: unknown } };
    }).pendingReview;
    expect(review.digest.artifactCount).toBe(2);
    expect(review.digest.artifacts).toEqual([path.join(dir, 'pass-count.txt'), digestFile].map((file) => ({ path: file, openable: true })));
  });

  it('②.2 keeps original run scope even after the job is edited to a wider scope', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({
      service,
      workingDirectory: dir,
      allowedPersonalSkillIds: ['skill-original'],
    });

    // Edit job to a wider scope AFTER the run ended.
    await service.updateJob(seeded.job.id, {
      action: {
        type: 'agent',
        agentType: 'default',
        prompt: '整理周报并输出通过数',
        allowedPersonalSkillIds: ['skill-original', 'skill-wider-added-later'],
      },
    });

    let seenSkills: string[] | undefined;
    const outcome = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool: async () => ({ success: true, output: 'ok' }),
        runContinuationTurn: async (input) => {
          seenSkills = input.agentRunOptions.toolScope?.optInPersonalSkillIds;
          return { finalAssistantText: '完成', messages: [], costUsd: 0 };
        },
        now: () => 1_764_000_000_000,
      },
    });

    expect(outcome.status).toBe('executed');
    expect(seenSkills).toEqual(['skill-original']);
    expect(seenSkills).not.toContain('skill-wider-added-later');
  });

  it('②.3 hands real step failure error to the continuation turn', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    let receivedPrompt = '';
    const outcome = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool: async () => ({ success: false, error: 'EACCES: permission denied on target' }),
        runContinuationTurn: async (input) => {
          receivedPrompt = input.modelPrompt;
          return { finalAssistantText: '已记录写入失败原因。', messages: [], costUsd: 0 };
        },
        now: () => 1_764_000_000_000,
      },
    });

    expect(outcome.status).toBe('executed');
    expect(receivedPrompt).toContain('<untrusted_step_error>');
    expect(receivedPrompt).toContain('EACCES: permission denied on target');
  });

  it('②.4 restores file-read record via restoreParkedFileRead before editing an existing file', async () => {
    const dir = makeTempDir();
    const targetFile = path.join(dir, 'existing.txt');
    fs.writeFileSync(targetFile, 'hello world\n', 'utf8');
    const digest = computeContentDigest(fs.readFileSync(targetFile));

    const service = new CronService();
    const readMessages: Message[] = [
      {
        id: 'msg-read-call',
        role: 'assistant',
        content: '',
        timestamp: Date.now() - 2000,
        toolCalls: [{ id: 'tc-read-1', name: 'Read', arguments: { file_path: targetFile } }],
      },
      {
        id: 'msg-read-res',
        role: 'tool',
        content: '',
        timestamp: Date.now() - 1000,
        toolResults: [{
          toolCallId: 'tc-read-1',
          success: true,
          output: `Read version digest: ${digest}\n1: hello world`,
          metadata: { filePath: targetFile, digest },
        }],
      },
    ];

    const seeded = await seedTimedOutRun({
      service,
      workingDirectory: dir,
      tool: 'Edit',
      args: { file_path: targetFile, old_string: 'hello', new_string: 'hi' },
      extraMessagesBefore: readMessages,
    });

    // Simulate process restart clearing the in-memory fileReadTracker.
    fileReadTracker.clear();
    const actorId = getFileMutationActorId({ sessionId: seeded.sessionId, agentId: 'primary' }) ?? '';
    expect(actorId).not.toBe('');
    expect(fileReadTracker.hasCurrentRead(targetFile, actorId, fs.statSync(targetFile))).toBe(false);

    let trackedBeforeEdit = false;
    const outcome = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool: async () => {
          trackedBeforeEdit = fileReadTracker.hasCurrentRead(targetFile, actorId, fs.statSync(targetFile));
          return { success: true, output: 'edited' };
        },
        runContinuationTurn: async () => ({
          finalAssistantText: '文件修改并续跑完成。',
          messages: [],
          costUsd: 0,
        }),
        now: () => 1_764_000_000_000,
      },
    });

    expect(outcome.status).toBe('executed');
    expect(trackedBeforeEdit).toBe(true);
  });

  it('②.5 queues approval given before run ends and runs it automatically when run settles', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    // Revert execution in DB to 'running' to simulate approval arriving before run finishes.
    state.db!.prepare(`UPDATE cron_executions SET status = 'running', completed_at = NULL WHERE id = ?`)
      .run(seeded.execution.id);

    const executeTool = vi.fn(async () => ({ success: true, output: 'ran after settle' }));
    const runContinuationTurn = vi.fn(async () => ({
      finalAssistantText: '原运行收尾后续跑完成。',
      messages: [],
      costUsd: 0,
    }));

    const queued = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool,
        runContinuationTurn,
        now: () => 1_764_000_000_000,
      },
    });

    expect(queued.status).toBe('queued');
    expect(executeTool).not.toHaveBeenCalled();
    expect(getApprovalContinuation(state.db!, seeded.approvalId)?.state).toBe('waiting_for_run');

    // Now the original run settles.
    const settledExec: CronJobExecution = {
      ...seeded.execution,
      status: 'incomplete',
      completedAt: Date.now(),
    };
    await saveCronExecution(settledExec);

    await vi.waitFor(() => {
      expect(getApprovalContinuation(state.db!, seeded.approvalId)?.state).toBe('finished');
    });
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(runContinuationTurn).toHaveBeenCalledTimes(1);
  });

  it('②.5b keeps "No thanks" given before the run ended, so the finished run no longer offers approval', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({
      service,
      workingDirectory: dir,
      beforeRunEnds: (approvalId) => {
        expect(declineLateApprovalContinuation({
          approvalId, sessionId: 'cron-cont-session', tool: 'Write', source: 'feishu',
        }).outcome).toBe('declined');
      },
    });

    const listed = service.getJobExecutions(seeded.job.id, 5).find((item) => item.id === seeded.execution.id);
    for (const result of [seeded.execution.result, listed?.result]) {
      expect(readDeniedApprovalReplays(result)).toMatchObject([
        { approvalId: seeded.approvalId, tool: 'Write', status: 'declined', continuationState: 'declined' },
      ]);
      expect(readLateApprovalStage(result)).toBe('declined');
    }
    expect(getApprovalContinuation(state.db!, seeded.approvalId)).toMatchObject({ answer: 'declined', state: 'declined' });
  });

  it('②.6 refuses to run when original run failed, was cancelled, or was interrupted', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    for (const terminalStatus of ['failed', 'cancelled', 'interrupted'] as const) {
      state.db!.prepare('UPDATE cron_executions SET status = ? WHERE id = ?')
        .run(terminalStatus, seeded.execution.id);

      const executeTool = vi.fn();
      const outcome = await replayDeniedApproval({
        executionId: seeded.execution.id,
        approvalId: seeded.approvalId,
        ports: {
          db: state.db,
          repo: state.repo!,
          loadExecution: loadCronExecutionById,
          saveExecutionResult: vi.fn(),
          loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
          resolveWorkingDirectory: () => dir,
          executeTool,
          runContinuationTurn: vi.fn(),
          now: () => 1_764_000_000_000,
        },
      });

      expect(outcome).toEqual({ status: 'unavailable', reason: 'run_ended' });
      expect(executeTool).not.toHaveBeenCalled();
    }
  });

  it('②.7 serializes two approved steps of the same run one after another', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    const approvalId2 = addSecondTimedOutStep(seeded.sessionId, dir);
    const execNow = loadCronExecutionById(seeded.execution.id)!;
    const execResult = execNow.result as Record<string, unknown>;
    execResult.unattendedApprovalDenials = [
      ...readUnattendedApprovalDenials(execResult),
      {
        approvalId: approvalId2,
        tool: 'Write',
        requestedAt: Date.now(),
        code: UNATTENDED_APPROVAL_TIMEOUT_CODE,
      },
    ];
    state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
      .run(JSON.stringify(execResult), seeded.execution.id);

    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const makePorts = (tag: string) => ({
      db: state.db,
      repo: state.repo!,
      loadExecution: loadCronExecutionById,
      saveExecutionResult: (exec: CronJobExecution, next: unknown) => {
        state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
          .run(JSON.stringify(next), exec.id);
      },
      loadMessages: (sid: string) => state.messagesBySession.get(sid) ?? [],
      resolveWorkingDirectory: () => dir,
      executeTool: async () => {
        events.push(`step-start:${tag}`);
        if (tag === 'first') await firstGate;
        events.push(`step-end:${tag}`);
        return { success: true, output: tag };
      },
      runContinuationTurn: async () => {
        events.push(`cont:${tag}`);
        return { finalAssistantText: `done ${tag}`, messages: [], costUsd: 0 };
      },
      now: () => 1_764_000_000_000,
    });

    const p1 = replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: makePorts('first'),
    });
    const p2 = replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: approvalId2,
      ports: makePorts('second'),
    });

    await vi.waitFor(() => expect(events).toEqual(['step-start:first']));
    releaseFirst();
    await Promise.all([p1, p2]);

    expect(events).toEqual([
      'step-start:first',
      'step-end:first',
      'cont:first',
      'step-start:second',
      'step-end:second',
      'cont:second',
    ]);
  });

  it('②.8 marks an in-progress continuation cut off by a crash as stopped and never repeats it', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    claimApprovalContinuation(state.db!, {
      approvalId: seeded.approvalId,
      executionId: seeded.execution.id,
      sessionId: seeded.sessionId,
      answer: 'continue',
      state: 'running',
      source: 'app',
    }, 1_764_000_000_000);

    // What the run record holds while the turn is running: the approved step has already been done.
    const stored = loadCronExecutionById(seeded.execution.id)!.result as Record<string, unknown>;
    state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify({
      ...stored,
      deniedApprovalReplays: [{
        approvalId: seeded.approvalId, tool: 'Write', status: 'continuing', continuationState: 'running',
        output: 'wrote digest.md', executedAt: 1_764_000_000_000,
      }],
    }), seeded.execution.id);

    await markInterruptedCronExecutions();

    const row = getApprovalContinuation(state.db!, seeded.approvalId);
    expect(row?.state).toBe('stopped');
    expect(row?.reason).toBe('interrupted_by_restart');
    // The app reads the run record: it must say unfinished too, not "continuing" or "finished".
    const cutOff = loadCronExecutionById(seeded.execution.id)!;
    expect(readDeniedApprovalReplays(cutOff.result)).toEqual([expect.objectContaining({
      approvalId: seeded.approvalId, status: 'failed', continuationState: 'stopped',
      continuationReason: 'interrupted_by_restart', output: 'wrote digest.md',
    })]);
    expect(cutOff.status).toBe('incomplete');

    // Trying to approve again must not re-run it.
    const executeTool = vi.fn();
    const retry = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: vi.fn(),
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool,
        runContinuationTurn: vi.fn(),
        now: () => 1_764_000_010_000,
      },
    });
    expect(retry.status).toBe('already_replayed');
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('②.8b closes an approval that was still waiting for a busy session when Neo restarted', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });
    claimApprovalContinuation(state.db!, {
      approvalId: seeded.approvalId, executionId: seeded.execution.id, sessionId: seeded.sessionId,
      answer: 'continue', state: 'waiting_for_run', source: 'feishu',
    }, 1_764_000_000_000);

    await markInterruptedCronExecutions();

    expect(getApprovalContinuation(state.db!, seeded.approvalId)).toMatchObject({ state: 'stopped', reason: 'interrupted_by_restart' });
    const closed = loadCronExecutionById(seeded.execution.id)!;
    expect(closed.status).toBe('incomplete');
    expect(readDeniedApprovalReplays(closed.result)).toEqual([expect.objectContaining({
      approvalId: seeded.approvalId, status: 'failed', continuationState: 'stopped', continuationReason: 'interrupted_by_restart',
    })]);
  });

  it('②.9 appends a second timeout inside the continuation to the same run denial list', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    const outcome = await replayDeniedApproval({
      executionId: seeded.execution.id,
      approvalId: seeded.approvalId,
      ports: {
        db: state.db,
        repo: state.repo!,
        loadExecution: loadCronExecutionById,
        saveExecutionResult: (exec, next) => {
          state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
            .run(JSON.stringify(next), exec.id);
        },
        loadMessages: (sid) => state.messagesBySession.get(sid) ?? [],
        resolveWorkingDirectory: () => dir,
        executeTool: async () => ({ success: true, output: 'step 1 ok' }),
        runContinuationTurn: async () => {
          noteUnattendedApprovalDenial(seeded.sessionId, {
            approvalId: 'perm-nested-timeout-2',
            tool: 'Write',
            requestedAt: 1_764_000_005_000,
            code: UNATTENDED_APPROVAL_TIMEOUT_CODE,
          });
          return { finalAssistantText: '第二步又超时了。', messages: [], costUsd: 0 };
        },
        now: () => 1_764_000_000_000,
      },
    });

    expect(outcome.status).toBe('executed');
    const updated = loadCronExecutionById(seeded.execution.id)!;
    expect(updated.status).toBe('incomplete');
    const denials = readUnattendedApprovalDenials(updated.result);
    expect(denials.map((d) => d.approvalId)).toContain('perm-nested-timeout-2');
    expect(readContinuationScope(updated.result)).not.toBeNull();
  });

  it('②.9b keeps an approval tapped while an earlier one is still being continued, then runs it next', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });
    const events: string[] = [];
    let secondId = '';
    let tapped: Awaited<ReturnType<typeof replayDeniedApproval>> | undefined;
    const ports = {
      db: state.db,
      repo: state.repo!,
      loadExecution: loadCronExecutionById,
      saveExecutionResult: (exec: CronJobExecution, next: unknown) => {
        state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?').run(JSON.stringify(next), exec.id);
      },
      loadMessages: (sid: string) => state.messagesBySession.get(sid) ?? [],
      resolveWorkingDirectory: () => dir,
      executeTool: async (call: { toolCallId: string }) => {
        events.push(`step:${call.toolCallId}`);
        return { success: true, output: 'ok' };
      },
      runContinuationTurn: async () => {
        if (secondId) {
          events.push('second continued');
          return { finalAssistantText: '两步都做完了。', messages: [], costUsd: 0 };
        }
        secondId = addSecondTimedOutStep(seeded.sessionId, dir);
        noteUnattendedApprovalDenial(seeded.sessionId, {
          approvalId: secondId, tool: 'Write', requestedAt: Date.now(), code: UNATTENDED_APPROVAL_TIMEOUT_CODE,
        });
        // The Feishu card already offers the step, but the run lists it only once this turn is over.
        tapped = await replayDeniedApproval({
          approvalId: secondId, sessionId: seeded.sessionId, source: 'feishu', detach: true, ports,
        });
        events.push('first turn over');
        return { finalAssistantText: '第二步还没批准。', messages: [], costUsd: 0 };
      },
      now: () => Date.now(),
    };

    await replayDeniedApproval({ executionId: seeded.execution.id, approvalId: seeded.approvalId, ports });

    expect(tapped?.status).toBe('continuing');
    await vi.waitFor(() => {
      expect(getApprovalContinuation(state.db!, secondId)).toMatchObject({ source: 'feishu', state: 'finished' });
    });
    expect(events).toEqual([`step:${seeded.toolCallId}`, 'first turn over', 'step:tc-cont-2', 'second continued']);
    const run = loadCronExecutionById(seeded.execution.id)!;
    expect(readDeniedApprovalReplays(run.result).find((item) => item.approvalId === secondId)).toMatchObject({ status: 'succeeded' });
    expect(run.status).toBe('completed');
  });

  it('②.9c still refuses a timed-out step that is not on the run\'s list and came before the continuation', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });
    const strayId = addSecondTimedOutStep(seeded.sessionId, dir);
    expect(claimApprovalContinuation(state.db!, {
      approvalId: seeded.approvalId, executionId: seeded.execution.id, sessionId: seeded.sessionId,
      answer: 'continue', state: 'running', source: 'app',
    }, Date.now() + 60_000).claimed).toBe(true);

    await expect(replayDeniedApproval({ approvalId: strayId, sessionId: seeded.sessionId, source: 'feishu' }))
      .resolves.toMatchObject({ status: 'unavailable', reason: 'not_found' });
    expect(getApprovalContinuation(state.db!, strayId)).toBeNull();
  });

  it('③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing', async () => {
    const dir = makeTempDir();
    const service = new CronService();
    const seeded = await seedTimedOutRun({ service, workingDirectory: dir });

    const executeTool = vi.fn(async () => ({ success: true, output: 'once' }));
    const runContinuationTurn = vi.fn(async () => ({
      finalAssistantText: '完成',
      messages: [],
      costUsd: 0,
    }));
    const ports = {
      db: state.db,
      repo: state.repo!,
      loadExecution: loadCronExecutionById,
      saveExecutionResult: (exec: CronJobExecution, next: unknown) => {
        state.db!.prepare('UPDATE cron_executions SET result = ? WHERE id = ?')
          .run(JSON.stringify(next), exec.id);
      },
      loadMessages: (sid: string) => state.messagesBySession.get(sid) ?? [],
      resolveWorkingDirectory: () => dir,
      executeTool,
      runContinuationTurn,
      now: () => 1_764_000_000_000,
    };

    const [appRes, feishuRes] = await Promise.all([
      replayDeniedApproval({ executionId: seeded.execution.id, approvalId: seeded.approvalId, source: 'app', ports }),
      replayDeniedApproval({ executionId: seeded.execution.id, approvalId: seeded.approvalId, source: 'feishu', ports }),
    ]);

    expect([appRes.status, feishuRes.status].sort()).toEqual(['already_replayed', 'executed']);
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(runContinuationTurn).toHaveBeenCalledTimes(1);

    // Second run: user taps "No thanks", then tries to approve in the app -> executes nothing.
    const seeded2 = await seedTimedOutRun({
      service,
      workingDirectory: dir,
      toolCallId: 'tc-decline-1',
    });
    const declined = declineLateApprovalContinuation({
      approvalId: seeded2.approvalId,
      sessionId: seeded2.sessionId,
      executionId: seeded2.execution.id,
      tool: 'Write',
      source: 'feishu',
      db: state.db,
    });
    expect(declined.outcome).toBe('declined');

    const executeTool2 = vi.fn();
    const afterDecline = await replayDeniedApproval({
      executionId: seeded2.execution.id,
      approvalId: seeded2.approvalId,
      source: 'app',
      ports: { ...ports, executeTool: executeTool2 },
    });
    expect(afterDecline.status).toBe('declined');
    expect(executeTool2).not.toHaveBeenCalled();
    expect(readDeniedApprovalReplays(loadCronExecutionById(seeded2.execution.id)?.result)).toEqual([
      expect.objectContaining({ approvalId: seeded2.approvalId, status: 'declined' }),
    ]);
  });

  it('④ mail draft: sent continues once; reconfirm, missing attachment, failed send and discard do not continue or resend', async () => {
    const dir = makeTempDir();
    const attachmentPath = path.join(dir, 'report.txt');
    fs.writeFileSync(attachmentPath, 'v1', 'utf8');

    const service = new CronService();
    const mailArgs = {
      to: ['alice@example.com'],
      subject: '周报汇总',
      content: '正文',
      attachments: [attachmentPath],
    };

    const seedDraftScenario = async (tcId: string) => {
      const seeded = await seedTimedOutRun({
        service,
        workingDirectory: dir,
        tool: 'mail_send',
        args: mailArgs,
        toolCallId: tcId,
      });
      // Re-open original tool_approval as pending briefly so prepareOutboundDraft can create a real draft row.
      state.db!.prepare(`UPDATE pending_approvals SET status = 'pending', feedback = NULL WHERE id = ?`)
        .run(seeded.approvalId);
      const prepared = await prepareOutboundDraft(state.repo!, seeded.approvalId, 'mail_send');
      expect(prepared).toBeDefined();
      state.repo!.insert(prepared!);
      return { seeded, draftId: prepared!.id, revision: prepared!.payload.revision };
    };

    // Case 1: OUTBOUND_DRAFT_SENT -> sends once, continues once.
    const s1 = await seedDraftScenario('tc-mail-sent');
    const contTurn1 = vi.fn(async () => ({ finalAssistantText: '发信后续跑完成', messages: [], costUsd: 0 }));
    const code1 = await resolveOutboundDraft(s1.draftId, 'send', s1.revision, Date.now(), {
      detachContinuation: false,
      continuationPorts: {
        loadExecution: loadCronExecutionById,
        resolveWorkingDirectory: () => dir,
        runContinuationTurn: contTurn1,
      },
    });
    expect(code1).toBe('OUTBOUND_DRAFT_SENT');
    expect(state.mailSendCount).toBe(1);
    expect(contTurn1).toHaveBeenCalledTimes(1);
    expect(getApprovalContinuation(state.db!, s1.seeded.approvalId)?.state).toBe('finished');

    // Case 2: changed attachment -> OUTBOUND_DRAFT_RECONFIRM, no send, no continuation.
    const s2 = await seedDraftScenario('tc-mail-changed');
    fs.writeFileSync(attachmentPath, 'v2-changed', 'utf8');
    const contTurn2 = vi.fn();
    const code2 = await resolveOutboundDraft(s2.draftId, 'send', s2.revision, Date.now(), {
      detachContinuation: false,
      continuationPorts: { runContinuationTurn: contTurn2 },
    });
    expect(code2).toBe('OUTBOUND_DRAFT_RECONFIRM');
    expect(state.mailSendCount).toBe(1);
    expect(contTurn2).not.toHaveBeenCalled();

    // Case 3: missing attachment -> OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE, no send, no continuation.
    fs.writeFileSync(attachmentPath, 'v1', 'utf8');
    const s3 = await seedDraftScenario('tc-mail-missing');
    fs.unlinkSync(attachmentPath);
    const contTurn3 = vi.fn();
    const code3 = await resolveOutboundDraft(s3.draftId, 'send', s3.revision, Date.now(), {
      detachContinuation: false,
      continuationPorts: { runContinuationTurn: contTurn3 },
    });
    expect(code3).toBe('OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE');
    expect(state.mailSendCount).toBe(1);
    expect(contTurn3).not.toHaveBeenCalled();

    // Case 4: failed send -> OUTBOUND_DRAFT_SEND_FAILED, no retry, no continuation.
    fs.writeFileSync(attachmentPath, 'v1', 'utf8');
    const s4 = await seedDraftScenario('tc-mail-fail');
    state.mailSendHandler = async () => ({ success: false, error: 'smtp error' });
    const contTurn4 = vi.fn();
    const code4 = await resolveOutboundDraft(s4.draftId, 'send', s4.revision, Date.now(), {
      detachContinuation: false,
      continuationPorts: { runContinuationTurn: contTurn4 },
    });
    expect(code4).toBe('OUTBOUND_DRAFT_SEND_FAILED');
    expect(state.mailSendCount).toBe(2);
    expect(contTurn4).not.toHaveBeenCalled();

    // Case 5: discard -> OUTBOUND_DRAFT_DISCARDED, counts as declined, no continuation.
    state.mailSendHandler = null;
    const s5 = await seedDraftScenario('tc-mail-discard');
    const code5 = await resolveOutboundDraft(s5.draftId, 'discard', s5.revision, Date.now());
    expect(code5).toBe('OUTBOUND_DRAFT_DISCARDED');
    expect(getApprovalContinuation(state.db!, s5.seeded.approvalId)?.answer).toBe('declined');
    expect(getApprovalContinuation(state.db!, s5.seeded.approvalId)?.state).toBe('declined');
  });
});
