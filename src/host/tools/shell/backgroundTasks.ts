// ============================================================================
// Background Tasks Manager - Manages background shell processes
// ============================================================================

import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { spawnWindowsShell, killProcessTree } from './platformShell';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { getUserConfigDir } from '../../config/configPaths';
import { BASH } from '../../../shared/constants';
import { quote } from 'shell-quote';
import { getLiteralCopyMoveOperands, parseShellCommand } from '../../security/commandParse';
import { omittedRoleText } from '../../security/roleTextScope';
import { createRoleTaskLog, roleTaskOwner, type RoleTaskOwner } from '../../security/roleTaskAccess';
import { getBackgroundTaskUiLanguage } from '../../config/backgroundTaskLocale';
import type { HostUiLocale } from '../../config/hostUiLocale';
import {
  BACKGROUND_COMMAND_TITLE,
  LOCAL_PREVIEW_TASK_TITLE,
  formatBackgroundFileActionTitle,
  isEnglishBackgroundFileActionTitle,
  isForeignBackgroundTaskTitle,
  isReadableShellTaskTitle,
  shellUrlTargetTitle,
} from '../../../shared/backgroundTaskTitle';

// ============================================================================
// Constants
// ============================================================================

const MAX_BACKGROUND_TASKS = 10;
const MAX_BACKGROUND_OUTPUT = 1024 * 1024; // 1MB per task
const TASK_CLEANUP_INTERVAL = 60 * 1000; // 1 minute

// ============================================================================
// Types
// ============================================================================

export interface TaskState {
  taskId: string;
  process: ChildProcess;
  output: string[];
  outputFile: string;
  outputStream?: fs.WriteStream;
  status: 'running' | 'completed' | 'failed';
  startTime: number;
  endTime?: number;
  maxRuntime: number;
  outputSize: number;
  command: string;
  /** Set when an expert started it: who may read the command and its output. */
  roleOwner?: RoleTaskOwner;
  displayCommand?: string;
  displayName?: string;
  exitCode?: number;
  lastReadPosition: number;
  /** 主超时定时器 */
  timeout?: NodeJS.Timeout;
  abortCleanup?: () => void;
  cwd: string;
  sessionId?: string;
  toolCallId?: string;
  ownerAgentId?: string;
  sandboxed?: boolean;
  stoppedByRequest?: boolean;
  stoppedByUser?: boolean;
  /** 被最长运行时间上限终止（区别于用户 Stop 与普通失败） */
  timedOut?: boolean;
  terminalEventEmitted?: boolean;
  onExit?: () => void;
}

export interface TaskInfo {
  taskId: string;
  status: 'running' | 'completed' | 'failed';
  command: string;
  roleOwner?: RoleTaskOwner;
  displayCommand?: string;
  displayName?: string;
  cwd: string;
  sessionId?: string;
  toolCallId?: string;
  ownerAgentId?: string;
  startTime: number;
  endTime?: number;
  duration: number;
  exitCode?: number;
  outputFile: string;
  stoppedByRequest?: boolean;
  stoppedByUser?: boolean;
  timedOut?: boolean;
  maxRuntime?: number;
}

export interface TaskOutput {
  taskId: string;
  status: 'running' | 'completed' | 'failed';
  output: string;
  exitCode?: number;
  duration: number;
}

export interface StartBackgroundTaskOptions {
  sessionId?: string;
  toolCallId?: string;
  ownerAgentId?: string;
  displayCommand?: string;
  displayName?: string;
  env?: NodeJS.ProcessEnv;
  sandboxed?: boolean;
  onExit?: () => void;
  abortSignal?: AbortSignal;
}

export interface AdoptBackgroundTaskOptions extends StartBackgroundTaskOptions {
  bufferedStdout?: string;
  bufferedStderr?: string;
  startedAt?: number;
}

export type BackgroundTaskLifecycleEventType = 'started' | 'completed' | 'failed';

