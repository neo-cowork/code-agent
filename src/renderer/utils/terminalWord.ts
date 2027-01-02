// ============================================================================
// 终态词唯一解析器：任务面板 / 后台任务行 / 自动化中心都读这里，再去
// i18n/outcomeWords 取词。各面板不再各自从 status 推一套「已完成/已停止/失败」。
// ============================================================================

import { isSessionTaskUserDeniedDetail } from '@shared/constants/sessionCommandCenter';
import { isUserDeniedStep } from './hostReasonPresentation';
import { resolveRunCancellationOutcomeKey, type OutcomeKey } from '../i18n/outcomeWords';
import type { RunUiState } from '../types/runWorkbench';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_CANCELLED, BACKGROUND_TASK_DELETE_INCOMPLETE } from '@shared/constants';
import { TERMINAL_TASK_STATUSES } from '@shared/contract/backgroundTask';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { isPlanningBookkeepingToolName } from '@shared/utils/planningToolNames';

/** 「已完成」是否被失败步骤推翻：全败 → failed-tool，部分败 → completed-with-warnings。前台 run 与后台行共用。 */
function resolveCompletedKey(steps: ToolStepOutcome | undefined): OutcomeKey {
  if (!steps || steps.failed === 0) return 'completed';
  if (steps.deniedByUser === steps.failed) return 'failed-approval-denied';
  return steps.failed >= steps.total ? 'failed-tool' : 'completed-with-warnings';
}

type ToolStepOutcome = NonNullable<RunUiState['toolStepOutcome']>;

type FinishedToolStep = {
  id?: string;
  name?: string;
  arguments?: unknown;
  success?: boolean;
  /** Host sealed the call before it ran (metadata.skipped, and not metadata.executed). */
  skipped?: boolean;
  deniedByUser?: boolean;
  executed?: boolean;
  /** A step the host handed to a background task (HANDED_OFF_TO_BACKGROUND): that task row's toolCallId. */
  handoffTaskToolCallId?: string;
};

/** Ledger task fields the delegation matching reads (a structural subset of the background `Task`). */
export type DelegationLedgerTask = {
  toolCallId?: string;
  sessionId?: string;
  status: string;
  summary?: string;
  progress?: { lastToolFailure?: unknown; failedToolCalls?: number };
  failure?: { reason?: string };
  metadata?: Record<string, unknown>;
};

const TASK_ENDED: ReadonlySet<string> = new Set(TERMINAL_TASK_STATUSES);

const FILE_PATH_ARG_KEY = /^file_?path$/i;
const AMBIGUOUS_PATH_ARG_KEY = /^path$/i;
const TARGET_ARG_KEY = /^(file_?path|path|url|pattern)$/i;

// A bare `path` argument is a file only for a few tools (image_analyze takes a single-image `path`,
// Read-style external calls pass `path`); every other current schema uses `path` for a directory
// (Glob/Grep/ListDirectory/request_directory/git_worktree), so extensionless names like `src`/`docs`
// must not become file targets for unlisted tools — the extension requirement stays for them.
const FILE_PATH_TOOLS = new Set(['Read', 'image_analyze']);

function targetTokens(args: unknown, stepName?: string): { targets: Set<string>; pathTargets: Set<string> } {
  const targets = new Set<string>();
  const pathTargets = new Set<string>();
  const add = (raw: string): string | null => {
    const value = raw.trim().replace(/\\/g, '/');
    if (!value) return null;
    const parts: string[] = [];
    for (const part of value.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
      else parts.push(part);
    }
    if (!parts.length) return null;
    const target = parts.join('/');
    targets.add(target);
    return target;
  };
  const visit = (value: unknown, key = '') => {
    if (typeof value === 'string') {
      if (TARGET_ARG_KEY.test(key)) {
        const target = add(value);
        if (target !== null && (FILE_PATH_ARG_KEY.test(key)
          || (AMBIGUOUS_PATH_ARG_KEY.test(key) && stepName !== undefined && FILE_PATH_TOOLS.has(stepName)))) {
          pathTargets.add(target);
        }
      }
      if (key === 'command') {
        // Keep quoted paths with spaces; also inspect filenames inside quoted scripts.
        const scan = (command: string) => {
          for (const match of command.matchAll(/"([^"\n]*)"|'([^'\n]*)'|[^\s|&;<>()[\]`'"=]+/g)) {
            const token = match[1] ?? match[2] ?? match[0];
            if (/["']/.test(token)) scan(token);
            else if (token.includes('/') || /\.[\p{L}\p{N}]+$/u.test(token)) add(token);
          }
        };
        // Shared non-file tokens must not link steps: working dirs (cd/pushd), redirection sinks, /dev/*.
        scan(value
          .replace(/\b(?:cd|pushd)\s+(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+)/g, ' ')
          .replace(/\d*[<>]{1,2}&?\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|]+)/g, ' ')
          .replace(/\/dev\/\w+/g, ' '));
      }
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
    } else if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    }
  };
  visit(args);
  return { targets, pathTargets };
}

