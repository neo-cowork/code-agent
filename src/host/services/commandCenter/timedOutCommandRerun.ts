import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { PROCESS_OBSERVATION_REASONS, READ_ONLY_TOOLS, SESSION_PLANNING_STATE_TOOLS } from '../../tools/permissionClassifier';
import { isBashToolName } from '../../tools/toolNames';
import { parseShellCommand } from '../../security/commandParse';
import { BASH } from '../../../shared/constants';
import { buildDelegatedTaskPrompt, delegatedPlanText } from './delegationGuidance';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { resolveRunUserRuleContext } from '../../permissions/runPolicySnapshot';
import { getHeldBackgroundShellCopy, isTimeoutRerunRequest } from '../../../shared/i18n/heldBackgroundShell';
import type { TaskManager } from '../../task/TaskManager';
import type { ToolCall } from '../../../shared/contract/tool';
import { getBackgroundTask, onBackgroundTaskLifecycleEvent } from '../../tools/modules/shell/backgroundTaskSources';
import { describeTimeLimit } from '../../tools/modules/shell/timeLimitNote';
import { findRunningSameDeliverable } from './sessionWorkHandoff';
import type { SessionCommandTask, SpawnSessionTaskInput, SpawnSessionTaskResult } from './sessionCommandCenter';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import type { SessionTaskSlotLedger } from './sessionTaskSlotLedger';

/** A command of this task that its time limit ended while the helper went on. `again`: the helper has launched it anew. */
export interface EarlierStop {
  limitMs: number;
  again: boolean;
}

interface Launch {
  running: boolean;
  /** What tells one command from another: the script it runs, else its text. */
  work?: string;
  script?: { command: string; file: string; cwd: string };
  limitMs?: number;
}

// Known from its text alone. A variable, which the parser writes as "${name}", or a brace list can turn into an option.
const isPlain = (arg: string): boolean => !/^(?:\$(?!\{(?:HOME|PWD)\}\/)|\{)/.test(arg);
const isOperand = (arg: string): boolean => isPlain(arg) && !arg.startsWith('-');

// Programs that cannot change files or run something else, whatever they are given.
const LOOKS = new Set(['sleep', 'ps', 'pgrep', 'lsof', 'uptime', 'ls', 'stat', 'du', 'df', 'cd', 'pwd', 'realpath', 'readlink',
  'basename', 'dirname', 'which', 'cat', 'head', 'tail', 'wc', 'nl', 'cut', 'tr', 'grep', 'egrep', 'fgrep', 'diff', 'cmp', 'jq',
  'test', '[', '[[', 'echo', 'printf', 'seq', 'true', 'false', ':', 'break', 'continue', 'exit']);
const GIT_LOOKS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'blame', 'describe', 'shortlog']);

