// ============================================================================
// Background Task Types - shared contract for main-side task ledgers
// ============================================================================

import type { SessionTaskDeliveryFailure } from '../constants/sessionCommandCenter';
import type { SwarmAgentContextSnapshot } from './swarm';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'stalled'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'paused'
  | 'expired'
  | 'orphaned';

export type TaskSource = string;

export type TaskEventType = string;

export type TaskNotificationType =
  | 'task_created'
  | 'task_updated'
  | 'task_completed'
  | 'task_failed'
  | 'task_cancelled'
  | 'output_added'
  | 'custom';

export type TaskOutputRefType =
  | 'artifact'
  | 'file'
  | 'log'
  | 'report'
  | 'preview'
  | 'replay'
  | 'session'
  | 'url'
  | 'trace'
  | 'text'
  | 'other';

export type TaskMetadata = Record<string, unknown>;

export interface TaskEvent {
  id: string;
  taskId: string;
  type: TaskEventType;
  status?: TaskStatus;
  message?: string;
  timestamp: number;
  data?: unknown;
  metadata?: TaskMetadata;
}

export interface TaskOutputRef {
  id: string;
  taskId: string;
  type: TaskOutputRefType;
  label?: string;
  uri?: string;
  path?: string;
  mimeType?: string;
  size?: number;
  createdAt: number;
  metadata?: TaskMetadata;
}

/** 委派任务的助手在最终回复开头自报的结局（done 全做成 / partial 只做了一部分 / failed 没做成）。 */
export interface TaskOutcome {
  status: 'done' | 'partial' | 'failed';
  /** 助手自写的一句原因：只进展开详情，折叠面不显示。 */
  reason?: string;
}

export interface TaskFailure {
  message: string;
  reason?: string;
  exitCode?: number;
  category?: string;
  /** 助手自报 failed / partial 时的结构化结局；各界面据它判「没做完」，不看文字。 */
  outcome?: TaskOutcome;
  /** 宿主的终态判决（等不到批准 / 工具连续出错）：折叠那一句由它决定，排在助手自报的通用句前面。 */
  verdict?: SessionTaskDeliveryFailure;
}

export interface LastToolStep {
  tool: string;
  toolIndex?: number;
  toolTotal?: number;
  target?: string;
  action?: string;
  /** Bash 的 arguments.description；渲染端过滤（usableBashDescription）后才上屏，不是 shortDescription。 */
  description?: string;
  /** 产生这一步的工具调用 id（task_progress 在 prepare 阶段带来）；notRun/failed 只按它精确落标。 */
  callId?: string;
  /** 该调用从未执行（被拒/封存）；缺省 = 未知或已执行。 */
  notRun?: boolean;
  /** the call ran and returned success=false; absent = succeeded or unknown. */
  failed?: boolean;
  /** the Bash call ran and returned success=true; absent = pending, failed, notRun, or pre-change record. */
  succeeded?: boolean;
  at: number;
}

/**
 * 终局工具失败（N-MEDIA-GEN-MUSIC-FALLBACK-FU1）：任务收尾后任务行要说清「为什么失败 + 出路」
 * 的那条结构化记录。host 只对准入码表里的 code 写入（见 SessionCommandCenter），
 * 同一工具后续成功即清除；渲染端仅在任务终态把它翻成人话。
 */
export interface LastToolFailure {
  tool: string;
  code: string;
  alternatives?: string;
  at: number;
}

/** 委派任务里每次 Bash 调用的 arguments.description（可能缺）与命令；渲染端过滤后才可上屏。 */
export interface BashStep {
  description?: string;
  command: string;
  /** 工具调用 id；结果到达时按它精确标 notRun / failed / succeeded，绝不按命令文本匹配。 */
  callId?: string;
  /** 该调用从未执行（用户拒绝 / 主机封存）；缺省 = 已执行或未知。 */
  notRun?: boolean;
  /** 该调用执行了但返回 success=false（notRun 优先：没跑过的不算失败）；缺省 = 成功、未执行或未知。 */
  failed?: boolean;
  /** 该调用执行了且返回 success=true；缺省 = 尚未结束、未执行、失败或旧记录。 */
  succeeded?: boolean;
}

