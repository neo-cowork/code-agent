import { basename } from 'node:path';
import { delegatedPlanText } from './delegationGuidance';
import { getHeldBackgroundShellCopy } from '../../../shared/i18n/heldBackgroundShell';
import type { TaskManager } from '../../task/TaskManager';
import { getBackgroundTask, onBackgroundTaskLifecycleEvent } from '../../tools/modules/shell/backgroundTaskSources';
import type { SessionCommandTask, SpawnSessionTaskResult } from './sessionCommandCenter';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import type { SessionTaskSlotLedger } from './sessionTaskSlotLedger';

interface Launch {
  running: boolean;
  script?: { command: string; cwd: string };
  limitMs?: number;
}

/** Retain launch facts as long as the delegation, independently of the hold and shell history. */
export class DelegatedCommands {
  private readonly launches = new Map<string, Map<string, Launch>>();
  private readonly running = new Map<string, { launch: Launch; taskId: string; refresh?: () => void }>();
  private readonly retries = new Map<string, SessionCommandTask>();
  private readonly checks = new Map<string, Promise<boolean>>();
  private readonly superseded = new WeakSet<SessionCommandTask>();
  private unsubscribe?: () => void;

  record(taskId: string, shellId: string, refresh?: () => void): void {
    const commands = this.launches.get(taskId) ?? new Map<string, Launch>();
    if (commands.has(shellId)) return;
    this.launches.set(taskId, commands);
    this.unsubscribe ??= onBackgroundTaskLifecycleEvent(({ type, task }) => {
      if (type === 'started') return;
      const entry = this.running.get(task.taskId);
      if (!entry) return;
      const { launch } = entry;
      launch.running = false;
      if (task.timedOut) launch.limitMs = task.maxRuntime;
      this.running.delete(task.taskId);
      if (this.stoppedByLimit(entry.taskId)) entry.refresh?.();
    });
    // A short command may already have ended before tool_call_end.
    const state = getBackgroundTask(shellId);
    const launch: Launch = { running: state?.status === 'running' };
    // Bash retains the normalized command separately from the sandbox launcher.
    const command = state?.displayCommand ?? state?.command;
    if (state && command && /^\.\/[\w.-]+$/.test(command) && command !== './..' && command !== './.') {
      launch.script = { command, cwd: state.cwd };
    }
    const previous = this.stoppedByLimit(taskId);
    commands.set(shellId, launch);
    if (launch.running) this.running.set(shellId, { launch, taskId, refresh });
    else if (state?.timedOut) launch.limitMs = state.maxRuntime;
    if (previous !== this.stoppedByLimit(taskId)) refresh?.();
  }

  stoppedByLimit(taskId: string): number | undefined {
    const commands = this.launches.get(taskId);
    if (!commands) return;
    let latest: Launch | undefined;
    for (const command of commands.values()) {
      if (command.running) return;
      latest = command;
    }
    return latest?.limitMs;
  }

  // Only the helper is still active. Change the two display names, never the slot or its identity.
  display(task: SessionCommandTask): SessionCommandTask {
    if (task.status !== 'running' || !this.stoppedByLimit(task.id)) return task;
    const title = getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).finishing;
    return { ...task, title, shortName: title };
  }

  // The incoming tool call still passes normal permission and workspace checks. This only
  // constrains the generated plan for a user-requested retry of one known relative executable.
  bindRetry(task: SessionCommandTask, history: SessionCommandTask[]): void {
    const plan = delegatedPlanText(task.prompt);
    const root = task.workspaceScope.primaryRoot;
    const candidates = history.filter((old) => old.commandLimitMs && old.workspaceScope.primaryRoot === root
      && (old.submissionKey === task.submissionKey || old.laneKey === task.laneKey));
    const prior = candidates.findLast((old) => old.submissionKey === task.submissionKey) ?? candidates.at(-1);
    if (!prior) return;
    const commands = this.launches.get(prior.id);
    const script = commands && [...commands.values()].at(-1)?.script;
    if (script?.cwd !== root || !plan.split(/[^\w./-]+/u).some((part) => part === script.command || part === script.command + '.')) return;
    // A copied absolute workspace prefix can lose a path component. Keep the original
    // constraints, replacing only references to this workspace leaf and this script in it.
    const fixed = plan.replace(/\/(?:[\w.+-]+\/)*[\w.+-]+/gu, (path, at: number) => {
      if (at && /[\w.:/-]/.test(plan[at - 1])) return path;
      if (path.endsWith('/' + basename(root) + script.command.slice(1))) return script.command;
      return basename(path) === basename(root) ? '.' : path;
    });
    const scoped = `${fixed}\nUse only ${script.command} relative to the current workspace. Do not change directories or use an absolute command. Respect all approvals and stop on denial.`;
    const at = task.prompt.lastIndexOf(plan);
    task.prompt = task.prompt.slice(0, at) + scoped + task.prompt.slice(at + plan.length);
    if (task.options) task.options = { ...task.options, displayContent: fixed };
    if (prior.status === 'running' && task.status === 'queued') this.retries.set(prior.id, task);
  }

  hasPendingRetry(id: string): boolean {
    const next = this.retries.get(id);
    this.retries.delete(id);
    return next?.status === 'queued' && Boolean(this.stoppedByLimit(id));
  }

  trackCheck(taskId: string, check: Promise<boolean>): Promise<boolean> {
    const pending = check.finally(() => this.checks.delete(taskId));
    this.checks.set(taskId, pending);
    return pending;
  }

  isSuperseded(task: SessionCommandTask): boolean {
    return this.superseded.has(task);
  }

  async restart(
    task: SessionCommandTask,
    ledger: SessionTaskSlotLedger,
    settle: (detail: string) => Promise<void>,
    manager: TaskManager,
    spawn: () => Promise<SpawnSessionTaskResult>,
    launch: (taskId: string) => void,
  ): Promise<SpawnSessionTaskResult> {
    ledger.holdDrain();
    try {
      const check = this.checks.get(task.id);
      if (check) {
        // The terminal event owns this result. Re-enter admission after its synchronous slot settlement.
        await check;
      } else {
        this.superseded.add(task);
        const settlement = settle(getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).limitReached);
        // A missing run has already finished. Let cancellation errors abort admission.
        if (task.status === 'cancelled') await manager.cancelBackgroundTask(task.id, 'idle-reaped');
        await settlement;
        if (task.status === 'running' || task.status === 'cancelling') throw new Error('TASK_SETTLEMENT_UNAVAILABLE');
      }
      return await spawn();
    } finally {
      for (const slot of ledger.releaseDrain()) launch(slot.workItemId);
    }
  }

  dispose(): void {
    this.unsubscribe?.();
    this.launches.clear();
    this.running.clear();
    this.retries.clear();
    this.checks.clear();
  }
}
