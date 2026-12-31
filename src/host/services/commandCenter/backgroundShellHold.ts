import { DelegatedCommands } from './timedOutCommandRerun';
import { wasActionExecuted } from './executedTaskActions';
import type { ToolResult } from '../../../shared/contract/tool';
import { MCP_TIMEOUTS, SUBAGENT_COMPLETION_NOTIFICATIONS } from '../../../shared/constants/timeouts';
import { getHeldBackgroundShellCopy } from '../../../shared/i18n/heldBackgroundShell';
import {
  getBackgroundTask,
  onBackgroundTaskLifecycleEvent,
} from '../../tools/modules/shell/backgroundTaskSources';
import { timeLimitNote } from '../../tools/modules/shell/timeLimitNote';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';

/**
 * 委派任务的子 run 用 `Bash run_in_background` 起了后台命令、随后没再调任何工具就结束本轮时，
 * 子 run 的收尾话（「已启动，N 秒后…」）不是结论——结论在命令退出之后才有。
 * 判据是结构信号，不看措辞：子 run 自己起的后台 Bash 仍在跑 + 起它之后再无工具调用。
 * 起后台命令之后又 poll / curl / 读文件，说明子 run 已经在做实质收尾（dev server 形态），不挂起。
 */

export interface BackgroundShellHoldRelease {
  /** 命令退出后的摘要（含输出）；超时则是「仍在运行」说明。 */
  note: string;
  /** true = 命令已退出（note 即最终结果）；false = 到上限仍在运行。 */
  exited: boolean;
  /** Extra launch facts and reporting guidance for the parent model. */
  modelNote?: string;
}

interface Pending {
  shellId: string;
  unsubscribe?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

function readLaunchedShellId(result: ToolResult): string | undefined {
  if (!result.success) return undefined;
  const meta = result.metadata;
  if (meta?.background !== true) return undefined;
  return typeof meta.taskId === 'string' && meta.taskId ? meta.taskId : undefined;
}

function tailOutput(output: string): string {
  // 按字符（code point）截断：按 UTF-16 单元切会把代理对（emoji 等）劈成半个字符
  const chars = Array.from(output.trim());
  const limit = SUBAGENT_COMPLETION_NOTIFICATIONS.INLINE_OUTPUT_LIMIT;
  return chars.length > limit ? `…${chars.slice(-limit).join('')}` : chars.join('');
}

function describeExit(exitCode: number | undefined, completed: boolean, output: string): string {
  // 成功句保持原样。失败不写数字退出码。
  // 同一条笔记会进任务 detail，成员页和账本直接显示 summary / resultMarkdown，
  // 所以这里不能写给模型的指令。原文仍留下，标法和成功分支一样；
  // 别把英文原文写进回复的规则在唤醒提示和 shell 收尾指令里。
  const succeeded = exitCode === 0 || (exitCode === undefined && completed);
  const head = succeeded ? '后台命令已正常结束。' : '后台命令已结束，但没有成功完成。';
  return output ? `${head}输出：${output}` : `${head}没有输出内容。`;
}

function describeTerminalShell(
  shellId: string,
  terminal: { stoppedByUser?: boolean; exitCode?: number } | undefined,
): BackgroundShellHoldRelease {
  const state = getBackgroundTask(shellId);
  const output = tailOutput((state?.output ?? []).join(''));
  const locale = resolveSessionTaskResultLocale();
  const copy = getHeldBackgroundShellCopy(locale);
  const outputNote = output ? `\n${copy.output}\n${output}` : '';
  const limitNote = timeLimitNote(state, locale);
  if (limitNote) return { note: `${limitNote}${outputNote}`, exited: true };
  if (terminal?.stoppedByUser) {
    return {
      note: `${copy.stopped}${outputNote}`,
      exited: true,
      modelNote: `${copy.stoppedFact}\nShell task ID: ${shellId}${outputNote}\n${copy.stoppedGuidance}`,
    };
  }
  return { note: describeExit(state?.exitCode ?? terminal?.exitCode, state?.status === 'completed', output), exited: true };
}

export class BackgroundShellHold {
  readonly commands = new DelegatedCommands();
  /** 每个任务最近一次「起后台命令之后还没有后续工具调用」的 shell id */
  private readonly trailingLaunchByTask = new Map<string, string>();
  private readonly pendingByTask = new Map<string, Pending>();

  noteToolCallEnd(taskId: string, result: ToolResult, refresh?: () => void): void {
    const shellId = readLaunchedShellId(result);
    if (shellId) {
      this.commands.record(taskId, shellId, refresh);
      this.trailingLaunchByTask.set(taskId, shellId);
    } else {
      this.trailingLaunchByTask.delete(taskId);
    }
    this.commands.noteCallEnd(taskId, result.toolCallId, !shellId && wasActionExecuted(result), refresh);
  }

  isHeld(taskId: string): boolean {
    return this.pendingByTask.has(taskId);
  }

  runningModelNote(taskId: string): string | undefined {
    const shellId = this.pendingByTask.get(taskId)?.shellId;
    if (!shellId || getBackgroundTask(shellId)?.status !== 'running') return undefined;
    const copy = getHeldBackgroundShellCopy(resolveSessionTaskResultLocale());
    return `${copy.running}\nShell task ID: ${shellId}`;
  }

  /** 返回 true = 已挂起，onRelease 会在命令退出或到上限时调用一次；false = 应立即收尾。 */
  hold(taskId: string, onRelease: (release: BackgroundShellHoldRelease) => void): boolean {
    const shellId = this.trailingLaunchByTask.get(taskId);
    this.trailingLaunchByTask.delete(taskId);
    if (!shellId) return false;
    const state = getBackgroundTask(shellId);
    if (state?.status !== 'running') {
      if (!state?.stoppedByUser) return false;
      onRelease(describeTerminalShell(shellId, state));
      return true;
    }

    const pending: Pending = { shellId };
    const release = (result: BackgroundShellHoldRelease): void => {
      if (this.pendingByTask.get(taskId) !== pending) return;
      this.drop(taskId);
      onRelease(result);
    };
    pending.unsubscribe = onBackgroundTaskLifecycleEvent((event) => {
      if (event.task.taskId !== shellId || event.type === 'started') return;
      release(describeTerminalShell(shellId, event.task));
    });
    pending.timer = setTimeout(
      () => release({ note: '后台命令仍在运行，结果出来后不会再自动汇报；需要时请再查看它的输出。', exited: false }),
      MCP_TIMEOUTS.IDLE_REAP_TTL,
    );
    this.pendingByTask.set(taskId, pending);
    // 订阅前命令恰好已退出：补一次检查，避免永远等不到事件
    const latest = getBackgroundTask(shellId);
    if (latest?.status !== 'running') release(describeTerminalShell(shellId, latest));
    return true;
  }

  drop(taskId: string): void {
    this.trailingLaunchByTask.delete(taskId);
    const pending = this.pendingByTask.get(taskId);
    if (!pending) return;
    this.pendingByTask.delete(taskId);
    pending.unsubscribe?.();
    if (pending.timer) clearTimeout(pending.timer);
  }

  dispose(): void {
    for (const taskId of [...this.pendingByTask.keys()]) this.drop(taskId);
    this.trailingLaunchByTask.clear();
    this.commands.dispose();
  }
}