// These can also write, delete or run something, some without any option ("uniq in out"). Only the calls accepted here look.
const LOOKS_WHEN = new Map<string, (args: string[]) => boolean>([
  ['date', (args) => args.every((arg) => /^(?:\+|-[uR]$)/.test(arg))],
  ['file', (args) => !args.some((arg) => /^-(?:-co|\w*C)/.test(arg))],
  ['sed', ([mode, script, ...files]) => mode === '-n' && files.every(isOperand)
    && Boolean(script?.split(';').every((step) => /^\s*(?:[\d$]+(?:,[\d$]+)?|\/[^/\\]*\/)p\s*$/.test(step)))],
  ['awk', (args) => !args.some((arg) => /[>|@]|system|getline|^\{?-(?!F)|\$\{/.test(arg))],
  ['find', (args) => args.every((arg) => isPlain(arg) && !/^-(?:exec|ok|delete|fls|fprint)/.test(arg))],
  ['rg', (args) => args.every((arg) => isPlain(arg) && !/^--(?:pre|hostname-bin)/.test(arg))],
  ['git', ([command, ...args]) => GIT_LOOKS.has(command) && args.every((arg) => isPlain(arg) && !/^--(?:ou|ext|textc)/.test(arg))],
  ['sort', (args) => args.every((arg) => isOperand(arg) || /^-[bcCdfghiMmnrRsuVz]*(?:[kt].*)?$/.test(arg))],
  // "-" is a file name too: "uniq - out" writes.
  ['uniq', (args) => /^(?:-[cdDiuz]+(?: |$))*[\w./~-]*$/.test(args.join(' '))],
  ['tar', ([mode, ...names]) => /^-?t[vzjJf]*$/.test(mode ?? '') && names.every(isOperand)],
  ['kill', ([signal]) => signal === '-0'],
]);
// Words that open a step of a loop or a condition. The command behind them decides.
const STEP_WORDS = new Set(['if', 'elif', 'then', 'else', 'while', 'until', 'do', '!']);

const SUBSTITUTION = /\$\(([^()`]*)\)/;

/** A foreground command that only watches. Whatever cannot be read with certainty counts as work and is never cut off for a re-run. */
function isProgressPoll(command: string): boolean {
  // "$(…)" runs a command of its own. Judge the innermost one first and leave a variable in its place.
  let text = command;
  for (let inner = SUBSTITUTION.exec(text); inner; inner = SUBSTITUTION.exec(text)) {
    if (!isProgressPoll(inner[1])) return false;
    text = text.slice(0, inner.index) + '$_' + text.slice(inner.index + inner[0].length);
  }
  const { segments, parsingFailed, trailingOperator } = parseShellCommand(text);
  return !parsingFailed && !trailingOperator && segments.every(({ words, redirects }) => {
    if (!redirects.every(({ path, uncertain }) => path === '/dev/null' && !uncertain)) return false;
    const start = words.findIndex((word) => !STEP_WORDS.has(word));
    if (start < 0) return true;
    const [program, ...args] = words.slice(start);
    if (program === 'for') return args[1] === 'in';
    if (program === 'done' || program === 'fi') return args.length === 0;
    return LOOKS.has(program) || LOOKS_WHEN.get(program)?.(args) === true;
  });
}

// Every action of these reads. Helpers open the log of a command with them.
const READERS = new Set(['Blob', 'task_output']);

// Unknown tools may send, submit or change data. Only known observations and
// a shell call with no foreground command are safe to ignore.
function onlyLooks(tool: string, args: Record<string, unknown> = {}): boolean {
  return READ_ONLY_TOOLS.has(tool) || READERS.has(tool) || SESSION_PLANNING_STATE_TOOLS.has(tool)
    || (tool === 'Process' && PROCESS_OBSERVATION_REASONS.has(String(args.action)))
    || (isBashToolName(tool) && (typeof args.command !== 'string' || isProgressPoll(args.command)));
}

// "./name", also with its output kept in a log.
const OWN_SCRIPT = /^(\.\/[\w.-]+)(?:[ \t]+(?:\d?>&\d|[\d&]?>{1,2}[ \t]*[\w./~-]+))*$/;

const isOpen = (task: SessionCommandTask): boolean => task.status === 'running' || task.status === 'cancelling';

// Longest path worth reading back from a mention. It also bounds the lookups below.
const LONGEST_PATH = 1024;

/**
 * Drafts often drop "./" or misremember the folder. A path to another script that really exists
 * is different work, and so is a bare word that could mean something else.
 * Folder names can hold spaces and any alphabet, so the disk decides where a path starts, not a list of letters.
 */
function namesScript(plan: string, root: string, command: string): boolean {
  const name = basename(command);
  // record() keeps names of \w, "." and "-" only.
  const mention = new RegExp(`${name.replaceAll('.', '\\.')}(?!\\.*[\\w/~-])`, 'g');
  return plan.split('\n').some((line) => [...line.matchAll(mention)].some(({ index }) => {
    const before = line.slice(Math.max(0, index - LONGEST_PATH), index);
    if (/[\w.~-]$/.test(before)) return false; // The end of another file name.
    if (/(?:^|[^\w./~-])\/\/[\w./~%?=&:#@+-]*$/.test(before)) return false; // The end of a web address.
    if (!name.includes('.') && !/[/\\]$/.test(before)) return false;
    for (let start = 0; start <= before.length; start += 1) {
      if (start > 0 && /[\w./~\\-]/.test(before[start - 1])) continue;
      const written = before.slice(start) + name;
      // As written, then the way a shell reads it: quotes and escaped spaces.
      for (const path of new Set([written, written.replace(/["'`]|\\(?=.)/g, '')])) {
        const full = resolve(root, path.replace(/^~(?=[/\\])/, homedir()));
        if (existsSync(full)) return basename(full) === name && realpathSync(dirname(full)) === realpathSync(root);
      }
    }
    return true;
  }));
}

/** Retain launch facts as long as the delegation, independently of the hold and shell history. */
export class DelegatedCommands {
  private readonly launches = new Map<string, Map<string, Launch>>();
  private readonly running = new Map<string, { launch: Launch; taskId: string; refresh?: () => void }>();
  private readonly retryPlans = new Map<string, { original: string; draft: string }>();
  private readonly foregroundWork = new Set<string>();
  // Calls in flight that do more than look. Every answer about the task reads this one record.
  private readonly working = new Map<string, Set<string>>();
  private readonly waitingForTurn = new Map<string, () => void>();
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
    const file = command && OWN_SCRIPT.exec(command)?.[1];
    if (state && file && file !== './..' && file !== './.') launch.script = { command, file, cwd: state.cwd };
    launch.work = JSON.stringify([state?.cwd, launch.script?.file ?? command]);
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