export interface BackgroundTaskLifecycleEvent {
  type: BackgroundTaskLifecycleEventType;
  task: TaskInfo;
}

// ============================================================================
// Task Storage
// ============================================================================

const backgroundTasks: Map<string, TaskState> = new Map();
const backgroundTaskEvents = new EventEmitter();
backgroundTaskEvents.setMaxListeners(50);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function readNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' ? value : null;
}

function isTaskStatus(value: unknown): value is TaskState['status'] {
  return value === 'running' || value === 'completed' || value === 'failed';
}

function normalizeOwnerAgentId(value: string | undefined): string | undefined {
  const ownerAgentId = value?.trim();
  return ownerAgentId && ownerAgentId !== 'primary' ? ownerAgentId : undefined;
}

function parsePersistedTask(value: unknown): PersistedTask | null {
  if (!isRecord(value)) return null;
  const taskId = readString(value, 'taskId');
  const command = readString(value, 'command');
  const cwd = readString(value, 'cwd');
  const startTime = readNumber(value, 'startTime');
  const outputFile = readString(value, 'outputFile');
  const status = value.status;
  if (!taskId || !command || !cwd || startTime === null || !outputFile || !isTaskStatus(status)) {
    return null;
  }
  const ownerAgentId = normalizeOwnerAgentId(readString(value, 'ownerAgentId') ?? undefined);
  return {
    taskId, command, cwd, startTime, outputFile, status,
    ...(ownerAgentId ? { ownerAgentId } : {}),
  };
}

function parsePersistedTasks(value: unknown): PersistedTask[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const task = parsePersistedTask(entry);
    return task ? [task] : [];
  });
}

// ============================================================================
// Directory Management
// ============================================================================

function getTasksDir(): string {
  const tasksDir = path.join(getUserConfigDir(), 'tasks');
  if (!fs.existsSync(tasksDir)) {
    fs.mkdirSync(tasksDir, { recursive: true });
  }
  return tasksDir;
}

function getTaskOutputPath(taskId: string): string {
  return path.join(getTasksDir(), `${taskId}.log`);
}

function toTaskInfo(task: TaskState): TaskInfo {
  return {
    taskId: task.taskId,
    status: task.status,
    command: task.command,
    ...(task.roleOwner ? { roleOwner: task.roleOwner } : {}),
    displayCommand: task.displayCommand,
    displayName: task.displayName,
    cwd: task.cwd,
    sessionId: task.sessionId,
    toolCallId: task.toolCallId,
    ...(task.ownerAgentId ? { ownerAgentId: task.ownerAgentId } : {}),
    startTime: task.startTime,
    endTime: task.endTime,
    duration: (task.endTime || Date.now()) - task.startTime,
    exitCode: task.exitCode,
    outputFile: task.outputFile,
    ...(task.stoppedByRequest ? { stoppedByRequest: true } : {}),
    ...(task.stoppedByUser ? { stoppedByUser: true } : {}),
    ...(task.timedOut ? { timedOut: true, maxRuntime: task.maxRuntime } : {}),
  };
}

function emitTaskLifecycleEvent(type: BackgroundTaskLifecycleEventType, task: TaskState): void {
  // 每个任务最多一条终态事件（进程 close / error / kill 谁先到谁发），否则 CLI TUI 之类
  // 不去重的订阅方会对同一次停止弹两条消息、发两次系统通知。
  if (type === 'completed' || type === 'failed') {
    if (task.terminalEventEmitted) return;
    task.terminalEventEmitted = true;
  }
  backgroundTaskEvents.emit('lifecycle', {
    type,
    task: toTaskInfo(task),
  } satisfies BackgroundTaskLifecycleEvent);
}

function runTaskExitCallback(task: TaskState): void {
  const abortCleanup = task.abortCleanup;
  task.abortCleanup = undefined;
  abortCleanup?.();
  const onExit = task.onExit;
  task.onExit = undefined;
  try {
    onExit?.();
  } catch (error) {
    console.error(`[BackgroundTasks] Task ${task.taskId} exit callback failed:`, error);
  }
}

