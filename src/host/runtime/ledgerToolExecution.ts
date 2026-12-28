// ============================================================================
// 台账工具调用的「批准即执行一次」共享执行器
// ============================================================================
//
// 从 src/host/app/nativeRecoveryHost.ts 的 approval.dispatchPrepared / approval.reject
// 抽出的公共段（N-PARKED-APPROVAL-SURVIVE-RESTART-RESUME：停车审批重启批准复用，不复制）：
//   按 toolCallId 找台账里的 assistant 消息 → 结果已存在则跳过 → 执行 → 按
//   buildRecoveredToolMessage 的稳定 id 落 tool result 消息。
// 幂等锚点是消息 id `<assistantId>:<kind>-tool-result:<toolCallId>` 与
// toolResultEvidence 的存在性检查——同一条调用两次派发只落一条结果。
// ============================================================================

import type { Message, ToolResult } from '../../shared/contract';
import { withRoleText } from '../security/roleTextScope';
import { hasMaterialReads } from '../services/roleAssets/roleMaterialPaths';
import { canonicalToolName } from '../tools/toolNames';
import { serializeToolResultsForModel } from '../tools/toolResultMessageContent';
import type { ToolExecutionResult } from '../tools/types';

/** A recovered call runs without its agent. Its conversation shows whether the call may quote role materials. */
export function runAsRecordedCall<T>(messages: Message[], run: () => T): T {
  return withRoleText({ byRole: hasMaterialReads(messages) }, run);
}

export async function executeRecoveredLedgerTool(
  input: Parameters<LedgerToolExecutionPorts['executeTool']>[0],
): Promise<ToolExecutionResult> {
  // Recovery has only a boolean permission callback and no live turn to
  // register the wait or stop on uncertain SMTP delivery. Fail before sending.
  if (canonicalToolName(input.name) === 'mail_send' && input.arguments.waitForReply === true) {
    const { getHostUiLocale } = await import('../config/hostUiLocale');
    const { mailboxWaitReplyCopy } = await import('../../shared/i18n/mailboxWaitReply');
    return {
      success: false,
      error: 'ORIGINAL_TASK_REQUIRED',
      userMessage: mailboxWaitReplyCopy[getHostUiLocale()].originalTaskRequired,
      metadata: { executionStarted: false, code: 'ORIGINAL_TASK_REQUIRED' },
    };
  }
  const { ToolExecutor } = await import('../tools/toolExecutor');
  const executor = new ToolExecutor({
    // The recovery caller has already fenced the exact approved call.
    requestPermission: async () => true,
    workingDirectory: input.workingDirectory,
    ledgerOrigin: 'desktop',
  });
  const execute = () => executor.execute(input.name, input.arguments, {
    sessionId: input.sessionId,
    runId: input.runId,
    sourceMessageId: input.sourceMessageId,
    currentToolCallId: input.toolCallId,
    turnId: input.toolCallId,
  });
  if (!input.runId) return execute();
  const { recoverDelegatedUserRuleContext } = await import('../services/commandCenter/sessionCommandTaskMarker');
  const context = recoverDelegatedUserRuleContext(input.sessionId, input.runId);
  if (!context) return execute();
  const { withRecoveredRunUserRuleContext } = await import('../permissions/runPolicySnapshot');
  return withRecoveredRunUserRuleContext(input.sessionId, input.runId, context, execute);
}

export interface LedgerToolExecutionPorts {
  executeTool(input: {
    name: string;
    arguments: Record<string, unknown>;
    sessionId: string;
    runId?: string;
    sourceMessageId: string;
    toolCallId: string;
    workingDirectory: string;
  }): Promise<ToolExecutionResult>;
  persistToolMessage(sessionId: string, message: Message): Promise<void>;
  now(): number;
}

export function toolResultEvidence(
  messages: Message[],
  toolCallId: string,
): { resultRef: string } | null {
  const message = messages.find((candidate) => (
    candidate.role === 'tool'
    && candidate.toolResults?.some((result) => result.toolCallId === toolCallId)
  ));
  return message ? { resultRef: `message-ledger:${message.id}` } : null;
}

export function persistedToolCall(messages: Message[], toolCallId: string) {
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const toolCall = message.toolCalls?.find((candidate) => candidate.id === toolCallId);
    if (toolCall) return { assistantMessage: message, toolCall };
  }
  return null;
}

export function buildRecoveredToolMessage(input: {
  assistantMessage: Message;
  toolCallId: string;
  result: ToolResult;
  now: number;
  kind: 'replayed' | 'interrupted' | 'approved' | 'denied';
}): Message {
  return {
    id: `${input.assistantMessage.id}:${input.kind}-tool-result:${input.toolCallId}`,
    role: 'tool',
    content: serializeToolResultsForModel([input.result]),
    timestamp: input.now,
    toolResults: [input.result],
    ...(input.assistantMessage.isMeta ? { isMeta: true } : {}),
  };
}