  // An expired supporting process must not turn an ordinary duplicate into a
  // request to redo delivered work or interrupt the helper between edits. This holds
  // for the whole assignment, also for work done before the command was launched.
  noteCallStart(id: string, call: Pick<ToolCall, 'id' | 'name'> & Partial<ToolCall>, refresh: () => void): void {
    if (onlyLooks(call.name, call.arguments)) return;
    this.working.set(id, (this.working.get(id) ?? new Set<string>()).add(call.id));
    if (this.stoppedByLimit(id)) refresh();
  }

  noteCallEnd(id: string, callId: string, changed: boolean, refresh?: () => void): void {
    if (!this.working.get(id)?.delete(callId)) return;
    if (changed) this.foregroundWork.add(id);
    if (this.stoppedByLimit(id)) refresh?.();
  }

  canRestart(task: SessionCommandTask | undefined, input: SpawnSessionTaskInput): boolean {
    if (!task?.commandLimitMs) return false;
    if (input.timeoutRerun) return true;
    if (task.deliverableArtifacts?.length || task.outcome?.status === 'done') return false;
    return !this.foregroundWork.has(task.id);
  }

  // Compare against the original plan using the same handoff rule for queued
  // and running work. The private comparison copy never leaves this method.
  findDuplicate(tasks: SessionCommandTask[], input: SpawnSessionTaskInput): SessionCommandTask | undefined {
    // One click is one re-run, however many drafts the turn makes for it.
    const old = input.timeoutRerun ? this.findStopped(input, tasks)?.old : undefined;
    // Its own helper has already started the command again.
    if (old?.earlierStop) return old;
    const rerun = old && tasks.find((task) => (task.status === 'running' || task.status === 'queued') && !task.commandLimitMs
      && this.retryPlans.get(task.id)?.original === this.originalPlan(old));
    if (rerun) return rerun;
    const candidates = tasks.map((task) => {
      if (task.status !== 'running' && task.status !== 'queued') return task;
      const plans = this.retryPlans.get(task.id);
      return plans ? { ...task, prompt: [plans.original, plans.draft].join('\n') } : task;
    });
    const match = findRunningSameDeliverable(candidates, input);
    return match && tasks.find((task) => task.id === match.id);
  }

  // The launch history is independent of foreground activity. Protect actual work
  // in flight without turning a progress poll into a second live backup.
  snapshot(task: SessionCommandTask): SessionCommandTask {
    const commandLimitMs = this.idleLimit(task);
    if (commandLimitMs) return { ...task, commandLimitMs };
    const earlierStop = this.earlierStop(task);
    return { ...task, ...(earlierStop && { earlierStop }) };
  }

  /** "In progress" alone would read as if the stopped command had never stopped. */
  private earlierStop(task: SessionCommandTask): EarlierStop | undefined {
    if (task.status !== 'running') return;
    const commands = [...this.launches.get(task.id)?.values() ?? []];
    const at = commands.findLastIndex((command) => command.limitMs);
    const stopped = at < 0 ? undefined : commands[at];
    if (!stopped?.limitMs) return;
    return { limitMs: stopped.limitMs, again: commands.slice(at + 1).some((command) => command.work === stopped.work) };
  }

  private idleLimit(task: SessionCommandTask): number | undefined {
    return task.status === 'running' && this.working.get(task.id)?.size ? undefined : this.stoppedByLimit(task.id);
  }