/** Same file: equal paths, or one is a segment-aligned suffix of the other (a.pdf vs /ws/a.pdf; not src/a/x.ts vs src/b/x.ts). */
function sameTarget(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

// A delegation can only vouch for a concrete file: extensionless targets count only when they came
// from a path-typed argument (file_path/filePath/path); url, pattern and command tokens keep the
// extension requirement so a URL route like /status is never treated as a file.
const TARGET_SCHEME = '[a-z][a-z0-9+.-]+:\\/';
const SCHEME_TARGET = new RegExp(`^${TARGET_SCHEME}`, 'i');
const FILE_LIKE_TARGET = new RegExp(`^(?!${TARGET_SCHEME})(?:.*\\/)?[^/]+\\.[A-Za-z0-9]{1,8}$`, 'i');
const PATH_STOP = /[\s"'`<>()（）「」《》，。、：；,;]/;

// A read verb glued to the file name is a boundary, not a prefix: `读取合同.pdf` names `合同.pdf`.
// Bare `读` is deliberately absent: it heads countless compounds (`读取`/`读完`/`读者`/`读书`…), so a
// glued `读X` cannot be told apart from a `<读-compound>X` name without a dictionary.
const DELEGATE_READ_VERB_SUFFIX = /(?:读取|打开|查看|阅读|分析|总结|解析|提取|审阅)$/;

// Aspect/agent continuations: `打开完X`, `分析了X`, `审阅者X` are verb phrases, not a verb glued
// to a name starting with that character.
const VERB_CONTINUATION = /[完了过着者]/;

// Only ASCII filename characters block the verb, so Chinese prefixes like 请 and 帮我 work.
// ponytail: This also reads 年度总结报告.pdf as 总结 + 报告.pdf. Disambiguation would
// require more context, such as the actual file paths handled by the delegate.
function endsWithBoundaryVerb(text: string, at: number): boolean {
  const verb = DELEGATE_READ_VERB_SUFFIX.exec(text.slice(0, at));
  return verb !== null
    && !/[A-Za-z0-9_.-]/.test(text[verb.index - 1] ?? '')
    && !VERB_CONTINUATION.test(text[at] ?? '');
}

/** Does the delegation prompt name this failed target (file name or path, same-file rules as `sameTarget`)? */
function promptNamesTarget(prompt: string, target: string): boolean {
  const text = prompt.replace(/\\/g, '/');
  const base = target.slice(target.lastIndexOf('/') + 1);
  if (!base) return false;
  for (let at = text.indexOf(base); at !== -1; at = text.indexOf(base, at + 1)) {
    const before = text[at - 1] ?? '';
    const after = text[at + base.length] ?? '';
    const afterNext = text[at + base.length + 1] ?? '';
    if (/[A-Za-z0-9_-]/.test(after) || (after === '.' && /[A-Za-z0-9_]/.test(afterNext))) continue;
    let start = at;
    if (before === '/') {
      while (start > 0 && !PATH_STOP.test(text[start - 1])) start -= 1;
    } else if (/[\p{L}\p{N}_.-]/u.test(before) && !endsWithBoundaryVerb(text, at)) {
      continue; // `备份合同.pdf` must not name `合同.pdf`
    }
    const candidate = text.slice(start, at + base.length).replace(/^\.\//, '');
    if (sameTarget(candidate, target)) return true;
  }
  return false;
}

/**
 * Does the prompt name this file as a file? Same rules as `promptNamesTarget`, except a mention used
 * only as a directory component does not count: `docs/README.md` names the directory `docs`, never a
 * file named `docs` — so a `path` argument that is a directory cannot be vouched for by a subpath.
 */
function promptNamesFile(prompt: string, target: string): boolean {
  if (!promptNamesTarget(prompt, target)) return false;
  const base = target.slice(target.lastIndexOf('/') + 1);
  return promptNamesTarget(prompt.split(`${base}/`).join(' '), target);
}

/** A completed, failure-free ledger task for this delegate_task call: the only thing that can stand in for a retry. */
function completedDelegationPrompt(step: FinishedToolStep, tasks: readonly DelegationLedgerTask[]): string | null {
  if (step.name !== 'delegate_task' || step.success === false || !step.id) return null;
  const prompt = (step.arguments as { prompt?: unknown } | null | undefined)?.prompt;
  if (typeof prompt !== 'string' || !prompt) return null;
  const done = tasks.some((task) =>
    task.toolCallId === step.id && task.status === 'completed'
    && task.failure?.reason !== BACKGROUND_TASK_BROWSER_TAKEOVER
    && !task.progress?.lastToolFailure && !task.progress?.failedToolCalls);
  return done ? prompt : null;
}

/**
 * Finished steps in call order; only failures without a later matching success remain.
 * `tasks` (ledger) lets a later completed `delegate_task` whose prompt names every failed file recover that failure.
 */
export function classifyToolSteps(
  steps: readonly FinishedToolStep[],
  tasks: readonly DelegationLedgerTask[] = [],
): ToolStepOutcome | undefined {
  const workSteps = steps.filter((step) => !isPlanningBookkeepingToolName(step.name));
  const classifiedSteps = workSteps.length > 0 ? workSteps : steps;
  if (!classifiedSteps.length) return undefined;
  const successfulTargets = new Set<string>();
  // Untargeted steps (npm test, List): only an identical later call (same tool + same arguments) is a retry.
  const successfulUntargetedCalls = new Set<string>();
  const delegatedPrompts: string[] = [];
  const callKey = (step: FinishedToolStep) => `${step.name}\u0000${JSON.stringify(step.arguments ?? null)}`;
  let failed = 0;
  let deniedByUser = 0;
  for (let index = classifiedSteps.length - 1; index >= 0; index--) {
    const step = classifiedSteps[index];
    const { targets, pathTargets } = targetTokens(step.arguments, step.name);
    if (step.success !== false) {
      const delegated = completedDelegationPrompt(step, tasks);
      if (delegated) delegatedPrompts.push(delegated);
      for (const target of targets) successfulTargets.add(target);
      if (!targets.size && step.name) successfulUntargetedCalls.add(callKey(step));
    } else if (step.skipped === true && step.executed !== true && !step.deniedByUser) {
      // Sealed before it ran. The deliverable's outcome is the steps that actually ran.
    } else {
      const recovered = targets.size
        ? [...targets].some((target) => [...successfulTargets].some((done) => sameTarget(target, done)))
        : Boolean(step.name && successfulUntargetedCalls.has(callKey(step)));
      const files = [...targets].filter((target) => {
        if (FILE_LIKE_TARGET.test(target)) return true;
        if (!pathTargets.has(target) || SCHEME_TARGET.test(target)) return false;
        const base = target.slice(target.lastIndexOf('/') + 1);
        return base !== '' && base !== '..';
      });
      const delegatedRecovery = !recovered && files.length > 0
        && files.every((file) => delegatedPrompts.some((prompt) => promptNamesFile(prompt, file)));
      if (!recovered && !delegatedRecovery) {
        failed += 1;
        if (step.deniedByUser) deniedByUser += 1;
      }
    }
  }
  if (!workSteps.length && failed === 0) return undefined;
  return { failed, total: classifiedSteps.length, ...(deniedByUser ? { deniedByUser } : {}) };
}

/**
 * The outcome of the work these steps handed to the background (delegate_task call ids, plus the host
 * hand-off id on HANDED_OFF_TO_BACKGROUND steps), once every matching ledger task has ended: a failure
 * beats a cancellation, a delete that left the file behind keeps its own word. Undefined while one is
 * still running, or when none failed or was cancelled.
 */
function delegatedLedgerTasks(
  steps: readonly FinishedToolStep[],
  tasks: readonly DelegationLedgerTask[] = [],
): DelegationLedgerTask[] {
  const callIds = new Set(steps.flatMap((step) => [
    ...(step.name === 'delegate_task' && step.id ? [step.id] : []),
    ...(step.handoffTaskToolCallId ? [step.handoffTaskToolCallId] : []),
  ]));
  return tasks.filter((task) => task.toolCallId !== undefined && callIds.has(task.toolCallId));
}

export function hasPendingDelegatedTask(
  steps: readonly FinishedToolStep[],
  tasks: readonly DelegationLedgerTask[] = [],
): boolean {
  return delegatedLedgerTasks(steps, tasks).some((task) => !TASK_ENDED.has(task.status));
}

export function resolveDelegatedTerminalKey(
  steps: readonly FinishedToolStep[],
  tasks: readonly DelegationLedgerTask[] = [],
): OutcomeKey | undefined {
  const delegated = delegatedLedgerTasks(steps, tasks);
  if (delegated.some((task) => !TASK_ENDED.has(task.status))) return undefined;
  if (delegated.some((task) => task.failure?.reason === BACKGROUND_TASK_DELETE_INCOMPLETE)) return 'delete-incomplete';
  const isTakeover = (task: DelegationLedgerTask) => task.failure?.reason === BACKGROUND_TASK_BROWSER_TAKEOVER;
  const failures = delegated.filter((task) => task.status !== 'completed' && task.status !== 'cancelled' && !isTakeover(task));
  if (failures.length) {
    return failures.every((task) => task.metadata?.commandTimedOut === true) ? 'failed-command-timeout' : 'failed-unknown';
  }
  if (delegated.some(isTakeover)) return 'waiting-user-action';
  const cancelled = delegated.filter((task) => task.status === 'cancelled');
  if (!cancelled.length) return undefined;
  if (cancelled.every((task) => isSessionTaskUserDeniedDetail(task.summary))) return 'failed-approval-denied';
  return 'cancelled-by-user';
}

/** Join stored results to call arguments by id, preserving call order and deduplicating results. */
export function countToolSteps(
  messages: ReadonlyArray<{
    toolCalls?: ReadonlyArray<{
      id?: string; name?: string; arguments?: unknown; _streaming?: boolean;
      result?: { success?: boolean; metadata?: Record<string, unknown> };
    }>;
    toolResults?: ReadonlyArray<{ toolCallId?: string; success?: boolean; metadata?: Record<string, unknown> }>;
  }>,
): ToolStepOutcome | undefined {
  const seal = (metadata?: Record<string, unknown>): Pick<FinishedToolStep, 'skipped' | 'executed' | 'deniedByUser'> => ({
    ...(isUserDeniedStep(metadata) ? { deniedByUser: true } : {}),
    ...(metadata?.skipped === true ? { skipped: true } : {}),
    ...(metadata?.executed === true ? { executed: true } : {}),
  });
  const calls = new Map<string | symbol, FinishedToolStep & { finished?: boolean; streaming?: boolean }>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      const id = call.id ?? Symbol();
      const previous = calls.get(id);
      calls.set(id, {
        ...previous, name: call.name, arguments: call.arguments, streaming: call._streaming,
        ...(call.result ? { finished: true, success: call.result.success, ...seal(call.result.metadata) } : {}),
      });
    }
    for (const result of message.toolResults ?? []) {
      const id = result.toolCallId ?? Symbol();
      calls.set(id, { ...calls.get(id), finished: true, success: result.success, ...seal(result.metadata) });
    }
  }
  return classifyToolSteps([...calls.values()].filter((call) => call.finished && !call.streaming));
}

/** 前台 run → 终态词键；活跃/等确认返回 null（没有终态可说），干净完成返回 'completed'。 */
export function resolveRunTerminalKey(
  run: Pick<RunUiState, 'status' | 'terminalReason' | 'toolStepOutcome'>,
): OutcomeKey | null {
  switch (run.status) {
    case 'cancelled':
      return resolveRunCancellationOutcomeKey(run.terminalReason);
    case 'blocked':
      return 'failed-unknown';
    case 'completed':
      return resolveCompletedKey(run.toolStepOutcome);
    default:
      return null;
  }
}

/** 后台任务行 → 终态词键；running 返回 null。前台会话已被停掉时（taskCancelled）以停止为准。 */
export function resolveBackgroundTerminalKey(
  session: Pick<BackgroundSessionInfo, 'status' | 'completionMessage'>,
  opts: { taskCancelled?: boolean; toolStepOutcome?: ToolStepOutcome } = {},
): OutcomeKey | null {
  const taskCancelled = opts.taskCancelled ?? false;
  if (session.completionMessage === BACKGROUND_TASK_CANCELLED || (taskCancelled && session.status === 'running')) {
    return 'cancelled-by-user';
  }
  if (session.completionMessage === BACKGROUND_TASK_BROWSER_TAKEOVER) return 'waiting-user-action';
  if (session.status === 'failed') return 'failed-unknown';
  if (session.status === 'completed') return resolveCompletedKey(opts.toolStepOutcome);
  return null;
}
