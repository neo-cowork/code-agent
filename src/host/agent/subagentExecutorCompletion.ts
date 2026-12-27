// ============================================================================
// Subagent Executor 收尾三出口 — 取消 / 正常完成 / 失败（从 subagentExecutor.ts
// 逐字搬出，N-MAXLINES-MINEFIELD-2-FU1-S2）。函数只吃显式入参（deps + 每次调用的
// iterations/latestContextSnapshot），不闭包 executor 状态；terminal 是共享可变盒，
// executeInternal 的 finally 据此 endRun。
// ============================================================================

import { createLogger } from '../services/infra/logger';
import { silence } from '../utils/errorHandling';
import { SubagentPipeline } from './subagentPipeline';
import type { AgentTask } from './agentTask';
import { getSpawnGuard } from './spawnGuard';
import type {
  SubagentConfig,
  SubagentExecutionContext,
  SubagentResult,
} from './subagentExecutorTypes';
import type { SubagentExecutionContext as PipelineExecutionContext } from './subagentPipeline';
import type { createMemberAnswerLedger } from './memberInputWindDown';
import { createSubagentTurnObservability, type SubagentRunEndStatus } from './subagentTurnTrace';
import type { SubagentToolSurface } from './subagentExecutorToolDefs';
import { createRuntimeMessage, type RuntimeMessage, type buildContextSnapshot } from './subagentExecutorProjection';
import type { ToolCall, ToolStepOutcome } from '../../shared/contract/tool';
import { findTextToolCalls, textToolCallMatcher, type TextCall } from './subagentTextToolCall';
import { AntiPatternDetector } from './antiPattern/detector';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import { adoptOrphanTasks } from '../services/planning/taskStore';
import { isRoleMaterialRead } from '../services/roleAssets/roleMaterialPaths';
import { runRoleWriteBack, recordRoleParticipation } from '../services/roleAssets';
import { SubagentDoomLoopStopError } from './subagentDoomLoopGuard';
import {
  flushSubagentCancellation,
  getSubagentIdleTimeout,
} from './subagentExecutorCancellation';
import { stripCardToolCallMarkup } from '../../shared/modelMarkupStrip';
import { resolveStoppedTaskOutcome } from '../services/commandCenter/sessionTaskStopConclusion';
import { buildStepCapConclusion } from './subagentStepCapConclusion';
import {
  agentFailureCodeFromCancellationReason,
  inferAgentFailureCode,
  isAgentFailureCode,
} from '../../shared/contract/agentFailure';
import { isKnownCancellationReason, normalizeCancellationReason, type CancellationReason } from '../../shared/contract/cancellation';
import {
  appendSubagentLeftoverShellReport,
  appendSubagentLeftoverShellReportToError,
  reportSubagentLeftoverShells,
} from './subagentLeftoverShells';

export { appendSubagentLeftoverShellReport, reportSubagentLeftoverShells } from './subagentLeftoverShells';

const logger = createLogger('SubagentExecutor');

const TEXT_TOOL_CALL_MAX_RETRIES = 2;

type PendingCall = TextCall & { attempted?: boolean };

function describeUnresolvedCall(call: PendingCall): string {
  const copy = call.segment?.words[0] === 'cp';
  if (call.unverified) {
    return `The ${copy ? 'file copy' : call.toolName + ' step'} could not be verified. The shell command may have skipped it. Do not report it as done.`;
  }
  if (call.attempted) return `The retried ${copy ? 'file copy' : call.toolName + ' step'} failed.`;
  const detail = copy ? ' The requested file copy did not run.'
    : call.toolName === 'Write' ? ' The requested file was not written.' : '';
  return `The final ${call.toolName} step was written as text and was not executed.${detail}`;
}

class SubagentTextToolCallError extends Error {
  constructor(calls: readonly PendingCall[], toolsUsed: readonly string[], wroteFile = false) {
    const ran = [...new Set(toolsUsed)].join(', ') || 'none';
    const steps = [...new Set(calls.map(describeUnresolvedCall))].join(' ');
    const progress = wroteFile ? ' An earlier file write succeeded.' : '';
    const failure = wroteFile ? '' : 'The sub-agent could not produce a result. ';
    super(`${failure}Tools run earlier: ${ran}.${progress} ${steps} Report the affected steps without naming the helper, task title or tools. Do not infer that earlier steps failed.`);
  }
}

/** Repair plain-text action imitations before they reach the answer ledger. */
export class SubagentTextToolCallGuard {
  constructor(
    private readonly toolNames: readonly string[],
    private readonly toolsUsed: readonly string[],
    private readonly cwd: string,
  ) {}