export function onBackgroundTaskLifecycleEvent(
  listener: (event: BackgroundTaskLifecycleEvent) => void,
): () => void {
  backgroundTaskEvents.on('lifecycle', listener);
  return () => backgroundTaskEvents.off('lifecycle', listener);
}

// ============================================================================
// Task Lifecycle
// ============================================================================

function ensureTaskCapacity(): { success: true } | { success: false; error: string } {
  if (backgroundTasks.size < MAX_BACKGROUND_TASKS) return { success: true };
  const cleaned = cleanupCompletedTasks();
  if (cleaned > 0 || backgroundTasks.size < MAX_BACKGROUND_TASKS) return { success: true };
  return {
    success: false,
    error: `Maximum number of background tasks (${MAX_BACKGROUND_TASKS}) reached. Use the Process tool with action="kill" to terminate some tasks.`,
  };
}

function registerBackgroundTaskProcess(
  proc: ChildProcess,
  command: string,
  cwd: string,
  maxRuntime: number,
  options: AdoptBackgroundTaskOptions,
): { success: boolean; taskId?: string; error?: string; outputFile?: string } {
  const capacity = ensureTaskCapacity();
  if (!capacity.success) return capacity;

  const taskId = uuidv4();
  const roleOwner = roleTaskOwner(options.sessionId);
  const outputFile = roleOwner ? createRoleTaskLog(taskId, roleOwner) : getTaskOutputPath(taskId);
  const outputStream = fs.createWriteStream(outputFile, { flags: 'w' });
  const ownerAgentId = normalizeOwnerAgentId(options.ownerAgentId);
  const taskState: TaskState = {
    taskId,
    process: proc,
    output: [],
    outputFile,
    outputStream,
    status: 'running',
    startTime: options.startedAt ?? Date.now(),
    maxRuntime: Math.min(maxRuntime, BASH.BACKGROUND_MAX_RUNTIME),
    outputSize: 0,
    command,
    ...(roleOwner ? { roleOwner } : {}),
    displayCommand: options.displayCommand,
    displayName: options.displayName,
    lastReadPosition: 0,
    cwd,
    sessionId: options.sessionId,
    toolCallId: options.toolCallId,
    ...(ownerAgentId ? { ownerAgentId } : {}),
    sandboxed: options.sandboxed,
    onExit: options.onExit,
  };

  const appendOutput = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
    const data = chunk.toString();
    const text = stream === 'stderr' ? `[stderr] ${data}` : data;
    taskState.outputSize += text.length;
    // kill 会先 end() 日志流；进程树退出前仍可能有输出到达，写已结束的流会抛 write-after-end。
    if (taskState.outputStream && !taskState.outputStream.writableEnded) taskState.outputStream.write(text);
    if (taskState.outputSize < MAX_BACKGROUND_OUTPUT) {
      taskState.output.push(text);
    } else if (!taskState.output[taskState.output.length - 1]?.includes('[Output limit reached]')) {
      taskState.output.push('[Output limit reached - further output written to file only]');
    }
  };

  if (options.bufferedStdout) appendOutput('stdout', options.bufferedStdout);
  if (options.bufferedStderr) appendOutput('stderr', options.bufferedStderr);

  const timeout = setTimeout(() => {
    if (taskState.status === 'running') {
      console.warn(`[BackgroundTasks] Task ${taskId} exceeded max runtime, terminating...`);
      taskState.timedOut = true;
      void killProcessTree(proc, { posixGroupKill: true })
        .then(() => runTaskExitCallback(taskState));
    }
  }, taskState.maxRuntime);
  taskState.timeout = timeout;

  const onStdout = (data: Buffer | string) => appendOutput('stdout', data);
  const onStderr = (data: Buffer | string) => appendOutput('stderr', data);
  const finish = (status: TaskState['status'], code?: number | null) => {
    taskState.status = status;
    taskState.exitCode = code ?? undefined;
    taskState.endTime = Date.now();
    if (taskState.timeout) clearTimeout(taskState.timeout);
    if (taskState.outputStream && !taskState.outputStream.writableEnded) taskState.outputStream.end();
    runTaskExitCallback(taskState);
    emitTaskLifecycleEvent(status === 'completed' ? 'completed' : 'failed', taskState);
  };
  const onClose = (code: number | null) => finish(code === 0 ? 'completed' : 'failed', code);
  const onError = (error: Error) => {
    taskState.status = 'failed';
    taskState.endTime = Date.now();
    appendOutput('stderr', `[error] ${error.message}\n`);
    if (taskState.timeout) clearTimeout(taskState.timeout);
    if (taskState.outputStream && !taskState.outputStream.writableEnded) taskState.outputStream.end();
    runTaskExitCallback(taskState);
    emitTaskLifecycleEvent('failed', taskState);
  };

  proc.stdout?.on('data', onStdout);
  proc.stderr?.on('data', onStderr);
  proc.on('close', onClose);
  proc.on('error', onError);
  if (options.abortSignal) {
    const abortHandler = () => { void killBackgroundTask(taskId); };
    options.abortSignal.addEventListener('abort', abortHandler, { once: true });
    taskState.abortCleanup = () => options.abortSignal?.removeEventListener('abort', abortHandler);
  }

  backgroundTasks.set(taskId, taskState);
  emitTaskLifecycleEvent('started', taskState);
  if (options.abortSignal?.aborted) {
    void killBackgroundTask(taskId);
  }
  return { success: true, taskId, outputFile };
}

