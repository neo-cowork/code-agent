import { isClosedTaskStatus, statusRequiresWaitReason } from '@shared/contract/planning';
import type { RunUiState, TaskRecord } from '../types/runWorkbench';
import { languages, type Language } from '../i18n';
import { TASK_RAIL_COPY } from '../i18n/runWorkbenchCopy';
import { backgroundTaskLabel } from './agentRoleLabel';
import { WAITING_ON_USER_LABELS } from '@shared/i18n/waitingOnUserLabels';

type TaskRailMode = 'simple' | 'checklist';

export interface TaskRailStepView {
  title: string;
  status: TaskRecord['steps'][number]['status'];
  originalIndex: number;
  blockedByTitles?: string[];
  blockedTaskTitles?: string[];
  blockedReason?: string;
  blockedReasonCategory?: TaskRecord['steps'][number]['blockedReasonCategory'];
}

export interface TaskRailDependencySummary {
  waitingCount: number;
  unlockingCount: number;
}

export interface TaskRailView {
  mode: TaskRailMode;
  title: string;
  status: TaskRecord['status'];
  failed?: boolean;
  visibleSteps: TaskRailStepView[];
  completedSteps: TaskRailStepView[];
  hiddenCompletedCount: number;
  hiddenPendingCount: number;
  completed: number;
  total: number;
  taskCount: number;
  dependencySummary?: TaskRailDependencySummary;
  currentAction?: string;
  /** currentAction 被清洗掉时的类别；渲染层用 taskBlockedReason[category] 兜底（ADR-050） */
  currentActionCategory?: TaskRecord['resumeHintCategory'];
}

const UTILITY_STEP_PATTERNS = [
  /^read$/i,
  /^bash$/i,
  /^grep$/i,
  /^search$/i,
  /^工具[:：\s]/,
  /^tool[:：\s]/i,
  /^(读取|读)(文件|代码|目录|仓库|资料|文档)/,
  /^(运行|执行|跑)(命令|脚本|测试|构建)/,
  /^(联网|网络)?搜索(资料|信息|网页)?$/,
  /^调用(工具|接口|MCP)/i,
  /^第\s*\d+\/\d+\s*个工具$/,
  /^(文件读取|文件写入|命令执行|工具调用|搜索)活动$/,
];

const TAUTOLOGICAL_CANCEL_REASON_RE = /^(?:(?:任务)?已取消|(?:任务)?已停止|(?:这个)?后台任务已取消|你停止了这次执行|(?:task\s+)?cancell?ed|(?:task\s+)?stopped|this\s+background\s+task\s+was\s+cancell?ed|background\s+task\s+cancell?ed|you\s+stopped\s+this\s+run)[。.!！\s]*$/iu;

export function isTautologicalCancelReason(reason: string): boolean {
  return TAUTOLOGICAL_CANCEL_REASON_RE.test(reason.trim());
}

function isUtilityStepTitle(title: string): boolean {
  const normalized = title.trim();
  if (!normalized) return true;
  return UTILITY_STEP_PATTERNS.some((pattern) => pattern.test(normalized));
}

function statusLabel(status: TaskRecord['status'], language: Language): string {
  return TASK_RAIL_COPY[language].taskStatus[status] ?? TASK_RAIL_COPY[language].taskStatus.in_progress;
}

function runStatusLabel(run: RunUiState | null | undefined, language: Language): string | null {
  if (!run) return null;
  const copy = TASK_RAIL_COPY[language].runStatus;
  switch (run.status) {
    case 'completed':
      return copy.completed;
    case 'blocked':
      return copy.blocked;
    case 'waiting_approval':
      return WAITING_ON_USER_LABELS[language].approval;
    case 'planning':
      return copy.planning;
    case 'using_tools':
    case 'running':
    case 'verifying':
      return run.phase || copy.inProgress;
    case 'cancelled':
      return copy.cancelled;
    default:
      return run.phase || null;
  }
}

function simpleTitle(title: string, task: TaskRecord, run: RunUiState | null | undefined, language: Language): string {
  // 有明确标题优先显示标题（行内已单独展示状态标签，无需用状态词顶替标题）——
  // 否则终态的后台任务（如"循环 · …"失败）会丢掉名字、只剩"已阻塞/已取消"。
  if (title) return title;
  if (isClosedTaskStatus(task.status) || statusRequiresWaitReason(task.status)) {
    return statusLabel(task.status, language);
  }
  return runStatusLabel(run, language) || statusLabel(task.status, language);
}

function toStepViews(task: TaskRecord): TaskRailStepView[] {
  return task.steps
    .map((step, index) => ({
      title: step.title.trim(),
      status: step.status,
      originalIndex: index,
      blockedByTitles: step.blockedByTitles,
      blockedTaskTitles: step.blockedTaskTitles,
      blockedReason: step.blockedReason,
      blockedReasonCategory: step.blockedReasonCategory,
    }))
    .filter((step) => step.title && !isUtilityStepTitle(step.title));
}

export function deriveTaskRailView(task: TaskRecord, run: RunUiState | null | undefined, language: 'zh' | 'en'): TaskRailView {
  const title = task.displayTitle ?? backgroundTaskLabel(task, languages[language]);
  const taskSteps = toStepViews(task);
  const waitingCount = taskSteps.filter((step) => (step.blockedByTitles?.length ?? 0) > 0).length;
  const unlockingCount = taskSteps.filter((step) => (step.blockedTaskTitles?.length ?? 0) > 0).length;
  const dependencySummary = waitingCount > 0 || unlockingCount > 0
    ? { waitingCount, unlockingCount }
    : undefined;
  const completed = taskSteps.filter((step) => step.status === 'completed').length;
  // 进度分母剔除已取消：取消的子任务不计入任务量，否则进度永远到不了 100%
  const total = taskSteps.filter((step) => step.status !== 'cancelled').length;
  const taskCount = taskSteps.length;
  // checklist（"已完成 N 个任务（共 M 个）"）只对会话内的真计划生效。
  // 后台/定时任务（global/scheduled）的 steps 是状态/时长/输出等元信息，不是子任务，
  // 不能当多任务清单渲染——否则单个后台任务会显示成"已完成 N 个任务（共 M 个）"。
  const isChecklist = task.scope === 'session' && taskSteps.length >= 2;
  const rawAction = task.resumeHint && task.resumeHint !== task.title ? task.resumeHint : undefined;
  const currentAction = rawAction && !(task.status === 'cancelled' && isTautologicalCancelReason(rawAction))
    ? rawAction
    : undefined;
  const currentActionCategory = currentAction ? undefined : task.resumeHintCategory;

  if (!isChecklist) {
    return {
      mode: 'simple',
      title: simpleTitle(title, task, run, language),
      status: task.status,
      failed: task.failed,
      visibleSteps: [],
      completedSteps: [],
      hiddenCompletedCount: 0,
      hiddenPendingCount: 0,
      completed,
      total,
      taskCount,
      dependencySummary,
      currentAction,
      currentActionCategory,
    };
  }

  return {
    mode: 'checklist',
    title: title || runStatusLabel(run, language) || statusLabel(task.status, language),
    status: task.status,
    failed: task.failed,
    visibleSteps: taskSteps,
    completedSteps: [],
    hiddenCompletedCount: 0,
    hiddenPendingCount: 0,
    completed,
    total,
    taskCount,
    dependencySummary,
    currentAction,
    currentActionCategory,
  };
}