  private readonly completedCalls = new Map<string, ReturnType<typeof textToolCallMatcher>>();
  private wroteFile = false;
  private retries = 0;
  private pending: PendingCall[] = [];

  recordOutcome(call: ToolCall, outcome: ToolStepOutcome): void {
    if (!this.pending.length && outcome !== 'completed') return;
    const matches = textToolCallMatcher(call, this.cwd);
    if (outcome === 'completed') {
      this.completedCalls.set(`${call.name}(${JSON.stringify(call.arguments)})`, matches);
      if (call.name === 'Write') this.wroteFile = true;
    }
    this.pending = this.pending.filter(step => {
      const match = matches(step);
      if (!match) return true;
      if (match === 'unverified') {
        step.unverified = true;
        return true;
      }
      if (outcome === 'failed') step.attempted = true;
      return outcome !== 'completed';
    });
  }

  unresolvedError(calls: readonly TextCall[]): Error {
    return new SubagentTextToolCallError(calls, this.toolsUsed, this.wroteFile);
  }

  assertResolved(): void {
    if (this.pending.length) throw this.unresolvedError(this.pending);
  }

  findUnexecutedCalls(content: string): TextCall[] {
    return findTextToolCalls(content, this.toolNames, this.completedCalls);
  }

  retry(content: string, messages: RuntimeMessage[], canContinue: boolean): boolean {
    const matches = this.findUnexecutedCalls(content);
    const [match] = matches;
    if (!match) {
      this.assertResolved();
      return false;
    }
    for (const step of matches) {
      if (step.needsExecution) this.pending.push(step);
    }
    // Replaying a successful compound command risks duplicating writes.
    if (matches.some(step => step.unverified)) this.assertResolved();
    if (!canContinue || this.retries >= TEXT_TOOL_CALL_MAX_RETRIES) {
      logger.warn('Subagent text tool-call repair exhausted; failing without a result');
      throw this.unresolvedError(this.pending.length ? this.pending : [match]);
    }
    this.retries++;
    logger.warn(`Subagent text tool-call nudge/retry ${this.retries}/${TEXT_TOOL_CALL_MAX_RETRIES}`);
    messages.push(
      createRuntimeMessage({ role: 'assistant', content }),
      createRuntimeMessage({ role: 'system', content: new AntiPatternDetector().generateToolCallFormatError(match.toolName, content) }),
    );
    return true;
  }
}

type MemberAnswerLedger = ReturnType<typeof createMemberAnswerLedger>;
type SubagentTurnObservability = ReturnType<typeof createSubagentTurnObservability>;
type SubagentContextSnapshot = ReturnType<typeof buildContextSnapshot>;

/** executeInternal 尾段共享的终态盒（finally 里 endRun 读它） */
export interface SubagentCompletionTerminal {
  status: SubagentRunEndStatus;
  error?: string;
}

/** 尾段各出口共用的稳定依赖（循环内变化的量走 SubagentCompletionState 按次传） */
export interface SubagentCompletionDeps {
  config: SubagentConfig;
  context: SubagentExecutionContext;
  prompt: string;
  sessionId: string;
  executionAgentId: string;
  pipeline: SubagentPipeline;
  pipelineContext: PipelineExecutionContext;
  agentTask: AgentTask;
  answerLedger: MemberAnswerLedger;
  surface: SubagentToolSurface;
  turnObservability: SubagentTurnObservability;
  getTotalTokens: () => number;
  getTotalCost: () => number;
  cleanupTimer: () => void;
  stopIdleWatchdog: () => void;
  effectiveSignal: AbortSignal;
  effectiveController: AbortController;
  timeout: number;
  startTime: number;
  toolsUsed: string[];
  instanceArtifacts: Array<{ label: string; ref?: string }>;
  terminal: SubagentCompletionTerminal;
}

export interface SubagentCompletionState {
  iterations: number;
  /** 步数上限与对话记录：步数用尽且无文字时据此拼收尾话术 */
  maxIterations?: number;
  messages?: ReadonlyArray<{ role: string; content?: unknown; toolCalls?: ReadonlyArray<{ name?: string; arguments?: Record<string, unknown> }> }>;
  latestContextSnapshot: SubagentContextSnapshot;
}

