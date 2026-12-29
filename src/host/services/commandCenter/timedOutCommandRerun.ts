import { getHeldBackgroundShellCopy } from '../../../shared/i18n/heldBackgroundShell';
import type { TaskManager } from '../../task/TaskManager';
import { getBackgroundTask, onBackgroundTaskLifecycleEvent } from '../../tools/modules/shell/backgroundTaskSources';
import type { SessionCommandTask, SpawnSessionTaskResult } from './sessionCommandCenter';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import type { SessionTaskSlotLedger } from './sessionTaskSlotLedger';

interface Launch {
  running: boolean;
  limitMs?: number;
}

/** Retain launch facts as long as the delegation, independently of the hold and shell history. */
export class DelegatedCommands {
  private readonly launches = new Map<string, Map<string, Launch>>();
  private readonly running = new Map<string, Launch>();
  private readonly checks = new Map<string, Promise<boolean>>();
  private readonly superseded = new WeakSet<SessionCommandTask>();
  private unsubscribe?: () => void;

  record(taskId: string, shellId: string): void {
    const commands = this.launches.get(taskId) ?? new Map<string, Launch>();
    if (commands.has(shellId)) return;
    this.launches.set(taskId, commands);
    this.unsubscribe ??= onBackgroundTaskLifecycleEvent(({ type, task }) => {
      if (type === 'started') return;
      const launch = this.running.get(task.taskId);
      if (!launch) return;
      launch.running = false;
      if (task.timedOut) launch.limitMs = task.maxRuntime;
      this.running.delete(task.taskId);
    });
    // A short command may already have ended before tool_call_end.
    const state = getBackgroundTask(shellId);
    const launch: Launch = { running: state?.status === 'running' };
    commands.set(shellId, launch);
    if (launch.running) this.running.set(shellId, launch);
    else if (state?.timedOut) launch.limitMs = state.maxRuntime;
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
    this.checks.clear();
  }
}
