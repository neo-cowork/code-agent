// ============================================================================
// runTerminalConclusion - 主跑/后台终态共用的结构化结果判决
// ============================================================================
// 终态只认结构化证据：助手结局标记、cron outcome: not_done、写/执行工具结果、
// computer-use 动作结果、落库的 agentError。普通叙述文本不参与猜测；没有证据时
// 也不因为「看起来完成了」以外的措辞翻转结局。

import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import type { ComputerUseActionResultV1 } from '../../shared/contract/desktop';
import { collectToolArtifactsFromMetadata } from '../../shared/contract/artifactBlob';
import { PLAN_APPROVAL_CONFIRMATION_TYPE } from '../../shared/contract/planApproval';
import { isDeliverableArtifact } from '../../shared/contract/artifactRoleRegistry';
import { WAKE_NOOP_TOOL_NAME } from '../../shared/constants/agent';
import { parseCronRunDigest } from '../../shared/cronRunDigest';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services';
import { getPermissionModeManager } from '../permissions/modes';
import { getBackgroundTaskManager } from '../session/backgroundTaskManager';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { CUA_DRIVER_SERVER_NAME } from '../mcp/types';
import { getBrowserComputerActionCatalogEntry } from '../../shared/utils/browserComputerActionCatalog';
import { getTaskDeliveryFailure, hasDeliverableProgress } from './taskDeliveryVerdict';
import { desktopConclusion } from './desktopVerification';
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
  desktopVerification?: 'unverified';
  code?: RunTerminalConclusionCode;
  detail?: string;
}

function isDelegatedTaskUserMessage(message: Message | undefined): boolean {
  return message?.role === 'user'
    && message.isMeta === true
    && message.metadata?.relayedInput?.source === 'delegated-task';
}

function messagesForCurrentRun(messages: readonly Message[], ignoreDelegatedTaskTurns = false): Message[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    if (ignoreDelegatedTaskTurns && isDelegatedTaskUserMessage(message)) continue;
    return messages.slice(index);
  }
  return [...messages];
}

function failedWakeResult(messages: readonly Message[], run: readonly Message[]): RunTerminalConclusion | undefined {
  const wake = run[0]?.metadata?.relayedInput;
  if (wake?.source !== 'background-wake') return;
  const result = messages.slice(0, messages.length - run.length)
    .findLast(message => message.metadata?.backgroundTaskResult?.taskId === wake.taskId)?.metadata?.backgroundTaskResult;
  if (result?.status !== 'failed') return;

  // Only a new delegation in this wake can recover it, never a concurrent sibling.
  const retries = new Set<string>();
  for (const message of run) {
    const relay = message.metadata?.relayedInput;
    if (relay?.source === 'delegated-task') retries.add(relay.taskId);
    for (const tool of message.toolResults ?? []) {
      const receipt = tool.metadata?.sessionTask as { outcome?: string; tasks?: { taskId?: string }[] } | undefined;
      if (!tool.success || (receipt?.outcome !== 'accepted' && receipt?.outcome !== 'queued')) continue;
      if (!Array.isArray(receipt.tasks)) continue;
      for (const task of receipt.tasks) {
        if (typeof task?.taskId === 'string') retries.add(task.taskId);
      }
    }
    const retry = message.metadata?.backgroundTaskResult;
    if (retry?.status === 'completed' && retries.has(retry.taskId)) return;
  }
  return { status: 'error', code: 'outcome_not_done', detail: result.summary };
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

const EXPLICIT_TASK_TOOL_NAMES: ReadonlySet<string> = new Set([
  'task_create',
  'task_update',
  'task_get',
  'task_list',
  'TaskManager',
]);

function isMutatingExplicitTaskCall(call: ToolCall | undefined): boolean {
  if (!call) return true;
  if (call.name === 'task_create' || call.name === 'task_update') return true;
  if (call.name === 'TaskManager') {
    const action = typeof call.arguments?.action === 'string' ? call.arguments.action : undefined;
    return action !== 'get' && action !== 'list';
  }
  return false;
}

function allBlockedExplicitTaskDetail(
  allMessages: readonly Message[],
  runMessages: readonly Message[],
): string | undefined {
  const calls = toolCallsById(allMessages);
  const tasksById = new Map<string, { status: string; blockedReason?: string }>();
  const runStartIndex = allMessages.length - runMessages.length;
  let sawBlockedMutation = false;

  const applyTaskResult = (result: ToolResult, call: ToolCall | undefined, inCurrentRun: boolean) => {
    if (!result.success || !result.metadata) return;
    if (call && !EXPLICIT_TASK_TOOL_NAMES.has(call.name)) return;
    const mutatingInCurrentRun = inCurrentRun && isMutatingExplicitTaskCall(call);
    const meta = result.metadata;
    if (meta.deleted === true && typeof meta.taskId === 'string') {
      tasksById.delete(meta.taskId);
      return;
    }
    if (Array.isArray(meta.tasks)) {
      const previous = new Map(tasksById);
      tasksById.clear();
      for (const item of meta.tasks) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        if (typeof record.id !== 'string' || typeof record.status !== 'string') continue;
        const prevStatus = previous.get(record.id)?.status;
        const reason = typeof record.blockedReason === 'string' && record.blockedReason.trim()
          ? record.blockedReason.trim()
          : record.status === 'blocked' ? previous.get(record.id)?.blockedReason : undefined;
        tasksById.set(record.id, { status: record.status, blockedReason: reason });
        if (mutatingInCurrentRun && record.status === 'blocked' && prevStatus !== 'blocked') {
          sawBlockedMutation = true;
        }
      }
      return;
    }
    if (meta.task && typeof meta.task === 'object') {
      const record = meta.task as Record<string, unknown>;
      if (typeof record.id !== 'string' || typeof record.status !== 'string') return;
      const prevStatus = tasksById.get(record.id)?.status;
      const reason = typeof record.blockedReason === 'string' && record.blockedReason.trim()
        ? record.blockedReason.trim()
        : record.status === 'blocked' ? tasksById.get(record.id)?.blockedReason : undefined;
      tasksById.set(record.id, { status: record.status, blockedReason: reason });
      const explicitBlockedArg = call?.arguments?.status === 'blocked';
      if (mutatingInCurrentRun && record.status === 'blocked' && (prevStatus !== 'blocked' || explicitBlockedArg)) {
        sawBlockedMutation = true;
      }
    }
  };

  for (let index = 0; index < allMessages.length; index++) {
    const message = allMessages[index];
    const inCurrentRun = index >= runStartIndex;
    for (const call of message.toolCalls ?? []) {
      if (call.result) applyTaskResult(call.result, call, inCurrentRun);
    }
    for (const result of message.toolResults ?? []) {
      applyTaskResult(result, calls.get(result.toolCallId), inCurrentRun);
    }
  }

  if (!sawBlockedMutation) return undefined;
  const actionable = [...tasksById.values()].filter((task) => task.status !== 'cancelled' && task.status !== 'deleted');
  if (actionable.length === 0 || !actionable.every((task) => task.status === 'blocked')) {
    return undefined;
  }
  const blockedReason = actionable.find((task) => task.blockedReason)?.blockedReason;
  return blockedReason ?? 'all_tasks_blocked';
}

