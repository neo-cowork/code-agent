import type { RoleLabels } from '../stores/roleLabelsStore';
import type { Message } from '@shared/contract';
import { getLocalizedSessionTitle, splitCronSessionTitleParts } from './sessionPresentation';
import { formatEditRoleUserPrompt } from './formatEditRoleUserPrompt';
import { languages, type Language } from '../i18n';
// ============================================================================
// Overview Run header 视图模型（T1 主路径收口）
// ----------------------------------------------------------------------------
// 概览主视线是「进度与干预」：有 run 时置顶一条 Run header（任务名 + 状态 +
// 用时 + 中断），无 run 时返回 null——不摆空壳。
// 数据全部来自既有 run/turn 状态（RunUiState），不另起轮询。
// ============================================================================

import type { RunUiState, RunUiStatus } from '../types/runWorkbench';
import type { OutcomeKey } from '../i18n/outcomeWords';
import { resolveRunTerminalKey } from './terminalWord';

/**
 * run 处于这些状态说明有活跃回合在跑。此前 useTaskActivity / RunWorkbenchCards
 * 各存一份同样的集合，T1 收敛到这里作为唯一真源。
 */
const LIVE_RUN_STATUSES: ReadonlySet<RunUiStatus> = new Set([
  'planning',
  'running',
  'using_tools',
  'verifying',
  'waiting_approval',
]);

export function isLiveRunStatus(status: RunUiStatus): boolean {
  return LIVE_RUN_STATUSES.has(status);
}

/**
 * 概览细进度线的三态（+等待确认子态）——状态点颜色与文案的唯一判据。
 * waiting_approval 不单列第四态（2026-08-04 D3 拍板）：并入进行中，仅黄点 + 「等你确认」。
 */
export type RunOverviewTone = 'live' | 'waiting' | 'done' | 'cancelled' | 'error';

export function deriveRunOverviewTone(status: RunUiStatus): RunOverviewTone {
  if (status === 'waiting_approval') return 'waiting';
  if (isLiveRunStatus(status)) return 'live';
  if (status === 'completed') return 'done';
  if (status === 'cancelled') return 'cancelled';
  return 'error';
}

export interface OverviewRunHeaderModel {
  /** 主名：会话标题（与侧栏同名）优先，缺失时退回本轮用户指令 / run.phase */
  title: string;
  /** 副标题：本轮用户指令（与主名不同且非空时），否则 null */
  subtitle: string | null;
  /** 当前步骤（run.phase），与 title 相同则不重复渲染；完成/异常态为 null（动作句消失） */
  phase: string | null;
  status: RunUiStatus;
  /** 三态判据：状态点颜色 + 文案差异 */
  tone: RunOverviewTone;
  /** 步骤计数（第 N 步 / 共 M 步）；无 TODO 为 null */
  steps: { current: number; total: number } | null;
  /** 终态词键（resolveRunTerminalKey 唯一解析，徽章/步骤后缀/第二行都读它）；活跃/等确认为 null */
  terminal: OutcomeKey | null;
  /** 用时；起点未知时为 null（不假造 0） */
  elapsedMs: number | null;
  /** 活跃回合：秒表在走、给中断按钮 */
  live: boolean;
}