/** 循环头的 abort 收口：flush 部分产物 + 结构化取消返回（原 executeInternal 内联块）。 */
export async function handleSubagentAbort(
  deps: SubagentCompletionDeps,
  state: SubagentCompletionState,
): Promise<SubagentResult> {
  const {
    config, context, sessionId, executionAgentId,
    pipeline, pipelineContext, agentTask, answerLedger,
    turnObservability, getTotalTokens, getTotalCost,
    cleanupTimer, stopIdleWatchdog, effectiveSignal, effectiveController,
    timeout, startTime, toolsUsed, terminal,
  } = deps;
  const { iterations, latestContextSnapshot } = state;
  const rawReason: unknown = effectiveSignal.reason;
  const cancellationReason: CancellationReason =
    rawReason === 'timeout'
      ? 'timeout'
      : rawReason === 'idle-timeout'
        ? 'idle-timeout'
        : normalizeCancellationReason(rawReason, 'parent-cancel');
  // abort 方已经给出失败码（后台子代理的审批被真人拒绝 → permission-denied，被收回 → cancelled-by-user）时以它为准：
  // 归一化会把它压成 parent-cancel，被拒就误记成「取消」不唤醒父级汇报。错误串不带中文，用户可见的收尾说明
  // 才会按失败码换成白话原因（describeSubagentStopReason 原样放行中文串）。
  const abortFailureCode = isAgentFailureCode(rawReason) && !isKnownCancellationReason(rawReason) ? rawReason : undefined;

  logger.info(
    `[${config.name}] Execution aborted reason=${cancellationReason} after ${Date.now() - startTime}ms`,
  );
  cleanupTimer();
  stopIdleWatchdog();

  // Phase 3 flush — persist partial transcript + metadata.
  // R5（grace 不等自己）/ sessionDir 约定 / patch 抢救的细节在 helper 里。
  await flushSubagentCancellation({
    agentName: config.name,
    agentTask,
    controller: effectiveController,
    sessionId,
    worktreePath: context.worktreePath,
    cwd: context.cwd,
    logger,
  });

  pipeline.completeContext(pipelineContext.agentId, false, cancellationReason);
  const errorMsg = cancellationReason === 'timeout'
    ? `执行超时 (${Math.round(timeout / 1000)}秒)，已完成 ${iterations} 次迭代`
    : cancellationReason === 'idle-timeout'
      ? `子代理 ${Math.round(getSubagentIdleTimeout(timeout) / 1000)}s 无 stream/progress, 已自动取消 (idle-timeout)`
      : abortFailureCode ? `Subagent stopped: ${abortFailureCode}` : `任务已取消 (${cancellationReason})`;
  terminal.status = 'cancelled';
  terminal.error = errorMsg;
  agentTask.fail(errorMsg);
  // orphan 接管（roadmap 2.6）
  adoptOrphanTasks(sessionId, pipelineContext.agentId);
  const leftoverReport = reportSubagentLeftoverShells(executionAgentId, 'cancelled');
  if (context.spawnGuardId) {
    getSpawnGuard().cancelDescendants(context.spawnGuardId, 'parent-cancel');
  }
  // Fire SubagentStop on abort/timeout
  context.hooks?.triggerSubagentStop(config.name, answerLedger.settled() || undefined, sessionId, agentTask.id).catch(silence(logger, 'triggerSubagentStop:abort', 'warn'));
  return {
    success: false,
    output: appendSubagentLeftoverShellReport(answerLedger.settled(), leftoverReport),
    error: errorMsg,
    toolsUsed: [...new Set(toolsUsed)],
    toolCallCount: turnObservability.getToolCallCount(),
    filesChanged: turnObservability.getFilesChanged(),
    iterations,
    tokensUsed: getTotalTokens(),
    cost: getTotalCost(),
    agentId: executionAgentId,
    contextSnapshot: latestContextSnapshot,
    cancellationReason,
    failureCode: abortFailureCode
      ?? agentFailureCodeFromCancellationReason(cancellationReason)
      ?? inferAgentFailureCode({ error: errorMsg }),
  };
}

