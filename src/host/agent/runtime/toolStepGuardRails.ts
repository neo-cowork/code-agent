// ============================================================================
// toolStepGuardRails — 工具步防护编排（N-JEV-WARDEN-MOCK）
// ============================================================================
// 从 conversationRuntime 抽出的「工具步 recordStep → abort 交还 → 执行 →
// recordResults → nudge 注入」整段，行为与改动前逐条一致（DoomLoopGuard
// nudge 顺序不变：L1/L2 nudge 先于信号 nudge）。JevWarden 挂在末尾
// （验收①：工具结果 recordResults 之后），开关关时 verdict 恒 none，零差异。

import { goalTokensUsedWithSwarm } from './swarmGoalIntegration';
import { resolveToolAlias } from '../../services/toolSearch/deferredTools';
import { createLogger } from '../../services/infra/logger';
import type { ContextInjectionSource } from '../../../shared/contract/contextView';
import type { RuntimeContext } from './runtimeContext';
import {
  collectGuardStepResults,
  noteGuardSignals,
  type DoomLoopGuard,
  type GuardCallResult,
  type GuardToolCall,
} from './doomLoopGuard';
import { ObservationStallGuard } from './observationStallGuard';
import { activateForceFinalResponse } from './toolPreflightGuards';
import { settleDoomLoopHandback } from './doomLoopHandback';
import type { JevWarden, JevWardenStepInput } from './jevWarden';

const logger = createLogger('AgentLoop');

// DoomLoopGuard is allocated once per conversation run, including retries.
const observations = new WeakMap<DoomLoopGuard, ObservationStallGuard>();

export type ToolStepGuardOutcome = 'proceed' | 'retry' | 'abort' | 'parked';

export interface ToolStepGuardRailsArgs<TToolAction> {
  ctx: RuntimeContext;
  guard: DoomLoopGuard;
  warden: JevWarden;
  toolCalls: GuardToolCall[];
  /** 本步助手文本（tool_use 步可能带正文），给 warden 的 fake_done 规则。 */
  assistantText?: string;
  iterations: number;
  inject: (text: string, source: ContextInjectionSource) => void;
  /** 执行本步工具（messageProcessor.handleToolResponse），返回其动作。 */
  runTools: (messagesBeforeTools: number, keepWatching: boolean) => Promise<TToolAction>;
}

function resultsMatchCalls(
  ctx: RuntimeContext,
  fromIndex: number,
  results: readonly GuardCallResult[],
  callCount: number,
): boolean {
  if (results.length !== callCount || results.some(result => !result.name)) return false;
  const ids = ctx.messages.slice(fromIndex)
    .flatMap(message => (message.role === 'tool' ? message.toolResults ?? [] : []).map(result => result.toolCallId));
  return new Set(ids).size === ids.length;
}

