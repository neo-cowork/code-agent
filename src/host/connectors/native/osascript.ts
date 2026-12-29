// ============================================================================
// AppleScript helpers for native macOS office connectors
// ============================================================================

import { execFile, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import { createLogger } from '../../services/infra/logger';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS, AUTOMATION_BUNDLE_IDS } from '../../../shared/constants/envAssist';
import { devAutomationWaitCommand } from '../../services/infra/devFaultLoader';
import { AwaitingAutomationPermission, isAppleEventsDenied } from './appleScriptFailure';
import { didNotStartJustNow, isAnswerPending, isDataAccessPending, noteDidNotStart, noteScriptReturned, readAutomationAnswer } from './passiveAutomation';
import { currentWaitStop } from './waitStop';

const logger = createLogger('AppleScriptDate', { lane: 'mcp' });

const execFileAsync = promisify(execFile);

const MAX_BUFFER = 1024 * 1024 * 10;
const DEFAULT_TIMEOUT = 15_000;

// Keep existing connector/tool imports on the same shared classifier.
export {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  isAppleEventsDenied,
  isAppleScriptFailure,
} from './appleScriptFailure';

/** Written to stderr once the app has answered the first event, so a stopped script shows whether it got past the dialogs. */
const APP_ANSWERED_MARK = 'neo:app-answered';

/**
 * Goes in front of a script while macOS may be asking. The event that waits behind a dialog can still reach the app when
 * the user allows it after the script was stopped, so it must be a harmless read. Reminders also asks about its data,
 * which only reading data brings up. Without the mark, nothing after these lines has run.
 */
function waitForAnswerLines(target: string): string[] {
  const read = target === AUTOMATION_BUNDLE_IDS.reminders ? 'get name of every list' : 'count windows';
  return ['try', `tell application id "${target}" to ${read}`, 'end try', `log "${APP_ANSWERED_MARK}"`];
}

/** Stop ends the wait for a dialog. Once the app has answered, the script may be writing and is left to finish. */
function endWaitOnStop(child: ChildProcess | undefined, stop: AbortSignal): () => void {
  let stderr = '';
  child?.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  const end = () => { if (!stderr.includes(APP_ANSWERED_MARK)) child?.kill(); };
  stop.addEventListener('abort', end, { once: true });
  return () => { stop.removeEventListener('abort', end); };
}

type PendingQuestion = 'automation' | 'data';
const unanswered = new Map<string, { until: number; question: PendingQuestion }>();
const pendingScripts = new Map<string, Set<object>>();

function currentPendingQuestion(target: string): PendingQuestion {
  return isDataAccessPending(target) ? 'data' : 'automation';
}

/** A queued write never launched; report what is blocking the queue only if the dialog is still unanswered. */
export async function isAutomationPromptBlockingQueue(target: string): Promise<boolean> {
  return Boolean(pendingScripts.get(target)?.size || (unanswered.get(target)?.until ?? 0) > Date.now())
    && isAnswerPending(await readAutomationAnswer(target));
}

/**
 * `permissionTarget` (the controlled app's bundle id) opts a connector into the permission-dialog budget: while the
 * automation answer is still pending, the first script shows the system dialog and blocks until the user answers.
 */