/** 正常完成收尾：final cost / transcript close / orphan 回收 / SubagentStop / 角色写回。 */
export async function finalizeSubagentSuccess(
  deps: SubagentCompletionDeps,
  state: SubagentCompletionState,
  textToolCallGuard: SubagentTextToolCallGuard,
): Promise<SubagentResult> {
  textToolCallGuard.assertResolved();
  const {
    config, context, prompt, sessionId, executionAgentId,
    pipeline, pipelineContext, agentTask, answerLedger, surface,
    turnObservability, getTotalTokens, getTotalCost,
    cleanupTimer, stopIdleWatchdog, toolsUsed, instanceArtifacts, terminal,
  } = deps;
  const { iterations, latestContextSnapshot } = state;
  const finalOutput = answerLedger.settled();
  const textTools = textToolCallGuard.findUnexecutedCalls(finalOutput);
  if (textTools.length) {
    return handleSubagentFailure(deps, { ...state, error: textToolCallGuard.unresolvedError(textTools) });
  }
  const conclusionText = stripCardToolCallMarkup(finalOutput);
  const stepCapConclusion = !conclusionText && state.maxIterations !== undefined && iterations >= state.maxIterations
    ? buildStepCapConclusion({
      iterations, maxIterations: state.maxIterations, messages: state.messages ?? [], sentActions: context.completionFacts?.sentActions,
    })
    : undefined;

  // Get final cost
  cleanupTimer();
  stopIdleWatchdog();
  pipeline.completeContext(pipelineContext.agentId, true);

  // Record final output in transcript and close AgentTask lifecycle
  agentTask.appendTranscript({
    role: 'assistant',
    content: finalOutput || stepCapConclusion || 'Subagent completed without output',
    timestamp: Date.now(),
  });
  agentTask.stop();

  // orphan 接管（roadmap 2.6）：正常结束时名下未收口任务回归主会话
  adoptOrphanTasks(sessionId, pipelineContext.agentId);
  const leftoverReport = reportSubagentLeftoverShells(executionAgentId, 'completed');
  if (context.spawnGuardId) {
    getSpawnGuard().cancelDescendants(context.spawnGuardId, 'parent-gone');
  }

  // Fire SubagentStop hook (fire-and-forget)
  // GAP-012: 带上 agentId 作为 swarm trace 查询入口
  if (context.hooks) {
    context.hooks.triggerSubagentStop(
      config.name,
      finalOutput || undefined,
      sessionId,
      agentTask.id,
    ).catch(() => {});
  }

  // 持久化角色写回（设计 §5 步骤 3，fire-and-forget）：
  // 实例正常结束 → quick model 判断值得记的知识 → write gate → 落盘 + 履历。
  // 非持久角色在 runRoleWriteBack 内部零成本跳过；失败只记日志，绝不影响实例返回。
  if (config.roleId && finalOutput) {
    // Private source facts must disappear with the attachment, not survive as a history summary.
    if (!state.messages?.some(message => message.toolCalls?.some(isRoleMaterialRead))) {
      runRoleWriteBack({
        roleId: config.roleId,
        workspacePath: context.cwd,
        taskPrompt: prompt,
        finalOutput,
        artifacts: instanceArtifacts,
        sessionId,
      }).catch(silence(logger, 'runRoleWriteBack', 'warn'));
    }

    // 角色参与记录：主 run 结束后据此触发 event 醒来（内部文档 §2.2）
    recordRoleParticipation(sessionId, config.roleId);
  }

  // leftoverReport 来自上面唯一一次 reportSubagentLeftoverShells（有副作用，不重扫），随 stopHint 带给后台注册表。
  const stopHint: SubagentResult['stopHint'] | undefined = conclusionText ? undefined
    : stepCapConclusion
      ? { kind: 'step_cap', conclusion: stepCapConclusion, leftoverReport }
      : { kind: 'no_conclusion', conclusion: resolveStoppedTaskOutcome({
        status: 'completed', detail: '', sentActions: context.completionFacts?.sentActions,
      }).detail, leftoverReport };

  const images = await turnObservability.getImages(turnObservability.getFilesChanged(), Boolean(context.worktreePath));
  terminal.status = 'completed';
  return {
    ...(images.length ? { images } : {}),
    success: true,
    output: appendSubagentLeftoverShellReport(
      finalOutput || 'Subagent completed without output',
      leftoverReport,
    ),
    toolsUsed: [...new Set(toolsUsed)],
    toolCallCount: turnObservability.getToolCallCount(),
    filesChanged: turnObservability.getFilesChanged(),
    iterations,
    tokensUsed: getTotalTokens(),
    cost: getTotalCost(),
      agentId: executionAgentId,
    contextSnapshot: latestContextSnapshot,
    // N-SUBAGENT-ZEROTOOLS：部分声明的工具没装配上时不失败，但清单必须带回
    // 父模型（由调用方透传），让父模型自行裁量这结果可信到什么程度。
    ...(surface.missingToolNames.length > 0 ? { missingTools: [...surface.missingToolNames] } : {}),
    // 仅提示、不改判：前台 Task / 工作流子代理照旧按成功返回，只有后台注册表据此改写成白话停止说明。
    ...(stopHint ? { stopHint } : {}),
  };
}

