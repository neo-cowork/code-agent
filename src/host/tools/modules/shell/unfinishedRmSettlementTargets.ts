import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../../shared/contract';
import { BACKGROUND_TASK_MAX_LEFTOVER_PATHS } from '../../../../shared/constants';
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
const INLINE_MUTATION_OR_EXEC = /\b(?:open|write|writelines|write_text|write_bytes|mkdir|makedirs|mkdirSync|writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copy|copy2|copyfile|copyFile|copyFileSync|copytree|move|rename|renameSync|replace|touch|symlink|symlinkSync|link|linkSync|subprocess|system|popen|spawn|spawnSync|execFile|execSync)\b/;
const MAX_FIND_WALK_ENTRIES = 1000;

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

function resolveDirectoryPath(rawArg: string, cwd: string | undefined): string | undefined {
  if (rawArg === '.' || rawArg === '..') return cwd ? path.resolve(cwd, rawArg) : undefined;
  return resolveLiteralPath(rawArg, cwd);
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

function matchesFindType(kind: 'file' | 'dir' | 'symlink', typeFilter: string | undefined): boolean {
  if (!typeFilter) return true;
  if (typeFilter === 'f') return kind === 'file';
  if (typeFilter === 'd') return kind === 'dir';
  if (typeFilter === 'l') return kind === 'symlink';
  return false;
}

function statKind(filePath: string): 'file' | 'dir' | 'symlink' | null {
  try {
    const stat = lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) return 'symlink';
    if (stat.isDirectory()) return 'dir';
    if (stat.isFile()) return 'file';
    return null;
  } catch {
    return null;
  }
}

