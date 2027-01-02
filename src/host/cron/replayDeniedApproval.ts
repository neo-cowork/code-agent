// ============================================================================
// replayDeniedApproval — 无人值守审批超时降级拒绝后的「批准并接着做」统一入口
// ============================================================================
//
// 当无人值守 cron 运行等满 30 分钟仍无人批准时，degradeParkedApproval 把该
// pending_approvals 行收口成 status='rejected'（feedback 以
// UNATTENDED_APPROVAL_TIMEOUT: 开头），并向台账写入 denied 工具结果让 run 继续。
// 用户事后在应用内或飞书卡点「批准并接着做」时走同一入口：
//   1. 校验执行记录、审批行、排除 mail_send、校验台账中的原始 toolCall、重算参数
//      指纹、会话工作目录与专家可用性（全部 fail-closed）；
//   2. 在 cron_approval_continuations 表中以 approval_id 主键 INSERT OR IGNORE 原子
//      认领（App / 飞书 / 邮件草稿唯一单点，first answer wins，拒绝后不再续跑）；
//   3. 原运行未结束时先落 waiting_for_run，等运行落库后再按先来后到串行执行；
//   4. 执行前通过 restoreParkedFileRead 恢复既有文件的读取证据（避免重启后 Edit 失败），
//      经 ToolExecutor 执行原步骤一次（步骤失败也把真实报错交给续跑）；
//   5. 在原会话用原范围（continuationScope）续跑一轮，结果、摘要、成本与新超时审批
//      并回同一条 cron_executions 记录并刷新未过目的 pendingReview。
// ============================================================================

import fs from 'node:fs';
import type Database from 'better-sqlite3';
import type { Message } from '../../shared/contract';
import type {
  CronJobExecution,
  DeniedApprovalReplayOutcome,
  DeniedApprovalReplayResult,
} from '../../shared/contract/cron';
import {
  isExcludedDeniedReplayTool,
  readDeniedApprovalReplays,
  readUnattendedApprovalDenials,
  UNATTENDED_APPROVAL_TIMEOUT_CODE,
} from '../../shared/cronDeniedApprovalReplay';
import { resolveAgent } from '../agent/agentRegistry';
import { restoreParkedFileRead } from '../agent/parkedApprovalFileRead';
import { hashLedgerFormArgs, parseParkedApprovalPayload } from '../agent/parkedApprovalSurvival';
import { dropAnsweredStepArgs, readApprovedStepArgs } from '../agent/timedOutStepArgs';
import { sanitizeToolCallsForHistory } from '../agent/messageHandling/converter';
import { persistedToolCall } from '../runtime/ledgerToolExecution';
import { getDatabase } from '../services/core/databaseService';
import type { PendingApprovalRepository } from '../services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../services/infra/logger';
import { getSessionAutomationService } from '../services/sessionAutomation';
import { ToolExecutor } from '../tools/toolExecutor';
import type { ToolExecutionResult } from '../tools/types';
import {
  claimApprovalContinuation,
  enqueueCronApprovalContinuation,
  getApprovalContinuation,
  isCronContinuationSessionBusy,
  isParkedByRunningContinuation,
  persistReplayStateOnExecution,
  registerBusySessionContinuationRunner,
  registerWaitingContinuationRunner,
  resolveExecutionIdForSession,
  runCronApprovalContinuationTurn,
  updateApprovalContinuationState,
  type CronApprovalContinuationSource,
  type RunContinuationTurnPorts,
} from './cronApprovalContinuation';
import { readContinuationScope } from './cronApprovalContinuationResult';
import { loadCronExecutionById, updateCronExecutionResult } from './cronPersistence';
import { getCronService } from './cronService';

const logger = createLogger('ReplayDeniedApproval');

const REPLAY_TEXT_MAX_CHARS = 4000;
const CLAIM_FEEDBACK = 'Approved and re-run once by user after unattended timeout';