const NAME_MAX = 40;
const SETUP_COMMANDS = new Set(['cd', 'export', 'set', 'source', '.', 'echo', 'printf']);

function sandboxCommand(args: string[]): string {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    const flag = args[index++];
    if (flag === '--') break;
    if (['-f', '-p', '-D'].includes(flag)) index++;
  }
  return quote(args.slice(index));
}

function fileActionTitle(command: string, language: HostUiLocale, depth = 0): string {
  if (depth > 4) return '';
  const parsed = parseShellCommand(command);
  if (parsed.parsingFailed) return '';
  const action = parsed.executions.find(({ program }) => !SETUP_COMMANDS.has(path.posix.basename(program.replaceAll('\\', '/'))));
  if (!action) return '';
  const verb = path.posix.basename(action.program.replaceAll('\\', '/'));
  if (verb === 'sandbox-exec') return fileActionTitle(sandboxCommand(action.args), language, depth + 1);
  if (verb !== 'cp' && verb !== 'mv') return '';
  const operands = getLiteralCopyMoveOperands(verb, action.args);
  const [source, destination] = operands.map((operand) => path.posix.basename(operand.replaceAll('\\', '/')));
  if (!source || !destination) return '';
  return formatBackgroundFileActionTitle(verb, source, destination, language, NAME_MAX);
}

function commandTargetTitle(command: string, language: HostUiLocale, depth = 0): string {
  if (depth > 4) return '';
  for (const { program, args } of parseShellCommand(command).executions) {
    const base = path.posix.basename(program.replaceAll('\\', '/'));
    if (SETUP_COMMANDS.has(base)) continue;
    if (base === 'sandbox-exec') return commandTargetTitle(sandboxCommand(args), language, depth + 1);
    if ((/^python[\d.]*$/.test(base) && args[0] === '-m' && args[1] === 'http.server')
      || (base === 'npm' && args[0] === 'run' && /^(?:preview|dev)$/.test(args[1] ?? ''))) {
      return LOCAL_PREVIEW_TASK_TITLE[language];
    }
  }
  return shellUrlTargetTitle(command) ?? '';
}

/**
 * One user-readable name for a background shell/PTY task: the model's Bash `description`
 * when it is short, single-line and in the UI language. Otherwise derive a purpose or short
 * target from the command, then fall back to a generic title in the UI language.
 */