export async function runToolStepGuardRails<TToolAction>(
  args: ToolStepGuardRailsArgs<TToolAction>,
): Promise<{ outcome: ToolStepGuardOutcome; toolAction?: TToolAction }> {
  const { ctx, guard, warden, iterations, inject } = args;
  // 审查 R5 #1：工具步开始时快照转向代数——执行期间 steer 的旧步骤不再送判官。
  const epochAtStepStart = ctx.control.steerEpoch;
  let observation = observations.get(guard);
  if (!observation) {
    observation = new ObservationStallGuard(guard.now);
    observations.set(guard, observation);
  }
  const blocked = observation.checkWaitFirst(ctx, args.toolCalls);
  if (blocked) {
    logger.warn('[ObservationStall] keep-watching: look blocked until a wait');
    if (blocked === 'finish') {
      logger.warn('[ObservationStall] keep-watching: second blocked look, forcing final reply');
      activateForceFinalResponse(ctx, 'observation_stall');
    } else {
      inject('Wait first using sleep_until or the Browser wait action in a separate step. Do not look again until then.', 'stagnation-guard');
    }
    return { outcome: 'retry' };
  }
  const stalled = observation.blocks(ctx, args.toolCalls);
  const doomCheck = stalled ? undefined : guard.recordStep(args.toolCalls);
  if (!doomCheck || doomCheck.level === 'doom-loop-abort') {
    const action = await settleDoomLoopHandback(ctx, guard, iterations, (text) => {
      inject(text, 'stagnation-guard');
    }, undefined, stalled ? 'observation_stall' : undefined);
    observation.reset(action === 'keep-watching');
    return { outcome: action === 'stop' ? 'abort' : 'retry' };
  }
  const messagesBeforeTools = ctx.messages.length;
  const toolAction = await args.runTools(messagesBeforeTools, observation.waitingForAction);
  const stepResults = collectGuardStepResults(ctx.messages, messagesBeforeTools);
  // A missing, duplicated or unmatched result keeps the read round a repeat.
  ctx.antiPatternDetector?.recordReadRoundResults?.(
    resultsMatchCalls(ctx, messagesBeforeTools, stepResults, args.toolCalls.length) ? stepResults : [],
  );
  const signalHit = guard.recordResults(stepResults);
  if (signalHit.signals.length > 0) noteGuardSignals(ctx.turnTrace, signalHit.signals);
  for (const nudge of [doomCheck.nudge, signalHit.nudge]) {
    if (!nudge) continue;
    logger.warn(`[DoomLoopGuard] ${nudge === doomCheck.nudge ? doomCheck.level : signalHit.signals.join(',')} detected; injecting nudge`);
    inject(nudge, 'stagnation-guard');
  }
  // JevWarden（验收①挂点：工具结果 recordResults 之后）。规则先判、命中才问。
  // 审查 R2 #4：本步已取消/中断时跳过判官——用户已停，不再等 Jev 请求。
  // 审查 R5 #1：工具执行期间发生 steer（代数变了）→ 整步跳过，不调判官、不计数、不置标。
  if (ctx.control.isCancelled || ctx.control.isInterrupted || ctx.control.steerEpoch !== epochAtStepStart) return { outcome: 'proceed', toolAction };
  // A registered wake resumes in a new run. Yield this one before it can poll again.
  if (observation.waitingForAction && stepResults.some(call => call.name === 'sleep_until' && call.success)) {
    observation.reset();
    // The wake starts a new run without the foreground goal controller.
    if (ctx.goalMode?.markParked()) {
      ctx.onEvent({
        type: 'goal_iteration',
        data: {
          goalStatus: 'parked',
          turn: iterations,
          maxTurns: ctx.goalMode.getMaxTurns(),
          tokensUsed: goalTokensUsedWithSwarm(ctx),
          tokenBudget: ctx.goalMode.getTokenBudget(),
          wallClockBudgetMs: ctx.goalMode.getWallClockBudgetMs(),
        },
      });
    }
    logger.info('[ObservationStall] keep-watching: wake parked, yielding foreground run');
    return { outcome: 'parked', toolAction };
  }
  // Loading a deferred wait tool is preparation. Preserve both the wait and any warning,
  // even if discovery produced no result row. A real action in the step still counts.
  if (observation.waitingForAction && args.toolCalls.every(call => resolveToolAlias(call.name) === 'ToolSearch')) {
    logger.info('[ObservationStall] keep-watching: tool discovery, still waiting for action');
  } else if (observation.waitingForAction && args.toolCalls.every(call =>
    call.name === 'sleep_until' || resolveToolAlias(call.name) === 'ToolSearch')) {
    // A rejected or missing wake result did not start a wait.
    logger.info('[ObservationStall] keep-watching: wake not parked, still waiting for action');
  } else if (stepResults.length !== args.toolCalls.length) {
    observation.reset();
  } else if (observation.record(ctx, stepResults)) {
    // A static file is not a screen to watch. Keep the existing read limit,
    // but allow the requested write through normal permission checks.
    if (stepResults.every(call => call.name === 'Read' || call.name === 'read_file')) {
      ctx.control.activateReadLoopSeal();
      observation.reset();
      inject('The same file read returned no new evidence. Stop reading. If asked to create a file, use the existing evidence to write it now. A missing destination is not an input. If blocked, account for every requested file separately and state what remains undone.', 'stagnation-guard');
    } else {
      logger.warn('[ObservationStall] third unchanged observation; sealing observations');
      inject('Stop observing now. Tell the user the last known state in plain words using the evidence already available. Do not look again.', 'stagnation-guard');
    }
  }
  const wardenInput: JevWardenStepInput = {
    guardLevel: doomCheck.level,
    guardSignals: signalHit.signals,
    stepResults,
    assistantText: args.assistantText,
    signal: ctx.control.runAbortController?.signal,
    steerEpoch: () => ctx.control.steerEpoch,
  };
  const verdict = await warden.reviewToolStep(wardenInput);
  if (verdict.kind === 'nudge') {
    logger.warn(`[JevWarden] ${verdict.rule} confirmed; injecting steering nudge`);
    inject(verdict.text, 'jev-warden');
  } else if (verdict.kind === 'force_wrap_up') {
    logger.warn(`[JevWarden] ${verdict.rule} confirmed; forcing wrap-up handback`);
    ctx.control.forceFinalResponse(verdict.reason, verdict.prompt);
  }
  return { outcome: 'proceed', toolAction };
}