export type LedgerToolApprovalDispatch =
  | { status: 'executed'; resultRef: string }
  /** 工具没派发出去就失败（metadata.executionStarted === false）：批准的动作没有执行。 */
  | { status: 'not_executed'; resultRef: string }
  | { status: 'already_present'; resultRef: string }
  | { status: 'payload_unavailable' };

/**
 * 批准后的台账单发：找台账调用 → 已有结果直接返回（不二次执行）→ 真执行 →
 * 落 approved 形结果消息。与 nativeRecoveryHost 的 approval.dispatchPrepared 同一语义。
 */
export async function dispatchLedgerToolApproval(
  ports: LedgerToolExecutionPorts,
  input: {
    messages: Message[];
    toolCallId: string;
    sessionId: string;
    runId?: string;
    preflightFailure?: ToolExecutionResult & { success: false };
    sourceMessageId?: string;
    workingDirectory: string;
  },
): Promise<LedgerToolApprovalDispatch> {
  const persisted = persistedToolCall(input.messages, input.toolCallId);
  if (!persisted) return { status: 'payload_unavailable' };
  const existing = toolResultEvidence(input.messages, input.toolCallId);
  if (existing) return { status: 'already_present', resultRef: existing.resultRef };
  const result = input.preflightFailure ?? await runAsRecordedCall(input.messages, () => ports.executeTool({
    name: persisted.toolCall.name,
    arguments: persisted.toolCall.arguments,
    sessionId: input.sessionId,
    ...(input.runId ? { runId: input.runId } : {}),
    sourceMessageId: input.sourceMessageId ?? persisted.assistantMessage.id,
    toolCallId: persisted.toolCall.id,
    workingDirectory: input.workingDirectory,
  }));
  // 未派发即失败 = 批准的动作压根没执行（如重启后 run 没有活 handle 时的 durable 检查点
  // 抛错）。executionStarted 缺省按已派发（与 staleIntentSteer 同口径）：注入的执行端口、
  // 派发后才失败的工具结果都算执行过。成功形的未派发结果（只读探测计划等）真拿到了
  // 结果，不算「没执行」。
  const notExecuted = !result.success && result.metadata?.executionStarted === false;
  const toolResult: ToolResult = {
    toolCallId: persisted.toolCall.id,
    success: result.success,
    ...(result.output !== undefined ? { output: result.output } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.userMessage !== undefined ? { userMessage: result.userMessage } : {}),
    duration: 0,
    ...(result.metadata ? { metadata: result.metadata } : {}),
  };
  const message = buildRecoveredToolMessage({
    assistantMessage: persisted.assistantMessage,
    toolCallId: persisted.toolCall.id,
    result: toolResult,
    now: ports.now(),
    kind: 'approved',
  });
  await ports.persistToolMessage(input.sessionId, message);
  // 失败结果照样落台账收口这条 toolCallId；但如实回报 not_executed，别让调用方把它
  // 当「已执行」报成送达/成功。
  return {
    status: notExecuted ? 'not_executed' : 'executed',
    resultRef: `message-ledger:${message.id}`,
  };
}

export type LedgerToolApprovalRejection =
  | { status: 'denied'; resultRef: string }
  | { status: 'already_present'; resultRef: string }
  | { status: 'payload_unavailable' };

/** 拒绝后的台账收口：给该 toolCallId 落一条 denied 结果消息（不执行任何东西）。 */
export async function rejectLedgerToolApproval(
  ports: Pick<LedgerToolExecutionPorts, 'persistToolMessage' | 'now'> & Partial<LedgerToolExecutionPorts>,
  input: {
    messages: Message[];
    toolCallId: string;
    sessionId: string;
    reason: string;
    /** 「交回我亲手做」点了「我做完了」：同样不执行，但不是失败——reason 作为成功形结果的 output 落账。 */
    doneByUser?: boolean;
  },
): Promise<LedgerToolApprovalRejection> {
  const persisted = persistedToolCall(input.messages, input.toolCallId);
  if (!persisted) return { status: 'payload_unavailable' };
  const existing = toolResultEvidence(input.messages, input.toolCallId);
  if (existing) return { status: 'already_present', resultRef: existing.resultRef };
  const message = buildRecoveredToolMessage({
    assistantMessage: persisted.assistantMessage,
    toolCallId: persisted.toolCall.id,
    result: input.doneByUser
      ? { toolCallId: persisted.toolCall.id, success: true, output: input.reason, duration: 0 }
      : { toolCallId: persisted.toolCall.id, success: false, error: input.reason, duration: 0 },
    now: ports.now(),
    kind: 'denied',
  });
  await ports.persistToolMessage(input.sessionId, message);
  return { status: 'denied', resultRef: `message-ledger:${message.id}` };
}