export function resolveBackgroundTaskName(
  description: unknown, command: string, language = getBackgroundTaskUiLanguage(),
): string {
  if (typeof description === 'string') {
    const trimmed = description.trim();
    if (trimmed !== command.trim() && trimmed.length <= 60 && isReadableShellTaskTitle(trimmed)
      && !isForeignBackgroundTaskTitle(trimmed, language)) {
      if (language === 'zh' && isEnglishBackgroundFileActionTitle(trimmed)) {
        return fileActionTitle(command, language) || trimmed;
      }
      return trimmed;
    }
  }
  return fileActionTitle(command, language) || commandTargetTitle(command, language) || BACKGROUND_COMMAND_TITLE[language];
}

/**
 * Start a background task
 */
export function startBackgroundTask(
  command: string,
  cwd: string,
  maxRuntime: number = BASH.BACKGROUND_MAX_RUNTIME,
  options: StartBackgroundTaskOptions = {},
): { success: boolean; taskId?: string; error?: string; outputFile?: string } {
  const capacity = ensureTaskCapacity();
  if (!capacity.success) return capacity;

  // win32 无 bash，走 PowerShell；POSIX 保持 bash -c 原语义
  const proc = process.platform === 'win32'
    ? spawnWindowsShell(command, { cwd, env: options.env ?? { ...process.env } })
    : spawn('bash', ['-c', command], {
        cwd,
        env: options.env ?? { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        // detached: 让 bash 自成进程组，终止时才能整组收树。detached:false 时
        // killProcessTree 只能杀掉 bash 本身——后台任务里跑 e2e 脚本 spawn 出的
        // Playwright worker / Chrome 会全部活下来，这正是 2026-07-30 孤儿 Chrome
        // 事故（90 秒连崩 25 次）的成因。停机属主会显式收树，不靠进程组连坐。
        detached: true,
      });
  return registerBackgroundTaskProcess(proc, command, cwd, maxRuntime, options);
}

export function adoptBackgroundTask(
  proc: ChildProcess,
  command: string,
  cwd: string,
  options: AdoptBackgroundTaskOptions = {},
): { success: boolean; taskId?: string; error?: string; outputFile?: string } {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return { success: false, error: 'The timed-out process has already exited.' };
  }
  return registerBackgroundTaskProcess(proc, command, cwd, BASH.BACKGROUND_MAX_RUNTIME, options);
}

/**
 * Kill a background task.
 *
 * 等到整棵进程树确认退出才返回——「已终止」是对调用方（模型 / 停机属主）的承诺，
 * 发完信号就返回等于撒谎：后台任务里 spawn 出来的子孙进程还活着。
 */
export async function killBackgroundTask(
  taskId: string,
  options: { reason?: 'stop' | 'timeout' | 'user-stop' } = {},
): Promise<{ success: boolean; error?: string; message?: string }> {
  const task = backgroundTasks.get(taskId);
  if (!task) {
    return { success: false, error: `No task found with ID: ${taskId}` };
  }

  try {
    // 入口时已结束的任务（completed / failed）不能被 kill 重新标注，也不发生命周期事件。
    const wasRunning = task.status === 'running';
    // 清理现有定时器
    if (task.timeout) {
      clearTimeout(task.timeout);
    }

    // 超时清扫不是用户/模型的停止请求：不打 stopped 标记，账本仍记 failed。
    if (wasRunning) {
      if (options.reason === 'user-stop' && !task.stoppedByRequest && !task.timedOut) task.stoppedByUser = true;
      if (options.reason === 'timeout') task.timedOut = true;
      else task.stoppedByRequest = true;
    }
    task.outputStream?.end();
    // SIGTERM → 宽限 → SIGKILL → 探到整组消失，全在 killProcessTree 内部。
    await killProcessTree(task.process, { posixGroupKill: true });

    if (wasRunning) {
      task.status = 'failed';
      task.endTime = task.endTime ?? Date.now();
    }
    runTaskExitCallback(task);
    if (wasRunning) emitTaskLifecycleEvent('failed', task);

    return {
      success: true,
      message: `Successfully killed task: ${taskId} (${task.command.substring(0, 50)}${task.command.length > 50 ? '...' : ''})`,
    };
  } catch (err) {
    return { success: false, error: `Failed to kill task: ${err}` };
  }
}

