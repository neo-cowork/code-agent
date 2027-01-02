import { statSync } from 'fs';
import { BACKGROUND_COMMAND_TITLE, resolveBackgroundTaskTitle } from '../../shared/backgroundTaskTitle';
import { looksSandboxWrapped } from '../sandbox/wrapperMarkers';
import type {
  Task,
  TaskFailure,
  TaskOutputRef,
  TaskStatus,
} from '../../shared/contract/backgroundTask';
import { isTerminalTaskStatus } from '../../shared/contract/backgroundTask';
import {
  type SessionTaskSlotLocale,
  withAutomationPromptTimeoutHint,
} from '../../shared/i18n/sessionTaskSlot';
import type { BackgroundTaskStore } from './backgroundTaskStore';
import {
  resolveBackgroundTaskName,
  getAllBackgroundTasks,
  getAllPtySessions,
  onBackgroundTaskLifecycleEvent,
  onPtySessionLifecycleEvent,
  type PtySessionInfo,
  type TaskInfo,
} from '../tools/modules/shell/backgroundTaskSources';
import { type BackgroundTaskLedger, getBackgroundTaskLedger } from './backgroundTaskLedger';
import { buildBackgroundTaskRecoveryPlan } from './backgroundTaskRecoveryPlan';
import {
  commandMayAwaitSystemPrompt,
  isLikelyUnansweredMacOsAutomationPrompt,
} from './macosAutomationPrompt';
import { getConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';

type ShellLikeStatus = 'running' | 'completed' | 'failed';

const logger = createLogger('BackgroundTaskSnapshotAdapters');

function getOutputFileSize(outputFile?: string): number | undefined {
  if (!outputFile) return undefined;
  try {
    return statSync(outputFile).size;
  } catch {
    return undefined;
  }
}

function mapShellStatus(status: ShellLikeStatus, stoppedByRequest?: boolean): TaskStatus {
  if (stoppedByRequest) return 'cancelled';
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  return 'running';
}

function buildFailure(
  mappedStatus: TaskStatus,
  exitCode?: number,
): TaskFailure | undefined {
  if (mappedStatus !== 'failed') return undefined;
  return {
    message: exitCode != null
      ? `Process exited with code ${exitCode}`
      : 'Process failed',
    exitCode,
    category: 'command_failed',
    reason: 'shell_command_failed',
  };
}

function upsertOutputRef(ledger: BackgroundTaskLedger, ref: TaskOutputRef): void {
  ledger.addOutputRef({
    id: ref.id,
    taskId: ref.taskId,
    type: ref.type,
    label: ref.label,
    path: ref.path,
    uri: ref.uri,
    mimeType: ref.mimeType,
    size: ref.size,
    createdAt: ref.createdAt,
    metadata: ref.metadata,
  });
}

function persistRunningSnapshotIfAvailable(ledger: BackgroundTaskLedger, task: Task): void {
  if (isTerminalTaskStatus(task.status)) return;
  const store = (ledger as unknown as { store?: BackgroundTaskStore }).store;
  store?.upsertTask(task);
}

function shouldQueueTerminalNotification(previous: Task | null, status: TaskStatus): boolean {
  if (!isTerminalTaskStatus(status)) return false;
  return previous?.status !== status;
}

// Never surface a sandbox-wrapped command line as a task name.
function safeLabel(label: string | undefined, fallback: string): string {
  return label && !looksSandboxWrapped(label) ? label : fallback;
}

function buildTerminalMessage(args: {
  label: string;
  status: TaskStatus;
  durationMs?: number;
  automationPromptLikely?: boolean;
  locale?: SessionTaskSlotLocale;
}): string {
  const duration = args.durationMs != null ? `，耗时 ${formatDuration(args.durationMs)}` : '';
  if (args.status === 'completed') {
    return `${args.label} 已完成${duration}`;
  }
  if (args.status === 'cancelled') {
    return `${args.label} 已停止${duration}`;
  }
  return withAutomationPromptTimeoutHint(
    `${args.label} 失败${duration}`,
    args.locale ?? 'zh',
    args.automationPromptLikely,
  );
}

function queueTerminalNotification(args: {
  ledger: BackgroundTaskLedger;
  previous: Task | null;
  taskId: string;
  sessionId?: string;
  source: 'shell' | 'pty';
  title: string;
  command: string;
  status: TaskStatus;
  durationMs?: number;
  exitCode?: number;
  outputFile?: string;
  automationPromptLikely?: boolean;
  locale?: SessionTaskSlotLocale;
  /** 被最长运行时间上限终止：只给 payload 加结构化字段，不改文案 */
  timedOut?: boolean;
  maxRuntimeMs?: number;
}): void {
  if (!args.sessionId || !shouldQueueTerminalNotification(args.previous, args.status)) {
    return;
  }

  const language = args.locale ?? getAutomationPromptLocale(args.sessionId);
  args.ledger.queueNotification({
    id: `${args.taskId}:terminal:${args.status}`,
    taskId: args.taskId,
    sessionId: args.sessionId,
    type: args.status === 'completed'
      ? 'task_completed'
      : args.status === 'cancelled'
        ? 'task_cancelled'
        : 'task_failed',
    title: args.status === 'completed'
      ? '后台任务完成'
      : args.status === 'cancelled'
        ? '任务已停止'
        : '后台任务失败',
    message: buildTerminalMessage({
      label: resolveBackgroundTaskTitle(args, language, BACKGROUND_COMMAND_TITLE[language]),
      status: args.status,
      durationMs: args.durationMs,
      automationPromptLikely: args.automationPromptLikely,
      locale: args.locale,
    }),
    payload: {
      taskId: args.taskId,
      source: args.source,
      status: args.status,
      label: args.title,
      outputFile: args.outputFile,
      exitCode: args.exitCode,
      durationMs: args.durationMs,
      ...(args.automationPromptLikely ? { automationPromptLikely: true } : {}),
      ...(args.timedOut && args.status === 'failed'
        ? { reason: 'timeout', maxRuntimeMs: args.maxRuntimeMs }
        : {}),
    },
  });
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return '不到 1 秒';
  const seconds = Math.round(durationMs / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (remainingSeconds === 0) return `${minutes} 分钟`;
  return `${minutes} 分 ${remainingSeconds} 秒`;
}

function getAutomationPromptLocale(sessionId?: string): SessionTaskSlotLocale {
  try {
    return getConfigService().getSettings().ui.language;
  } catch (error) {
    logger.warn('Failed to read UI locale for macOS Automation failure hint; using Chinese fallback', {
      reason: 'automation_prompt_locale_read_failed',
      sessionId,
      message: error instanceof Error ? error.message : String(error),
    });
    return 'zh';
  }
}

/** The panel row says why the command ended, the same way the row of its helper does. */
function commandLimitFlag(status: TaskStatus, record: { timedOut?: boolean }): { commandTimedOut?: true } {
  return status === 'failed' && record.timedOut ? { commandTimedOut: true } : {};
}

export function syncShellTaskSnapshotToLedger(
  task: TaskInfo,
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): void {
  const status = mapShellStatus(task.status, task.stoppedByRequest);
  const taskId = `shell:${task.taskId}`;
  const label = resolveBackgroundTaskName(
    safeLabel(task.displayName, ''), task.displayCommand || task.command,
  );
  const previous = ledger.getTask(taskId);
  const recoveryStatus = status === 'running' ? 'running-live' : status;
  const mayAwaitSystemPrompt = commandMayAwaitSystemPrompt(task.displayCommand ?? task.command);
  const automationPromptLikely = isLikelyUnansweredMacOsAutomationPrompt({
    command: task.command,
    status,
    exitCode: task.exitCode,
    outputFile: task.outputFile,
  });
  const locale = automationPromptLikely ? getAutomationPromptLocale(task.sessionId) : undefined;
  ledger.upsertTask({
    id: taskId,
    kind: 'shell',
    sessionId: task.sessionId,
    toolCallId: task.toolCallId,
    source: 'shell',
    title: label,
    summary: task.outputFile,
    command: task.command,
    cwd: task.cwd,
    status,
    createdAt: task.startTime,
    updatedAt: task.endTime ?? Date.now(),
    startedAt: task.startTime,
    completedAt: task.endTime,
    durationMs: task.duration,
    failure: buildFailure(status, task.exitCode),
    metadata: {
      createdBy: 'neo',
      originalTaskId: task.taskId,
      ...(task.ownerAgentId ? { ownerAgentId: task.ownerAgentId } : {}),
      ...(mayAwaitSystemPrompt ? { mayAwaitSystemPrompt: true } : {}),
      exitCode: task.exitCode,
      ...commandLimitFlag(status, task),
      recoveryStatus,
      ...(automationPromptLikely ? { automationPromptLikely: true } : {}),
      recoveryPlan: buildBackgroundTaskRecoveryPlan({
        status,
        recoveryStatus,
        outputFile: task.outputFile,
        exitCode: task.exitCode,
        automationPromptLikely,
        locale,
      }),
    },
  });

  queueTerminalNotification({
    ledger,
    previous,
    taskId,
    sessionId: task.sessionId,
    source: 'shell',
    title: label,
    command: task.displayCommand || task.command,
    status,
    durationMs: task.duration,
    exitCode: task.exitCode,
    outputFile: task.outputFile,
    automationPromptLikely,
    locale,
    timedOut: task.timedOut,
    maxRuntimeMs: task.maxRuntime,
  });

  upsertOutputRef(ledger, {
    id: `${taskId}:log`,
    taskId,
    type: 'log',
    label: 'Shell log',
    path: task.outputFile,
    size: getOutputFileSize(task.outputFile),
    createdAt: task.startTime,
    metadata: {
      originalTaskId: task.taskId,
    },
  });
  const updatedTask = ledger.getTask(taskId);
  if (updatedTask) {
    persistRunningSnapshotIfAvailable(ledger, updatedTask);
  }
}

export function syncShellTaskSnapshotsToLedger(
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): void {
  for (const task of getAllBackgroundTasks()) {
    syncShellTaskSnapshotToLedger(task, ledger);
  }
}

export function syncPtySessionSnapshotToLedger(
  session: PtySessionInfo,
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): void {
  const status = mapShellStatus(session.status, session.stoppedByRequest);
  const taskId = `pty:${session.sessionId}`;
  const rawCommand = [session.command, ...session.args].filter(Boolean).join(' ');
  const command = safeLabel(session.displayCommand?.trim() || rawCommand, `PTY ${session.sessionId.slice(0, 8)}`);
  const label = resolveBackgroundTaskName(safeLabel(session.displayName, ''), session.displayCommand || rawCommand);
  const previous = ledger.getTask(taskId);
  const recoveryStatus = status === 'running' ? 'running-live' : status;
  ledger.upsertTask({
    id: taskId,
    kind: 'pty',
    sessionId: session.ownerSessionId,
    toolCallId: session.toolCallId,
    source: 'pty',
    title: label,
    summary: session.outputFile,
    command,
    cwd: session.cwd,
    status,
    createdAt: session.startTime,
    updatedAt: session.endTime ?? Date.now(),
    startedAt: session.startTime,
    completedAt: session.endTime,
    durationMs: session.duration,
    failure: buildFailure(status, session.exitCode),
    metadata: {
      createdBy: 'neo',
      originalSessionId: session.sessionId,
      exitCode: session.exitCode,
      ...commandLimitFlag(status, session),
      cols: session.cols,
      rows: session.rows,
      recoveryStatus,
      recoveryPlan: buildBackgroundTaskRecoveryPlan({
        status,
        recoveryStatus,
        outputFile: session.outputFile,
        exitCode: session.exitCode,
      }),
    },
  });

  queueTerminalNotification({
    ledger,
    previous,
    taskId,
    sessionId: session.ownerSessionId,
    source: 'pty',
    title: label,
    command,
    status,
    durationMs: session.duration,
    exitCode: session.exitCode,
    outputFile: session.outputFile,
    timedOut: session.timedOut,
    maxRuntimeMs: session.maxRuntime,
  });

  upsertOutputRef(ledger, {
    id: `${taskId}:log`,
    taskId,
    type: 'log',
    label: 'PTY log',
    path: session.outputFile,
    size: getOutputFileSize(session.outputFile),
    createdAt: session.startTime,
    metadata: {
      originalSessionId: session.sessionId,
    },
  });
  const updatedTask = ledger.getTask(taskId);
  if (updatedTask) {
    persistRunningSnapshotIfAvailable(ledger, updatedTask);
  }
}

export function syncPtySessionSnapshotsToLedger(
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): void {
  for (const session of getAllPtySessions()) {
    syncPtySessionSnapshotToLedger(session, ledger);
  }
}

export function syncBackgroundTaskSnapshotsToLedger(
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): void {
  syncShellTaskSnapshotsToLedger(ledger);
  syncPtySessionSnapshotsToLedger(ledger);
}

let detachBackgroundTaskEventAdapters: (() => void) | null = null;

export function installBackgroundTaskEventAdapters(
  ledger: BackgroundTaskLedger = getBackgroundTaskLedger(),
): () => void {
  if (detachBackgroundTaskEventAdapters) {
    return detachBackgroundTaskEventAdapters;
  }

  const detachShell = onBackgroundTaskLifecycleEvent((event) => {
    syncShellTaskSnapshotToLedger(event.task, ledger);
  });
  const detachPty = onPtySessionLifecycleEvent((event) => {
    syncPtySessionSnapshotToLedger(event.session, ledger);
  });

  detachBackgroundTaskEventAdapters = () => {
    detachShell();
    detachPty();
    detachBackgroundTaskEventAdapters = null;
  };

  return detachBackgroundTaskEventAdapters;
}

export function resetBackgroundTaskEventAdaptersForTest(): void {
  detachBackgroundTaskEventAdapters?.();
}
