// ============================================================================
// replayDeniedApproval — 无人值守审批超时降级拒绝后的「批准并重跑这一步」
// ============================================================================
//
// 当无人值守 cron 运行等满 30 分钟仍无人批准时，degradeParkedApproval 把该
// pending_approvals 行收口成 status='rejected'（feedback 以
// UNATTENDED_APPROVAL_TIMEOUT: 开头），并向台账写入 denied 工具结果让 run 继续
// 完成。用户事后在运行详情或待过目收件箱点「批准并重跑这一步」时：
//   1. 校验执行记录、审批行、排除 mail_send、校验台账中的原始 toolCall、重算参数
//      指纹与会话工作目录（全部 fail-closed，任一缺失/不符都不认领、不执行）；
//   2. 原子认领原行（单条 UPDATE WHERE id=? AND kind='tool_approval' AND
//      status='rejected' AND feedback LIKE 'UNATTENDED_APPROVAL_TIMEOUT%'，
//      changes === 1 者独占执行权，保证 at-most-once）；
//   3. 经与 parkedApprovalResume 相同的 ToolExecutor 端口执行一次（不走
//      dispatchLedgerToolApproval，不向会话台账追加第二条同 toolCallId 的结果消息）；
//   4. 把补充重跑结果写入 cron_executions.result.deniedApprovalReplays，同步内存缓存
//      及尚未过目的 session_automations.config.pendingReview（绝不复活已过目条目）。
// ============================================================================

import fs from 'node:fs';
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
import { hashLedgerFormArgs, parseParkedApprovalPayload } from '../agent/parkedApprovalSurvival';
import { sanitizeToolCallsForHistory } from '../agent/messageHandling/converter';
import { persistedToolCall, runAsRecordedCall } from '../runtime/ledgerToolExecution';
import { getDatabase } from '../services/core/databaseService';
import type { PendingApprovalRepository } from '../services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../services/infra/logger';
import { getSessionAutomationService } from '../services/sessionAutomation';
import { ToolExecutor } from '../tools/toolExecutor';
import type { ToolExecutionResult } from '../tools/types';
import { loadCronExecutionById, updateCronExecutionResult } from './cronPersistence';
import { getCronService } from './cronService';

const logger = createLogger('ReplayDeniedApproval');

const REPLAY_TEXT_MAX_CHARS = 4000;
const CLAIM_FEEDBACK = 'Approved and re-run once by user after unattended timeout';

interface ReplayDeniedApprovalPorts {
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

function mergeReplayIntoExecutionResult(
  existingResult: unknown,
  replay: DeniedApprovalReplayResult,
): Record<string, unknown> {
  const nextReplays = mergeReplayList(readDeniedApprovalReplays(existingResult), replay);
  if (isRecord(existingResult)) {
    return { ...existingResult, deniedApprovalReplays: nextReplays };
  }
  return { result: existingResult, deniedApprovalReplays: nextReplays };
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
  try {
    repo = getDatabase().getPendingApprovalRepo();
  } catch {
    return null;
  }
  return {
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

/**
 * 批准并一次性重跑无人值守超时降级拒绝的步骤，并将补充结果写回原执行记录。
 */
export async function replayDeniedApproval(input: {
  executionId: string;
  approvalId: string;
  now?: number;
  ports?: ReplayDeniedApprovalPorts;
}): Promise<DeniedApprovalReplayOutcome> {
  const executionId = input.executionId.trim();
  const approvalId = input.approvalId.trim();
  if (!executionId || !approvalId) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const fixedNow = input.now;
  const ports = input.ports ?? defaultPorts(() => fixedNow ?? Date.now());
  if (!ports) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const execution = ports.loadExecution(executionId);
  if (!execution) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const existingReplay = readDeniedApprovalReplays(execution.result)
    .find((item) => item.approvalId === approvalId);
  if (existingReplay) {
    return { status: 'already_replayed', replay: existingReplay };
  }

  const denials = readUnattendedApprovalDenials(execution.result);
  if (!denials.some((denial) => denial.approvalId === approvalId)) {
    return { status: 'unavailable', reason: 'not_found' };
  }

  const row = ports.repo.getById(approvalId);
  if (row?.kind !== 'tool_approval') {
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
    || payload.ledgerFaithful !== true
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

  const recomputedFingerprint = hashLedgerFormArgs(
    sanitizeLedgerArgsForFingerprint(persisted.toolCall.name, persisted.toolCall.arguments),
  );
  if (recomputedFingerprint !== payload.argsFingerprint) {
    logger.warn('Denied approval replay fingerprint mismatch', {
      executionId,
      approvalId,
      toolCallId: argsRef.toolCallId,
    });
    return { status: 'unavailable', reason: 'fingerprint_mismatch' };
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
  const claimed = ports.repo.claimTimedOutDenialForReplay({
    id: approvalId,
    feedback: CLAIM_FEEDBACK,
    resolvedAt: claimAt,
  });
  if (claimed !== 1) {
    const latestExecution = ports.loadExecution(executionId);
    const replay = readDeniedApprovalReplays(latestExecution?.result)
      .find((item) => item.approvalId === approvalId);
    return { status: 'already_replayed', ...(replay ? { replay } : {}) };
  }

  let replay: DeniedApprovalReplayResult;
  try {
    const result = await runAsRecordedCall(messages, () => ports.executeTool({
      name: persisted.toolCall.name,
      arguments: persisted.toolCall.arguments,
      sessionId: argsRef.sessionId,
      sourceMessageId: persisted.assistantMessage.id,
      toolCallId: persisted.toolCall.id,
      workingDirectory,
    }));
    const output = extractReplayOutputText(result);
    replay = {
      approvalId,
      tool: payload.tool,
      status: result.success ? 'succeeded' : 'failed',
      executedAt: fixedNow ?? ports.now(),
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
    replay = {
      approvalId,
      tool: payload.tool,
      status: 'failed',
      executedAt: fixedNow ?? ports.now(),
      error: truncateText(message, REPLAY_TEXT_MAX_CHARS),
    };
  }

  const latestExecution = ports.loadExecution(executionId) ?? execution;
  const nextResult = mergeReplayIntoExecutionResult(latestExecution.result, replay);
  ports.saveExecutionResult(latestExecution, nextResult);
  ports.syncPendingReview?.(executionId, replay, replay.executedAt);

  logger.info('Denied approval replayed once from session ledger', {
    executionId,
    approvalId,
    sessionId: argsRef.sessionId,
    toolCallId: argsRef.toolCallId,
    status: replay.status,
  });
  return { status: 'executed', replay };
}