export async function runAppleScript(
  lines: string[],
  options?: {
    permissionTarget?: string;
    timeoutMs?: number;
    language?: 'JavaScript';
    argv?: string[];
    signal?: AbortSignal;
    beforeLaunch?: (timeoutMs: number) => number;
  },
): Promise<string> {
  const target = options?.permissionTarget;
  const waitStop = currentWaitStop();
  const lastUnanswered = target !== undefined ? unanswered.get(target) : undefined;
  const justUnanswered = lastUnanswered !== undefined && lastUnanswered.until > Date.now() ? lastUnanswered : undefined;
  const status = target ? await readAutomationAnswer(target) : undefined;
  // The stop may arrive during the preflight above. Do not start a script for it.
  options?.signal?.throwIfAborted();
  waitStop?.throwIfAborted();
  if (justUnanswered && target && isAnswerPending(status) && justUnanswered.question === currentPendingQuestion(target)) {
    throw new AwaitingAutomationPermission();
  }
  if (target && (status === 'granted' || status === 'denied' || (justUnanswered && isAnswerPending(status)))) {
    unanswered.delete(target);
  }
  // -600 means the target is not running, so the answer is unknown until the script launches it.
  const pendingTarget = isAnswerPending(status) || status === 'not_running' ? target : undefined;
  const guarded = pendingTarget !== undefined && !options?.language;
  const args = [...(guarded ? waitForAnswerLines(pendingTarget) : []), ...lines].flatMap((line) => ['-e', line]);
  if (options?.language) args.unshift('-l', options.language);
  if (options?.argv) args.push(...options.argv);
  const alreadyWaited = status === 'not_running' && target !== undefined && didNotStartJustNow(target);
  const requested = pendingTarget && !alreadyWaited ? APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS : (options?.timeoutMs ?? DEFAULT_TIMEOUT);
  const timeoutMs = options?.beforeLaunch?.(requested) ?? requested;
  const [command, commandArgs] = (target && devAutomationWaitCommand(target, timeoutMs)) || ['osascript', args];
  const startedAt = Date.now();
  const pending = pendingTarget ? (pendingScripts.get(pendingTarget) ?? new Set<object>()) : undefined;
  const call = {};
  if (pendingTarget && pending) {
    pending.add(call);
    pendingScripts.set(pendingTarget, pending);
  }
  let unwatchStop: (() => void) | undefined;
  try {
    const running = execFileAsync(command, commandArgs, {
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
      ...(options?.signal && { signal: options.signal }),
    });
    if (guarded && waitStop) unwatchStop = endWaitOnStop(running.child, waitStop);
    const { stdout } = await running;
    if (target) noteScriptReturned(target);
    return stdout.trim();
  } catch (error) {
    const fields = (typeof error === 'object' && error !== null ? error : {}) as {
      killed?: unknown;
      signal?: unknown;
      code?: unknown;
      stderr?: unknown;
    };
    const stderr = typeof fields.stderr === 'string' ? fields.stderr : '';
    const elapsedMs = Date.now() - startedAt;
    const timedOut = fields.code === 'ETIMEDOUT' || (fields.killed === true && elapsedMs >= timeoutMs);
    // Only stderr counts: the error message repeats the whole script, including the user's own text.
    const appAnswered = stderr.includes(APP_ANSWERED_MARK);
    if (guarded && !appAnswered) waitStop?.throwIfAborted();
    // A follow-up lookup must not wait for a dialog again.
    if (target && timedOut && appAnswered) noteScriptReturned(target);
    const awaiting = guarded && timedOut && !appAnswered && !isAppleEventsDenied(stderr)
      && isAnswerPending(await readAutomationAnswer(pendingTarget));
    if (awaiting && pendingTarget) {
      unanswered.set(pendingTarget, {
        until: Date.now() + APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS,
        question: currentPendingQuestion(pendingTarget),
      });
    }
    else if (guarded && timedOut && !appAnswered) noteDidNotStart(pendingTarget);
    logger.warn('AppleScript execution failed', {
      permissionTarget: target,
      timeoutMs,
      elapsedMs,
      reason: awaiting ? 'awaiting_permission' : undefined,
      killed: typeof fields.killed === 'boolean' ? fields.killed : undefined,
      signal: typeof fields.signal === 'string' || fields.signal === null ? fields.signal : undefined,
    });
    throw awaiting ? new AwaitingAutomationPermission() : error;
  } finally {
    unwatchStop?.();
    if (pendingTarget && pending) {
      pending.delete(call);
      if (!pending.size) pendingScripts.delete(pendingTarget);
    }
  }
}

export function escapeAppleScriptString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

const ENGLISH_MONTHS: Record<string, number> = {
  January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
  July: 6, August: 7, September: 8, October: 9, November: 10, December: 11,
};