function findMatchingLiteralDescendants(
  roots: readonly { path: string; isDot: boolean }[],
  namePattern: string,
  minDepth: number,
  maxDepth: number | undefined,
  typeFilter: string | undefined,
): string[] {
  const matches: string[] = [];
  let visited = 0;

  for (const root of roots) {
    const rootKind = statKind(root.path);
    if (!rootKind) continue;
    if (!root.isDot && minDepth === 0 && (maxDepth === undefined || maxDepth >= 0)
      && path.basename(root.path) === namePattern && matchesFindType(rootKind, typeFilter)) {
      matches.push(root.path);
      if (matches.length >= BACKGROUND_TASK_MAX_LEFTOVER_PATHS) return matches;
    }
    if (rootKind !== 'dir' || (maxDepth !== undefined && maxDepth <= 0)) continue;

    const stack: Array<{ dirPath: string; depth: number }> = [{ dirPath: root.path, depth: 0 }];
    while (stack.length > 0 && visited < MAX_FIND_WALK_ENTRIES && matches.length < BACKGROUND_TASK_MAX_LEFTOVER_PATHS) {
      const current = stack.pop();
      if (!current) break;
      let entries;
      try {
        entries = readdirSync(current.dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      const childDepth = current.depth + 1;
      for (const entry of entries) {
        if (visited >= MAX_FIND_WALK_ENTRIES || matches.length >= BACKGROUND_TASK_MAX_LEFTOVER_PATHS) break;
        visited += 1;
        const kind = entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null;
        if (!kind) continue;
        const childPath = path.join(current.dirPath, entry.name);
        if (childDepth >= minDepth && (maxDepth === undefined || childDepth <= maxDepth)
          && entry.name === namePattern && matchesFindType(kind, typeFilter)) {
          matches.push(childPath);
        }
        if (kind === 'dir' && (maxDepth === undefined || childDepth < maxDepth)) {
          stack.push({ dirPath: childPath, depth: childDepth });
        }
      }
    }
  }
  return matches;
}

function extractFindDeleteTargets(
  args: readonly string[],
  cwd: string | undefined,
): { targets: string[]; directoryOnly: boolean } {
  if (!args.includes('-delete')) return { targets: [], directoryOnly: false };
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
  if (startingPaths.length === 0) return { targets: [], directoryOnly: false };

  let maxDepth: number | undefined;
  let minDepth = 0;
  let typeFilter: string | undefined;
  let namePattern: string | undefined;
  let hasOtherFilter = false;

  for (; index < args.length; index += 1) {
    const token = args[index];
    if (FIND_SAFE_EXPRESSION_FLAGS.has(token)) continue;
    if (token === '-maxdepth' && index + 1 < args.length) {
      const raw = args[++index];
      if (!/^\d+$/.test(raw)) { hasOtherFilter = true; continue; }
      maxDepth = Number(raw);
      continue;
    }
    if (token === '-mindepth' && index + 1 < args.length) {
      const raw = args[++index];
      if (!/^\d+$/.test(raw)) { hasOtherFilter = true; continue; }
      minDepth = Number(raw);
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
  if (hasOtherFilter) return { targets: [], directoryOnly: false };

  const resolvedRoots = startingPaths
    .map((entry) => {
      const isDot = entry === '.' || entry === './';
      const resolved = entry === '.' ? (cwd ? path.resolve(cwd) : undefined) : resolveLiteralPath(entry, cwd);
      return resolved ? { path: resolved, isDot } : undefined;
    })
    .filter((entry): entry is { path: string; isDot: boolean } => Boolean(entry));
  if (resolvedRoots.length === 0) return { targets: [], directoryOnly: false };

  if (!namePattern && !typeFilter && minDepth === 0 && (maxDepth === undefined || maxDepth === 0)) {
    return {
      targets: resolvedRoots.filter((entry) => !entry.isDot).map((entry) => entry.path),
      directoryOnly: false,
    };
  }
  if (!namePattern && typeFilter === 'f' && minDepth === 0 && (maxDepth === undefined || maxDepth === 0)) {
    return {
      targets: resolvedRoots
        .filter((entry) => !entry.isDot)
        .map((entry) => entry.path)
        .filter((entry) => {
          const kind = statKind(entry);
          return kind === 'file' || kind === 'symlink';
        }),
      directoryOnly: false,
    };
  }
  if (namePattern && !/[*?[\]/]/.test(namePattern)
    && (typeFilter === undefined || ['f', 'd', 'l'].includes(typeFilter))) {
    return {
      targets: findMatchingLiteralDescendants(resolvedRoots, namePattern, minDepth, maxDepth, typeFilter),
      directoryOnly: typeFilter === 'd',
    };
  }
  return { targets: [], directoryOnly: false };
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

function stripInlineScriptStrings(script: string): string {
  // Replace quoted string bodies with empty quotes so file names like `old-report-cache-open.tmp`
  // or `copy.tmp` inside string literals never trigger the mutation/exec identifier guard.
  // Template literals with `${...}` interpolation are kept unstripped so embedded expressions stay inspected.
  return script.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\$])*`/g, '""');
}

function extractInlineScriptDeleteTargets(
  program: string,
  args: readonly string[],
  cwd: string | undefined,
  callFailed: boolean,
): string[] {
  const flag = program === 'node' ? ['-e', '--eval'] : ['-c'];
  const flagIndex = args.findIndex((arg) => flag.includes(arg));
  const script = flagIndex >= 0 ? args[flagIndex + 1] : undefined;
  if (!script) return [];
  if (!callFailed && INLINE_MUTATION_OR_EXEC.test(stripInlineScriptStrings(script))) return [];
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
        const nextCwd = resolveDirectoryPath(args[index + 1], gitCwd);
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
    const found = extractFindDeleteTargets(args, cwd);
    return { isDeleteCommand: true, targets: found.targets, directoryOnly: found.directoryOnly };
  }
  if (POWERSHELL_DELETE_PROGRAMS.has(program)) {
    if (program === 'ri' && process.platform !== 'win32'
      && !args.some((arg) => /^-(?:pa(?:th)?|lit(?:eralpath)?|rec(?:urse)?|fo(?:rce)?)(?::|$)/i.test(arg))) {
      return { isDeleteCommand: false, targets: [], directoryOnly: false };
    }
    const targets = extractPowerShellDeleteTargets(args, cwd);
    return { isDeleteCommand: targets.length > 0, targets, directoryOnly: false };
  }
  if (program === 'python' || program === 'python3' || program === 'node') {
    const targets = extractInlineScriptDeleteTargets(program, args, cwd, callFailed);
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
        effectiveCwd = nextDir ? resolveDirectoryPath(nextDir, effectiveCwd) : undefined;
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
