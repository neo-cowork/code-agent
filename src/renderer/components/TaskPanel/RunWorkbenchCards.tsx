import { getDisplaySessionTitle } from '../../utils/sessionPresentation';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { formatDisplayPath } from '../../utils/displayPath';
import { resolveRunCancellationOutcomeKey } from '../../i18n/outcomeWords';
import { DeleteIncompleteActions } from '../features/background/DeleteIncompleteActions';
import { HumanizedText } from '../HumanizedText';
import type React from 'react';
import { useState } from 'react';
import { BackgroundTaskSchemas } from '@shared/ipc/schemas';
import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  HelpCircle,
  Loader2,
  Radio,
  RefreshCw,
  UserRound,
  XCircle,
} from 'lucide-react';
import { EmptyState } from '../primitives';
import { Button } from '../primitives/Button';
import type {
  MemoryActivityEvent,
  RunWorkbenchModel,
  RunUiState,
  RunUiStatus,
  SubagentRunView,
  TaskRecord,
  TaskRecordOutputRef,
} from '../../types/runWorkbench';
import { isLiveRunStatus } from '../../utils/overviewRunHeader';
import {
  deriveTaskRailView,
  type TaskRailDependencySummary,
  type TaskRailStepView,
} from '../../utils/taskRailPresentation';
import { useI18n } from '../../hooks/useI18n';
import type { Translations } from '../../i18n';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { useAppStore } from '../../stores/appStore';
import { useRightPanelTabsStore } from '../../stores/rightPanelTabsStore';
import { interpolatePlural } from '../../i18n/interpolate';

function runStatusClass(status: RunUiStatus): string {
  switch (status) {
    case 'completed':
      return 'border-badge-success/20 bg-emerald-500/10 text-badge-success';
    case 'waiting_approval':
    case 'using_tools':
    case 'verifying':
      return 'border-badge-warning/20 bg-amber-500/10 text-badge-warning';
    case 'blocked':
      return 'border-red-500/20 bg-red-500/10 text-badge-danger';
    case 'cancelled':
      return 'border-zinc-700/60 bg-zinc-500/10 text-zinc-400';
    case 'planning':
    case 'running':
    default:
      return 'border-badge-info/20 bg-sky-500/10 text-badge-info';
  }
}

/** run.status（RunUiStatus）不是 TaskRecord['status']，两套枚举不共用同一份
 * 翻译表——running/completed/blocked/cancelled 复用既有 rw.status* 键，
 * planning/waiting_approval/using_tools/verifying 是 RunUiStatus 独有值。 */
export function getRunUiStatusLabel(
  status: RunUiStatus,
  t: Translations,
  terminalReason?: RunUiState['terminalReason'],
): string {
  const rw = t.taskStatusPanels.runWorkbench;
  switch (status) {
    case 'completed':
      return t.outcomeWords.completed.badge.label;
    case 'blocked':
      return rw.statusBlocked;
    case 'cancelled':
      return t.outcomeWords[resolveRunCancellationOutcomeKey(terminalReason)].badge.label;
    case 'waiting_approval':
      return rw.statusWaitingApproval;
    case 'using_tools':
      return rw.statusUsingTools;
    case 'verifying':
      return rw.statusVerifying;
    case 'planning':
    case 'running':
      return rw.statusRunning;
    default:
      // 未知状态兜底显示原值（同 A-7 run.status 映射模式），别静默吞成「运行中」。
      return status;
  }
}

function subagentStatusClass(status: SubagentRunView['status']): string {
  switch (status) {
    case 'completed':
      return 'text-badge-success';
    case 'failed':
    case 'blocked':
      return 'text-badge-danger';
    case 'cancelled':
      return 'text-zinc-600';
    case 'queued':
    case 'waiting_approval':
    case 'paused':
      return 'text-badge-warning';
    case 'running':
    default:
      return 'text-badge-info';
  }
}

interface RunOverviewProps {
  model: RunWorkbenchModel;
  onOpenMemory?: () => void;
}

