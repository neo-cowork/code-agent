// ============================================================================
// runTerminalConclusion - 主跑/后台终态共用的结构化结果判决
// ============================================================================
// 终态只认结构化证据：助手结局标记、cron outcome: not_done、写/执行工具结果、
// computer-use 动作结果、落库的 agentError。普通叙述文本不参与猜测；没有证据时
// 也不因为「看起来完成了」以外的措辞翻转结局。

import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../shared/contract/artifactBlob';
import { isDeliverableArtifact } from '../../shared/contract/artifactRoleRegistry';
import { parseCronRunDigest } from '../../shared/cronRunDigest';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { CUA_DRIVER_SERVER_NAME } from '../mcp/types';
import { getTaskDeliveryFailure } from './taskDeliveryVerdict';
import { extractTaskOutcome } from './taskOutcomeMarkerStrip';

const logger = createLogger('RunTerminalConclusion');

type RunTerminalConclusionCode =
  | 'delivery_failure'
  | 'outcome_not_done'
  | 'cron_not_done'
  | 'computer_use_failed'
  | 'model_error'
  | 'no_output';

export interface RunTerminalConclusion {
  status: 'completed' | 'error';
  code?: RunTerminalConclusionCode;
  detail?: string;
}

const COMPUTER_USE_READ_ACTIONS = new Set(['get_state', 'observe', 'get_ax_elements', 'get_windows', 'diagnose_app']);

function messagesForCurrentRun(messages: readonly Message[]): Message[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'user' && !messages[index]?.isMeta) return messages.slice(index);
  }
  return [...messages];
}

function deliverableArtifactCount(messages: readonly Message[]): number {
  const seen = new Set<string>();
  return messages.flatMap((message) => (
    (message.toolResults ?? []).flatMap((result) => collectToolArtifactsFromMetadata(result.metadata))
  )).filter((artifact) => {
    const location = artifact.path ?? artifact.url;
    if (!isDeliverableArtifact(artifact) || !location || seen.has(location)) return false;
    seen.add(location);
    return true;
  }).length;
}

function toolCallsById(messages: readonly Message[]): Map<string, ToolCall> {
  const calls = new Map<string, ToolCall>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
  }
  return calls;
}

function isMutatingComputerUseCall(call: ToolCall | undefined): boolean {
  if (!call) return false;
  const cuaPrefix = `mcp__${CUA_DRIVER_SERVER_NAME}__`;
  const cuaTool = call.name.startsWith(cuaPrefix) ? call.name.slice(cuaPrefix.length) : null;
  if (cuaTool) return !CUA_READONLY_TOOLS.has(cuaTool);
  if (call.name !== 'computer_use' && call.name !== 'Computer') return false;
  const action = typeof call.arguments?.action === 'string' ? call.arguments.action : '';
  return !COMPUTER_USE_READ_ACTIONS.has(action);
}

/** 只看最后一个桌面写动作：点歪后被成功重试救援时不报失败；最后一次仍没落点/被拒才算。 */
function lastMutatingComputerUseResult(messages: readonly Message[]): ToolResult | undefined {
  const calls = toolCallsById(messages);
  let last: ToolResult | undefined;
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (isMutatingComputerUseCall(calls.get(result.toolCallId))) last = result;
    }
  }
  return last;
}

function hasIntentionalNoAssistantOutput(messages: readonly Message[]): boolean {
  return messages.some((message) => (message.toolResults ?? []).some((result) => (
    result.success && result.metadata?.endRunWithoutAssistant === true
  )));
}

/**
 * 对一轮 run 的消息做终态判决。输入可以是整段会话 transcript：函数先回退到最近一条
 * 非 meta 用户消息，只看这一轮，避免历史轮失败污染新一轮成功。
 */
export function resolveRunTerminalConclusion(
  messages: readonly Message[],
  options: { finalText?: string; artifactCount?: number; requireOutput?: boolean; includeOutcome?: boolean } = {},
): RunTerminalConclusion {
  const runMessages = messagesForCurrentRun(messages);
  if (runMessages.length === 0) return { status: 'completed' };

  const artifactCount = options.artifactCount ?? deliverableArtifactCount(runMessages);
  const deliveryFailure = getTaskDeliveryFailure(runMessages, artifactCount);
  if (deliveryFailure) {
    return { status: 'error', code: 'delivery_failure', detail: deliveryFailure };
  }

  const finalAssistant = [...runMessages].reverse().find((message) => message.role === 'assistant');
  const finalText = options.finalText ?? finalAssistant?.content;
  const outcome = options.includeOutcome === false
    ? undefined
    : extractTaskOutcome(finalText).outcome ?? finalAssistant?.metadata?.taskOutcome;
  if (outcome && outcome.status !== 'done') {
    return { status: 'error', code: 'outcome_not_done', detail: outcome.reason || outcome.status };
  }

  if (options.includeOutcome !== false && parseCronRunDigest(finalText).notDone === true) {
    return { status: 'error', code: 'cron_not_done', detail: 'outcome: not_done' };
  }

  const computerUse = lastMutatingComputerUseResult(runMessages);
  if (computerUse && !computerUse.success) {
    return { status: 'error', code: 'computer_use_failed', detail: computerUse.error || computerUse.userMessage };
  }

  const agentError = [...runMessages].reverse().find((message) => message.metadata?.agentError)?.metadata?.agentError;
  if (agentError) {
    return { status: 'error', code: 'model_error', detail: agentError.rawMessage || agentError.category };
  }

  if (options.requireOutput !== false && !finalText?.trim() && artifactCount === 0 && !hasIntentionalNoAssistantOutput(runMessages)) {
    return { status: 'error', code: 'no_output' };
  }

  return { status: 'completed' };
}

/**
 * 终态锚点上的生产读取口：此时本轮 assistant/tool/agentError 消息已由
 * contextAssembly / commitTurn 落库。读取失败或测试替身没有消息口时不下失败结论——
 * 缺证据本身绝不翻转终态；有结构化证据才翻。
 */
export async function resolveStoredRunTerminalConclusion(sessionId: string, runId?: string, source?: string): Promise<RunTerminalConclusion> {
  try {
    const sessionManager = getSessionManager() as unknown as { getMessages?: (id: string) => Promise<Message[]> };
    if (typeof sessionManager.getMessages !== 'function') return { status: 'completed' };
    const messages = await sessionManager.getMessages(sessionId);
    const conclusion = resolveRunTerminalConclusion(messages);
    logger.info('[RunTerminalConclusion] terminal verdict', {
      sessionId,
      ...(runId ? { runId } : {}),
      status: conclusion.status,
      ...(conclusion.code ? { code: conclusion.code } : {}),
      ...(conclusion.detail ? { detail: conclusion.detail } : {}),
      ...(source ? { source } : {}),
    });
    return conclusion;
  } catch (error) {
    logger.warn('[RunTerminalConclusion] verdict evidence unavailable', {
      sessionId,
      ...(runId ? { runId } : {}),
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: 'completed' };
  }
}
