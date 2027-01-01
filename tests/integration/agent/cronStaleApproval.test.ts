// ============================================================================
// N-QA26-21-CRON-STALE — Mixed approval expiry, ended jobs, and restart matrix.
// Real file-backed production-schema SQLite, real SessionRepository &
// PendingApprovalRepository, temp working directories, frozen wall time,
// reopen with fresh services, startup maintenance -> hydration -> inbox ->
// resumeSurvivingParkedApproval (including scheduled branch) -> repeat boot.
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { runStartupMaintenance } from '../../../src/host/services/core/database/startupMaintenance';
import { MemoryRepository } from '../../../src/host/services/core/repositories/MemoryRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { PermissionDecisionRepository } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutionEventRepository } from '../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import type { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import {
  resumeSurvivingParkedApproval,
  type ParkedApprovalResumePorts,
} from '../../../src/host/agent/parkedApprovalResume';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import type { Message, Session } from '../../../src/shared/contract';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../../src/shared/parkedApprovalClosure';
import { RESTART_ORIGIN_PREFIX } from '../../../src/shared/i18n/restartOriginPrefix';

const planAttach = vi.fn(() => 0);
const launchAttach = vi.fn(() => 0);
vi.mock('../../../src/host/agent/planApproval', () => ({
  getPlanApprovalGate: () => ({ attachPersistence: planAttach }),
}));
vi.mock('../../../src/host/agent/swarmLaunchApproval', () => ({
  getSwarmLaunchApprovalGate: () => ({ attachPersistence: launchAttach }),
}));

const dbState = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  sessionRepo: null as SessionRepository | null,
  repo: null as PendingApprovalRepository | null,
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => dbState.db,
    getPendingApprovalRepo: () => dbState.repo,
    getSession: (sessionId: string) => dbState.sessionRepo?.getSession(sessionId) ?? null,
    getMessages: (sessionId: string) => dbState.sessionRepo?.getMessages(sessionId) ?? [],
    addMessage: (sessionId: string, message: Message, opts?: { provenanceKind?: string }) => {
      dbState.sessionRepo?.addMessage(sessionId, message, opts as never);
    },
  }),
}));

vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));

const logSpies = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/infra/logger')>()),
  createLogger: () => logSpies,
}));

import { hydrateApprovalGatesAtBoot } from '../../../src/host/agent/parkedApprovalHydration';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';

const DAY_MS = INTERACTION_TIMEOUTS.PARKED_APPROVAL;
const HOUR_MS = 3_600_000;
const BOOT_TIME = Date.UTC(2026, 11, 30, 12, 0, 0);
const INTERRUPTED_PLACEHOLDER =
  'interrupted: process crashed before a result was recorded; do not assume it ran or succeeded';

type ExecutedCall = {
  sessionId: string;
  toolCallId: string;
  name: string;
  workingDirectory: string;
  command: string;
};

type MatrixCase = {
  label: string;
  sessionId: string;
  requestId: string;
  toolCallId: string;
  command: string;
  requestedAt: number;
  origin?: Session['origin'];
  withWorkingDirectory?: boolean;
  missingCall?: boolean;
  alteredCommand?: string;
  priorResult?: { output: string };
  expectedStatus: 'pending' | 'rejected';
  expectedFeedback?: string;
  expectedInboxStatus: 'pending' | 'voided';
};