export interface TaskProgress {
  current?: number;
  total?: number;
  percent?: number;
  label?: string;
  lastToolStep?: LastToolStep;
  guiDisclosures?: SwarmAgentContextSnapshot['guiDisclosures'];
  /** 按调用序的 Bash 步骤（最近 20 条），任务结束后仍在。 */
  bashSteps?: BashStep[];
  lastToolFailure?: LastToolFailure;
  /** 委派任务内失败的工具调用累计数（不论 code，不随后续成功清零）；缺省 = 无失败记录。 */
  failedToolCalls?: number;
  /** Number of distinct tool calls started in this task. */
  toolSteps?: number;
}

export interface TaskNotification {
  id: string;
  taskId: string;
  sessionId: string;
  type: TaskNotificationType;
  title?: string;
  message: string;
  createdAt: number;
  deliveredAt?: number;
  payload?: unknown;
  metadata?: TaskMetadata;
}

export interface TaskLogReadResult {
  content: string;
  truncated: boolean;
  size: number;
}

export type DeletePrivacyFolder = 'Desktop' | 'Documents' | 'Downloads';

export interface Task {
  id: string;
  kind?: string;
  sessionId?: string;
  parentTurnId?: string;
  toolCallId?: string;
  runId?: string;
  source: TaskSource;
  title: string;
  summary?: string;
  command?: string;
  cwd?: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  progress?: TaskProgress;
  failure?: TaskFailure;
  leftoverPaths?: string[];
  deletePrivacyFolder?: DeletePrivacyFolder;
  /** The run clicked, pressed a key or typed before it stopped: Retry asks the user to check the target first. */
  sentActions?: boolean;
  metadata?: TaskMetadata;
  events: TaskEvent[];
  outputRefs: TaskOutputRef[];
}

export interface UpsertTaskInput {
  id: string;
  kind?: string;
  sessionId?: string;
  parentTurnId?: string;
  toolCallId?: string;
  runId?: string;
  source?: TaskSource;
  title?: string;
  summary?: string;
  command?: string;
  cwd?: string;
  status?: TaskStatus;
  createdAt?: number;
  updatedAt?: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  progress?: TaskProgress;
  failure?: TaskFailure;
  leftoverPaths?: string[];
  deletePrivacyFolder?: DeletePrivacyFolder;
  /** The run clicked, pressed a key or typed before it stopped: Retry asks the user to check the target first. */
  sentActions?: boolean;
  metadata?: TaskMetadata;
}

export interface AppendTaskEventInput {
  id?: string;
  taskId: string;
  type: TaskEventType;
  status?: TaskStatus;
  message?: string;
  timestamp?: number;
  data?: unknown;
  metadata?: TaskMetadata;
}

export interface AddTaskOutputRefInput {
  id?: string;
  taskId: string;
  type: TaskOutputRefType;
  label?: string;
  uri?: string;
  path?: string;
  mimeType?: string;
  size?: number;
  createdAt?: number;
  metadata?: TaskMetadata;
}

export interface QueueTaskNotificationInput {
  id?: string;
  taskId: string;
  sessionId?: string;
  type: TaskNotificationType;
  title?: string;
  message: string;
  createdAt?: number;
  payload?: unknown;
  metadata?: TaskMetadata;
}

export interface ListTasksFilter {
  sessionId?: string;
  status?: TaskStatus | TaskStatus[];
  source?: TaskSource | TaskSource[];
}

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = [
  'completed',
  'failed',
  'cancelled',
  'expired',
  'orphaned',
] as const;

/** 台账列表给「已被用户在专家面板清除」的任务打的 metadata 标记；只有面板据此隐藏行。 */
export const TASK_PANEL_DISMISSED_KEY = 'panelDismissed';

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}
