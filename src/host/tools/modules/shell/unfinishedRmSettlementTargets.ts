import { homedir } from 'node:os';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../../shared/contract';
import { parseShellCommand } from '../../../security/commandParse';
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
const DELETE_PROGRAMS = new Set(['rm', 'unlink', 'rmdir', 'find']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const NESTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** Where each delete program of the command runs; `undefined` when the walk cannot know the directory. */
interface DeleteInvocation {
  program: string;
  directory: string | undefined;
}

/** A literal `cd`/`pushd` target from the running directory; anything that expands is unknown. */
function changeDirectory(from: string | undefined, target: string | undefined): string | undefined {
  if (!from || !target) return undefined;
  const home = /^(?:~|\$\{HOME\})(?=\/|$)/;
  const literal = target.replace(home, () => homedir());
  return /[$`*?{}[\]~]/.test(literal) ? undefined : path.resolve(from, literal);
}

/**
 * Walks the command's executions in order (the same parse the approval rules read), following the
 * top-level literal cd/pushd. A command inside `bash -c '…'` runs in a shell whose directory this walk
 * does not follow, so its invocations get no directory and its cd never moves the outer shell.
 */
function deleteInvocations(command: string, cwd: string): DeleteInvocation[] {
  const parsed = parseShellCommand(command);
  // A structure the parser cannot follow (a subshell) leaves the order of cd and delete unknown.
  let directory: string | undefined = parsed.parsingFailed && /\b(?:cd|pushd|popd)\b/.test(command) ? undefined : cwd;
  const invocations: DeleteInvocation[] = [];
  for (const execution of parsed.executions) {
    let words = [execution.program, ...execution.args];
    while (words.length > 1 && SHELL_KEYWORDS.has(words[0])) words = words.slice(1);
    const [program = '', ...args] = words.map((word, index) => (index === 0 ? path.posix.basename(word) : word));
    const nested = execution.wrappers.some((wrapper) => NESTED_SHELLS.has(path.posix.basename(wrapper)));
    if (program === 'cd' || program === 'pushd' || program === 'popd') {
      if (!nested) directory = program === 'popd' ? undefined : changeDirectory(directory, args.find((arg) => !arg.startsWith('-')));
      continue;
    }
    const runs = program === 'find'
      ? [...(args.includes('-delete') ? ['find'] : []), ...args.filter((_, index) => ['-exec', '-ok'].includes(args[index - 1] ?? ''))]
      : [program];
    for (const run of runs.map((word) => path.posix.basename(word))) {
      if (DELETE_PROGRAMS.has(run)) invocations.push({ program: run, directory: nested ? undefined : directory });
    }
  }
  return invocations;
}

/**
 * Paths the delete programs of this command reported they could not remove (not the ones they found
 * missing). A line counts only when the command really runs that program (`cat rm.log` does not), and a
 * relative path only when every run of that program shares one known directory; otherwise the line does
 * not say which file it means and nothing is guessed.
 */
function reportedDeleteFailures(command: string, result: ToolResult, cwd: string): string[] {
  const invocations = deleteInvocations(command, cwd);
  const text = [result.output, result.error].filter((part): part is string => typeof part === 'string').join('\n');
  const reported: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\[stderr\]:? /, '').trimEnd();
    const match = DELETE_FAILURE_LINES.map((pattern) => pattern.exec(line)).find(Boolean);
    if (!match || /^No such file or directory$/i.test(match[3])) continue;
    const directories = new Set(invocations.filter(({ program }) => program === match[1]).map(({ directory }) => directory));
    if (directories.size === 0) continue;
    const [directory] = directories;
    if (path.isAbsolute(match[2])) reported.push(path.resolve(match[2]));
    else if (directories.size === 1 && directory) reported.push(path.resolve(directory, match[2]));
  }
  return reported;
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
  if (!/\b(?:rm|unlink|rmdir|find)\b/.test(command)) return;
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
  const failed = reportedDeleteFailures(command, result, cwd);
  if (failed.length) {
    recordApprovedRmSettlementTargets(sessionId, runId, failed, 'delete_failure', { includeDirectories: true });
  }
}