describe('N-QA26-21-CRON-STALE mixed restart approval matrix', () => {
  let dbDir: string;
  let dbPath: string;
  let workRoot: string;
  let db: BetterSqlite3.Database;
  let sessionRepo: SessionRepository;
  let repo: PendingApprovalRepository;
  let parkedRuns: Array<{ runId: string; status: string; interruptCause?: string }>;
  let closedRunSessions: string[];
  let activeRoster: Array<{ runId: string; sessionId: string; status: string; ownerId: string }>;
  let executed: ExecutedCall[];
  let workDirs: Map<string, string>;

  const makeDurableRunRepo = (): DurableRunRepository => ({
    listActiveRunRoster: async () => activeRoster,
    get: async (runId: string) => ({
      runId,
      attempt: 1,
      autoResumeCount: 0,
      owner: { epoch: 0, ownerId: 'owner', processInstanceId: 'prev-proc', leaseExpiresAt: 0 },
    }),
    listPendingOperations: async () => [],
    replaceRecoveryProjection: async (input: { runId: string; status: string; interruptCause?: string }) => {
      parkedRuns.push({ runId: input.runId, status: input.status, interruptCause: input.interruptCause });
      return {};
    },
    closeParkedWaitingRunForSession: async (input: { sessionId: string }) => {
      closedRunSessions.push(input.sessionId);
      return true;
    },
  }) as unknown as DurableRunRepository;

  const openFreshDb = () => {
    db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    sessionRepo = new SessionRepository(db);
    repo = new PendingApprovalRepository(db);
    dbState.db = db;
    dbState.sessionRepo = sessionRepo;
    dbState.repo = repo;
  };

  const closeAndReopen = () => {
    db.close();
    openFreshDb();
  };

  const runBootSequence = (now: number) => {
    runStartupMaintenance({
      db,
      sessionRepo,
      memoryRepo: new MemoryRepository(db),
      toolExecutionEventRepo: new ToolExecutionEventRepository(db),
      permissionDecisionRepo: new PermissionDecisionRepository(db),
      pendingApprovalRepo: repo,
      logger: logSpies as never,
      step: vi.fn(),
    });
    return hydrateApprovalGatesAtBoot(repo, now, {
      loadSessionMessages: (sessionId) => sessionRepo.getMessages(sessionId),
      durableRunRepository: makeDurableRunRepo(),
      persistToolMessage: async (sessionId, message) => {
        sessionRepo.addMessage(sessionId, message, { provenanceKind: 'crash-recovery' });
      },
    });
  };

  const makePorts = (nowFn: () => number): ParkedApprovalResumePorts => ({
    repo,
    loadMessages: (sessionId) => sessionRepo.getMessages(sessionId),
    resolveWorkingDirectory: (sessionId) => sessionRepo.getSession(sessionId)?.workingDirectory || null,
    durableRunRepository: makeDurableRunRepo(),
    executeTool: async (input) => {
      executed.push({
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        name: input.name,
        workingDirectory: input.workingDirectory,
        command: String(input.arguments.command),
      });
      return { success: true, output: `ok:${input.toolCallId}` };
    },
    persistToolMessage: async (sessionId, message) => {
      sessionRepo.addMessage(sessionId, message, { provenanceKind: 'crash-recovery' });
    },
    now: nowFn,
  });

  function seedCase(entry: MatrixCase): void {
    const useCwd = entry.withWorkingDirectory !== false;
    const cwd = useCwd ? realpathSync(mkdtempSync(join(workRoot, `${entry.sessionId}-`))) : undefined;
    if (cwd) workDirs.set(entry.sessionId, cwd);

    sessionRepo.createSession({
      id: entry.sessionId,
      title: entry.label,
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      ...(cwd ? { workingDirectory: cwd } : {}),
      ...(entry.origin ? { origin: entry.origin } : {}),
      createdAt: entry.requestedAt - 10_000,
      updatedAt: entry.requestedAt,
      status: 'running',
    } as Session);

    if (!entry.missingCall) {
      const ledgerCommand = entry.alteredCommand ?? entry.command;
      sessionRepo.addMessage(entry.sessionId, {
        id: `${entry.sessionId}-assistant`,
        role: 'assistant',
        content: '',
        timestamp: entry.requestedAt - 500,
        toolCalls: [{ id: entry.toolCallId, name: 'Bash', arguments: { command: ledgerCommand } }],
      } as Message);
    }

    if (entry.priorResult) {
      sessionRepo.addMessage(entry.sessionId, {
        id: `${entry.sessionId}-prior-tool`,
        role: 'tool',
        content: entry.priorResult.output,
        timestamp: entry.requestedAt - 100,
        toolResults: [{ toolCallId: entry.toolCallId, success: true, output: entry.priorResult.output }],
      } as Message);
    }

    const survival = computeLedgerArgsSurvival('Bash', { command: entry.command });
    repo.insert({
      id: entry.requestId,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: entry.sessionId,
      payload: {
        sessionId: entry.sessionId,
        toolCallId: entry.toolCallId,
        tool: 'Bash',
        type: 'command',
        permissionLevel: 'medium',
        requestedAt: entry.requestedAt,
        argsRef: { sessionId: entry.sessionId, toolCallId: entry.toolCallId },
        argsFingerprint: survival.argsFingerprint,
        ledgerFaithful: survival.ledgerFaithful,
      },
      submittedAt: entry.requestedAt,
    });

    activeRoster.push({
      runId: `run-${entry.sessionId}`,
      sessionId: entry.sessionId,
      status: 'running',
      ownerId: 'prev-owner',
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BOOT_TIME - DAY_MS);
    dbDir = realpathSync(mkdtempSync(join(tmpdir(), 'qa26-21-stale-db-')));
    workRoot = realpathSync(mkdtempSync(join(tmpdir(), 'qa26-21-stale-work-')));
    dbPath = join(dbDir, 'code-agent.db');
    parkedRuns = [];
    closedRunSessions = [];
    activeRoster = [];
    executed = [];
    workDirs = new Map();

    const initDb = new Database(dbPath);
    initDb.pragma('foreign_keys = ON');
    applySchema(initDb, logSpies as never);
    applySessionsMigrations(initDb, logSpies as never);
    applyConversationBranchSchema(initDb, { backfillLegacy: false });
    initDb.close();

    openFreshDb();
    vi.clearAllMocks();
  });

  afterEach(() => {
    db.close();
    dbState.db = null;
    dbState.sessionRepo = null;
    dbState.repo = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(workRoot, { recursive: true, force: true });
    rmSync(dbDir, { recursive: true, force: true });
  });

  it('applies exact 24h boundary, invocation integrity, and cron-origin closure across restart and repeat boot', async () => {
    const runTag = 'mix1';
    const cases: MatrixCase[] = [
      {
        label: 'ordinary 24h minus 1ms survives',
        sessionId: `${runTag}-norm-minus1`,
        requestId: `req-${runTag}-norm-minus1`,
        toolCallId: `tc-${runTag}-norm-minus1`,
        command: `echo ${runTag}-norm-minus1`,
        requestedAt: BOOT_TIME - (DAY_MS - 1),
        expectedStatus: 'pending',
        expectedInboxStatus: 'pending',
      },
      {
        label: 'ordinary 2h fresh survives',
        sessionId: `${runTag}-norm-fresh`,
        requestId: `req-${runTag}-norm-fresh`,
        toolCallId: `tc-${runTag}-norm-fresh`,
        command: `echo ${runTag}-norm-fresh`,
        requestedAt: BOOT_TIME - 2 * HOUR_MS,
        expectedStatus: 'pending',
        expectedInboxStatus: 'pending',
      },
      {
        label: 'ordinary exactly 24h expires',
        sessionId: `${runTag}-norm-exact24h`,
        requestId: `req-${runTag}-norm-exact24h`,
        toolCallId: `tc-${runTag}-norm-exact24h`,
        command: `echo ${runTag}-norm-exact24h`,
        requestedAt: BOOT_TIME - DAY_MS,
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: expired_after_restart_24h',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'ordinary 24h plus 1ms expires',
        sessionId: `${runTag}-norm-plus1`,
        requestId: `req-${runTag}-norm-plus1`,
        toolCallId: `tc-${runTag}-norm-plus1`,
        command: `echo ${runTag}-norm-plus1`,
        requestedAt: BOOT_TIME - (DAY_MS + 1),
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: expired_after_restart_24h',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'ordinary fresh missing assistant call rejected',
        sessionId: `${runTag}-norm-missing`,
        requestId: `req-${runTag}-norm-missing`,
        toolCallId: `tc-${runTag}-norm-missing`,
        command: `echo ${runTag}-norm-missing`,
        requestedAt: BOOT_TIME - HOUR_MS,
        missingCall: true,
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: args_unavailable',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'ordinary fresh altered arguments rejected',
        sessionId: `${runTag}-norm-altered`,
        requestId: `req-${runTag}-norm-altered`,
        toolCallId: `tc-${runTag}-norm-altered`,
        command: `echo ${runTag}-original`,
        alteredCommand: `echo ${runTag}-tampered`,
        requestedAt: BOOT_TIME - HOUR_MS,
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: args_unavailable',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'ordinary fresh unresolved working directory rejected',
        sessionId: `${runTag}-norm-nocwd`,
        requestId: `req-${runTag}-norm-nocwd`,
        toolCallId: `tc-${runTag}-norm-nocwd`,
        command: `echo ${runTag}-norm-nocwd`,
        requestedAt: BOOT_TIME - HOUR_MS,
        withWorkingDirectory: false,
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: args_unavailable (session working directory unavailable)',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'ordinary fresh prior tool result rejected',
        sessionId: `${runTag}-norm-prior`,
        requestId: `req-${runTag}-norm-prior`,
        toolCallId: `tc-${runTag}-norm-prior`,
        command: `echo ${runTag}-norm-prior`,
        requestedAt: BOOT_TIME - HOUR_MS,
        priorResult: { output: 'already-ran-before-restart' },
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: args_unavailable',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'cron fresh terminal run without wake rejected',
        sessionId: `${runTag}-cron-fresh`,
        requestId: `req-${runTag}-cron-fresh`,
        toolCallId: `tc-${runTag}-cron-fresh`,
        command: `echo ${runTag}-cron-fresh`,
        requestedAt: BOOT_TIME - 2 * HOUR_MS,
        origin: { kind: 'cron', id: `job-${runTag}`, name: 'Daily report' },
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: run_ended_after_restart',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'cron 24h minus 1ms rejected as run_ended_after_restart',
        sessionId: `${runTag}-cron-minus1`,
        requestId: `req-${runTag}-cron-minus1`,
        toolCallId: `tc-${runTag}-cron-minus1`,
        command: `echo ${runTag}-cron-minus1`,
        requestedAt: BOOT_TIME - (DAY_MS - 1),
        origin: { kind: 'cron', id: `job-${runTag}`, name: 'Daily report' },
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: run_ended_after_restart',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'cron exactly 24h rejected as expired_after_restart_24h',
        sessionId: `${runTag}-cron-exact24h`,
        requestId: `req-${runTag}-cron-exact24h`,
        toolCallId: `tc-${runTag}-cron-exact24h`,
        command: `echo ${runTag}-cron-exact24h`,
        requestedAt: BOOT_TIME - DAY_MS,
        origin: { kind: 'cron', id: `job-${runTag}`, name: 'Daily report' },
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: expired_after_restart_24h',
        expectedInboxStatus: 'voided',
      },
      {
        label: 'cron 24h plus 1ms rejected as expired_after_restart_24h',
        sessionId: `${runTag}-cron-plus1`,
        requestId: `req-${runTag}-cron-plus1`,
        toolCallId: `tc-${runTag}-cron-plus1`,
        command: `echo ${runTag}-cron-plus1`,
        requestedAt: BOOT_TIME - (DAY_MS + 1),
        origin: { kind: 'cron', id: `job-${runTag}`, name: 'Daily report' },
        expectedStatus: 'rejected',
        expectedFeedback: 'Auto-rejected after restart: expired_after_restart_24h',
        expectedInboxStatus: 'voided',
      },
    ];

    for (const entry of cases) seedCase(entry);

    // Cross the validity window, close the DB file, reopen fresh services, and boot.
    vi.setSystemTime(BOOT_TIME);
    closeAndReopen();
    const boot1 = runBootSequence(BOOT_TIME);

    const expectedPendingIds = cases
      .filter((c) => c.expectedStatus === 'pending')
      .map((c) => c.requestId)
      .sort();
    const expectedRejectedIds = cases
      .filter((c) => c.expectedStatus === 'rejected')
      .map((c) => c.requestId)
      .sort();

    const actualPendingIds = repo.listByKindAndStatus('tool_approval', 'pending').map((r) => r.id).sort();
    const actualRejectedIds = repo.listByKindAndStatus('tool_approval', 'rejected').map((r) => r.id).sort();
    expect(actualPendingIds).toEqual(expectedPendingIds);
    expect(actualRejectedIds).toEqual(expectedRejectedIds);
    expect(boot1.survived).toBe(expectedPendingIds.length);
    expect(boot1.parked).toBe(expectedRejectedIds.length);

    await vi.waitFor(() => {
      expect(parkedRuns.length).toBe(2);
      expect(closedRunSessions.length).toBe(10);
    });

    for (const entry of cases) {
      const row = repo.getById(entry.requestId);
      expect(row?.status, entry.label).toBe(entry.expectedStatus);
      if (entry.expectedStatus === 'pending') {
        expect(row?.resolvedAt, entry.label).toBeNull();
        expect(JSON.parse(row!.payloadJson).displayTool, entry.label).toBe(`${RESTART_ORIGIN_PREFIX}Bash`);
      } else {
        expect(row?.feedback, entry.label).toBe(entry.expectedFeedback);
        expect(row?.resolvedAt, entry.label).toBe(BOOT_TIME);
      }
    }

    // Surviving sessions are parked with guard_halt; closed sessions are not parked.
    expect(parkedRuns.map((r) => [r.runId, r.interruptCause]).sort()).toEqual([
      [`run-${runTag}-norm-fresh`, 'guard_halt'],
      [`run-${runTag}-norm-minus1`, 'guard_halt'],
    ]);
    expect(closedRunSessions).not.toContain(`${runTag}-norm-minus1`);
    expect(closedRunSessions).not.toContain(`${runTag}-norm-fresh`);
    expect(closedRunSessions).toContain(`${runTag}-cron-fresh`);

    // Check inbox projection from fresh SessionAutomationService.
    // run_ended_after_restart rows intentionally stay out of the inbox voided list
    // and surface via getVoidedApprovalReason on their run detail instead.
    const expectedVoidedInboxIds = cases
      .filter((c) => c.expectedStatus === 'rejected' && c.expectedFeedback !== 'Auto-rejected after restart: run_ended_after_restart')
      .map((c) => c.requestId)
      .sort();
    const inboxSvc = new SessionAutomationService();
    const inbox1 = inboxSvc.listParkedApprovals();
    expect(inbox1.filter((item) => item.status === 'pending').map((item) => item.id).sort()).toEqual(expectedPendingIds);
    expect(inbox1.filter((item) => item.status === 'voided').map((item) => item.id).sort()).toEqual(expectedVoidedInboxIds);
    expect(inboxSvc.getVoidedApprovalReason(`${runTag}-cron-fresh`)).toBe(PARKED_APPROVAL_CLOSURE_SENTENCES.runEndedAfterRestart);
    expect(inboxSvc.getVoidedApprovalReason(`${runTag}-cron-minus1`)).toBe(PARKED_APPROVAL_CLOSURE_SENTENCES.runEndedAfterRestart);
    for (const item of inbox1.filter((entry) => entry.status === 'pending')) {
      expect(item.displayTool).toBe(`${RESTART_ORIGIN_PREFIX}Bash`);
    }

    // Check per-ID ledger closure records (allowing recorded closure evidence).
    const closureById = new Map<string, string[]>([
      [`${runTag}-norm-minus1`, []],
      [`${runTag}-norm-fresh`, []],
      [`${runTag}-norm-exact24h`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h]],
      [`${runTag}-norm-plus1`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h]],
      [`${runTag}-norm-missing`, []],
      [`${runTag}-norm-altered`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.argsUnavailable]],
      [`${runTag}-norm-nocwd`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.workingDirectoryUnavailable]],
      [`${runTag}-norm-prior`, ['already-ran-before-restart']],
      [`${runTag}-cron-fresh`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.runEndedAfterRestart]],
      [`${runTag}-cron-minus1`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.runEndedAfterRestart]],
      [`${runTag}-cron-exact24h`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h]],
      [`${runTag}-cron-plus1`, [INTERRUPTED_PLACEHOLDER, PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h]],
    ]);
    for (const entry of cases) {
      const toolMsgs = sessionRepo.getMessages(entry.sessionId).filter((m) => m.role === 'tool');
      const allowed = closureById.get(entry.sessionId)!;
      if (allowed.length === 0) {
        expect(toolMsgs, entry.label).toHaveLength(0);
      } else {
        expect(toolMsgs.length, entry.label).toBeGreaterThanOrEqual(1);
        const serialized = JSON.stringify(toolMsgs.map((m) => m.toolResults ?? m.content));
        expect(allowed.some((snippet) => serialized.includes(snippet)), entry.label).toBe(true);
      }
    }

    // Repeat boot on the same reopened DB file at BOOT_TIME: idempotent and no prefix stacking.
    parkedRuns = [];
    closedRunSessions = [];
    closeAndReopen();
    const boot2 = runBootSequence(BOOT_TIME);
    await vi.waitFor(() => expect(parkedRuns.length).toBe(2));
    expect(boot2.survived).toBe(expectedPendingIds.length);
    expect(boot2.parked).toBe(0);
    expect(repo.listByKindAndStatus('tool_approval', 'pending').map((r) => r.id).sort()).toEqual(expectedPendingIds);
    for (const id of expectedPendingIds) {
      const displayTool = JSON.parse(repo.getById(id)!.payloadJson).displayTool as string;
      expect(displayTool).toBe(`${RESTART_ORIGIN_PREFIX}Bash`);
      expect(displayTool.split(RESTART_ORIGIN_PREFIX).length - 1).toBe(1);
    }

    // Submit decisions by original request ID using the real resume entry.
    const ports = makePorts(() => Date.now());
    const minus1 = cases[0];
    const approveOnce = await resumeSurvivingParkedApproval({
      requestId: minus1.requestId,
      response: 'allow',
      now: BOOT_TIME,
      ports,
    });
    expect(approveOnce).toMatchObject({ handled: true, status: 'executed' });
    expect(executed).toEqual([{
      sessionId: minus1.sessionId,
      toolCallId: minus1.toolCallId,
      name: 'Bash',
      workingDirectory: workDirs.get(minus1.sessionId)!,
      command: minus1.command,
    }]);
    expect(repo.getById(minus1.requestId)?.status).toBe('approved');
    expect(
      sessionRepo.getMessages(minus1.sessionId).some((m) => (
        m.role === 'tool' && m.toolResults?.some((r) => r.toolCallId === minus1.toolCallId && r.success)
      )),
    ).toBe(true);

    // Repeat approval on the executed surviving card does not re-execute.
    const approveAgain = await resumeSurvivingParkedApproval({
      requestId: minus1.requestId,
      response: 'allow',
      now: BOOT_TIME,
      ports,
    });
    expect(approveAgain).toEqual({ handled: false });
    expect(executed).toHaveLength(1);

    // Late or repeated approval on every rejected row (ordinary & cron) must stay non-actionable.
    const ledgerCountsBeforeLate = new Map(
      cases.filter((c) => c.expectedStatus === 'rejected')
        .map((c) => [c.sessionId, sessionRepo.getMessages(c.sessionId).length]),
    );
    for (const entry of cases.filter((c) => c.expectedStatus === 'rejected')) {
      const firstLate = await resumeSurvivingParkedApproval({
        requestId: entry.requestId,
        response: 'allow',
        now: BOOT_TIME,
        ports,
      });
      const secondLate = await resumeSurvivingParkedApproval({
        requestId: entry.requestId,
        response: 'allow',
        now: BOOT_TIME,
        ports,
      });
      if (entry.origin?.kind === 'cron') {
        expect(firstLate, entry.label).toEqual({ handled: true, status: 'lost_race' });
        expect(secondLate, entry.label).toEqual({ handled: true, status: 'lost_race' });
      } else {
        expect(firstLate, entry.label).toEqual({ handled: false });
        expect(secondLate, entry.label).toEqual({ handled: false });
      }
      expect(repo.getById(entry.requestId)?.status, entry.label).toBe('rejected');
      expect(repo.getById(entry.requestId)?.feedback, entry.label).toBe(entry.expectedFeedback);
      expect(sessionRepo.getMessages(entry.sessionId).length, entry.label)
        .toBe(ledgerCountsBeforeLate.get(entry.sessionId));
    }

    expect(executed).toHaveLength(1);
    const finalInbox = new SessionAutomationService().listParkedApprovals();
    expect(finalInbox.filter((i) => i.status === 'pending').map((i) => i.id)).toEqual([`req-${runTag}-norm-fresh`]);
    expect(finalInbox.filter((i) => i.status === 'voided').map((i) => i.id).sort()).toEqual(expectedVoidedInboxIds);
  });

  it('closes a fresh pending terminal cron row directly through the scheduled resume branch with no execution', async () => {
    const entry: MatrixCase = {
      label: 'direct scheduled branch terminal cron',
      sessionId: 'direct-cron-ended',
      requestId: 'req-direct-cron-ended',
      toolCallId: 'tc-direct-cron-ended',
      command: 'echo should-never-run',
      requestedAt: BOOT_TIME - HOUR_MS,
      origin: { kind: 'cron', id: 'job-direct-ended', name: 'Hourly sync' },
      expectedStatus: 'rejected',
      expectedFeedback: 'Auto-rejected after restart: run_ended_after_restart',
      expectedInboxStatus: 'voided',
    };
    seedCase(entry);

    vi.setSystemTime(BOOT_TIME);
    closeAndReopen();

    const ports = makePorts(() => Date.now());
    const first = await resumeSurvivingParkedApproval({
      requestId: entry.requestId,
      response: 'allow',
      now: BOOT_TIME,
      ports,
    });
    expect(first).toEqual({ handled: true, status: 'closed', reason: 'run_ended_after_restart' });
    expect(repo.getById(entry.requestId)?.status).toBe('rejected');
    expect(repo.getById(entry.requestId)?.feedback).toBe(entry.expectedFeedback);
    expect(executed).toHaveLength(0);

    const second = await resumeSurvivingParkedApproval({
      requestId: entry.requestId,
      response: 'allow',
      now: BOOT_TIME,
      ports,
    });
    expect(second).toEqual({ handled: true, status: 'lost_race' });
    expect(repo.getById(entry.requestId)?.status).toBe('rejected');
    expect(executed).toHaveLength(0);
  });
});