function to24Hour(hour: number, meridiem: string | undefined): number {
  if (!meridiem) return hour;
  if (meridiem === '中午') return hour < 6 ? hour + 12 : hour;
  const pm = /^(PM|下午|晚上)$/i.test(meridiem);
  const h = hour % 12;
  return pm ? h + 12 : h;
}

function localTime(
  year: string, month0: number, day: string,
  hour: string, minute: string, second: string, meridiem?: string,
): number {
  return new Date(
    Number(year), month0, Number(day),
    to24Hour(Number(hour), meridiem), Number(minute), Number(second),
  ).getTime();
}

/**
 * 解析 AppleScript 输出的日期。顺序：ISO（isoDateText 产出，本地时间）→ 英文系统格式
 * → 中文系统格式。空串 = 字段本就缺省，静默 null；非空但解析失败 = warn 带原文再 null。
 */
export function parseAppleScriptDate(value: string): number | null {
  const text = value.trim();
  if (!text) return null;

  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);
  if (m) return localTime(m[1], Number(m[2]) - 1, m[3], m[4], m[5], m[6]);

  m = text.match(
    /^(?:[A-Za-z]+,\s+)?([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})(?:\s+at)?\s+(\d{1,2}):(\d{2}):(\d{2})(?:\s*([AP]M))?$/i
  );
  if (m) {
    const month = ENGLISH_MONTHS[m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase()];
    if (month !== undefined) return localTime(m[3], month, m[2], m[4], m[5], m[6], m[7]);
  }

  m = text.match(
    /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(?:星期|周)[一二三四五六日天])?\s*(?:(上午|下午|凌晨|早上|中午|晚上)\s*)?(\d{1,2}):(\d{2}):(\d{2})(?:\s*([AP]M))?$/i
  );
  if (m) return localTime(m[1], Number(m[2]) - 1, m[3], m[5], m[6], m[7], m[4] ?? m[8]);

  logger.warn('Unparseable AppleScript date, returning null', { raw: value });
  return null;
}

export function buildAppleScriptDateVar(varName: string, timestampMs: number): string[] {
  const date = new Date(timestampMs);
  const monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  const midnightSeconds =
    (date.getHours() * 60 * 60)
    + (date.getMinutes() * 60)
    + date.getSeconds();

  return [
    `set ${varName} to current date`,
    `set year of ${varName} to ${date.getFullYear()}`,
    `set month of ${varName} to ${monthNames[date.getMonth()]}`,
    `set day of ${varName} to ${date.getDate()}`,
    `set time of ${varName} to ${midnightSeconds}`,
  ];
}

export function sharedAppleScriptHandlers(): string[] {
  return [
    'on sanitizeText(valueText)',
    'if valueText is missing value then return ""',
    'set safeText to valueText as text',
    'set {oldTID, AppleScript\'s text item delimiters} to {AppleScript\'s text item delimiters, {"|", return & linefeed, return, linefeed, tab}}',
    'set textParts to text items of safeText',
    'set AppleScript\'s text item delimiters to " "',
    'set safeText to textParts as text',
    'set AppleScript\'s text item delimiters to oldTID',
    'return safeText',
    'end sanitizeText',
    'on joinLines(lineItems)',
    'set {oldTID, AppleScript\'s text item delimiters} to {AppleScript\'s text item delimiters, linefeed}',
    'set joinedText to lineItems as text',
    'set AppleScript\'s text item delimiters to oldTID',
    'return joinedText',
    'end joinLines',
    'on pad2(n)',
    'return text -2 thru -1 of ("0" & (n as integer))',
    'end pad2',
    'on isoDateText(d)',
    'if d is missing value then return ""',
    'set y to (year of d) as integer',
    'set yText to text -4 thru -1 of ("000" & y)',
    'return yText & "-" & my pad2((month of d) as integer) & "-" & my pad2(day of d) & "T" & my pad2(hours of d) & ":" & my pad2(minutes of d) & ":" & my pad2(seconds of d)',
    'end isoDateText',
  ];
}
