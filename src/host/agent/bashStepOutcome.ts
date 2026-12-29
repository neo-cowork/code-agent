// 委派任务工具步骤的结局落标：最近一步和 Bash 历史均记未执行、失败或成功；
// 身份在源头（toolCallId），结果到达时按同一个 id 精确标记。
// 没有该 callId 的步骤 → 什么都不做；绝不回退到命令文本/位置匹配（命令文本相同的两次调用只有一次被拒时会标错）。
import type { BashStep, LastToolStep, TaskProgress } from '../../shared/contract/backgroundTask';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import { HostReasonCode } from '../../shared/contract/permission';
import type { Message } from '../../shared/contract/message';
import type { ToolResult, ToolStepOutcome } from '../../shared/contract/tool';
import type { SwarmAgentToolStep } from '../../shared/contract/swarm';

const MAX_BASH_STEPS = 20;
/** 成员逐次调用记录的条数上限（随快照发布并落盘）。比 bashSteps 留得远：渲染端按工具名把中途变过的结局分行显示，要回看得够远才不漏掉失败的那段。 */
export const MAX_TOOL_STEPS = 60;
const isBashTool = (name: string): boolean => name === 'Bash' || name === 'bash';
const HANDED_OFF_CODE = 'HANDED_OFF_TO_BACKGROUND';

/**
 * 与前台同口径的「命令从未跑」判据：主机封存且未执行，或权限层结构化拒绝
 * （toolExecutor 的每条拒绝路径——用户拒绝 / 命令无法解析而 fail-closed / 规则拦截 / 超时 / 取消——
 * 都挂 failureCode=permission-denied；只认主机挂的结构化字段，绝不解析命令自己的 stdout/stderr）。
 */
function toolResultNeverRan(result: Pick<ToolResult, 'metadata'>): boolean {
  const meta = result.metadata;
  if (!meta) return false;
  if (meta.skipped === true && meta.executed !== true && meta.code !== HANDED_OFF_CODE) return true;
  if (meta.failureCode === AgentFailureCode.PermissionDenied) return true;
  const code = (meta.hostReason as { code?: unknown } | undefined)?.code;
  return code === HostReasonCode.PermissionDeniedByUser || code === HostReasonCode.PermissionSkippedAfterUserDenial;
}

/** result → 这次调用的结局。从未执行优先于失败：没跑过的调用不算「执行了但失败」。 */
export function toolStepOutcome(result: Pick<ToolResult, 'metadata' | 'success'>): ToolStepOutcome {
  if (toolResultNeverRan(result)) return 'notRun';
  return result.success === false ? 'failed' : 'completed';
}

export function appendBashStep(steps: readonly BashStep[] | undefined, step: BashStep): BashStep[] {
  return [...(steps ?? []), step].slice(-MAX_BASH_STEPS);
}

/**
 * 同 callId 的 Bash 步骤按结局落标（未执行 → notRun；执行了但失败 → failed；执行成功 → succeeded）；
 * 没有该 callId → 原样返回。
 * 模块内用：出口是 withToolCallOutcome / withSuccessfulToolCall（委派任务进度）和 markSubagentToolOutcome（成员执行器的步骤账本）。
 */
function markBashStepOutcome(
  steps: readonly BashStep[] | undefined,
  callId: string,
  outcome: ToolStepOutcome,
): BashStep[] | undefined {
  if (!steps) return steps;
  const mark = outcome === 'notRun'
    ? { notRun: true }
    : outcome === 'failed'
      ? { failed: true }
      : { succeeded: true };
  return steps.some((step) => step.callId === callId)
    ? steps.map((step) => (step.callId === callId ? { ...step, ...mark } : step))
    : steps as BashStep[];
}

function markLastToolStepOutcome(
  step: LastToolStep | undefined,
  callId: string,
  result: Pick<ToolResult, 'metadata' | 'success'>,
): LastToolStep | undefined {
  if (step?.callId !== callId) return step;
  if (toolResultNeverRan(result)) {
    return { ...step, notRun: true };
  }
  if (result.success === false) return { ...step, failed: true };
  if (result.success === true) return { ...step, succeeded: true };
  return step;
}

/** task_progress 事件 → 一条 Bash 步骤（callId 来自 prepare 阶段的 toolCallId）。 */
export function bashStepFromProgress(data: { description?: string; target?: string; toolCallId?: string }): BashStep {
  return {
    ...(data.description ? { description: data.description } : {}),
    command: data.target ?? '',
    ...(data.toolCallId ? { callId: data.toolCallId } : {}),
  };
}

/** tool_call_end 到达：把同 callId 的 Bash 步骤与最近一步按 result 落标；无匹配 callId → 原样返回。 */
export function withToolCallOutcome(progress: TaskProgress | undefined, result: ToolResult): TaskProgress | undefined {
  if (!progress) return progress;
  const bashSteps = markBashStepOutcome(progress.bashSteps, result.toolCallId, toolStepOutcome(result));
  const lastToolStep = markLastToolStepOutcome(progress.lastToolStep, result.toolCallId, result);
  if (bashSteps === progress.bashSteps && lastToolStep === progress.lastToolStep) return progress;
  return { ...progress, ...(bashSteps ? { bashSteps } : {}), ...(lastToolStep ? { lastToolStep } : {}) };
}