export const RunOverview = ({ model, onOpenMemory }: RunOverviewProps) => {
  const { t } = useI18n();
  const { run, memoryActivities } = model;
  const isCompleted = run.status === 'completed';
  const runBlockedHint = run.blockedReason
    || (run.blockedReasonCategory ? t.taskPanel.taskBlockedReason[run.blockedReasonCategory] : null);
  const terminalReason = run.status === 'cancelled'
    ? t.outcomeWords[resolveRunCancellationOutcomeKey(run.terminalReason)].badge.reason
    : null;

  return (
    <div className="space-y-1.5">
      <div className="flex items-start gap-2 rounded-md bg-surface-subtle px-2.5 py-2">
        {isCompleted ? (
          <span className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-mark-success/50" />
        ) : (
          <Radio className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-badge-info" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {isCompleted ? (
              <span className="truncate text-xs text-zinc-300"><HumanizedText text={run.phase} /></span>
            ) : (
              <span className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${runStatusClass(run.status)}`}>
                {getRunUiStatusLabel(run.status, t, run.terminalReason)}
              </span>
            )}
            {run.activeToolName && (
              <span className="truncate text-[11px] text-zinc-500"><HumanizedText text={run.activeToolName} /></span>
            )}
          </div>
          {!isCompleted && (
            <div className="mt-1 truncate text-xs text-zinc-200"><HumanizedText text={run.phase} /></div>
          )}
          {/* 与任务轨同口径（ADR-050）：agent 的人话优先，判成 raw 日志时退回类别文案 */}
          {runBlockedHint && (
            <div className="mt-1 text-[11px] text-badge-warning">{runBlockedHint}</div>
          )}
          {terminalReason && (
            <div data-testid="run-overview-outcome-reason" className="mt-1 text-[11px] text-zinc-500">
              {terminalReason}
            </div>
          )}
        </div>
      </div>

      {memoryActivities.length > 0 && onOpenMemory && (
        <button
          type="button"
          onClick={onOpenMemory}
          data-testid="run-overview-memory-link"
          className="text-[11px] text-zinc-500 underline-offset-2 hover:text-badge-accent hover:underline"
        >
          Memory activity {memoryActivities.length}
        </button>
      )}
    </div>
  );
};

function getTaskStatusClass(status: TaskRecord['status']): string {
  switch (status) {
    case 'in_progress':
      return 'text-badge-info';
    case 'completed':
      return 'text-badge-success';
    case 'blocked':
      return 'text-badge-danger';
    case 'needs_decision':
    case 'user_action':
      return 'text-badge-warning';
    case 'cancelled':
      return 'text-zinc-500';
    default:
      return 'text-zinc-500';
  }
}

function getTaskStatusLabel(status: TaskRecord['status'], t: Translations, failed?: boolean, outcomeKey?: TaskRecord['outcomeKey'], waitingApproval?: boolean): string {
  const rw = t.taskStatusPanels.runWorkbench;
  if (failed && status === 'blocked') return t.outcomeWords[outcomeKey ?? 'failed-unknown'].badge.label;
  switch (status) {
    case 'in_progress':
      return waitingApproval ? rw.statusWaitingApproval : rw.statusRunning;
    case 'completed':
      return t.outcomeWords.completed.badge.label;
    case 'blocked':
      return rw.statusBlocked;
    case 'needs_decision':
      return rw.statusNeedsDecision;
    case 'user_action':
      return rw.statusUserAction;
    case 'cancelled':
      return t.outcomeWords['cancelled-by-user'].badge.label;
    default:
      return rw.statusPending;
  }
}

function getTaskScopeLabel(scope: TaskRecord['scope'], t: Translations): string {
  const rw = t.taskStatusPanels.runWorkbench;
  if (scope === 'global') return rw.scopeBackground;
  if (scope === 'scheduled') return rw.scopeSchedule;
  return rw.scopeSession;
}

function formatTemplate(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

function joinDependencyTitles(titles: string[], t: Translations): string {
  return titles.join(t.punctuation.listSeparator);
}

function dependencySummaryLabel(
  summary: TaskRailDependencySummary | undefined,
  t: ReturnType<typeof useI18n>['t'],
): string | null {
  if (!summary) return null;

  const parts: string[] = [];
  if (summary.waitingCount > 0) {
    parts.push(formatTemplate(t.taskPanel.taskDependencySummaryWaiting, {
      count: summary.waitingCount,
    }));
  }
  if (summary.unlockingCount > 0) {
    parts.push(interpolatePlural(t.taskPanel.taskDependencySummaryUnlocking, summary.unlockingCount));
  }

  return parts.length > 0 ? parts.join(t.taskPanel.taskDependencySummarySeparator) : null;
}

interface GroupedBackgroundTask {
  task: TaskRecord;
  repeatCount: number;
}

function groupBackgroundTasks(tasks: TaskRecord[], language: 'zh' | 'en'): GroupedBackgroundTask[] {
  const groups: GroupedBackgroundTask[] = [];
  const cancelledIndexByKey = new Map<string, number>();

  for (const task of tasks) {
    const canFold = task.status === 'cancelled'
      && !task.outputRefs?.length
      && !task.failureDetail
      && !task.failureNextStep
      && !task.failureCategory
      && !task.outcomeKey
      && !task.cronIncomplete;
    if (!canFold) {
      groups.push({ task, repeatCount: 1 });
      continue;
    }
    const rail = deriveTaskRailView(task, null, language);
    const title = getDisplaySessionTitle(rail.title, language);
    const key = `${task.scope}\u0000${title}\u0000${rail.currentAction ?? ''}`;
    const existingIndex = cancelledIndexByKey.get(key);
    if (existingIndex !== undefined) {
      groups[existingIndex].repeatCount += 1;
      continue;
    }
    cancelledIndexByKey.set(key, groups.length);
    groups.push({ task, repeatCount: 1 });
  }

  return groups;
}

export const TaskDashboardSummary = ({
  tasks,
  run,
  showOutputRefs = true,
}: {
  tasks: TaskRecord[];
  run?: RunUiState | null;
  showOutputRefs?: boolean;
}) => {
  const { t, language } = useI18n();
  const rw = t.taskStatusPanels.runWorkbench;
  if (tasks.length === 0) {
    // 即便 agent 还没产出计划/待办，活跃回合也不该显示「暂无任务」
    // （UI 审计 #8：运行中会话零反馈）。
    if (run && isLiveRunStatus(run.status)) {
      return (
        <div
          data-testid="active-run-placeholder"
          className="flex items-center gap-2 px-1 py-1"
        >
          <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-badge-info" />
          <span className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${runStatusClass(run.status)}`}>
            {getRunUiStatusLabel(run.status, t, run.terminalReason)}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-200"><HumanizedText text={run.phase} /></span>
          {run.activeToolName && (
            <span className="truncate text-[11px] text-zinc-500"><HumanizedText text={run.activeToolName} /></span>
          )}
        </div>
      );
    }
    return <EmptyState variant="inline" text={rw.noTasks} />;
  }

  const sessionTask = tasks.find((task) => task.scope === 'session') || null;
  const backgroundTasks = tasks.filter((task) => task.scope !== 'session');
  const groupedBackgroundTasks = groupBackgroundTasks(backgroundTasks, language === 'en' ? 'en' : 'zh');

  return (
    <div className="space-y-2">
      {sessionTask ? (
        <TaskRecordRow task={sessionTask} run={run} primary showOutputRefs={showOutputRefs} />
      ) : (
        <div className="px-1 py-1 text-[11px] text-zinc-600">
          {rw.noTasksInConversation}
        </div>
      )}

      {backgroundTasks.length > 0 && (
        <div className="px-1 py-1">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span
              className="text-[10px] tracking-wide text-zinc-500"
              title={rw.otherTasksHint}
            >
              {rw.backgroundTasks}
            </span>
            <span className="text-[10px] text-zinc-600">{backgroundTasks.length}</span>
          </div>
          <div className="space-y-1.5">
            {groupedBackgroundTasks.slice(0, 3).map(({ task, repeatCount }) => (
              <TaskRecordRow key={task.id} task={task} repeatCount={repeatCount} showOutputRefs={showOutputRefs} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** The words of the team's launch card and progress panel. */
function memberStatusLabel(status: SubagentRunView['status'], t: Translations): string {
  const { states } = t.expert.teamRecord;
  switch (status) {
    case 'running': case 'failed': case 'cancelled': return states[status];
    case 'completed': return t.outcomeWords.completed.badge.label;
    case 'waiting_approval': return t.taskStatusPanels.runWorkbench.statusWaitingApproval;
    case 'blocked': return t.taskStatusPanels.runWorkbench.statusBlocked;
    default: return states.pending;
  }
}

export const SubagentRunRows = ({
  subagents,
  onSelect,
}: {
  subagents: SubagentRunView[];
  /** 传入后成员行可点，点击直达成员视图。调用方负责只传解析得出成员的行。 */
  onSelect?: (agentId: string) => void;
}) => {
  const { t } = useI18n();
  if (subagents.length === 0) return <EmptyState variant="inline" text={t.taskStatusPanels.runWorkbench.noSubagents} />;

  return (
    <div className="space-y-1.5">
      {subagents.map((agent) => {
        const selectable = Boolean(onSelect);
        return (
        <div
          key={agent.id}
          className={`min-w-0 rounded-md bg-black/10 px-2.5 py-2 ${
            selectable ? 'cursor-pointer transition-colors hover:bg-black/20' : ''
          }`}
          data-testid="subagent-run-row"
          data-selectable={selectable || undefined}
          {...(selectable
            ? {
              role: 'button' as const,
              tabIndex: 0,
              onClick: () => onSelect?.(agent.id),
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onSelect?.(agent.id);
              },
            }
            : {})}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className={`text-[10px] ${subagentStatusClass(agent.status)}`}>
              {memberStatusLabel(agent.status, t)}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200">
              {agent.role}
            </span>
            {agent.model && (
              <span
                className="max-w-[120px] shrink truncate rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                title={agent.model}
                data-testid="subagent-model-tag"
              >
                {agent.model}
              </span>
            )}
          </div>
          {(agent.lastOutput || agent.inputSummary) && (
            <div className="mt-1 truncate text-[11px] text-zinc-500">
              {agent.lastOutput || agent.inputSummary}
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
};

const TaskRecordRow = ({
  task,
  run,
  repeatCount = 1,
  showOutputRefs = true,
}: {
  task: TaskRecord;
  run?: RunUiState | null;
  primary?: boolean;
  repeatCount?: number;
  showOutputRefs?: boolean;
}) => {
  const { t, language } = useI18n();
  const rail = deriveTaskRailView(task, run, language === 'en' ? 'en' : 'zh');
  const waitingApproval = rail.status === 'in_progress' && task.waitingApproval;
  const statusLabel = task.cronIncomplete
    ? t.cronCenter.incompleteBadge
    : getTaskStatusLabel(rail.status, t, rail.failed, task.outcomeKey, waitingApproval);
  const dependencySummary = dependencySummaryLabel(rail.dependencySummary, t);
  const rw = t.taskStatusPanels.runWorkbench;
  const detailLabel = task.status === 'blocked' || task.status === 'cancelled' || task.failed
    ? rw.reason
    : task.status === 'needs_decision' || task.status === 'user_action'
      ? rw.reason
      : task.status === 'completed'
        ? rw.result
        : rw.currentAction;
  // 与 run 卡同口径（ADR-050 / FB-746）：失败原因被判定成 raw 日志清洗掉时，
  // 退回 taskBlockedReason[category] 类别文案，行上永不出现报错原文。
  const currentActionCopy = rail.currentAction
    ?? (rail.currentActionCategory ? t.taskPanel.taskBlockedReason[rail.currentActionCategory] : null);
  const detailCopy = currentActionCopy
    ? rw.detailLine.replace('{label}', detailLabel).replace('{value}', () => currentActionCopy)
    : null;
  const [rawErrorOpen, setRawErrorOpen] = useState(false);

  return (
    <div
      className="min-w-0 px-1 py-1"
      data-testid="task-record-row"
      data-task-status={rail.status}
    >
      {rail.mode === 'checklist' ? (
        <TaskChecklistHeader rail={rail} statusLabel={statusLabel} />
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-wide text-zinc-500">{getTaskScopeLabel(task.scope, t)}</span>
          <span
            className={`inline-flex items-center gap-1 text-[10px] ${waitingApproval || task.cronIncomplete ? 'text-badge-warning' : getTaskStatusClass(rail.status)}`}
            data-testid="task-record-status"
            data-task-status={rail.status}
          >
            {waitingApproval && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />}
            {statusLabel}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">{getDisplaySessionTitle(rail.title, language)}</span>
          {repeatCount > 1 && (
            <span
              data-testid="task-record-repeat-count"
              className="shrink-0 text-[10px] tabular-nums text-zinc-500"
            >
              ×{repeatCount}
            </span>
          )}
        </div>
      )}

      {dependencySummary && (
        <div
          className="mt-1 truncate text-[10px] text-zinc-500"
          data-testid="task-dependency-summary"
          title={dependencySummary}
        >
          {dependencySummary}
        </div>
      )}

      {rail.mode === 'checklist' && (
        <div className="mt-1 space-y-1.5">
          {rail.visibleSteps.map((step) => (
            <TaskRailStepRow key={`${step.originalIndex}:${step.title}`} step={step} />
          ))}
        </div>
      )}

      {/* 结果/原因/当前动作行只挂在非 checklist 行（后台任务等）——checklist 会话任务的
          当前动作与「任务」模块进度线的 phase 是同一份内容，不重复（四模块禁止内容重复） */}
      {rail.mode !== 'checklist' && detailCopy && (
        <div className="mt-1 break-words text-[11px] text-zinc-500" title={humanizeInternalText(detailCopy, language).text}><HumanizedText text={detailCopy} /></div>
      )}

      {/* 后台任务失败：原因下面给一句下一步；原始报错默认不渲染，点开才出现 */}
      {rail.mode !== 'checklist' && (task.failureNextStep || task.failureCategory) && (
        <div className="mt-1 text-[11px] text-zinc-400" data-testid="task-record-next-step">
          {t.backgroundPanel.failureNextStepLine.replace(
            '{step}',
            () => task.failureNextStep ?? t.backgroundPanel.failureNextStep[task.failureCategory ?? 'unknown'],
          )}
        </div>
      )}
      {rail.mode !== 'checklist' && task.outcomeKey === 'delete-incomplete' && task.sourceThreadId && task.ledgerTaskId && (
        <DeleteIncompleteActions
          key={task.completedAt}
          sessionId={task.sourceThreadId}
          attemptId={task.ledgerTaskId}
          endedAt={task.completedAt}
          leftoverPaths={task.leftoverPaths}
        />
      )}
      {rail.mode !== 'checklist' && task.failureDetail && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-1 mt-0.5 !rounded !px-1 !py-0.5 text-[11px]"
            aria-expanded={rawErrorOpen}
            data-testid="task-record-raw-error-toggle"
            onClick={() => setRawErrorOpen((open) => !open)}
          >
            {rawErrorOpen ? t.rendererHumanPipe.toolDetails.hideRawError : t.rendererHumanPipe.toolDetails.viewRawError}
          </Button>
          {rawErrorOpen && (
            <pre
              className="mt-1 max-h-48 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border border-zinc-600 bg-zinc-800 p-2 text-[11px] text-zinc-200"
              data-testid="task-record-raw-error"
            >
              {task.failureDetail}
            </pre>
          )}
        </>
      )}

      {showOutputRefs && task.outputRefs && task.outputRefs.length > 0 && (
        <TaskOutputRefRows refs={task.outputRefs} />
      )}
    </div>
  );
};

// 进度计数只在「任务」模块的进度线出现一次（四模块禁止内容重复）——
// checklist 头部不再摆「已完成 x/y」大计数，步骤行自己讲进度。
const TaskChecklistHeader = ({ rail, statusLabel }: { rail: ReturnType<typeof deriveTaskRailView>; statusLabel: string }) => {
  const { language } = useI18n();
  const waitingOnUser = rail.status === 'needs_decision' || rail.status === 'user_action';
  return (
    <div className="flex items-center gap-2">
      <span
        className={waitingOnUser ? `text-[10px] ${getTaskStatusClass(rail.status)}` : 'sr-only'}
        data-testid="task-record-status"
        data-task-status={rail.status}
      >
        {statusLabel}
      </span>
      {waitingOnUser ? (
        <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">{getDisplaySessionTitle(rail.title, language)}</span>
      ) : null}
    </div>
  );
};

function outputRefTone(type: TaskRecordOutputRef['type']): string {
  if (type === 'log') return 'border-badge-info/20 bg-sky-500/10 text-badge-info';
  if (type === 'text' || type === 'report') return 'border-badge-success/20 bg-emerald-500/10 text-badge-success';
  if (type === 'trace' || type === 'replay') return 'border-badge-accent/20 bg-violet-500/10 text-badge-accent';
  return 'border-white/[0.08] bg-white/[0.03] text-zinc-400';
}

function outputRefBadgeLabel(type: TaskRecordOutputRef['type'], t: Translations): string {
  const rw = t.taskStatusPanels.runWorkbench;
  if (type === 'log') return rw.log;
  if (type === 'text') return rw.output;
  if (type === 'report') return rw.report;
  if (type === 'trace') return 'Trace';
  if (type === 'replay') return 'Replay';
  if (type === 'url') return rw.link;
  return rw.artifact;
}

const TaskOutputRefRows = ({ refs }: { refs: TaskRecordOutputRef[] }) => {
  return (
  <div className="mt-1.5 space-y-1" data-testid="task-output-refs">
    {refs.map((ref) => (
      <TaskOutputRefRow key={ref.id} outputRef={ref} />
    ))}
  </div>
  );
};

type LogReadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; content: string; truncated: boolean; size: number }
  | { status: 'error' };

const TaskOutputRefRow = ({ outputRef: ref }: { outputRef: TaskRecordOutputRef }) => {
  const { t } = useI18n();
  const rw = t.taskStatusPanels.runWorkbench;
  const [expanded, setExpanded] = useState(false);
  const [logState, setLogState] = useState<LogReadState>({ status: 'idle' });
  const canReadLog = ref.type === 'log' && Boolean(ref.taskId);

  const loadLog = async (): Promise<void> => {
    if (!ref.taskId) return;
    setLogState({ status: 'loading' });
    try {
      const response = await typedInvokeDomain(BackgroundTaskSchemas.READ_TASK_LOG, {
        action: 'readTaskLog',
        payload: { taskId: ref.taskId, refId: ref.id },
      });
      if (!response.success) {
        setLogState({ status: 'error' });
        return;
      }
      setLogState({ status: 'loaded', ...response.data });
    } catch {
      setLogState({ status: 'error' });
    }
  };

  const toggleLog = (): void => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (logState.status === 'idle') void loadLog();
  };

  return (
    <div
      className="min-w-0 rounded bg-surface-subtle px-2 py-1"
      title={ref.type === 'url' ? ref.pathOrUrl || ref.label : formatDisplayPath(ref.pathOrUrl || ref.label)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className={`flex-shrink-0 rounded border px-1.5 py-0.5 text-[9px] ${outputRefTone(ref.type)}`}>
          {outputRefBadgeLabel(ref.type, t)}
        </span>
        <span className="min-w-0 flex-1 truncate text-[10px] text-zinc-300">{ref.label}</span>
        {ref.type === 'log' && ref.size === 0 ? (
          <span
            className="flex-shrink-0 rounded border border-badge-warning/20 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-badge-warning"
            data-testid="task-output-ref-empty"
          >
            {rw.noOutput}
          </span>
        ) : ref.pathOrUrl && (
          <span className="min-w-0 flex-[1.5] truncate text-[10px] text-zinc-600">{ref.pathOrUrl}</span>
        )}
        {canReadLog && (
          <button /* ds-allow:button: 日志展开/收起超小尺寸文本按钮（px-1 py-0.5 text-[10px]），primitive 最小 sm 仍更大 */
            type="button"
            className="flex flex-shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[10px] text-badge-info hover:bg-sky-500/10"
            aria-expanded={expanded}
            onClick={toggleLog}
          >
            {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            {expanded ? rw.hideLog : rw.viewLog}
          </button>
        )}
      </div>

      {canReadLog && expanded && (
        <div className="mt-1.5 pt-1.5" data-testid="task-log-viewer">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[9px] text-zinc-600">
              {logState.status === 'loaded' && logState.truncated ? rw.logTruncated : ''}
            </span>
            <button /* ds-allow:button: 日志刷新超小尺寸文本按钮（px-1 py-0.5 text-[9px]），primitive 最小 sm 仍更大 */
              type="button"
              className="flex items-center gap-1 rounded px-1 py-0.5 text-[9px] text-zinc-400 hover:bg-white/[0.05] disabled:opacity-50"
              disabled={logState.status === 'loading'}
              onClick={() => void loadLog()}
            >
              <RefreshCw className={`h-2.5 w-2.5 ${logState.status === 'loading' ? 'animate-spin' : ''}`} />
              {rw.refreshLog}
            </button>
          </div>
          {logState.status === 'loading' && (
            <div className="text-[10px] text-zinc-500">{rw.loadingLog}</div>
          )}
          {logState.status === 'error' && (
            <div className="text-[10px] text-badge-danger" role="alert">{rw.logLoadFailed}</div>
          )}
          {logState.status === 'loaded' && (logState.content.length === 0 ? (
            <div className="text-[10px] text-badge-warning">{rw.noOutput}</div>
          ) : (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 font-mono text-[10px] text-zinc-300">
              {logState.content}
            </pre>
          ))}
        </div>
      )}
    </div>
  );
};

const TaskRailStepRow = ({ step, muted = false }: { step: TaskRailStepView; muted?: boolean }) => {
  const { t } = useI18n();
  const openWorkbenchTab = useAppStore((state) => state.openWorkbenchTab);
  const targetLogsTurn = useRightPanelTabsStore((state) => state.targetLogsTurn);
  const blockedByTitles = step.blockedByTitles?.length
    ? joinDependencyTitles(step.blockedByTitles, t)
    : null;
  const blockedTaskTitles = step.blockedTaskTitles?.length
    ? joinDependencyTitles(step.blockedTaskTitles, t)
    : null;
  const waitingHint = step.blockedByTitles?.length
    ? formatTemplate(t.taskPanel.taskDependencyWaiting, { tasks: blockedByTitles ?? '' })
    : null;
  const unlocksHint = step.blockedTaskTitles?.length
    ? formatTemplate(t.taskPanel.taskDependencyUnlocks, { tasks: blockedTaskTitles ?? '' })
    : null;
  // 卡住原因（ADR-050）：优先用 agent 写的人话，它被判定成 raw 日志时退回类别文案。
  // 无论哪条路径，非程序员看到的都不是报错原文。
  const stuckHint = step.blockedReasonCategory
    ? step.blockedReason || t.taskPanel.taskBlockedReason[step.blockedReasonCategory]
    : step.blockedReason || null;

  return (
    <div
      className={`grid min-w-0 grid-cols-[20px_24px_minmax(0,1fr)] items-center gap-2 ${muted ? 'opacity-60' : ''}`}
      data-testid="task-rail-step"
      data-task-status={step.status}
    >
      <span className="flex h-4 w-4 items-center justify-center" title={getTaskStatusLabel(step.status, t)}>
        {step.status === 'completed' ? (
          <CheckCircle2 className="h-4 w-4 fill-zinc-200 text-zinc-950" />
        ) : step.status === 'in_progress' ? (
          <Loader2 className="h-4 w-4 animate-spin text-zinc-300" />
        ) : step.status === 'blocked' ? (
          <AlertTriangle className="h-3.5 w-3.5 text-badge-danger" />
        ) : step.status === 'needs_decision' ? (
          <HelpCircle className="h-3.5 w-3.5 text-badge-warning" />
        ) : step.status === 'user_action' ? (
          <UserRound className="h-3.5 w-3.5 text-badge-warning" />
        ) : step.status === 'cancelled' ? (
          <XCircle className="h-4 w-4 text-zinc-500" />
        ) : (
          <Circle className="h-4 w-4 text-zinc-500" />
        )}
      </span>
      <span className="text-right text-xs tabular-nums text-zinc-500">{step.originalIndex + 1}.</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`truncate text-[13px] leading-5 ${
          step.status === 'completed'
            ? 'text-zinc-500 line-through decoration-zinc-500/80'
            : step.status === 'cancelled'
              ? 'text-zinc-600 line-through decoration-zinc-600/80'
              : 'text-zinc-200'
        }`}>
          <HumanizedText text={step.title} />
        </span>
        {stuckHint && (
          <span
            className={
              step.status === 'needs_decision' || step.status === 'user_action'
                ? 'min-w-0 flex-shrink truncate rounded border border-badge-warning/20 bg-amber-400/5 px-1 py-0.5 text-[10px] text-badge-warning/85'
                : 'min-w-0 flex-shrink truncate rounded border border-badge-danger/20 bg-red-400/5 px-1 py-0.5 text-[10px] text-badge-danger/85'
            }
            data-testid="task-rail-step-blocked-reason"
            title={stuckHint}
          >
            {stuckHint}
          </span>
        )}
        {waitingHint && (
          <span
            className="min-w-0 flex-shrink truncate rounded border border-badge-warning/15 bg-amber-400/5 px-1 py-0.5 text-[10px] text-badge-warning/80"
            title={waitingHint}
          >
            {waitingHint}
          </span>
        )}
        {unlocksHint && (
          <span
            className="min-w-0 flex-shrink truncate rounded border border-badge-info/15 bg-sky-400/5 px-1 py-0.5 text-[10px] text-badge-info/75"
            title={unlocksHint}
          >
            {unlocksHint}
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={`view-step-process-${step.originalIndex + 1}`}
          className="ml-auto shrink-0 !rounded !px-1 !py-0 text-[10px] !text-badge-info hover:!bg-sky-500/10"
          onClick={() => {
            targetLogsTurn(step.originalIndex + 1);
            openWorkbenchTab('logs', { source: 'user' });
          }}
        >
          {t.sessionInspector.viewProcess}
        </Button>
      </div>
    </div>
  );
};

function memoryActionLabel(action: MemoryActivityEvent['action']): string {
  if (action === 'created') return 'created';
  if (action === 'updated') return 'updated';
  if (action === 'deleted') return 'deleted';
  return 'used';
}

function memoryActionClass(action: MemoryActivityEvent['action']): string {
  if (action === 'created') return 'border-badge-success/20 bg-emerald-500/10 text-badge-success';
  if (action === 'updated') return 'border-badge-info/20 bg-sky-500/10 text-badge-info';
  if (action === 'deleted') return 'border-red-500/20 bg-red-500/10 text-badge-danger';
  return 'border-badge-accent/20 bg-violet-500/10 text-badge-accent';
}

interface MemoryActivitySummaryProps {
  activities: MemoryActivityEvent[];
  onOpenActivity?: (activity: MemoryActivityEvent) => void;
}

export const MemoryActivitySummary = ({ activities, onOpenActivity }: MemoryActivitySummaryProps) => {
  const { t } = useI18n();
  if (activities.length === 0) return <EmptyState variant="inline" text={t.taskStatusPanels.runWorkbench.noMemoryActivity} />;

  return (
    <div className="space-y-1.5">
      {activities.map((activity) => {
        const content = (
          <>
            <Brain className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-badge-accent" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] ${memoryActionClass(activity.action)}`}>
                  {memoryActionLabel(activity.action)}
                </span>
                {activity.confidence !== undefined && (
                  <span className="text-[10px] text-zinc-600">{Math.round(activity.confidence * 100)}%</span>
                )}
              </div>
              <div className="truncate text-xs text-zinc-200">{activity.title}</div>
              <div className="truncate text-[11px] text-zinc-500">{activity.reason}</div>
              {activity.sourceSessionId && (
                <div className="truncate text-[11px] text-zinc-600"><HumanizedText text={activity.sourceSessionId} /></div>
              )}
              {(activity.filename || activity.targetPath) && (
                <div className="truncate text-[11px] text-zinc-600">{activity.filename || activity.targetPath}</div>
              )}
            </div>
            {onOpenActivity && (
              <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-zinc-600 group-hover:text-badge-accent" />
            )}
          </>
        );
        const className = `group flex w-full items-start gap-2 rounded-md bg-black/10 px-2.5 py-2 text-left ${
          onOpenActivity ? 'hover:bg-violet-500/10 focus:outline-hidden' : ''
        }`;

        return onOpenActivity ? (
          <button
            key={`${activity.runId}-${activity.memoryId}-${activity.action}`}
            type="button"
            data-testid="memory-activity-row"
            onClick={() => onOpenActivity(activity)}
            className={className}
            title={t.taskStatusPanels.runWorkbench.openMemoryDetails}
          >
            {content}
          </button>
        ) : (
          <div
            key={`${activity.runId}-${activity.memoryId}-${activity.action}`}
            data-testid="memory-activity-row"
            className={className}
          >
            {content}
          </div>
        );
      })}
    </div>
  );
};