function isMutatingComputerUseCall(call: ToolCall | undefined): boolean {
  if (!call) return false;
  const cuaPrefix = `mcp__${CUA_DRIVER_SERVER_NAME}__`;
  const cuaTool = call.name.startsWith(cuaPrefix) ? call.name.slice(cuaPrefix.length) : null;
  if (cuaTool) return !CUA_READONLY_TOOLS.has(cuaTool);
  if (call.name !== 'computer_use' && call.name !== 'Computer') return false;
  const entry = getBrowserComputerActionCatalogEntry(call.name, call.arguments?.action, call.arguments);
  return entry?.risk !== 'read';
}

/** 滚动送达但画面没动，多半是已经到底，没有留下做了一半的事，不能让整轮已给出的答案作废。只认宿主写的结构化标记；带的期望没满足时宿主写的是 verification_failed，不豁免。 */
function isUnchangedScroll(result: ToolResult): boolean {
  const action = result.metadata?.computerUseActionResultV1 as Partial<ComputerUseActionResultV1> | undefined;
  return action?.error?.kind === 'scroll_unchanged';
}

/** 只看最后一个桌面写动作：点歪后被成功重试救援时不报失败；最后一次仍没落点/被拒才算。 */
function lastMutatingComputerUseResult(messages: readonly Message[]): ToolResult | undefined {
  const calls = toolCallsById(messages);
  let last: ToolResult | undefined;
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (isMutatingComputerUseCall(calls.get(result.toolCallId)) && !isUnchangedScroll(result)) last = result;
    }
  }
  return last;
}

/**
 * 宿主认可的「不出正文也算正常收尾」，判据都是宿主写的结构化标记、且工具结果成功：
 * - 工具结果自带 endRunWithoutAssistant（runFinalizer 的 tool-owned terminal）；
 * - 隐藏唤醒轮以 wake_noop 收尾（该轮 assistant 消息由 messageProcessor 标 isMeta）；
 * - 计划等用户批准（planApprovalRunBoundary 的 run 硬边界；宿主合成的审批卡把结果挂在
 *   toolCall.result 上，没有单独的 tool 消息）。
 */
function isAcceptedDelegateResult(result: ToolResult): boolean {
  if (!result.success) return false;
  const sessionTask = result.metadata?.sessionTask;
  if (!sessionTask || typeof sessionTask !== 'object') return false;
  const outcome = (sessionTask as { outcome?: unknown }).outcome;
  return outcome === 'accepted' || outcome === 'queued';
}

function isAcceptedPreannouncedDelegate(messages: readonly Message[], result: ToolResult): boolean {
  if (!isAcceptedDelegateResult(result)) return false;
  return messages.some((message) => (
    message.role === 'assistant'
    && !message.isMeta
    && typeof message.metadata?.backgroundTaskPreannounce?.text === 'string'
    && message.metadata.backgroundTaskPreannounce.text.trim().length > 0
  ));
}