export function buildOverviewRunHeaderModel(args: {
  run: RunUiState;
  /** 主请求自己失败（agentError / 定时运行失败） */
  primaryFailed?: boolean;
  /** 宿主把会话记成 error。原因可能只是交给后台的命令到了运行时限 */
  sessionFailed?: boolean;
  backgroundChildren?: number;
  backgroundBrowserTakeover?: boolean;
  sessionTitle?: string | null;
  language?: Language;
  roleLabels?: RoleLabels;
  now: number;
  /** TODO 进度（summarizeTodoProgress）；total=0 视为无 TODO，不出步骤段 */
  todoProgress?: { completed: number; total: number } | null;
  /**
   * 会话 runtime 已 idle 且回合有结束时间。投影仍可能把没写上 result 的工具
   * 当成 using_tools（前台未完成调用必须保持这样，否则终态词会提前出现）。
   * 没有活着的后台子节点时，表头不再为这种悬空工具走秒表。
   * 活着的后台子节点仍保持 running：宿主每次前台结束都会把会话标 idle，
   * activeAgentCount 不计代理树上的后台子节点。
   */
  runtimeSettledIdle?: boolean;
}): OverviewRunHeaderModel | null {
  // 「有没有 run」只认 turn 的存在：run.status 在空会话里也默认 'completed'，
  // 拿状态判存在会给从没跑过的会话摆一条「已完成」表头。
  if (!args.run.identity.turnId) return null;

  // 后台命令到时限后，会话也会记成 error。请求本身没有出错时，结局仍说时限，不说「发生错误」。
  // 汇报时被宿主跳过的步骤会一直停在 using_tools，所以会话已记 error 时不看本轮停在哪一步。
  const endedAtLimit = !args.primaryFailed && args.run.delegatedTerminal === 'failed-command-timeout'
    && (args.run.status === 'completed' || args.run.status === 'blocked' || (args.sessionFailed === true && args.run.status !== 'cancelled'));
  const primaryFailed = args.primaryFailed === true || (args.sessionFailed === true && !endedAtLimit);
  const settledIdle = args.runtimeSettledIdle === true && (args.run.endedAt !== undefined || primaryFailed);
  // 后台账本只接续已收线的父回合，不能盖掉当前审批或工具进度；主请求已失败且无活跃后台子任务时不再维持运行态（NEO-028 / NEO-052）。
  const idleProgress = settledIdle && isLiveRunStatus(args.run.status) && args.run.status !== 'waiting_approval';
  const pendingAfterSettlement = Boolean(
    args.run.delegatedPending
    && !primaryFailed
    && (args.run.status === 'completed' || idleProgress),
  );
  const liveChildren = (args.backgroundChildren ?? 0) > 0 || pendingAfterSettlement;
  // 父 run「已完成」只是派出去了：本轮交给后台的活全部结束且失败/取消时，表头报它的结局。
  const delegated = !liveChildren && !primaryFailed && (args.run.status === 'completed' || endedAtLimit)
    ? args.run.delegatedTerminal : undefined;
  const takeover = delegated === 'waiting-user-action'
    || (!delegated && args.backgroundBrowserTakeover && !liveChildren
      && (args.run.status === 'completed' || args.run.status === 'blocked'));
  const projected = takeover ? 'completed'
    : liveChildren ? 'running'
      : primaryFailed && args.run.status !== 'cancelled' ? 'blocked'
        : delegated ? (delegated === 'cancelled-by-user' ? 'cancelled' : 'blocked')
          : args.run.status;
  // 悬空工具不再让表头秒表继续走。活着的后台子节点除外。
  const status = settledIdle && !liveChildren && isLiveRunStatus(projected) && projected !== 'waiting_approval'
    ? 'completed'
    : projected;
  const live = isLiveRunStatus(status);
  const parentEndedWithLiveChild = liveChildren && (args.run.status === 'completed' || idleProgress);
  const terminal = takeover ? 'waiting-user-action' : delegated ?? resolveRunTerminalKey({ ...args.run, status });
  const tone: RunOverviewTone = takeover ? 'waiting'
    : terminal === 'failed-tool' || terminal === 'failed-idle-reaped' || terminal === 'failed-approval-denied'
      ? 'error'
      : deriveRunOverviewTone(status);
  const language = args.language ?? 'zh';
  const sessionTitle = args.sessionTitle?.trim();
  const automaticTitle = sessionTitle && splitCronSessionTitleParts(sessionTitle)
    ? getLocalizedSessionTitle(sessionTitle, language) : null;
  const runTitle = args.run.title?.trim()
    ? formatEditRoleUserPrompt(args.run.title.trim(), languages[language].roleEditReceipt.userPrompt, args.roleLabels, language)
    : undefined;
  const displaySessionTitle = sessionTitle ? getLocalizedSessionTitle(sessionTitle, language).trim() : '';
  const title = automaticTitle || displaySessionTitle || runTitle || args.run.phase;
  const subtitle = runTitle && runTitle !== title ? runTitle : null;
  const total = args.todoProgress?.total ?? 0;
  const completed = args.todoProgress?.completed ?? 0;

  return {
    title,
    subtitle,
    // 完成/异常态不摆当前动作句（异常态由 outcome 人话结局顶替）
    phase: !takeover && !primaryFailed && (tone === 'live' || tone === 'waiting')
      ? (!parentEndedWithLiveChild && args.run.phase && args.run.phase !== title ? args.run.phase : null)
      : null,
    status,
    tone,
    steps: total > 0
      ? { current: tone === 'done' ? completed : Math.min(completed + 1, total), total }
      : null,
    terminal,
    elapsedMs: elapsedMs(args.run, live, args.now),
    live,
  };
}

function elapsedMs(run: RunUiState, live: boolean, now: number): number | null {
  if (run.startedAt === undefined) return null;
  const end = live ? now : run.endedAt ?? now;
  return Math.max(0, end - run.startedAt);
}

/** 用时显示成 m:ss / h:mm:ss —— 纯数字，不需要按语言翻单位。 */
export function formatElapsedClock(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  return hours > 0
    ? `${hours}:${mm}:${String(seconds).padStart(2, '0')}`
    : `${mm}:${String(seconds).padStart(2, '0')}`;
}

/** Hidden completion wakes do not replace the outcome of the user's failed request. */
export function hasFailedCurrentRequest(messages: readonly Message[] = []): boolean {
  let failed = false;
  for (const message of messages) {
    if (message.isMeta || message.metadata?.automation || (message.visibility && message.visibility !== 'active')) continue;
    if (message.role === 'user') failed = false;
    else if (message.role === 'assistant' && message.metadata?.agentError) failed = true;
  }
  return failed;
}