/**
 * tool_call_end 成功到达：同 callId 的 Bash 步骤与最近一步落「执行成功」，同一工具上一次的失败提示随之清除
 * （用户按出路补配后重跑成功，提示要消失；别的工具成功不清）。没有变化 → 原样返回，调用方不必再发布。
 */
export function withSuccessfulToolCall(
  progress: TaskProgress | undefined,
  result: ToolResult,
  tool: string | undefined,
): TaskProgress | undefined {
  const next = withToolCallOutcome(progress, result);
  if (!next?.lastToolFailure || next.lastToolFailure.tool !== tool) return next;
  const cleared = { ...next };
  delete cleared.lastToolFailure;
  return cleared;
}

/** 子代理执行器：Bash 调用 → 步骤（命令截 200 字，callId = 调用 id）。模块内用，出口是 noteSubagentToolCall。 */
function bashStepFromToolCall(call: { id: string; arguments?: unknown }): BashStep {
  const args = call.arguments as { description?: unknown; command?: unknown } | undefined;
  return {
    ...(typeof args?.description === 'string' && args.description ? { description: args.description } : {}),
    command: typeof args?.command === 'string' ? args.command.slice(0, 200) : '',
    callId: call.id,
  };
}

/** 子代理执行器的两份步骤记录：Bash 步骤（带命令与描述）+ 每次调用的工具名与结局。 */
export interface SubagentToolSteps {
  bashSteps: BashStep[];
  toolSteps: SwarmAgentToolStep[];
}

/** 子代理执行器：一次工具调用开始 → 记进逐次调用表，Bash 另记一条步骤；结局等结果到达再落。 */
export function noteSubagentToolCall(steps: SubagentToolSteps, call: { id: string; name: string; arguments?: unknown }): SubagentToolSteps {
  return {
    bashSteps: isBashTool(call.name) ? appendBashStep(steps.bashSteps, bashStepFromToolCall(call)) : steps.bashSteps,
    toolSteps: [...steps.toolSteps, { tool: call.name, callId: call.id }].slice(-MAX_TOOL_STEPS),
  };
}

/** 子代理执行器：结果到达（或执行抛错）→ 按 callId 给两份记录落同一个结局；没有该 callId → 原样返回。 */
export function markSubagentToolOutcome(steps: SubagentToolSteps, callId: string, outcome: ToolStepOutcome): SubagentToolSteps {
  const index = steps.toolSteps.findIndex((step) => step.callId === callId);
  const bashSteps = markBashStepOutcome(steps.bashSteps, callId, outcome) ?? steps.bashSteps;
  if (index < 0 && bashSteps === steps.bashSteps) return steps;
  const toolSteps = [...steps.toolSteps];
  if (index >= 0) toolSteps[index] = { ...toolSteps[index], status: outcome };
  return { bashSteps, toolSteps };
}

/**
 * 重建节点时的「未执行」callId 集：执行器快照里已落标的步骤（执行器是结果的第一手见证，
 * 持久化消息里只有 "Tool results:" 文本、没有结构化结果）+ 消息里若带结构化 toolResults 的那批。
 * 一律按 callId，不按命令文本。
 */
export function toolNotRunCallIds(
  messages: readonly Pick<Message, 'toolResults'>[],
  snapshotSteps?: readonly BashStep[],
  toolSteps?: readonly SwarmAgentToolStep[],
): Set<string> {
  const ids = new Set<string>();
  for (const step of snapshotSteps ?? []) if (step.notRun && step.callId) ids.add(step.callId);
  for (const step of toolSteps ?? []) if (step.status === 'notRun' && step.callId) ids.add(step.callId);
  for (const message of messages) {
    for (const result of message.toolResults ?? []) if (toolResultNeverRan(result)) ids.add(result.toolCallId);
  }
  return ids;
}

/**
 * 重建节点时的「执行了但失败」callId 集（与 toolNotRunCallIds 对称、互斥）：执行器快照里已落 failed 的步骤
 * + 消息里结构化结果 success=false 且确实跑过的那批。一律按 callId，不按命令文本。
 */
export function toolRanFailedCallIds(
  messages: readonly Pick<Message, 'toolResults'>[],
  snapshotSteps?: readonly BashStep[],
  toolSteps?: readonly SwarmAgentToolStep[],
): Set<string> {
  const ids = new Set<string>();
  for (const step of snapshotSteps ?? []) if (step.failed && step.callId) ids.add(step.callId);
  for (const step of toolSteps ?? []) if (step.status === 'failed' && step.callId) ids.add(step.callId);
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (result.success === false && !toolResultNeverRan(result)) ids.add(result.toolCallId);
    }
  }
  return ids;
}

/**
 * 重建节点时的「执行成功」callId 集：执行器快照里已落 succeeded 的 Bash 步骤、
 * 逐次调用表 toolSteps 里 status='completed' 的记录、以及消息里结构化结果 success=true 的那批。
 * 一律按 callId，不按命令文本。
 */
export function toolSucceededCallIds(
  messages: readonly Pick<Message, 'toolResults'>[],
  snapshotSteps?: readonly BashStep[],
  toolSteps?: readonly SwarmAgentToolStep[],
): Set<string> {
  const ids = new Set<string>();
  for (const step of snapshotSteps ?? []) if (step.succeeded && step.callId) ids.add(step.callId);
  for (const step of toolSteps ?? []) if (step.status === 'completed' && step.callId) ids.add(step.callId);
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (result.success === true && !toolResultNeverRan(result)) ids.add(result.toolCallId);
    }
  }
  return ids;
}
