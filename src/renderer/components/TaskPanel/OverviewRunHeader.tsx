import { useLiveBackgroundAgentCount } from '../../hooks/useLiveBackgroundAgentCount';
// ============================================================================
// OverviewRunHeader —— 概览四模块 · 模块一「任务」：细进度线（2026-08-04 拍板二/三）
// ----------------------------------------------------------------------------
// 一行裸文字：状态点 + 当前/最近 run 指令 + 步骤计数 + 用时 + 中断；当前动作句（run.phase
// 人话）放第二行小字。三态仅靠状态点颜色 + 文案差异，无卡片、无边框、无底色块：
//   live    —— --mark-info 蓝点 + 呼吸（motion-reduce 静止），秒表走字，给中断
//   waiting —— waiting_approval 并入进行中（D3）：--mark-warning 黄点 + 「等你确认」
//   done    —— --mark-success 绿点，秒表定格，动作句消失，中断消失
//   error   —— --mark-danger 红点 + 人话结局（「已中断」「出错了」），不露内部状态名
// 无 run 时整条不渲染（不摆空表头）。中断走 runControlStore 投影过来的
// useAgent cancel，这里不自己发 IPC。
// ============================================================================

import { useRoleLabels } from '../../stores/roleLabelsStore';
import React, { useEffect, useState } from 'react';
import { resolveUnattendedRunIdentity } from '@shared/unattendedRunIdentity';
import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '@shared/constants';
import { Square } from 'lucide-react';
import { useI18n } from '../../hooks/useI18n';
import { useRunWorkbenchModel } from '../../hooks/useRunWorkbenchModel';
import { useRunControlStore } from '../../stores/runControlStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useCronStore } from '../../stores/cronStore';
import {
  buildOverviewRunHeaderModel,
  hasFailedCurrentRequest,
  formatElapsedClock,
  isLiveRunStatus,
  type RunOverviewTone,
} from '../../utils/overviewRunHeader';
import { summarizeTodoProgress } from './TaskWorkspaceOverview';
import { GhostButton } from '../primitives';
import { interpolatePlural } from '../../i18n/interpolate';
import { findCronExecutionForSession } from '../features/chat/cronRunSessionStatus';

const ELAPSED_TICK_MS = 1000;