interface ReplayDeniedApprovalPorts extends RunContinuationTurnPorts {
  db?: Database.Database | null;
  repo: PendingApprovalRepository;
  loadExecution(executionId: string): CronJobExecution | null;
  saveExecutionResult(execution: CronJobExecution, nextResult: unknown): void;
  syncPendingReview?(executionId: string, replay: DeniedApprovalReplayResult, now: number): void;
  loadMessages(sessionId: string): Message[] | null;
  resolveWorkingDirectory(sessionId: string): string | null | Promise<string | null>;
  executeTool(input: {
    name: string;
    arguments: Record<string, unknown>;
    sessionId: string;
    sourceMessageId: string;
    toolCallId: string;
    workingDirectory: string;
  }): Promise<ToolExecutionResult>;
  now(): number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

function stripInternalOutputPrefix(text: string): string {
  return text.replace(/^\[cwd:\s*[^\]]*\]\r?\n?/, '').trim();
}

function extractReplayOutputText(result: ToolExecutionResult): string | undefined {
  if (typeof result.output === 'string') {
    const cleaned = stripInternalOutputPrefix(result.output);
    if (cleaned) return truncateText(cleaned, REPLAY_TEXT_MAX_CHARS);
  }
  if (typeof result.userMessage === 'string') {
    const cleaned = stripInternalOutputPrefix(result.userMessage);
    if (cleaned) return truncateText(cleaned, REPLAY_TEXT_MAX_CHARS);
  }
  if (result.output !== undefined && result.output !== null) {
    try {
      const serialized = JSON.stringify(result.output);
      if (serialized && serialized !== '{}' && serialized !== '[]') {
        return truncateText(serialized, REPLAY_TEXT_MAX_CHARS);
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function writtenFilesOf(result: ToolExecutionResult): string[] {
  if (!result.success) return [];
  const changed = result.metadata?.changedFiles;
  return [result.outputPath, result.metadata?.outputPath, ...(Array.isArray(changed) ? changed as unknown[] : [])]
    .filter((file): file is string => typeof file === 'string' && file.trim().length > 0);
}

function sanitizeLedgerArgsForFingerprint(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return sanitizeToolCallsForHistory([{
    id: 'denied-replay-fingerprint-probe',
    name: toolName,
    arguments: args,
  }])?.[0]?.arguments ?? args;
}

function mergeReplayList(
  existing: readonly DeniedApprovalReplayResult[],
  replay: DeniedApprovalReplayResult,
): DeniedApprovalReplayResult[] {
  const filtered = existing.filter((item) => item.approvalId !== replay.approvalId);
  return [...filtered, replay];
}

function defaultSyncPendingReview(
  executionId: string,
  replay: DeniedApprovalReplayResult,
  now: number,
): void {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    const service = getSessionAutomationService();
    const pendingRecords = service.listPendingReview();
    for (const record of pendingRecords) {
      const pendingReview = record.config?.pendingReview;
      if (pendingReview?.executionId !== executionId) continue;
      const nextReplays = mergeReplayList(
        Array.isArray(pendingReview.deniedApprovalReplays) ? pendingReview.deniedApprovalReplays : [],
        replay,
      );
      const nextConfig = {
        ...(record.config ?? {}),
        pendingReview: {
          ...pendingReview,
          deniedApprovalReplays: nextReplays,
        },
      };
      db.prepare('UPDATE session_automations SET config_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(nextConfig), now, record.id);
    }
  } catch (error) {
    logger.warn('Failed to sync denied approval replay into pending review', {
      executionId,
      approvalId: replay.approvalId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function defaultPorts(nowFn: () => number): ReplayDeniedApprovalPorts | null {
  let repo: PendingApprovalRepository;
  let db: Database.Database | null;
  try {
    const database = getDatabase();
    repo = database.getPendingApprovalRepo();
    db = database.getDb?.() ?? null;
  } catch {
    return null;
  }
  return {
    db,
    repo,
    loadExecution: loadCronExecutionById,
    saveExecutionResult(execution, nextResult) {
      updateCronExecutionResult(execution.id, nextResult);
      try {
        getCronService().syncCachedExecutionResult(execution, nextResult);
      } catch {
        // CronService may not be initialized in isolated contexts; DB write is authoritative.
      }
    },
    syncPendingReview: defaultSyncPendingReview,
    loadMessages(sessionId) {
      try {
        return getDatabase().getMessages(sessionId);
      } catch {
        return null;
      }
    },
    resolveWorkingDirectory(sessionId) {
      try {
        const session = getDatabase().getSession(sessionId);
        const dir = session?.workingDirectory?.trim();
        if (!dir) return null;
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
        return dir;
      } catch (error) {
        logger.warn('Session working directory lookup failed for denied approval replay', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    async executeTool(input) {
      const executor = new ToolExecutor({
        requestPermission: async () => true,
        workingDirectory: input.workingDirectory,
        ledgerOrigin: 'desktop',
      });
      return executor.execute(input.name, input.arguments, {
        sessionId: input.sessionId,
        sourceMessageId: input.sourceMessageId,
        currentToolCallId: input.toolCallId,
        turnId: input.toolCallId,
      });
    },
    now: nowFn,
  };
}

function resolveDbFromPorts(ports: ReplayDeniedApprovalPorts): Database.Database | null {
  if (ports.db !== undefined) return ports.db;
  if ('ledger' in ports.repo && ports.repo.ledger) {
    return ports.repo.ledger;
  }
  try {
    return getDatabase().getDb?.() ?? null;
  } catch {
    return null;
  }
}

async function executeClaimedStepAndContinue(input: {
  db: Database.Database | null;
  executionId: string;
  approvalId: string;
  tool: string;
  sessionId: string;
  fixedNow?: number;
  ports: ReplayDeniedApprovalPorts;
}): Promise<DeniedApprovalReplayResult> {
  const { db, executionId, approvalId, tool, sessionId, fixedNow, ports } = input;
  const nowFn = () => fixedNow ?? ports.now();

  const latestExecution = ports.loadExecution(executionId);
  if (!latestExecution
    || latestExecution.status === 'failed'
    || latestExecution.status === 'cancelled'
    || latestExecution.status === 'interrupted') {
    const stoppedReplay: DeniedApprovalReplayResult = {
      approvalId,
      tool,
      status: 'failed',
      executedAt: nowFn(),
      continuationState: 'stopped',
      continuationReason: 'run_ended',
    };
    if (db) {
      updateApprovalContinuationState(db, approvalId, {
        state: 'stopped',
        executionId,
        reason: 'run_ended',
      }, nowFn());
    }
    if (latestExecution) {
      persistReplayStateOnExecution(executionId, stoppedReplay, nowFn(), ports);
    }
    return stoppedReplay;
  }

  if (db) {
    updateApprovalContinuationState(db, approvalId, {
      state: 'running',
      executionId,
    }, nowFn());
  }

  const messages = ports.loadMessages(sessionId);
  const row = ports.repo.getById(approvalId);
  const payload = row ? parseParkedApprovalPayload(row.payloadJson) : null;
  const argsRef = payload?.argsRef;
  const persisted = messages && argsRef?.toolCallId ? persistedToolCall(messages, argsRef.toolCallId) : null;
  const stepArgs = readApprovedStepArgs(db, payload, persisted?.toolCall.arguments);
  const workingDirectory = await ports.resolveWorkingDirectory(sessionId);

  if (!messages || !payload || !argsRef || !persisted || !stepArgs || !workingDirectory) {
    const reason = !workingDirectory ? 'working_directory_unavailable' : 'step_unavailable';
    const stoppedReplay: DeniedApprovalReplayResult = {
      approvalId,
      tool,
      status: 'failed',
      executedAt: nowFn(),
      continuationState: 'stopped',
      continuationReason: reason,
    };
    if (db) {
      updateApprovalContinuationState(db, approvalId, { state: 'stopped', executionId, reason }, nowFn());
    }
    persistReplayStateOnExecution(executionId, stoppedReplay, nowFn(), ports);
    return stoppedReplay;
  }

  const scope = readContinuationScope(latestExecution.result);
  if (scope?.roleId && !resolveAgent(scope.roleId)) {
    const stoppedReplay: DeniedApprovalReplayResult = {
      approvalId,
      tool,
      status: 'failed',
      executedAt: nowFn(),
      continuationState: 'stopped',
      continuationReason: 'expert_unavailable',
    };
    if (db) {
      updateApprovalContinuationState(db, approvalId, {
        state: 'stopped',
        executionId,
        reason: 'expert_unavailable',
      }, nowFn());
    }
    persistReplayStateOnExecution(executionId, stoppedReplay, nowFn(), ports);
    return stoppedReplay;
  }

  const claimAt = nowFn();
  const claimed = ports.repo.claimTimedOutDenialForReplay({
    id: approvalId,
    feedback: CLAIM_FEEDBACK,
    resolvedAt: claimAt,
  });
  if (claimed !== 1) {
    const existing = readDeniedApprovalReplays(latestExecution.result).find((item) => item.approvalId === approvalId);
    if (existing && (existing.status === 'succeeded' || existing.status === 'failed')) {
      return existing;
    }
    const stoppedReplay: DeniedApprovalReplayResult = {
      approvalId,
      tool,
      status: 'failed',
      executedAt: claimAt,
      continuationState: 'stopped',
      continuationReason: 'step_unavailable',
    };
    if (db) {
      updateApprovalContinuationState(db, approvalId, {
        state: 'stopped',
        executionId,
        reason: 'step_unavailable',
      }, claimAt);
    }
    return stoppedReplay;
  }

  let stepReplay: DeniedApprovalReplayResult;
  let stepFiles: string[] = [];
  if (db) dropAnsweredStepArgs(db, approvalId);
  try {
    const readFailure = await restoreParkedFileRead(
      messages,
      persisted.assistantMessage,
      { ...persisted.toolCall, arguments: stepArgs },
      sessionId,
      workingDirectory,
    );
    const result = readFailure ?? await ports.executeTool({
      name: persisted.toolCall.name,
      arguments: stepArgs,
      sessionId,
      sourceMessageId: persisted.assistantMessage.id,
      toolCallId: persisted.toolCall.id,
      workingDirectory,
    });
    stepFiles = writtenFilesOf(result);
    const output = extractReplayOutputText(result);
    stepReplay = {
      approvalId,
      tool,
      status: result.success ? 'succeeded' : 'failed',
      executedAt: nowFn(),
      ...(output ? { output } : {}),
      ...(!result.success && result.error ? { error: truncateText(result.error, REPLAY_TEXT_MAX_CHARS) } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('Denied approval replay execution threw after claim', {
      executionId,
      approvalId,
      message,
    });
    stepReplay = {
      approvalId,
      tool,
      status: 'failed',
      executedAt: nowFn(),
      error: truncateText(message, REPLAY_TEXT_MAX_CHARS),
    };
  }

  const willContinue = Boolean(ports.runContinuationTurn)
    || Boolean(readContinuationScope(ports.loadExecution(executionId)?.result));
  // The step is done but the remaining steps are not: until they are, the app must say "continuing".
  persistReplayStateOnExecution(
    executionId,
    willContinue ? { ...stepReplay, status: 'continuing', continuationState: 'running' } : stepReplay,
    stepReplay.executedAt,
    ports,
  );
  if (!willContinue) {
    if (db) {
      updateApprovalContinuationState(db, approvalId, {
        state: 'finished',
        executionId,
        summary: stepReplay.output?.slice(0, 200) ?? null,
      }, nowFn());
    }
    return stepReplay;
  }

  const continuationOutcome = await runCronApprovalContinuationTurn({
    db,
    executionId,
    sessionId,
    approvalId,
    tool,
    stepReplay,
    stepToolCallId: argsRef.toolCallId,
    stepFiles,
    ports,
  });

  logger.info('Denied approval replayed and continued in original session', {
    executionId,
    approvalId,
    sessionId,
    toolCallId: argsRef.toolCallId,
    stepStatus: stepReplay.status,
    continuationState: continuationOutcome.state,
  });
  return continuationOutcome.replay;
}

/**
 * 批准并接着做：校验、原子认领、执行被拦步骤一次、在原会话带原范围续跑并合并回原运行记录。
 */
export async function replayDeniedApproval(input: {
  executionId?: string;
  approvalId: string;
  sessionId?: string;
  source?: CronApprovalContinuationSource;
  detach?: boolean;
  now?: number;
  ports?: ReplayDeniedApprovalPorts;
}): Promise<DeniedApprovalReplayOutcome> {
  const approvalId = input.approvalId.trim();
  if (!approvalId) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const fixedNow = input.now;
  const ports = input.ports ?? defaultPorts(() => fixedNow ?? Date.now());
  if (!ports) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const db = resolveDbFromPorts(ports);
  const executionId = (input.executionId?.trim())
    || (input.sessionId ? resolveExecutionIdForSession(db, input.sessionId.trim()) ?? '' : '');
  if (!executionId) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const execution = ports.loadExecution(executionId);
  if (!execution) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const existingReplay = readDeniedApprovalReplays(execution.result)
    .find((item) => item.approvalId === approvalId);
  if (db) {
    const existingContinuation = getApprovalContinuation(db, approvalId);
    if (existingContinuation) {
      if (existingContinuation.answer === 'declined') {
        return { status: 'declined', ...(existingReplay ? { replay: existingReplay } : {}) };
      }
      return { status: 'already_replayed', ...(existingReplay ? { replay: existingReplay } : {}) };
    }
  }
  if (existingReplay) {
    if (existingReplay.status === 'declined') {
      return { status: 'declined', replay: existingReplay };
    }
    return { status: 'already_replayed', replay: existingReplay };
  }

  if (execution.status === 'failed' || execution.status === 'cancelled' || execution.status === 'interrupted') {
    return { status: 'unavailable', reason: 'run_ended' };
  }

  const row = ports.repo.getById(approvalId);
  if (row?.kind !== 'tool_approval') {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const isRunning = execution.status === 'running';
  const belongsToRun = isRunning
    || readUnattendedApprovalDenials(execution.result).some((denial) => denial.approvalId === approvalId)
    || Boolean(db && execution.sessionId && isParkedByRunningContinuation(db, execution.sessionId, row.submittedAt));
  if (!belongsToRun) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const payload = parseParkedApprovalPayload(row.payloadJson);
  if (!payload?.tool) {
    return { status: 'unavailable', reason: 'args_unavailable' };
  }

  if (isExcludedDeniedReplayTool(payload.tool)) {
    return { status: 'unavailable', reason: 'excluded_tool' };
  }

  if (row.status === 'approved') {
    return { status: 'already_replayed' };
  }

  if (row.status !== 'rejected' || !row.feedback?.startsWith(UNATTENDED_APPROVAL_TIMEOUT_CODE)) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const argsRef = payload.argsRef;
  if (
    !argsRef?.sessionId
    || !argsRef.toolCallId
    || !payload.argsFingerprint
  ) {
    return { status: 'unavailable', reason: 'args_unavailable' };
  }

  if (execution.sessionId && argsRef.sessionId !== execution.sessionId) {
    return { status: 'unavailable', reason: 'args_unavailable' };
  }

  const messages = ports.loadMessages(argsRef.sessionId);
  if (!messages) {
    return { status: 'unavailable', reason: 'ledger_missing' };
  }

  const persisted = persistedToolCall(messages, argsRef.toolCallId);
  if (!persisted) {
    return { status: 'unavailable', reason: 'ledger_missing' };
  }

  if (persisted.toolCall.name !== payload.tool) {
    logger.warn('Denied approval replay tool name mismatch', {
      executionId,
      approvalId,
      expected: payload.tool,
      actual: persisted.toolCall.name,
    });
    return { status: 'unavailable', reason: 'fingerprint_mismatch' };
  }

  // A shortened call is already in its history form; shortening it again would restate its lengths.
  const recomputedFingerprint = hashLedgerFormArgs(payload.ledgerFaithful === true
    ? sanitizeLedgerArgsForFingerprint(persisted.toolCall.name, persisted.toolCall.arguments)
    : persisted.toolCall.arguments);
  if (recomputedFingerprint !== payload.argsFingerprint) {
    logger.warn('Denied approval replay fingerprint mismatch', {
      executionId,
      approvalId,
      toolCallId: argsRef.toolCallId,
    });
    return { status: 'unavailable', reason: 'fingerprint_mismatch' };
  }

  if (!readApprovedStepArgs(db, payload, persisted.toolCall.arguments)) {
    return { status: 'unavailable', reason: 'args_unavailable' };
  }

  const scope = readContinuationScope(execution.result);
  if (scope?.roleId && !resolveAgent(scope.roleId)) {
    return { status: 'unavailable', reason: 'expert_unavailable' };
  }
  if (scope?.maxRunBudget !== undefined && scope.maxRunBudget > 0
    && scope.remainingBudgetUsd !== undefined && scope.remainingBudgetUsd <= 0) {
    return { status: 'unavailable', reason: 'budget_exhausted' };
  }

  const workingDirectory = await ports.resolveWorkingDirectory(argsRef.sessionId);
  if (!workingDirectory) {
    logger.warn('Denied approval replay working directory unavailable', {
      executionId,
      approvalId,
      sessionId: argsRef.sessionId,
    });
    return { status: 'unavailable', reason: 'working_directory_unavailable' };
  }

  const claimAt = fixedNow ?? ports.now();
  const sessionBusy = !isRunning && !ports.runContinuationTurn && await isCronContinuationSessionBusy(argsRef.sessionId);
  const deferUntilIdle = isRunning || sessionBusy;
  const initialState = deferUntilIdle ? 'waiting_for_run' : 'running';
  if (db) {
    const claim = claimApprovalContinuation(db, {
      approvalId,
      executionId,
      sessionId: argsRef.sessionId,
      answer: 'continue',
      state: initialState,
      source: input.source ?? 'app',
    }, claimAt);
    if (!claim.claimed) {
      if (claim.existing?.answer === 'declined') {
        return { status: 'declined' };
      }
      const latestExecution = ports.loadExecution(executionId);
      const replay = readDeniedApprovalReplays(latestExecution?.result)
        .find((item) => item.approvalId === approvalId);
      return { status: 'already_replayed', ...(replay ? { replay } : {}) };
    }
  }

  const initialReplay: DeniedApprovalReplayResult = {
    approvalId,
    tool: payload.tool,
    status: deferUntilIdle ? 'waiting_for_run' : 'continuing',
    executedAt: claimAt,
    continuationState: initialState,
  };
  persistReplayStateOnExecution(executionId, initialReplay, claimAt, ports);

  const toolName = payload.tool;
  let finalReplay: DeniedApprovalReplayResult = initialReplay;
  const runTask = async () => {
    finalReplay = await executeClaimedStepAndContinue({
      db,
      executionId,
      approvalId,
      tool: toolName,
      sessionId: argsRef.sessionId,
      fixedNow,
      ports,
    });
  };

  if (isRunning) {
    registerWaitingContinuationRunner(approvalId, runTask);
    return { status: 'queued', replay: initialReplay };
  }
  if (sessionBusy) {
    await registerBusySessionContinuationRunner(argsRef.sessionId, approvalId, runTask);
    return { status: 'queued', replay: initialReplay };
  }

  const work = enqueueCronApprovalContinuation(argsRef.sessionId, runTask);
  if (input.detach) {
    void work.catch((error) => {
      logger.warn('Detached denied approval continuation failed', {
        executionId,
        approvalId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return { status: 'continuing', replay: initialReplay };
  }

  await work;
  if (isRecord(finalReplay) && finalReplay.continuationState === 'stopped' && finalReplay.continuationReason === 'step_unavailable') {
    const latestExecution = ports.loadExecution(executionId);
    const replay = readDeniedApprovalReplays(latestExecution?.result)
      .find((item) => item.approvalId === approvalId);
    return { status: 'already_replayed', ...(replay ? { replay } : {}) };
  }
  return { status: 'executed', replay: finalReplay };
}

/** Resume a previously stored waiting_for_run continuation when the owning run settles without an in-memory closure. */
export async function resumeWaitingDeniedApproval(input: {
  executionId: string;
  approvalId: string;
  ports?: ReplayDeniedApprovalPorts;
}): Promise<void> {
  const ports = input.ports ?? defaultPorts(() => Date.now());
  if (!ports) return;
  const db = resolveDbFromPorts(ports);
  const row = ports.repo.getById(input.approvalId);
  const payload = row ? parseParkedApprovalPayload(row.payloadJson) : null;
  if (!payload?.tool || !payload.argsRef?.sessionId) return;
  await executeClaimedStepAndContinue({
    db,
    executionId: input.executionId,
    approvalId: input.approvalId,
    tool: payload.tool,
    sessionId: payload.argsRef.sessionId,
    ports,
  });
}
