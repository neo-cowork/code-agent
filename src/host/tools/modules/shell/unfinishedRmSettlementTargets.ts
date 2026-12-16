import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../../shared/contract';
import { parseShellCommand, type ShellExecution } from '../../../security/commandParse';
import { extractApprovedRmTargets } from '../../shell/sandboxEscalation';
import { isBashToolName } from '../../toolNames';
import { recordApprovedRmSettlementTargets } from '../../../session/approvedRmSettlementTargets';

/** rm's own short and long options never change which paths it names, while the approval parser admits only -f/-v. */
const RM_OPTION_WORDS = /(^|[\s;&|(])((?:\/usr)?(?:\/bin\/)?rm)((?:[ \t]+(?:-[A-Za-z]+|--[a-z]+(?:-[a-z]+)*(?:=[^\s;&|()]+)?))+)(?=[ \t])/g;

const MAYBE_DELETE_COMMAND = /\b(?:rm|unlink|rmdir|trash|trash-put|gio|shred|rimraf|find|git|remove-item|ri|del|erase|rd|python|python3|node)\b/i;

const READ_ONLY_PROBES = new Set(['test', '[', 'ls', 'stat', 'echo', 'printf', 'true', ':', 'cd']);
const LEADING_SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do']);
const BARE_SHELL_KEYWORDS = new Set(['do', 'done', 'then', 'else', 'fi']);
const CONTROL_ENV_NAME = /^(?:_|BASH.*|ZSH.*|IFS|ENV|PATH|CDPATH|GLOBIGNORE|FIGNORE|SHELLOPTS|RANDOM|SRANDOM|SECONDS|EPOCH.*|LINENO|PPID|UID|EUID|GROUPS|FUNCNAME|DIRSTACK|PIPESTATUS|OPTIND|OPTARG|PS[0-4]|PROMPT_COMMAND)$/;
const SHRED_VALUE_OPTIONS = new Set(['-n', '--iterations', '-s', '--size', '--random-source']);
const RIMRAF_VALUE_OPTIONS = new Set(['--tmp', '--backoff', '--max-retries']);
const GIT_GLOBAL_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);
const FIND_SAFE_EXPRESSION_FLAGS = new Set(['-delete', '-print', '-print0', '-depth', '-d', '-xdev', '-mount']);
const POWERSHELL_DELETE_PROGRAMS = new Set(['remove-item', 'ri', 'del', 'erase', 'rd']);
const POWERSHELL_PATH_PARAM = /^-(?:pa(?:th)?|lit(?:eralpath)?)(?::(.*))?$/i;
const POWERSHELL_VALUE_PARAM = /^-(?:filter|include|exclude|stream|credential|erroraction|warningaction|informationaction|progressaction|errorvariable|outvariable|pipelinevariable|warningvariable|informationvariable|ea|wa|ev|ov|pv|wv)$/i;
const INLINE_DELETE_LITERAL = /\b(?:os\.(?:unlink|remove|rmdir)|shutil\.rmtree|(?:fs\.)?(?:promises\.)?(?:unlink|rm|rmdir)(?:Sync)?)\s*\(\s*(['"])([^'"\\]+)\1|\bPath\s*\(\s*(['"])([^'"\\]+)\3\s*\)\s*\.\s*(?:unlink|rmdir)\s*\(/g;

interface ExtractedDeleteTargets {
  targets: string[];
  directoryOnly: boolean;
}

function programBaseName(program: string): string {
  return path.posix.basename(program.replaceAll('\\', '/')).toLowerCase();
}

function resolveLiteralPath(rawArg: string, cwd: string | undefined): string | undefined {
  if (!rawArg || rawArg === '-' || rawArg === '.' || rawArg === '..') return undefined;
  let expanded = rawArg;
  const homeMatch = /^\$(?:\{HOME\}|HOME)\/([^$`*?{}[\]]+)$/.exec(rawArg);
  if (homeMatch) {
    const relative = homeMatch[1];
    if (relative.split('/').includes('..')) return undefined;
    const baseHome = process.env.HOME && path.isAbsolute(process.env.HOME) ? process.env.HOME : homedir();
    expanded = path.join(baseHome, relative);
  } else if (rawArg === '~') {
    expanded = homedir();
  } else if (rawArg.startsWith('~/')) {
    expanded = path.join(homedir(), rawArg.slice(2));
  }
  if (!expanded || /[$`*?{}[\]]/.test(expanded)) return undefined;
  if (path.isAbsolute(expanded)) return path.resolve(expanded);
  if (!cwd) return undefined;
  return path.resolve(cwd, expanded);
}

function parseSafeBindings(assignments: readonly string[] | undefined): Map<string, string> {
  const bindings = new Map<string, string>();
  if (!assignments?.length) return bindings;
  for (const item of assignments) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([^$`*?{}[\]~]*)$/.exec(item);
    if (!match) continue;
    const [, name, value] = match;
    if (bindings.has(name) || name in process.env || CONTROL_ENV_NAME.test(name)) continue;
    bindings.set(name, value);
  }
  return bindings;
}

function substituteBindings(word: string, bindings: Map<string, string>): string {
  if (!bindings.size || !word.includes('${')) return word;
  return word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (ref, name: string) => bindings.get(name) ?? ref);
}

function collectFlaglessOperands(args: readonly string[], valueOptions?: ReadonlySet<string>): string[] {
  const operands: string[] = [];
  let dashDash = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!dashDash && arg === '--') {
      dashDash = true;
      continue;
    }
    if (!dashDash && arg.startsWith('-') && arg !== '-') {
      if (valueOptions?.has(arg)) index += 1;
      continue;
    }
    operands.push(arg);
  }
  return operands;
}

function hasShortOrLongFlag(args: readonly string[], shortChar: string, longNames: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (longNames.some((name) => arg === name || arg.startsWith(`${name}=`))) return true;
    if (/^-[A-Za-z]+$/.test(arg) && arg.includes(shortChar)) return true;
  }
  return false;
}

function extractFindDeleteTargets(args: readonly string[], cwd: string | undefined): string[] {
  if (!args.includes('-delete')) return [];
  let index = 0;
  const startingPaths: string[] = [];
  while (index < args.length) {
    const arg = args[index];
    if (arg === '-D') {
      index += 2;
      continue;
    }
    if (arg === '-f') {
      if (args[index + 1]) startingPaths.push(args[index + 1]);
      index += 2;
      continue;
    }
    if (/^-(?:[HLPEXxds]|O\d*)$/.test(arg)) {
      index += 1;
      continue;
    }
    break;
  }
  while (index < args.length) {
    const arg = args[index];
    if (arg.startsWith('-') || arg === '(' || arg === ')' || arg === '!' || arg === ',') break;
    startingPaths.push(arg);
    index += 1;
  }
  if (startingPaths.length === 0) return [];

  let maxdepth: string | undefined;
  let typeFilter: string | undefined;
  let namePattern: string | undefined;
  let hasOtherFilter = false;

  for (; index < args.length; index += 1) {
    const token = args[index];
    if (FIND_SAFE_EXPRESSION_FLAGS.has(token)) continue;
    if (token === '-maxdepth' && index + 1 < args.length) {
      maxdepth = args[++index];
      continue;
    }
    if (token === '-type' && index + 1 < args.length) {
      typeFilter = args[++index];
      continue;
    }
    if (token === '-name' && index + 1 < args.length) {
      namePattern = args[++index];
      continue;
    }
    hasOtherFilter = true;
  }
  if (hasOtherFilter) return [];

  const resolvedRoots = startingPaths
    .map((entry) => resolveLiteralPath(entry, cwd))
    .filter((entry): entry is string => Boolean(entry));
  if (resolvedRoots.length === 0) return [];

  if (!namePattern && !typeFilter && (maxdepth === undefined || maxdepth === '0')) {
    return resolvedRoots;
  }
  if (!namePattern && typeFilter === 'f' && (maxdepth === undefined || maxdepth === '0')) {
    return resolvedRoots.filter((entry) => {
      try {
        const stat = lstatSync(entry, { throwIfNoEntry: false });
        return Boolean(stat?.isFile() || stat?.isSymbolicLink());
      } catch {
        return false;
      }
    });
  }
  if (namePattern && !/[*?[\]/]/.test(namePattern)
    && (typeFilter === undefined || typeFilter === 'f')
    && (maxdepth === undefined || maxdepth === '1')) {
    const resolved: string[] = [];
    for (const root of resolvedRoots) {
      try {
        const stat = lstatSync(root, { throwIfNoEntry: false });
        if (stat?.isDirectory()) {
          resolved.push(path.join(root, namePattern));
        } else if (path.basename(root) === namePattern) {
          resolved.push(root);
        }
      } catch {
        // Ignore unreadable roots.
      }
    }
    return resolved;
  }
  return [];
}

function extractPowerShellDeleteTargets(args: readonly string[], cwd: string | undefined): string[] {
  if (args.some((arg) => /^-(?:whatif|wi)(?::|$)/i.test(arg))) return [];
  const rawTargets: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const pathParam = POWERSHELL_PATH_PARAM.exec(arg);
    if (pathParam) {
      const value = pathParam[1] !== undefined ? pathParam[1] : args[++index];
      if (value) rawTargets.push(value);
      continue;
    }
    if (POWERSHELL_VALUE_PARAM.test(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    rawTargets.push(arg);
  }
  const resolved: string[] = [];
  for (const raw of rawTargets) {
    const single = resolveLiteralPath(raw, cwd);
    if (single && (!raw.includes(',') || lstatSync(single, { throwIfNoEntry: false }))) {
      resolved.push(single);
      continue;
    }
    if (raw.includes(',')) {
      for (const piece of raw.split(',')) {
        const target = resolveLiteralPath(piece.trim(), cwd);
        if (target) resolved.push(target);
      }
    }
  }
  return resolved;
}

function extractInlineScriptDeleteTargets(
  program: string,
  args: readonly string[],
  cwd: string | undefined,
): string[] {
  const flag = program === 'node' ? ['-e', '--eval'] : ['-c'];
  const flagIndex = args.findIndex((arg) => flag.includes(arg));
  const script = flagIndex >= 0 ? args[flagIndex + 1] : undefined;
  if (!script) return [];
  const resolved: string[] = [];
  for (const match of script.matchAll(INLINE_DELETE_LITERAL)) {
    const candidate = match[2] ?? match[4];
    const target = candidate ? resolveLiteralPath(candidate, cwd) : undefined;
    if (target) resolved.push(target);
  }
  return resolved;
}

function extractTargetsFromExecution(
  program: string,
  args: readonly string[],
  cwd: string | undefined,
  callFailed: boolean,
): { isDeleteCommand: boolean; targets: string[]; directoryOnly: boolean } {
  const resolveAll = (operands: readonly string[], baseCwd = cwd) => operands
    .map((operand) => resolveLiteralPath(operand, baseCwd))
    .filter((entry): entry is string => Boolean(entry));

  if (program === 'rm') {
    return { isDeleteCommand: true, targets: resolveAll(collectFlaglessOperands(args)), directoryOnly: false };
  }
  if (program === 'unlink') {
    return { isDeleteCommand: true, targets: resolveAll(collectFlaglessOperands(args)), directoryOnly: false };
  }
  if (program === 'rmdir') {
    return { isDeleteCommand: true, targets: resolveAll(collectFlaglessOperands(args)), directoryOnly: true };
  }
  if (program === 'trash' || program === 'trash-put') {
    const nonDeleteFlag = args.some((arg, i) => (
      !args.slice(0, i).includes('--')
      && (['-l', '--list', '-e', '--empty', '-h', '--help', '-V', '--version'].includes(arg))
    ));
    if (nonDeleteFlag) return { isDeleteCommand: false, targets: [], directoryOnly: false };
    const operands = collectFlaglessOperands(args, new Set(['--trash-dir']));
    return { isDeleteCommand: true, targets: resolveAll(operands), directoryOnly: false };
  }
  if (program === 'gio') {
    const subIndex = args.findIndex((arg) => !arg.startsWith('-'));
    if (subIndex < 0 || args[subIndex] !== 'trash') {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    const rest = args.slice(subIndex + 1);
    if (rest.some((arg, i) => !rest.slice(0, i).includes('--') && ['--empty', '-h', '--help'].includes(arg))) {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    return { isDeleteCommand: true, targets: resolveAll(collectFlaglessOperands(rest)), directoryOnly: false };
  }
  if (program === 'shred') {
    if (!hasShortOrLongFlag(args, 'u', ['--remove'])) {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    return {
      isDeleteCommand: true,
      targets: resolveAll(collectFlaglessOperands(args, SHRED_VALUE_OPTIONS)),
      directoryOnly: false,
    };
  }
  if (program === 'rimraf') {
    return {
      isDeleteCommand: true,
      targets: resolveAll(collectFlaglessOperands(args, RIMRAF_VALUE_OPTIONS)),
      directoryOnly: false,
    };
  }
  if (program === 'git') {
    let gitCwd = cwd;
    let index = 0;
    while (index < args.length && args[index].startsWith('-')) {
      const arg = args[index];
      if (arg === '-C' && index + 1 < args.length) {
        const nextCwd = resolveLiteralPath(args[index + 1], gitCwd);
        gitCwd = nextCwd;
        index += 2;
        continue;
      }
      if (GIT_GLOBAL_VALUE_OPTIONS.has(arg)) {
        index += 2;
        continue;
      }
      index += 1;
    }
    if (args[index] !== 'rm') return { isDeleteCommand: false, targets: [], directoryOnly: false };
    const rest = args.slice(index + 1);
    if (hasShortOrLongFlag(rest, 'n', ['--cached', '--dry-run'])) {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    const operands = collectFlaglessOperands(rest, new Set(['--pathspec-from-file']));
    return { isDeleteCommand: true, targets: resolveAll(operands, gitCwd), directoryOnly: false };
  }
  if (program === 'find') {
    if (!args.includes('-delete')) return { isDeleteCommand: false, targets: [], directoryOnly: false };
    return { isDeleteCommand: true, targets: extractFindDeleteTargets(args, cwd), directoryOnly: false };
  }
  if (POWERSHELL_DELETE_PROGRAMS.has(program)) {
    if (program === 'ri' && process.platform !== 'win32'
      && !args.some((arg) => /^-(?:pa(?:th)?|lit(?:eralpath)?|rec(?:urse)?|fo(?:rce)?)(?::|$)/i.test(arg))) {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    const targets = extractPowerShellDeleteTargets(args, cwd);
    return { isDeleteCommand: targets.length > 0, targets, directoryOnly: false };
  }
  if (callFailed && (program === 'python' || program === 'python3' || program === 'node')) {
    const targets = extractInlineScriptDeleteTargets(program, args, cwd);
    return { isDeleteCommand: targets.length > 0, targets, directoryOnly: false };
  }
  return { isDeleteCommand: false, targets: [], directoryOnly: false };
}

function normalizeExecutionWords(
  execution: ShellExecution,
  loopItems: Map<string, string[]>,
): { program: string; args: string[]; skip: boolean } {
  let words = [execution.program, ...execution.args];
  if (words[0] === 'for') {
    const name = words[1] ?? '';
    const list = words.slice(3);
    if (!loopItems.has(name) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
      && !(name in process.env) && words[2] === 'in' && list.length > 0
      && list.every((item) => !/[\s*?[\]{}\\$`]/.test(item))) {
      loopItems.set(name, list);
    }
    return { program: '', args: [], skip: true };
  }
  if (BARE_SHELL_KEYWORDS.has(words[0] ?? '') && words.length === 1) {
    return { program: '', args: [], skip: true };
  }
  while (LEADING_SHELL_KEYWORDS.has(words[0] ?? '')) words = words.slice(1);
  if (words.length === 0) return { program: '', args: [], skip: true };
  const bindings = parseSafeBindings(execution.environmentAssignments);
  const program = programBaseName(words[0]);
  const rawArgs = words.slice(1).map((word) => substituteBindings(word, bindings));
  const expandedArgs = rawArgs.flatMap((arg) => {
    const loopVar = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(arg)?.[1];
    return loopVar && loopItems.has(loopVar) ? loopItems.get(loopVar) as string[] : [arg];
  });
  return { program, args: expandedArgs, skip: false };
}

function extractDeleteCommandTargets(
  command: string,
  cwd: string,
  callFailed: boolean,
  executionStarted: boolean,
): ExtractedDeleteTargets {
  const parsed = parseShellCommand(command);
  const nonNullWrites = parsed.writeTargets.filter(
    (target) => !(target.source === 'redirect' && target.path === '/dev/null'),
  );
  if (!callFailed && (parsed.parsingFailed || parsed.trailingOperator || nonNullWrites.length > 0)) {
    return { targets: [], directoryOnly: false };
  }
  // When a command actually ran and returned non-zero, a mixed build/write chain (e.g.
  // `rm -rf dist && npm run build`) may have deleted and recreated targets before failing later.
  const requirePureDelete = !callFailed || executionStarted;
  if (requirePureDelete && nonNullWrites.length > 0) {
    return { targets: [], directoryOnly: false };
  }

  let effectiveCwd: string | undefined = cwd;
  const loopItems = new Map<string, string[]>();
  const collected = new Set<string>();
  let sawAnyDelete = false;
  let allDeletesAreDirectoryOnly = true;

  for (let index = 0; index < parsed.executions.length; index += 1) {
    const execution = parsed.executions[index];
    const normalized = normalizeExecutionWords(execution, loopItems);
    if (normalized.skip) continue;

    if (normalized.program === 'cd') {
      const segmentTerminator = parsed.segments.length === parsed.executions.length
        ? parsed.segments[index]?.terminator
        : ';';
      if (segmentTerminator === ';' || segmentTerminator === '&&' || segmentTerminator === '\n') {
        const nextDir = normalized.args.find((arg) => !arg.startsWith('-'));
        effectiveCwd = nextDir ? resolveLiteralPath(nextDir, effectiveCwd) : undefined;
      }
      continue;
    }

    const extracted = extractTargetsFromExecution(normalized.program, normalized.args, effectiveCwd, callFailed);
    if (extracted.isDeleteCommand) {
      sawAnyDelete = true;
      if (!extracted.directoryOnly) allDeletesAreDirectoryOnly = false;
      for (const target of extracted.targets) collected.add(target);
      continue;
    }
    if (READ_ONLY_PROBES.has(normalized.program)) continue;
    if (requirePureDelete) return { targets: [], directoryOnly: false };
  }

  return {
    targets: [...collected],
    directoryOnly: sawAnyDelete && allDeletesAreDirectoryOnly,
  };
}

/**
 * Called when a tool call of the run ends. A Bash delete command (`rm` with short or long options,
 * `unlink`, `rmdir`, `trash`, `shred -u`, `rimraf`, `find -delete`, `git rm`, PowerShell
 * `Remove-Item`, or a failed inline delete) whose literal targets are still on disk did not delete
 * them, whatever the run reports later: refused before any approval, denied, blocked by the
 * sandbox, or failed behind a trailing `; echo "exit=$?"`. Those paths join the run's settlement
 * record, so the settle-time check judges the task by what is on disk. A call handed to a
 * background task never ends here: it is sealed as a tool message without a tool_call_end.
 *
 * Directories join the record when the call failed (`result.success === false`) or when the
 * command is a pure directory-only delete (`rmdir`), so a successful compound rebuild
 * (`rm -rf dist && npm run build`) never marks the task failed.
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
  if (!call || !isBashToolName(call.name) || typeof command !== 'string' || !MAYBE_DELETE_COMMAND.test(command)) return;
  const workdir = call.arguments.working_directory;
  const cwd = typeof workdir === 'string' && workdir.trim() ? path.resolve(runCwd, workdir) : runCwd;
  const callFailed = result.success === false;
  const executionStarted = (result.metadata as { executionStarted?: unknown } | undefined)?.executionStarted !== false;

  const approvedRm = /\brm\b/.test(command)
    ? extractApprovedRmTargets(command.replace(RM_OPTION_WORDS, '$1$2'), cwd).targets
    : undefined;
  const general = approvedRm?.length
    ? { targets: approvedRm, directoryOnly: false }
    : extractDeleteCommandTargets(command, cwd, callFailed, executionStarted);

  if (general.targets.length > 0) {
    recordApprovedRmSettlementTargets(sessionId, runId, general.targets, 'unfinished_rm', {
      includeDirectories: callFailed || general.directoryOnly,
    });
  }
}