/**
 * Whether the latest run handed work off to a delegated background task
 * (accepted/queued `delegate_task`), so the foreground turn itself must not emit
 * a top-level task completion notification.
 */
function isForegroundDelegateHandoffTurn(messages: readonly Message[]): boolean {
  const runMessages = messagesForCurrentRun(messages, true);
  if (runMessages.length === 0) return false;
  for (const message of runMessages) {
    const results = [
      ...(message.toolResults ?? []),
      ...(message.toolCalls ?? []).flatMap((call) => (call.result ? [call.result] : [])),
    ];
    if (results.some(isAcceptedDelegateResult)) return true;
  }
  return false;
}

export async function isStoredRunDelegateHandoff(sessionId: string): Promise<boolean> {
  try {
    const sessionManager = getSessionManager() as unknown as { getMessages?: (id: string) => Promise<Message[]> };
    if (typeof sessionManager.getMessages !== 'function') return false;
    const messages = await sessionManager.getMessages(sessionId);
    return isForegroundDelegateHandoffTurn(messages);
  } catch {
    return false;
  }
}

function hasIntentionalNoAssistantOutput(messages: readonly Message[]): boolean {
  const wakeNoopCallIds = new Set(messages
    .filter((message) => message.role === 'assistant' && message.isMeta === true)
    .flatMap((message) => message.toolCalls ?? [])
    .filter((call) => call.name === WAKE_NOOP_TOOL_NAME)
    .map((call) => call.id));
  const results = messages.flatMap((message) => [
    ...(message.toolResults ?? []),
    ...(message.toolCalls ?? []).flatMap((call) => (call.result ? [call.result] : [])),
  ]);
  return results.some((result) => result.success && (
    result.metadata?.endRunWithoutAssistant === true
    || wakeNoopCallIds.has(result.toolCallId)
    || (result.metadata?.requiresUserConfirmation === true && result.metadata?.confirmationType === PLAN_APPROVAL_CONFIRMATION_TYPE)
    || isAcceptedPreannouncedDelegate(messages, result)
  ));
}

interface RunTerminalOptions {
  finalText?: string;
  artifactCount?: number;
  requireOutput?: boolean;
  includeOutcome?: boolean;
  ignoreDelegatedTaskTurns?: boolean;
  /** Host fact: the user is at this session. Leave it out for scheduled, background and unattended runs. */
  attended?: boolean;
}

/**
 * 对一轮 run 的消息做终态判决。输入可以是整段会话 transcript：函数先回退到最近一条
 * 非 meta 用户消息，只看这一轮，避免历史轮失败污染新一轮成功。
 */
export function resolveRunTerminalConclusion(messages: readonly Message[], options: RunTerminalOptions = {}): RunTerminalConclusion {
  const runMessages = messagesForCurrentRun(messages, options.ignoreDelegatedTaskTurns === true);
  if (runMessages.length === 0) return { status: 'completed' };

  const preferVisibleAssistant = options.ignoreDelegatedTaskTurns === true && runMessages[0]?.isMeta !== true;
  const finalAssistant = (preferVisibleAssistant
    ? runMessages.findLast((message) => message.role === 'assistant' && !message.isMeta)
    : undefined)
    ?? runMessages.findLast((message) => message.role === 'assistant');
  // Something else going wrong does not confirm the last desktop change, so every verdict carries the field.
  return { ...judgeRun(messages, runMessages, finalAssistant, options), ...desktopConclusion(runMessages, finalAssistant) };
}

function judgeRun(
  messages: readonly Message[],
  runMessages: readonly Message[],
  finalAssistant: Message | undefined,
  options: RunTerminalOptions,
): RunTerminalConclusion {
  const wakeFailure = failedWakeResult(messages, runMessages);
  if (wakeFailure) return wakeFailure;

  const artifactCount = options.artifactCount ?? deliverableArtifactCount(runMessages);
  const deliveryFailure = getTaskDeliveryFailure(runMessages, artifactCount, { attended: options.attended });
  if (deliveryFailure) {
    return { status: 'error', code: 'delivery_failure', detail: deliveryFailure };
  }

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

  if (options.includeOutcome !== false && artifactCount === 0 && !hasDeliverableProgress(runMessages)) {
    const blockedDetail = allBlockedExplicitTaskDetail(messages, runMessages);
    if (blockedDetail) {
      return { status: 'error', code: 'outcome_not_done', detail: blockedDetail };
    }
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
    const attended = !getBackgroundTaskManager().isTaskRunning(sessionId) && !getPermissionModeManager().isUnattendedSession(sessionId);
    const conclusion = resolveRunTerminalConclusion(messages, { ignoreDelegatedTaskTurns: true, attended });
    logger.info('[RunTerminalConclusion] terminal verdict', {
      sessionId,
      ...(runId ? { runId } : {}),
      status: conclusion.status,
      ...(conclusion.code ? { code: conclusion.code } : {}),
      ...(conclusion.detail ? { detail: conclusion.detail } : {}),
      ...(conclusion.desktopVerification ? { desktopVerification: conclusion.desktopVerification } : {}),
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