/** 只在活跃回合里走秒表；跑完就停，避免空转重渲染整个右栏。 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const DOT_CLASS: Record<RunOverviewTone, string> = {
  // 呼吸 = opacity 脉冲；motion-reduce 下静止（spec §1 模块一视觉处理）
  live: 'bg-mark-info motion-safe:animate-pulse',
  waiting: 'bg-mark-warning',
  done: 'bg-mark-success',
  cancelled: 'bg-mark-neutral',
  error: 'bg-mark-danger',
};

function formatTemplate(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

export const OverviewRunHeader: React.FC = () => {
  const { t, language } = useI18n();
  const roleLabels = useRoleLabels();
  const runWorkbench = useRunWorkbenchModel();
  const sessionId = useSessionStore((state) => state.currentSessionId);
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === state.currentSessionId));
  const cronRun = resolveUnattendedRunIdentity(session);
  const cronJobId = cronRun?.kind === 'cron' ? cronRun.jobId : undefined;
  const checkTerminalCron = runWorkbench.run.status === 'completed' || session?.status === 'error';
  const cronStatus = useCronStore((state) => {
    if (!sessionId || !cronJobId || !checkTerminalCron) return undefined;
    return findCronExecutionForSession(state.executionsByJobId[cronJobId] ?? [], {
      executionId: session?.sourceRunId,
      sessionId,
    })?.status;
  });
  useEffect(() => {
    // The chat status bar normally fills the cache. A focused workbench can open without it.
    if (cronJobId && checkTerminalCron && (!cronStatus || cronStatus === 'running' || cronStatus === 'pending' || cronStatus === 'paused')) {
      void useCronStore.getState().loadExecutions(cronJobId);
    }
  }, [cronJobId, sessionId, checkTerminalCron, cronStatus]);
  const sessionStatus = session?.status;
  const backgroundBrowserTakeover = useSessionStore((state) => state.backgroundSessions?.some(
    (item) => item.sessionId === sessionId && item.completionMessage === BACKGROUND_TASK_BROWSER_TAKEOVER
      && (runWorkbench.run.startedAt === undefined || runWorkbench.run.startedAt <= item.backgroundedAt),
  ) ?? false);
  const primaryFailed = useSessionStore((state) => hasFailedCurrentRequest(state.messages)) || cronStatus === 'failed';
  // 宿主每次前台结束都把 runtime 标 idle，activeAgentCount 不计代理树上的后台子节点。
  // 树计数继续轮询。秒表只在「已闲且树上没有活着的后台子节点」时停。
  const runtimeSettledIdle = useSessionStore((state) => {
    if (!sessionId) return false;
    const runtime = state.sessionRuntimes?.get(sessionId);
    return runtime?.status === 'idle' && (runtime.activeAgentCount ?? 0) === 0;
  });
  const backgroundChildren = useLiveBackgroundAgentCount(
    sessionId,
    true,
    sessionStatus === 'running' && !primaryFailed,
  );
  const interrupt = useRunControlStore((state) => state.actions?.interrupt);
  const sessionTitle = session?.title ?? null;

  // 秒表只在活跃回合里装 interval；无 run 时 hook 照样要调用（hooks 规则），
  // 但 active=false 不会起定时器。
  const now = useNow(backgroundChildren > 0 || runWorkbench.run.delegatedPending === true || (!runtimeSettledIdle && isLiveRunStatus(runWorkbench.run.status)));
  const model = buildOverviewRunHeaderModel({
    run: runWorkbench.run,
    primaryFailed,
    sessionFailed: sessionStatus === 'error',
    backgroundChildren,
    backgroundBrowserTakeover,
    sessionTitle,
    language,
    roleLabels,
    now,
    todoProgress: summarizeTodoProgress(runWorkbench.tasks),
    runtimeSettledIdle,
  });

  if (!model) return null;

  const wt = t.workbenchTabs;
  const terminalWord = model.terminal ? t.outcomeWords[model.terminal].timeline : null;
  const incomplete = cronStatus === 'incomplete' && !model.live && !backgroundBrowserTakeover && !backgroundChildren;
  const tone = incomplete ? 'incomplete' : model.tone;
  const toneLabel = incomplete ? t.cronCenter.incompleteBadge : model.tone === 'waiting' && !terminalWord
    ? wt.overviewRunWaitingApproval
    : terminalWord
      ? terminalWord.label
      : wt.overviewProgressLabel;

  // 第二行小字：waiting → 「等你确认」；非干净终态 → 与徽章同一终态词 + 原因；live → 当前动作句
  const phaseLine = incomplete ? (model.steps ? null : toneLabel) : model.tone === 'waiting' && !terminalWord
    ? wt.overviewRunWaitingApproval
    : terminalWord && model.terminal !== 'completed'
      ? `${terminalWord.label} · ${terminalWord.reason}`
      : model.phase;

  return (
    <div data-testid="overview-run-header" data-run-status={incomplete ? 'incomplete' : model.status} data-tone={tone} className="min-w-0">
      <div className="flex min-w-0 items-center gap-2 px-0.5">
        <span
          data-testid="overview-run-header-dot"
          data-tone={tone}
          role="img"
          aria-label={formatTemplate(wt.overviewRunDotLabel, { status: toneLabel })}
          className={`h-2 w-2 shrink-0 rounded-full ${backgroundChildren > 0 ? 'bg-mark-success motion-safe:animate-pulse' : incomplete ? DOT_CLASS.waiting : DOT_CLASS[model.tone]}`}
        />
        <span
          className="min-w-0 truncate text-sm font-medium text-zinc-100"
          data-testid="overview-run-header-title"
          title={model.title}
        >
          {model.title}
        </span>
        {model.steps && (
          <span
            data-testid="overview-run-header-steps"
            className="shrink-0 text-[11px] text-zinc-500"
          >
            {incomplete ? toneLabel : model.live || model.tone === 'waiting'
              ? formatTemplate(wt.overviewRunStepProgress, {
                current: model.steps.current,
                total: model.steps.total,
              })
              : model.terminal === 'completed' || !terminalWord
                ? model.steps.current < model.steps.total
                  ? formatTemplate(wt.overviewRunStepsPartial, { completed: model.steps.current, total: model.steps.total })
                  : interpolatePlural(wt.overviewRunStepsDone, model.steps.total, { total: model.steps.total })
                : terminalWord.label}
          </span>
        )}
        {model.elapsedMs !== null && (
          <span
            data-testid="overview-run-header-elapsed"
            className="ml-auto shrink-0 text-[11px] tabular-nums text-zinc-500"
            title={wt.overviewRunElapsedLabel}
          >
            {formatElapsedClock(model.elapsedMs)}
          </span>
        )}
        {model.live && interrupt && (
          <GhostButton
            size="sm"
            data-testid="overview-run-header-interrupt"
            leftIcon={<Square className="h-3 w-3" />}
            onClick={() => { void interrupt(); }}
          >
            {wt.overviewRunInterrupt}
          </GhostButton>
        )}
      </div>
      {model.subtitle && (
        <div
          data-testid="overview-run-header-subtitle"
          className="truncate px-0.5 pl-4 text-[11px] text-zinc-400"
          title={model.subtitle}
        >
          {model.subtitle}
        </div>
      )}
      {phaseLine && (
        <div
          data-testid="overview-run-header-phase"
          className={`truncate px-0.5 pl-4 text-[11px] ${
            tone === 'error' ? 'text-badge-danger' : 'text-zinc-400'
          }`}
          title={phaseLine}
        >
          {phaseLine}
        </div>
      )}
    </div>
  );
};