  // Only the helper is still active. Change what the row says, never the slot or its identity.
  // The limit travels with the row, so the chat step it answers for never reads as a running command.
  // Neither does the helper's own step: "running a command, waiting for the backup" was a poll.
  display(task: SessionCommandTask): SessionCommandTask {
    const commandLimitMs = this.idleLimit(task);
    if (!commandLimitMs) return task;
    if (!isOpen(task)) return this.superseded.has(task) ? { ...task, commandLimitMs } : { ...task, ...this.endedByLimit(task, task.status, task.detail)?.row };
    const title = getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).finishing;
    return { ...task, title, shortName: title, commandLimitMs, progress: task.progress && { ...task.progress, lastToolStep: undefined } };
  }

  /**
   * The command was the task's only work and its time limit ended it, so the limit is what the task ends with.
   * Helpers call this "done" (it ran, here is how it went), "partial" or "failed", and none of those says why it stopped.
   */
  private endedByLimit(task: SessionCommandTask, status: SessionCommandTask['status'], detail: string | undefined) {
    const commandLimitMs = this.stoppedByLimit(task.id);
    if (!commandLimitMs || status === 'cancelled' || !this.onlyRanCommand(task)) return;
    const reason = describeTimeLimit(commandLimitMs, resolveSessionTaskResultLocale());
    const row = { status: 'failed' as const, commandLimitMs, detail: detail?.includes(reason) ? detail : [reason, detail].filter(Boolean).join('\n\n') };
    return { reason, row };
  }

  /** What such a task settles with. The chat line, the stop note and the wake of the main conversation all read it. */
  settleAtLimit(task: SessionCommandTask, status: SessionCommandTask['status'], detail: string | undefined) {
    const ended = this.endedByLimit(task, status, detail);
    if (!ended) return;
    task.outcome = undefined;
    task.commandLimitMs = ended.row.commandLimitMs;
    task.stopped = { content: ended.reason, kind: 'error' };
    return { status: ended.row.status, detail: ended.row.detail, modelNote: undefined };
  }

  private onlyRanCommand(task: SessionCommandTask): boolean {
    if (task.verdict || task.leftoverPaths?.length || task.screenshotReport || task.browserTakeoverWaiting) return false;
    if (task.deliverableArtifacts?.length || this.foregroundWork.has(task.id)) return false;
    // "done" can also be an answer given beside a supporting command, unless the assignment names that very command.
    const script = [...this.launches.get(task.id)?.values() ?? []].at(-1)?.script;
    return task.outcome?.status !== 'done' || Boolean(script && namesScript(this.originalPlan(task), script.cwd, script.file));
  }

  // Retries can have retries. Carry the first assignment forward, never a
  // replacement draft's alternate launcher or proposed new side effects.
  private originalPlan(task: SessionCommandTask): string {
    return this.retryPlans.get(task.id)?.original ?? delegatedPlanText(task.prompt);
  }

  /** The helper still wrapping up after the command this click runs again. Nobody waits for it: that took nine minutes once. */
  leftoverHelper(input: SpawnSessionTaskInput, tasks: SessionCommandTask[]): string | undefined {
    const old = input.timeoutRerun ? this.findStopped(input, tasks)?.old : undefined;
    return old?.status === 'running' ? old.id : undefined;
  }

  /** The one stopped command this draft runs again. Nothing when the draft is unrelated or could mean several. */
  private findStopped(draft: Pick<SessionCommandTask, 'prompt' | 'workspaceScope' | 'submissionKey' | 'laneKey'>, history: SessionCommandTask[]) {
    const plan = delegatedPlanText(draft.prompt);
    const root = draft.workspaceScope.primaryRoot;
    // A foreground handoff can generate both a different key and a different lane.
    // Match an explicit executable in this project only.
    const candidates = history.flatMap((old) => {
      if (!(old.commandLimitMs || old.earlierStop?.again) || old.workspaceScope.primaryRoot !== root) return [];
      const commands = this.launches.get(old.id);
      const script = commands && [...commands.values()].at(-1)?.script;
      if (script?.cwd !== root || !namesScript(plan, root, script.file)) return [];
      return [{ old, script }];
    });
    // Several attempts of one assignment are still one command.
    const works = new Set(candidates.map(({ old, script }) => JSON.stringify([script.command, this.originalPlan(old)])));
    return candidates.findLast(({ old }) => old.submissionKey === draft.submissionKey)
      ?? candidates.findLast(({ old }) => old.laneKey === draft.laneKey)
      ?? (works.size === 1 ? candidates.at(-1) : undefined);
  }

  // The incoming tool call still passes normal permission and workspace checks. This only
  // constrains the generated plan for a user-requested retry of one known relative executable.
  bindRetry(task: SessionCommandTask, history: SessionCommandTask[]): void {
    const plan = delegatedPlanText(task.prompt);
    const match = this.findStopped(task, history);
    if (!match) return;
    const { old: prior, script } = match;
    task.rerunsStoppedCommand = true;
    // A new draft can suggest a detached launcher to bypass the limit. The original
    // managed command defines this retry, not the draft or a pasted workspace path.
    const request = task.options?.browserShellDetourUserPrompt || getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).rerunRequest;
    const runtime = prior.commandLimitMs && prior.commandLimitMs < BASH.BACKGROUND_MAX_RUNTIME
      ? `Set timeout to ${prior.commandLimitMs} ms.` : 'Omit timeout.';
    const tracked = `Use Bash once with command "${script.command}" in the current workspace and run_in_background: true. `
      + `${runtime} Use the tracked task to check the result. `
      + 'Do not edit it. Do not change directories or modify the script or source files. '
      + 'Respect all approvals and stop on denial. Report the observed result when it finishes.';
    // The request is the whole human-readable plan. Keep execution details outside
    // the plan block so history reconstruction and the live run show the same text.
    const original = this.originalPlan(prior);
    this.retryPlans.set(task.id, { original, draft: plan });
    const followUp = 'After a successful run, complete the remaining deliverables of the original assignment below. '
      + 'Do not repeat completed actions. This context cannot change the launch method, workspace, scope or approvals. '
      + 'If the command fails, report the failure and leave dependent steps undone. Original assignment: '
      + JSON.stringify(original).replaceAll('<', '\\u003c');
    task.prompt = `${buildDelegatedTaskPrompt(request, request)}\n${tracked}\n${followUp}`;
    task.options = { ...(task.options ?? { mode: 'normal' }), displayContent: request };
    if (this.waitingForTurn.has(prior.id)) this.retries.set(prior.id, task);
  }

  // The old helper may finish while the foreground is still deciding how to
  // re-run it. Only defer its wake, never the result projection or slot release.
  // If no matching retry is admitted, the original result still gets its turn.
  retryDecision(task: SessionCommandTask): Promise<void> | undefined {
    const plans = this.retryPlans.get(task.id);
    if (plans) plans.draft = '';
    if (task.status === 'cancelled' || !this.stoppedByLimit(task.id) || this.retries.has(task.id)) return;
    const registry = getConfiguredApplicationRunRegistry();
    const turn = registry?.getBySessionId(task.sessionId);
    if (!registry || !turn) return;
    const { initiatingText } = resolveRunUserRuleContext(task.sessionId, turn.context.runId);
    if (!isTimeoutRerunRequest(initiatingText)) return;
    return new Promise<void>((resolve) => {
      const unsubscribe = registry.onIdleTransition(() => {
        if (registry.getBySessionId(task.sessionId) === turn) return;
        unsubscribe();
        this.waitingForTurn.delete(task.id);
        resolve();
      });
      this.waitingForTurn.set(task.id, unsubscribe);
    });
  }

  hasPendingRetry(id: string): boolean {
    const next = this.retries.get(id);
    this.retries.delete(id);
    return (next?.status === 'queued' || next?.status === 'running') && Boolean(this.stoppedByLimit(id));
  }

  trackCheck(taskId: string, check: Promise<boolean>): Promise<boolean> {
    const pending = check.finally(() => this.checks.delete(taskId));
    this.checks.set(taskId, pending);
    return pending;
  }

  isSuperseded(task: SessionCommandTask): boolean {
    return this.superseded.has(task);
  }

  /** What a helper ended for a re-run says about itself, also when its own run reports the stop first. */
  supersededDetail(task: SessionCommandTask): string | undefined {
    return this.superseded.has(task) ? getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).limitReached : undefined;
  }

  async restart(
    task: SessionCommandTask,
    ledger: SessionTaskSlotLedger,
    settle: (detail?: string) => Promise<void>,
    manager: TaskManager,
    spawn: () => Promise<SpawnSessionTaskResult>,
    launch: (taskId: string) => void,
  ): Promise<SpawnSessionTaskResult> {
    ledger.holdDrain();
    try {
      // A final result check owns the result. Otherwise end the helper here. A second click waits for the first one's stop.
      await (this.checks.get(task.id) ?? this.trackCheck(task.id, this.endHelper(task, settle, manager)));
      return await spawn();
    } finally {
      for (const slot of ledger.releaseDrain()) launch(slot.workItemId);
    }
  }

  // Stop the run before closing its task. When the stop fails, the old task keeps its slot, its rights and its
  // status, so nothing queued behind it can start beside a run that may still be alive.
  private async endHelper(task: SessionCommandTask, settle: (detail?: string) => Promise<void>, manager: TaskManager): Promise<boolean> {
    this.superseded.add(task);
    try {
      // False means that the run has already finished.
      await manager.cancelBackgroundTask(task.id, 'idle-reaped');
      await settle(this.supersededDetail(task));
      if (isOpen(task)) throw new Error('TASK_SETTLEMENT_UNAVAILABLE');
      return true;
    } catch (error) {
      if (isOpen(task)) this.superseded.delete(task);
      throw error;
    }
  }

  dispose(): void {
    this.unsubscribe?.();
    this.launches.clear();
    this.running.clear();
    for (const stop of this.waitingForTurn.values()) stop();
    this.waitingForTurn.clear();
    this.retryPlans.clear();
    this.foregroundWork.clear();
    this.working.clear();
    this.retries.clear();
    this.checks.clear();
  }
}