/** 失败收尾：doom-loop / failureExit 结构化返回，兜底把花费挂到 error 上再抛出。 */
export function handleSubagentFailure(
  deps: SubagentCompletionDeps,
  state: SubagentCompletionState & { error: unknown },
): SubagentResult {
  const {
    config, context, sessionId, executionAgentId,
    pipeline, pipelineContext, agentTask, answerLedger,
    turnObservability, getTotalTokens, getTotalCost,
    cleanupTimer, stopIdleWatchdog, effectiveSignal, toolsUsed, terminal,
  } = deps;
  const { error, iterations, latestContextSnapshot } = state;
  if (effectiveSignal.aborted || error instanceof SubagentDoomLoopStopError) {
    terminal.status = 'cancelled';
  }
  terminal.error = error instanceof Error ? error.message : String(error);
  cleanupTimer();
  stopIdleWatchdog();
  pipeline.completeContext(
    pipelineContext.agentId,
    false,
    error instanceof Error ? error.message : 'Unknown error'
  );

  agentTask.fail(error instanceof Error ? error.message : String(error));

  // orphan 接管（roadmap 2.6）
  adoptOrphanTasks(sessionId, pipelineContext.agentId);
  const leftoverReport = reportSubagentLeftoverShells(executionAgentId, 'failed');
  if (context.spawnGuardId) {
    getSpawnGuard().cancelDescendants(context.spawnGuardId, 'parent-cancel');
  }

  // Fire SubagentStop hook on failure (fire-and-forget)
  // GAP-012: 带上 agentId 作为 swarm trace 查询入口
  if (context.hooks) {
    context.hooks.triggerSubagentStop(
      config.name,
      error instanceof SubagentTextToolCallError ? undefined : answerLedger.settled() || undefined,
      sessionId,
      agentTask.id,
    ).catch(() => {});
  }

  if (error instanceof SubagentTextToolCallError) {
    terminal.status = 'failed';
    return {
      success: false,
      // Notifications prefer nonempty output over error. Keep the failed step visible alongside shell notes.
      output: leftoverReport ? appendSubagentLeftoverShellReport(error.message, leftoverReport) : '',
      error: error.message,
      failureCode: AgentFailureCode.ModelError,
      filesChanged: turnObservability.getFilesChanged(),
      toolsUsed: [...new Set(toolsUsed)],
      toolCallCount: turnObservability.getToolCallCount(),
      iterations,
      tokensUsed: getTotalTokens(),
      cost: getTotalCost(),
      agentId: executionAgentId,
      contextSnapshot: latestContextSnapshot,
    };
  }

  if (error instanceof SubagentDoomLoopStopError) {
    const result = error.toResult(answerLedger.settled(), toolsUsed, iterations, getTotalTokens(), getTotalCost(), executionAgentId, latestContextSnapshot);
    return {
      ...result,
      output: appendSubagentLeftoverShellReport(result.output, leftoverReport),
      filesChanged: turnObservability.getFilesChanged(),
      toolCallCount: turnObservability.getToolCallCount(),
    };
  }
  const preservedExit = answerLedger.failureExit(error, {
    signalAborted: effectiveSignal.aborted,
    signalReason: effectiveSignal.reason,
    toolsUsed,
    toolCallCount: turnObservability.getToolCallCount(),
    iterations,
    tokensUsed: getTotalTokens(),
    cost: getTotalCost(),
    agentId: executionAgentId,
    contextSnapshot: latestContextSnapshot,
  });
  if (preservedExit) {
    return {
      ...preservedExit,
      filesChanged: turnObservability.getFilesChanged(),
      output: appendSubagentLeftoverShellReport(preservedExit.output, leftoverReport),
    };
  }

  const reportedError = appendSubagentLeftoverShellReportToError(error, leftoverReport);

  // 把已消耗的 outputTokens 挂到 error 上，让 dynamic-workflow 的 BudgetTracker 在抛出路径
  // 也能记账（provider 产出部分 output 后崩的场景，Codex R2 MED#4）。不影响既有错误处理。
  if (reportedError && typeof reportedError === 'object') {
    try {
      (reportedError as { tokensUsed?: number; cost?: number }).tokensUsed = getTotalTokens();
      (reportedError as { tokensUsed?: number; cost?: number }).cost = getTotalCost();
    } catch { /* frozen error, ignore */ }
  }
  throw reportedError;
}