/**
 * Get task output
 */
export async function getTaskOutput(
  taskId: string,
  block: boolean = false,
  timeout: number = 30000
): Promise<TaskOutput | null> {
  const task = backgroundTasks.get(taskId);
  if (!task) return null;

  // If blocking and still running, wait
  if (block && task.status === 'running') {
    const startTime = Date.now();

    while (task.status === 'running' && Date.now() - startTime < timeout) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const output = task.output.join('');
  const duration = (task.endTime || Date.now()) - task.startTime;

  return {
    taskId,
    status: task.status,
    output,
    exitCode: task.exitCode,
    duration,
  };
}

/**
 * Get all background tasks info
 */
export function getAllBackgroundTasks(): TaskInfo[] {
  const result: TaskInfo[] = [];

  for (const [, task] of backgroundTasks) {
    result.push(toTaskInfo(task));
  }

  return result;
}

/**
 * Get a specific background task
 */
export function getBackgroundTask(taskId: string): TaskState | undefined {
  return backgroundTasks.get(taskId);
}

/**
 * Check if a task ID exists
 */
export function isTaskId(taskId: string): boolean {
  return backgroundTasks.has(taskId);
}

// ============================================================================
// Cleanup
// ============================================================================

/**
 * Cleanup completed tasks (remove from memory, keep files)
 * 注意：先收集要删除的 ID，再统一删除，避免迭代中修改 Map
 */
export function cleanupCompletedTasks(): number {
  // 第一步：收集要清理的任务 ID
  const toCleanup: string[] = [];
  for (const [taskId, task] of backgroundTasks) {
    if (task.status !== 'running') {
      toCleanup.push(taskId);
    }
  }

  // 第二步：统一清理
  for (const taskId of toCleanup) {
    const task = backgroundTasks.get(taskId);
    if (task) {
      if (task.timeout) {
        clearTimeout(task.timeout);
      }
      task.outputStream?.end();
      backgroundTasks.delete(taskId);
    }
  }

  return toCleanup.length;
}

/**
 * Cleanup timed out tasks
 */
export function cleanupTimedOutTasks(): void {
  const now = Date.now();

  for (const [taskId, task] of backgroundTasks) {
    if (task.status === 'running' && now - task.startTime > task.maxRuntime) {
      console.warn(`[BackgroundTasks] Task ${taskId} timed out, killing...`);
      // 周期清理定时器回调，没有 await 的位置；killBackgroundTask 内部不 reject。
      void killBackgroundTask(taskId, { reason: 'timeout' });
    }
  }
}

// Start periodic cleanup（捕获 handle + .unref()；停机清理由活停机序列
// webShutdownFinalizers 的 cleanupTimers.stop 条目负责——原先挂的 onShutdown
// 注册表 setupDefaultSignalHandlers 零调用方，挂上去等于没挂，N-SHUTDOWN-DEADLINK 迁走）
const backgroundTasksCleanupTimer = setInterval(() => {
  cleanupTimedOutTasks();
}, TASK_CLEANUP_INTERVAL);
backgroundTasksCleanupTimer.unref();

/** 停机清理：释放周期清理定时器（webShutdownFinalizers 调，幂等）。 */
export function stopBackgroundTaskCleanupTimer(): void {
  clearInterval(backgroundTasksCleanupTimer);
}

// ============================================================================
// Persistence (for recovery after restart)
// ============================================================================

interface PersistedTask {
  taskId: string;
  command: string;
  cwd: string;
  startTime: number;
  outputFile: string;
  status: 'running' | 'completed' | 'failed';
  ownerAgentId?: string;
}

function getPersistenceFile(): string {
  return path.join(getUserConfigDir(), 'background-tasks.json');
}

/**
 * Save running tasks for recovery
 */
export function persistRunningTasks(): void {
  const persistenceFile = getPersistenceFile();
  const tasks: PersistedTask[] = [];

  for (const [, task] of backgroundTasks) {
    if (task.status === 'running') {
      tasks.push({
        taskId: task.taskId,
        command: task.roleOwner ? omittedRoleText(task.command) : task.command,
        cwd: task.cwd,
        startTime: task.startTime,
        outputFile: task.outputFile,
        status: task.status,
        ...(task.ownerAgentId ? { ownerAgentId: task.ownerAgentId } : {}),
      });
    }
  }

  try {
    const dir = path.dirname(persistenceFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(persistenceFile, JSON.stringify(tasks, null, 2));
  } catch (err) {
    console.error('[BackgroundTasks] Failed to persist tasks:', err);
  }
}

/**
 * Load persisted tasks (called on startup)
 * Note: These tasks are marked as 'failed' since the original process is gone
 */
export function loadPersistedTasks(): PersistedTask[] {
  const persistenceFile = getPersistenceFile();
  try {
    if (fs.existsSync(persistenceFile)) {
      const data = fs.readFileSync(persistenceFile, 'utf-8');
      const tasks = parsePersistedTasks(JSON.parse(data) as unknown);

      // Mark all as failed since the process is gone
      return tasks.map((t) => ({ ...t, status: 'failed' as const }));
    }
  } catch (err) {
    console.error('[BackgroundTasks] Failed to load persisted tasks:', err);
  }
  return [];
}

/**
 * Clear persistence file
 */
export function clearPersistedTasks(): void {
  const persistenceFile = getPersistenceFile();
  try {
    if (fs.existsSync(persistenceFile)) {
      fs.unlinkSync(persistenceFile);
    }
  } catch (err) {
    console.error('[BackgroundTasks] Failed to clear persisted tasks:', err);
  }
}

// Persist tasks on process exit
// 注意：beforeExit 可能被多次调用，persistRunningTasks 是同步的所以安全
process.on('beforeExit', persistRunningTasks);

// 只登记「退出时保全状态」，**不夺取进程终止权**。
//
// 这里原本挂的是 SIGINT/SIGTERM 处理器，末尾 `process.exit(0)`。它是模块级代码，
// 在 esbuild 单包里于 `main()` 之前就注册好，于是排在 webServer 自己那个
// `process.on('SIGTERM', shutdown)` 前面——SIGTERM 一到，这里同步 exit(0)，
// webServer 的 shutdown()（durable/devServer 收尾 →
// closeAllDatabaseConnections 做 WAL checkpoint）**一步都跑不到**。
// 2026-08-08 mac Dev 槽真机坐实：正常退出 exitReason=graceful-sigterm、
// waitStatus=exit status: 0（看起来完美），但 -wal 4.1MB / -shm 32KB 原样残留，
// 且 shutdown 的第一行 console.log 从未打印。这正是 2026-07-31 SIGBUS 事故的
// 陈旧 -shm 来源，也让 Rust 侧的 graceful 判定成了假绿。
//
// 改成 'exit' 钩子后：有 shutdown 属主的入口（webServer / cli serve）走完干净关库
// 再 exit(0)，'exit' 触发本函数保全状态；没有属主的入口则由 SIGTERM 默认语义终止
// （这是对的——没人负责收尾时就不该假装收了）。persistRunningTasks 是同步函数，
// 'exit' 钩子里可以直接调。
process.on('exit', () => {
  persistRunningTasks();
  // 清理所有运行中任务的定时器
  for (const task of backgroundTasks.values()) {
    if (task.timeout) clearTimeout(task.timeout);
  }
});
