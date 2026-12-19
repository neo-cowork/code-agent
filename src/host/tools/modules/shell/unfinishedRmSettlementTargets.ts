import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../../shared/contract';
import { extractApprovedRmTargets } from '../../shell/sandboxEscalation';
import { isBashToolName } from '../../toolNames';
import { recordApprovedRmSettlementTargets } from '../../../session/approvedRmSettlementTargets';

/** rm's own options never change which paths it names, and the approval parser admits only -f/-v. */
const RM_OPTION_WORDS = /(^|[\s;&|(])((?:\/usr)?(?:\/bin\/)?rm)((?:[ \t]+(?:-[A-Za-z]+|--[a-z]+(?:-[a-z]+)*(?:=[^\s;&|()]+)?))+)(?=[ \t])/g;

/**
 * The line a delete program prints for each path it tried and failed to remove, and only for those.
 * GNU coreutils/findutils quote the path ('…', or ‘…’ under a UTF-8 locale); BSD/macOS print it bare.
 * Ordered: the bare BSD form would also match a GNU line.
 */
const DELETE_FAILURE_LINES = [
  /^(?:\S*\/)?(rm|unlink|rmdir|find): (?:cannot remove|cannot unlink|failed to remove|cannot delete) ['‘](.+)['’]: ([^:]+)$/,
  /^(?:\S*\/)?(find): -delete: (?:unlink|rmdir)\((.+)\): ([^:]+)$/,
  /^(?:\S*\/)?(rm|unlink|rmdir): (.+): ([^:]+)$/,
];
/** A diagnostic counts only when the command runs that program: a log printed by `cat` is not a delete. */
const RUNS_PROGRAM: Record<string, RegExp> = {
  rm: /\brm\b/,
  unlink: /\bunlink\b/,
  rmdir: /\brmdir\b/,
  find: /\bfind\b.*\s-delete\b/s,
};
/** A literal `cd`/`pushd` operand; quoted forms only when nothing inside expands. */
const DIRECTORY_CHANGE = /(?:^|[;&|(\n])\s*(?:cd|pushd)[ \t]+(?:'([^'\n]+)'|"([^"$`\\\n]+)"|([^\s;&|()'"$`\\]+))/g;

function existsNow(candidate: string): boolean {
  try {
    return lstatSync(candidate, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** Paths the delete programs of this command reported they could not remove (not the ones they found missing). */
function reportedDeleteFailures(command: string, result: ToolResult): string[] {
  const text = [result.output, result.error].filter((part): part is string => typeof part === 'string').join('\n');
  const reported: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\[stderr\]:? /, '').trimEnd();
    const match = DELETE_FAILURE_LINES.map((pattern) => pattern.exec(line)).find(Boolean);
    if (!match || /^No such file or directory$/i.test(match[3]) || !RUNS_PROGRAM[match[1]].test(command)) continue;
    reported.push(match[2]);
  }
  return reported;
}

/**
 * A relative path in a diagnostic is relative to the shell's directory at that moment: the call's
 * directory, or one a literal cd/pushd moved to. Kept only when exactly one reading names something on
 * disk; two readings that both exist are ambiguous and left out rather than guessed.
 */
function resolveReportedPath(reported: string, command: string, cwd: string): string | undefined {
  if (path.isAbsolute(reported)) return path.resolve(reported);
  const directories = new Set([cwd]);
  let current = cwd;
  for (const match of command.matchAll(DIRECTORY_CHANGE)) {
    const target = match[1] ?? match[2] ?? match[3];
    if (target === '-' || target.startsWith('~')) continue;
    current = path.resolve(current, target);
    directories.add(current).add(path.resolve(cwd, target));
  }
  const readings = [...directories].map((directory) => path.resolve(directory, reported)).filter(existsNow);
  return readings.length === 1 ? readings[0] : undefined;
}

/**
 * Called when a tool call of the run ends; the settle-time check then judges the task by what is
 * still on disk. A path joins the run's settlement record only on evidence from this call:
 * - The delete program said it tried that path and failed (`rm: x: Permission denied`, GNU
 *   `unlink: cannot unlink 'x': …`, `find: -delete: unlink(./x): …`), whatever the exit code and
 *   whatever the model reports later. A delete that never ran (a skipped `||` branch), a path only
 *   printed as text, or a link find did not follow prints no such line and is never recorded.
 * - A plain rm that never started (refused before approval, denied, blocked) prints nothing; its
 *   literal operands are the ones the approval parser reads from the command. Directories join only
 *   when the call failed: a successful call may recreate one (`rm -rf dist && npm run build`).
 * A call handed to a background task never ends here: it is sealed as a tool message without a tool_call_end.
 */
export function recordUnfinishedRmSettlementTargets(
  sessionId: string,
  runId: string | undefined,
  history: readonly Pick<Message, 'toolCalls'>[],
  result: ToolResult,
  runCwd: string,
): void {
  const isCall = (candidate: ToolCall) => candidate.id === result.toolCallId;
  const call = history.findLast((message) => message.toolCalls?.some(isCall))?.toolCalls?.find(isCall);
  const command = call?.arguments.command;
  if (!call || !isBashToolName(call.name) || typeof command !== 'string') return;
  if (!Object.values(RUNS_PROGRAM).some((program) => program.test(command))) return;
  const workdir = call.arguments.working_directory;
  const cwd = typeof workdir === 'string' && workdir.trim() ? path.resolve(runCwd, workdir) : runCwd;
  if (/\brm\b/.test(command)) {
    const { targets } = extractApprovedRmTargets(command.replace(RM_OPTION_WORDS, '$1$2'), cwd);
    if (targets?.length) {
      recordApprovedRmSettlementTargets(sessionId, runId, targets, 'unfinished_rm', {
        includeDirectories: result.success === false,
      });
    }
  }
  const failed = reportedDeleteFailures(command, result)
    .map((reported) => resolveReportedPath(reported, command, cwd))
    .filter((resolved): resolved is string => resolved !== undefined);
  if (failed.length) {
    recordApprovedRmSettlementTargets(sessionId, runId, failed, 'delete_failure', { includeDirectories: true });
  }
}
