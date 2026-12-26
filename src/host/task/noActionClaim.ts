// ============================================================================
// 后台任务自称做完，执行记录里却没有一次成功的实际操作。
// 收尾前（messageProcessor）据此退回一次让它真做；终态（backgroundRunOutcome）据此标明没核实。
// 只看执行记录，不看措辞里有没有「已完成」。证据可能不全时不下结论：没查到不等于没做。
// ============================================================================

import type { Message } from '../../shared/contract';
import type { ModelProvider } from '../../shared/contract/model';
import { modelHasCapability } from '../../shared/constants/models';
import { isPlanningBookkeepingToolName } from '../../shared/utils/planningToolNames';
import { resolveModelCapabilities } from '../model/modelCapabilityMatrix';
import { isDelegatedTaskPrompt } from '../services/commandCenter/delegationGuidance';
import { resolveStoppedTaskOutcome } from '../services/commandCenter/sessionTaskStopConclusion';
import { resolveRunTerminalConclusion } from './runTerminalConclusion';
import { extractTaskOutcome, removeTaskOutcomeMarkerTokens } from './taskOutcomeMarkerStrip';

/** Responses 协议下服务商自己执行的工具（如联网搜索）只留在 responsesOutput 里，没有对应的 toolResults。 */
function ranProviderSideTool(message: Message): boolean {
  return message.responsesOutput?.some((item) => {
    const type = (item as { type?: unknown } | null)?.type;
    return typeof type === 'string' && type.endsWith('_call') && type !== 'function_call';
  }) === true;
}

/** 百炼内置搜索、sonar 这类自带搜索的模型，查没查过在回复里不留任何记录。 */
function mayHaveSearchedUnrecorded({ modelDecision }: Message): boolean {
  return !!modelDecision && (modelHasCapability(modelDecision.resolvedModel, 'search')
    || resolveModelCapabilities(modelDecision.resolvedProvider as ModelProvider, modelDecision.resolvedModel).search?.mode === 'bailian-enable-search');
}

/** 有没有一次实际操作成功；搜工具、改清单、挂唤醒、被跳过的不算。 */
function completedAnyAction(messages: readonly Message[]): boolean {
  const names = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call.name]));
  return messages.some((message) => ranProviderSideTool(message)
    || message.toolResults?.some(({ success, toolCallId, metadata }) => {
      const name = names.get(toolCallId);
      return success && metadata?.skipped !== true && name !== 'ToolSearch' && !isPlanningBookkeepingToolName(name);
    }));
}

/**
 * 上下文压缩有没有拿掉这个任务的执行记录。压缩总是从最前面一段压起，所以任务书没被压掉，后面的记录就都在；
 * 长会话里压掉的多是继承来的旧历史，那种照常核对。任务书已不在、只剩中途补的要求时也算拿掉了。
 */
function lostTaskRecords(messages: readonly Message[]): boolean {
  const compactions = messages.flatMap((message) => message.compaction ?? []);
  if (!compactions.length) return false;
  const brief = messages.find((message) => message.role === 'user');
  return !brief || !(isDelegatedTaskPrompt(brief.content) || brief.metadata?.voiceDispatch)
    || compactions.some(({ compactedMessageIds }) => !compactedMessageIds || compactedMessageIds.includes(brief.id));
}

/** messages 只含这个任务自己的消息。自述承认没做成的不算自称做完：下游看第一行改判失败，提示句不能挡在前面。 */
export function claimsDoneWithoutAction(messages: readonly Message[], finalText: string | undefined): boolean {
  const { text, outcome, otherWork } = extractTaskOutcome(finalText);
  if (outcome && outcome.status !== 'done') return false;
  const account = text || removeTaskOutcomeMarkerTokens(otherWork ?? '') || outcome?.reason;
  if (!account || lostTaskRecords(messages) || completedAnyAction(messages)) return false;
  // 正文可能就是搜来的答案，不能说它没动手；正文空着、只在标记里自述的仍要标明。
  if (text && messages.some(mayHaveSearchedUnrecorded)) return false;
  return resolveStoppedTaskOutcome({ status: 'completed', detail: account }).status === 'completed';
}

const taskIdOf = ({ metadata }: Message): string | undefined => (
  metadata?.relayedInput?.source === 'delegated-task' ? metadata.relayedInput.taskId : metadata?.voiceDispatch?.workItemId
);

/**
 * 后台 run 的内存历史里带着会话旧消息：从这个任务的第一条任务书起算，中途补充要求不挪起点。
 * 汇报后台结果的唤醒轮等不是在干任务的 run 返回 undefined。
 */
export function messagesOfCurrentTask(history: readonly Message[]): Message[] | undefined {
  const latest = history.findLast((message) => message.role === 'user'
    && (message.metadata?.relayedInput || message.metadata?.voiceDispatch));
  const taskId = latest && taskIdOf(latest);
  if (!taskId) return undefined;
  const start = history.findIndex((message) => message.role === 'user' && taskIdOf(message) === taskId);
  // 压缩摘要插在最前面，任务书留在它后面：一并带上，供判断压掉的是不是本任务的记录。
  return [...history.slice(0, start).filter((message) => message.compaction), ...history.slice(start)];
}

/** 收尾前该不该退回重做。被权限拦过的不退：再做一次等于再弹一次授权。 */
export function shouldSendBackForAction(messages: readonly Message[], reply: Message): boolean {
  const blockedByPermission = messages.some((message) => message.toolResults?.some(({ success, metadata }) => {
    const code = (metadata?.hostReason as { code?: unknown } | undefined)?.code;
    return !success && typeof code === 'string' && code.startsWith('PERMISSION_');
  }));
  return !blockedByPermission
    && claimsDoneWithoutAction([...messages, reply], reply.content)
    && resolveRunTerminalConclusion(messages, { finalText: reply.content, requireOutput: false, includeOutcome: false }).status === 'completed';
}

export const NO_ACTION_REPAIR_PROMPT = [
  '<no-action-guard>',
  'You reported this task as done, but this run has no successful tool call, so that reply was not delivered.',
  'If the task needs any real action, call the tools now and report only what the tool results show. Never write command output, file contents or search results from memory.',
  'If you cannot do it, say so and set the outcome status to failed.',
  'If the task is pure writing that needs no action, send the full reply again.',
  '</no-action-guard>',
].join('\n');
