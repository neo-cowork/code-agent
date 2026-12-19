import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MessageMetadata } from '../../shared/contract';
import type { WorkspaceScope } from '../../shared/contract/project';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import {
  getSensitiveSandboxPaths,
  isPathDeniedBySensitiveSandboxPath,
  isProtectedWritePath,
  isSensitiveCredentialPath,
} from '../sandbox/sensitivePaths';
import { createLogger } from '../services/infra/logger';
import { getUserConfigDir } from '../config/configPaths';
import { TASK_OUTPUT_RECORD_FILE } from '../../shared/constants/sandbox';
import { getPermissionModeManager, type PermissionMode } from './modes';
import { resolveEffectiveSessionMode } from './runPolicySnapshot';
import { isEmergencyStopActive } from '../security/emergencyStop';
import { parseShellCommand } from '../security/commandParse';

interface TaskOutputDirectory {
  sessionId: string;
  directory: string;
  requestedDirectory: string;
  active: boolean;
  leases: number;
}

interface TaskOutputFile {
  sessionId: string;
  runId?: string;
  file: string;
  requestedFile: string;
  parentDirectory: string;
  active: boolean;
}

interface TaskOutputScope {
  directory?: TaskOutputDirectory;
  file?: TaskOutputFile;
}

const scope = new AsyncLocalStorage<TaskOutputScope | undefined>();
const logger = createLogger('TaskOutputDirectory');
const RECORD_FILE = TASK_OUTPUT_RECORD_FILE;

interface GrantRecord { directory: string; requestedDirectory: string }

/** Host-written, per-session record of the folder the user named. Written only when a
 * grant is minted from the user's own directive; later runs of the SAME session
 * re-validate it. History text is never re-parsed. */
function recordFilePath(): string {
  return path.join(getUserConfigDir(), RECORD_FILE);
}

function readRecords(): Record<string, GrantRecord> {
  try {
    const parsed = JSON.parse(fs.readFileSync(recordFilePath(), 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, GrantRecord> : {};
  } catch {
    return {};
  }
}

function persistGrant(sessionId: string, record: GrantRecord): void {
  try {
    const records = readRecords();
    records[sessionId] = record;
    fs.mkdirSync(path.dirname(recordFilePath()), { recursive: true });
    fs.writeFileSync(recordFilePath(), JSON.stringify(records), 'utf-8');
  } catch (error) {
    logger.warn('Failed to persist task output directory record', error);
  }
}

/** Re-run every mint-time check against the live filesystem; a retargeted symlink or
 * a now-protected path yields no grant. */
function restoreGrant(sessionId: string): TaskOutputDirectory | undefined {
  const record = readRecords()[sessionId];
  if (!record || typeof record.directory !== 'string' || typeof record.requestedDirectory !== 'string') return undefined;
  try {
    if (!path.isAbsolute(record.requestedDirectory) || record.requestedDirectory.split('/').includes('..')) return undefined;
    const directory = resolveCanonicalRunPath(record.requestedDirectory);
    if (directory !== record.directory || directory === path.parse(directory).root || isProtectedWritePath(directory)) return undefined;
    return { sessionId, directory, requestedDirectory: record.requestedDirectory, active: true, leases: 1 };
  } catch {
    return undefined;
  }
}

type DirectiveRefusalReason = 'negation_or_fence' | 'multiple_directives' | 'invalid_path' | 'root_or_protected';

const rememberedDirectiveRefusals = new Map<string, DirectiveRefusalReason>();

const NEGATED_OR_FENCED_RE = /```|~~~|不要|不得|禁止|勿|别保存|别写|别输出|别导出|\bdo not\b|\bdon't\b|\bnever\b/iu;
const SAVE_AS_PHRASE_RE = /(?:保存为|另存为|保存到|输出为|导出为|\bsave\s+(?:as|to)\b|\bexport\s+(?:as|to)\b|\boutput\s+file\b)/iu;
const SAVE_AS_PHRASE_GLOBAL_RE = new RegExp(SAVE_AS_PHRASE_RE.source, 'giu');
const SAVE_AS_PREFIX_RE = /(?:保存为|另存为|保存到|输出为|导出为|\bsave\s+(?:as|to)\b|\bexport\s+(?:as|to)\b|\boutput\s+file\b)\s*[：:]?\s*/iu;
const CONFINED_SEGMENT_RE = /^(?:\.git|\.husky|\.code-agent|\.agents|\.codex|\.claude|\.npmrc|\.gitconfig|code-agent-policy\.toml|launchagents|\.env(?:\..*)?)$/iu;
const AMBIGUOUS_IN_PATH_RE = /(?:或者|或(?:\s|\/)|\bor\b|\band\b|和\s*\/|\s\/)/iu;
const AMBIGUOUS_CLAUSE_TAIL_RE = /(?:或者|或(?:\s|\/)|\bor\b|\band\b|和\s*\/|、\s*\/|(?:^|[\s，,、])\/[^\s])/iu;
const INLINE_PAIRED_DELIMITERS: ReadonlyArray<readonly [string, string]> = [
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['‘', '’'],
  ['《', '》'],
  ['（', '）'],
  ['(', ')'],
  ['[', ']'],
  ['【', '】'],
];
const INLINE_SYMMETRIC_QUOTES = ['"', "'", '`'] as const;
const PATH_FORBIDDEN_CHAR_RE = /[`'"<>$\\*?[\]{};|&\t\r\0]/u;
const PATH_CLAUSE_STOP_RE = /[，。；！？]/u;
const CLOSING_CITATION_CHAR_RE = /[」』”’》】"'`]/u;
const CITATION_OR_EXAMPLE_RE = /(?:示例|例子|举例|例如|比如|解释|说明一下|含义|意思|原样|如下|\bexample\b|\be\.g\.|\bfor example\b|\bexplain\b)/iu;

// Match the whole lead-in, not just the verb. A new line or comma in reported
// speech must not turn a mention into an independent instruction.
const SAVE_INSTRUCTION_LEAD_RE = /^(?:请?(?:帮我)?(?:[将把](?:成品|结果|文件|它))?|please|then|and)$/iu;
const OUTPUT_TASK_START_RE = /^(?:请?(?:帮我)?(?:制作|生成|做|创建|复制|成品用)|(?:please\s+)?(?:create|generate|make|copy)\b)/iu;

// Ignore only self-contained numeric ratios in the brief. A second colon
// (including one immediately after a ratio) can still introduce quoted text.
const ASPECT_RATIO_RE = /\b[1-9]\d{0,2}[:：][1-9]\d{0,2}\b/gu;

function hasDirectSaveInstruction(beforeVerb: string): boolean {
  const intro = beforeVerb.trimStart().replace(/^\/ppt\s+/iu, '');
  const clauses = intro.split(/[，,。；;！!\n]/u);
  const lead = clauses.pop()?.trim() ?? '';
  if (!SAVE_INSTRUCTION_LEAD_RE.test(lead)) return false;
  if (!clauses.length) return true;
  // A continuation must belong to an output task. Inspect its introduction
  // across lines, including labels introducing quoted text or examples.
  return OUTPUT_TASK_START_RE.test(intro)
    && !/[：:？?]/u.test(intro.replace(ASPECT_RATIO_RE, '')) && !CITATION_OR_EXAMPLE_RE.test(intro);
}

function isInsideInlineQuoteOrBracket(text: string, index: number): boolean {
  const depths = new Array<number>(INLINE_PAIRED_DELIMITERS.length).fill(0);
  const sym = new Array<boolean>(INLINE_SYMMETRIC_QUOTES.length).fill(false);
  for (let i = 0; i < index; i += 1) {
    const ch = text[i];
    if (ch === "'" && i > 0 && /[A-Za-z]/.test(text[i - 1]) && i + 1 < text.length && /[A-Za-z]/.test(text[i + 1])) {
      continue;
    }
    const symIdx = INLINE_SYMMETRIC_QUOTES.indexOf(ch as (typeof INLINE_SYMMETRIC_QUOTES)[number]);
    if (symIdx >= 0) {
      sym[symIdx] = !sym[symIdx];
      continue;
    }
    for (let d = 0; d < INLINE_PAIRED_DELIMITERS.length; d += 1) {
      const [open, close] = INLINE_PAIRED_DELIMITERS[d];
      if (ch === open) depths[d] += 1;
      else if (ch === close && depths[d] > 0) depths[d] -= 1;
    }
  }
  return sym.some(Boolean) || depths.some((depth) => depth > 0);
}

/** Scan an unquoted absolute path starting at `startIndex` through the end of its clause,
 * preserving single spaces and balanced `()` / `（）` inside directory or file names.
 * Rejects forbidden metacharacters, unbalanced parentheses, closing citation brackets,
 * and ambiguous/truncated prefixes. */
function scanAbsoluteSaveAsPath(line: string, startIndex: number): { raw: string; endIndex: number } | undefined {
  if (line[startIndex] !== '/') return undefined;
  let asciiParenDepth = 0;
  let cjkParenDepth = 0;
  let i = startIndex;
  while (i < line.length) {
    const ch = line[i];
    if (PATH_FORBIDDEN_CHAR_RE.test(ch) || CLOSING_CITATION_CHAR_RE.test(ch)) return undefined;
    if (ch === '(') { asciiParenDepth += 1; i += 1; continue; }
    if (ch === ')') {
      if (asciiParenDepth === 0) return undefined;
      asciiParenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === '（') { cjkParenDepth += 1; i += 1; continue; }
    if (ch === '）') {
      if (cjkParenDepth === 0) return undefined;
      cjkParenDepth -= 1;
      i += 1;
      continue;
    }
    if (PATH_CLAUSE_STOP_RE.test(ch) || (ch === ',' && /\s/.test(line[i + 1] ?? ''))) break;
    i += 1;
  }
  if (asciiParenDepth !== 0 || cjkParenDepth !== 0) return undefined;
  const raw = line.slice(startIndex, i).trimEnd().replace(/\.+$/u, '');
  if (!raw || !path.isAbsolute(raw) || raw.endsWith('/') || /\s{2,}|[^\S ]/u.test(raw) || AMBIGUOUS_IN_PATH_RE.test(raw)) {
    return undefined;
  }
  return { raw, endIndex: i };
}

function hasConfinedSegment(filePath: string): boolean {
  return filePath.split(path.sep).some((segment) => segment.length > 0 && CONFINED_SEGMENT_RE.test(segment));
}

function isSafeExactOutputFile(requestedFile: string, canonicalFile: string, parentDirectory: string): boolean {
  const canonicalHome = resolveCanonicalRunPath(os.homedir());
  const root = path.parse(canonicalFile).root;
  const reqBase = path.basename(requestedFile);
  const canBase = path.basename(canonicalFile);
  if (!reqBase || !canBase || reqBase.startsWith('.') || canBase.startsWith('.')) return false;
  if (!/\.[A-Za-z0-9]{1,12}$/u.test(reqBase) || !/\.[A-Za-z0-9]{1,12}$/u.test(canBase)) return false;
  if (canonicalFile === root || canonicalFile === canonicalHome) return false;
  if (!isPathWithinRoot(canonicalFile, canonicalHome)) return false;
  if (hasConfinedSegment(requestedFile) || hasConfinedSegment(canonicalFile)) return false;
  const reqParent = path.dirname(requestedFile);
  if (isProtectedWritePath(requestedFile, { projectRoot: reqParent })
    || isProtectedWritePath(canonicalFile, { projectRoot: parentDirectory })
    || isProtectedWritePath(parentDirectory)) return false;
  if (isSensitiveCredentialPath(requestedFile, { projectRoot: reqParent })
    || isSensitiveCredentialPath(canonicalFile, { projectRoot: parentDirectory })) return false;
  const sensitive = getSensitiveSandboxPaths();
  if (isPathDeniedBySensitiveSandboxPath(requestedFile, sensitive)
    || isPathDeniedBySensitiveSandboxPath(canonicalFile, sensitive)) return false;
  return true;
}

function isRegularOrAbsentFile(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isFile();
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT';
  }
}

function extractExactSaveAsFile(userText: string): { file: string; requestedFile: string; parentDirectory: string } | undefined {
  if (NEGATED_OR_FENCED_RE.test(userText)) return undefined;
  const allMentions = userText.match(SAVE_AS_PHRASE_GLOBAL_RE);
  if (allMentions?.length !== 1) return undefined;
  const phraseMatch = SAVE_AS_PHRASE_RE.exec(userText);
  if (!phraseMatch) return undefined;
  const matchOffset = phraseMatch.index;
  if (!hasDirectSaveInstruction(userText.slice(0, matchOffset))) return undefined;
  if (isInsideInlineQuoteOrBracket(userText, matchOffset)) return undefined;
  const lineStart = userText.lastIndexOf('\n', matchOffset) + 1;
  const lineEndIdx = userText.indexOf('\n', matchOffset);
  const candidateLine = userText.slice(lineStart, lineEndIdx === -1 ? userText.length : lineEndIdx);
  if (/^\s*>/u.test(candidateLine)) return undefined;
  const inLineOffset = matchOffset - lineStart;
  const sentenceStart = Math.max(
    candidateLine.lastIndexOf('。', inLineOffset),
    candidateLine.lastIndexOf('；', inLineOffset),
    candidateLine.lastIndexOf('！', inLineOffset),
    candidateLine.lastIndexOf('？', inLineOffset),
  ) + 1;
  const sentenceEndMatch = /[。；！？]/u.exec(candidateLine.slice(inLineOffset));
  const sentenceEnd = sentenceEndMatch ? inLineOffset + sentenceEndMatch.index + 1 : candidateLine.length;
  const prefixMatch = SAVE_AS_PREFIX_RE.exec(candidateLine.slice(inLineOffset));
  if (prefixMatch?.index !== 0) return undefined;
  const pathStart = inLineOffset + prefixMatch[0].length;
  const scanned = scanAbsoluteSaveAsPath(candidateLine, pathStart);
  if (!scanned) return undefined;
  const { raw, endIndex } = scanned;
  // Only the surrounding prose can mark a directive as an example. A directory
  // or filename may itself contain words like "示例" or "example".
  const context = candidateLine.slice(sentenceStart, pathStart) + candidateLine.slice(endIndex, sentenceEnd);
  if (/[？?]/u.test(context) || CITATION_OR_EXAMPLE_RE.test(context)) return undefined;
  // A space after a possible filename can introduce explanatory prose.
  const trailingText = /\.[a-z0-9]{1,12}\s+/iu.exec(raw);
  if (trailingText && CITATION_OR_EXAMPLE_RE.test(raw.slice(trailingText.index))) return undefined;
  const afterPath = candidateLine.slice(endIndex);
  const clauseTail = afterPath.split(/[。；！？\n]/u)[0] ?? '';
  if (AMBIGUOUS_CLAUSE_TAIL_RE.test(clauseTail)) return undefined;
  // Never split a filename at 、 and grant its prefix. Reject path lists and
  // separate filenames, while keeping version markers such as 销售.v2、运营.pptx.
  if (/\s、|、(?:[\s/~.]|$)|\.(?!v\d+、)[a-z0-9]{1,12}、/iu.test(raw)) return undefined;
  const parts = raw.split('/');
  if (parts.includes('..') || parts.includes('.')) return undefined;
  try {
    const requestedFile = path.resolve(raw);
    if (!isRegularOrAbsentFile(requestedFile)) return undefined;
    const reqParent = path.dirname(requestedFile);
    try {
      if (!fs.statSync(reqParent).isDirectory()) return undefined;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return undefined;
    }
    const file = resolveCanonicalRunPath(requestedFile);
    const parentDirectory = resolveCanonicalRunPath(reqParent);
    if (!isSafeExactOutputFile(requestedFile, file, parentDirectory)) return undefined;
    return { file, requestedFile, parentDirectory };
  } catch {
    return undefined;
  }
}

/** Only an explicit output directive in the new user's own task can grant a folder.
 * Never scan history, attachments, model output, recovery or automated input. Ambiguous
 * prose stays on the existing confirmation path; a path mention alone is not consent. */
export async function withTaskOutputDirectory<T>(input: {
  sessionId: string | null;
  runId?: string;
  userText: string;
  metadata?: MessageMetadata;
  internal: boolean;
  /** Host-owned auxiliary execution of this same task, not a fresh source of consent. */
  inherit?: boolean;
  /** Unattended (cron / heartbeat) turn: never mints or restores. */
  unattended?: boolean;
}, run: () => Promise<T>): Promise<T> {
  const metadata = input.metadata;
  const manager = getPermissionModeManager();
  const effectiveBypass = Boolean(
    input.sessionId && resolveEffectiveSessionMode(input.sessionId) === 'bypassPermissions',
  );
  let grant: TaskOutputDirectory | undefined;
  let fileGrant: TaskOutputFile | undefined;
  // When the user's text carries an output-directory directive line that mints nothing
  // this turn, the freshest instruction outranks any folder recorded for this session:
  // silently re-applying the stale grant would authorize a folder the user just moved
  // away from, so the turn runs with no grant (normal confirmation path covers writes).
  let directiveRefusal: DirectiveRefusalReason | undefined;
  const inherited = scope.getStore()?.directory;
  if (input.inherit && inherited?.active && inherited.sessionId === input.sessionId
    && !metadata?.automation && effectiveBypass) {
    grant = inherited;
    grant.leases += 1;
    logger.info('Task output directory inherited by auxiliary run', { sessionId: grant.sessionId });
  }
  const visibleUserTurn = Boolean(
    input.sessionId && !input.internal && !input.inherit && !input.unattended
    && !manager.isUnattendedSession(input.sessionId)
    && !metadata?.automation && !metadata?.agentTeam
    && !metadata?.channel && !metadata?.telemetryRecovered && !metadata?.runtimeSteer
    && !isEmergencyStopActive() && effectiveBypass,
  );
  if (!grant && visibleUserTurn && input.sessionId) {
    // A complete, unquoted directive line with one absolute path. No generic path
    // extraction / model inference, shell expansion, relative path or multiple grants.
    const directives = input.userText.split(/\r?\n/).filter((line) =>
      /(?:^输出目录|(?:^|[，；])成品都存到同一目录)[：:]/u.test(line));
    const negatedOrFenced = /```|~~~|不要|不得|禁止|勿|\bdo not\b|\bdon't\b/iu.test(input.userText);
    const raw = directives.length === 1 && !negatedOrFenced
      ? directives[0].match(/(?:^输出目录|(?:^|[，；])成品都存到同一目录)[：:]\s*(\/[^\s`'"<>$\\]+)\s*$/u)?.[1]
      : undefined;
    if (raw && path.isAbsolute(raw) && !raw.split('/').includes('..')) {
      try {
        const directory = resolveCanonicalRunPath(raw);
        if (directory !== path.parse(directory).root && !isProtectedWritePath(directory)) {
          grant = { sessionId: input.sessionId, directory, requestedDirectory: path.resolve(raw), active: true, leases: 1 };
          persistGrant(input.sessionId, { directory, requestedDirectory: grant.requestedDirectory });
        } else {
          directiveRefusal = 'root_or_protected';
        }
      } catch {
        // Path analysis failure cannot mint an authorization.
        directiveRefusal = 'invalid_path';
      }
    } else if (directives.length >= 1) {
      if (negatedOrFenced) directiveRefusal = 'negation_or_fence';
      else if (directives.length > 1) directiveRefusal = 'multiple_directives';
      else directiveRefusal = 'invalid_path';
    }
    if (directiveRefusal) {
      rememberedDirectiveRefusals.set(input.sessionId, directiveRefusal);
      logger.warn('Task output directory directive refused; session grant restore skipped',
        { sessionId: input.sessionId, reason: directiveRefusal });
    } else {
      rememberedDirectiveRefusals.delete(input.sessionId);
    }
  }
  if (visibleUserTurn && input.sessionId) {
    const parsedFile = extractExactSaveAsFile(input.userText);
    if (parsedFile) {
      fileGrant = {
        sessionId: input.sessionId,
        runId: input.runId,
        ...parsedFile,
        active: true,
      };
    }
  }
  if (!grant && input.sessionId && !input.unattended && !manager.isUnattendedSession(input.sessionId)
    && !metadata?.automation && !metadata?.agentTeam && !metadata?.channel
    && !isEmergencyStopActive() && effectiveBypass) {
    if (!directiveRefusal) {
      const rememberedRefusal = input.internal ? rememberedDirectiveRefusals.get(input.sessionId) : undefined;
      if (rememberedRefusal) {
        logger.warn('Task output directory restore skipped for derived run after refused directive',
          { sessionId: input.sessionId, reason: rememberedRefusal });
      } else {
        grant = restoreGrant(input.sessionId);
        if (grant) logger.info('Task output directory restored for session', { sessionId: grant.sessionId, directory: grant.directory });
      }
    }
  }
  const activeScope: TaskOutputScope | undefined = grant || fileGrant
    ? { directory: grant, file: fileGrant }
    : undefined;
  return scope.run(activeScope, async () => {
    if (grant) logger.info('Task output directory authorized', { sessionId: grant.sessionId, directory: grant.directory });
    if (fileGrant) logger.info('Task output file authorized', { sessionId: fileGrant.sessionId, runId: fileGrant.runId, file: fileGrant.file });
    try {
      return await run();
    } finally {
      // Detached children retain these objects, so clearing ALS alone is insufficient.
      if (grant && --grant.leases === 0) {
        grant.active = false;
        logger.info('Task output directory expired', { sessionId: grant.sessionId });
      }
      if (fileGrant) {
        fileGrant.active = false;
        logger.info('Task output file expired', { sessionId: fileGrant.sessionId, runId: fileGrant.runId });
      }
    }
  });
}

/** A quoted heredoc body (`<<'PY'`) is never expanded or run by the invoking shell; it is plain
 * stdin for the program (e.g. a python script). Dropping it lets the guard see the real command
 * line. Bodies fed to a shell interpreter or eval are kept, because those do get executed. */
function withoutInertHeredocBodies(command: string): string {
  return command.replace(/<<-?[ \t]*(['"])([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/gu,
    (match, _quote: string, _tag: string, rest: string, offset: number) => {
      const lineStart = command.lastIndexOf('\n', offset - 1) + 1;
      // Interpreter word anywhere on the heredoc's command line (before `<<` or in the
      // trailing part, e.g. `| bash`, `| xargs sh`) means the body may be executed.
      const line = command.slice(lineStart, offset) + rest;
      return /\b(?:sh|bash|zsh|dash|ksh|eval|source)\b/u.test(line) ? match : rest;
    });
}

const LEADING_LITERAL_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"$`\\]*)"|'([^']*)'|([^\s$`'"\\;|&<>()]+))(?:\s*(?:&&|;)\s*|$)/;

/** Inline only single-assignment, literal, non-env local variables (e.g. `SRC="..."`, `DST_DIR="..."`)
 * before checking shell expansions for exact-file literal sandbox allowances. Env vars (`$HOME`,
 * `$PATH`), dynamic RHS (`$(...)`, `$OTHER`), and reassigned variables stay unexpanded and rejected. */
function inlineSafeLocalShellVars(command: string): string {
  const assignmentCounts = new Map<string, number>();
  for (const match of command.matchAll(/(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)=/gu)) {
    const name = match[1];
    assignmentCounts.set(name, (assignmentCounts.get(name) ?? 0) + 1);
  }
  const vars = new Map<string, string>();
  const out: string[] = [];
  for (const line of command.split('\n')) {
    let rest = line.trim();
    while (rest.length > 0) {
      const assign = LEADING_LITERAL_ASSIGN_RE.exec(rest);
      if (!assign) break;
      const name = assign[1];
      const value = assign[2] ?? assign[3] ?? assign[4] ?? '';
      if ((name in process.env) || assignmentCounts.get(name) !== 1 || vars.has(name)) break;
      vars.set(name, value);
      rest = rest.slice(assign[0].length).trimStart();
    }
    if (!rest) continue;
    const rewritten = vars.size > 0
      ? rest.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/gu, (match, braced?: string, bare?: string) => {
        const key = braced ?? bare;
        return key && vars.has(key) ? (vars.get(key) as string) : match;
      })
      : rest;
    out.push(rewritten);
  }
  return out.join('\n');
}

function isSafeShellCommandForTaskOutput(command: string, allowLocalLiteralVars = false): boolean {
  // `$?` `$#` `$$` `$!` expand to numbers only, so they cannot name a path; every other
  // expansion form (`$VAR`, `${..}`, `$(..)`, backticks, process substitution) stays rejected.
  const withoutHeredocs = withoutInertHeredocBodies(command);
  const candidate = allowLocalLiteralVars ? inlineSafeLocalShellVars(withoutHeredocs) : withoutHeredocs;
  const inspected = candidate.replace(/\$[?#$!]/gu, '');
  if (/\$|`|<\(|>\(/u.test(inspected)) return false;
  const parsed = parseShellCommand(inspected);
  return !parsed.parsingFailed && parsed.uncertain.length === 0;
}

/** Add only this task's folder to an already-required OS write jail. Approval,
 * command policy and sensitive-path denials remain separate authoritative gates. */
export function taskOutputDirectoryForShell(sessionId: string | undefined, mode: PermissionMode, command: string, workspaceScope?: WorkspaceScope): string | undefined {
  const grant = scope.getStore()?.directory;
  if (!grant || !isSafeShellCommandForTaskOutput(command)) return undefined;
  // A selected output folder does not override a Project Source's read-only promise,
  // including when the selected folder contains that Source rather than vice versa.
  if (workspaceScope?.roots.some((root) => root.access === 'read_only'
    && (isPathWithinRoot(grant.directory, resolveCanonicalRunPath(root.path))
      || isPathWithinRoot(resolveCanonicalRunPath(root.path), grant.directory)))) return undefined;
  return isTaskOutputPathAuthorized({ sessionId, mode, target: grant.directory, cwd: grant.directory })
    ? grant.directory : undefined;
}

/** Return the exact output file allowance for a foreground shell command in the owning turn.
 * Never widens to the parent directory or sibling files, and rechecks live paths every call. */
function taskOutputFileForShell(
  sessionId: string | undefined,
  mode: PermissionMode,
  command: string,
  workspaceScope?: WorkspaceScope,
  runId?: string,
): string | undefined {
  const grant = scope.getStore()?.file;
  if (!grant?.active || !sessionId || sessionId !== grant.sessionId) return undefined;
  if (grant.runId && runId && grant.runId !== runId) return undefined;
  if (mode !== 'bypassPermissions' || isEmergencyStopActive()) return undefined;
  if (resolveEffectiveSessionMode(sessionId) !== 'bypassPermissions') return undefined;
  if (getPermissionModeManager().isUnattendedSession(sessionId)) return undefined;
  if (!isSafeShellCommandForTaskOutput(command, true)) return undefined;
  try {
    if (workspaceScope?.roots.some((root) => {
      if (root.access !== 'read_only') return false;
      const roRoot = resolveCanonicalRunPath(root.path);
      return isPathWithinRoot(grant.file, roRoot)
        || isPathWithinRoot(roRoot, grant.file)
        || isPathWithinRoot(grant.requestedFile, roRoot);
    })) return undefined;
    if (!isRegularOrAbsentFile(grant.requestedFile)) return undefined;
    if (resolveCanonicalRunPath(grant.requestedFile) !== grant.file) return undefined;
    if (resolveCanonicalRunPath(path.dirname(grant.requestedFile)) !== grant.parentDirectory) return undefined;
    return isSafeExactOutputFile(grant.requestedFile, grant.file, grant.parentDirectory)
      ? grant.file : undefined;
  } catch {
    return undefined;
  }
}

/** Combined foreground shell sandbox allowances from the active task output authority. */
export function taskOutputSandboxForShell(
  sessionId: string | undefined,
  mode: PermissionMode,
  command: string,
  workspaceScope?: WorkspaceScope,
  runId?: string,
): { directory?: string; file?: string } {
  return {
    directory: taskOutputDirectoryForShell(sessionId, mode, command, workspaceScope),
    file: taskOutputFileForShell(sessionId, mode, command, workspaceScope, runId),
  };
}

/** Recheck real paths on every use; symlink retargets cannot widen the frozen grant. */
export function isTaskOutputPathAuthorized(input: {
  sessionId?: string;
  mode?: PermissionMode;
  target: string;
  cwd: string;
}): boolean {
  const grant = scope.getStore()?.directory;
  if (!grant?.active || input.sessionId !== grant.sessionId || input.mode !== 'bypassPermissions') return false;
  if (isEmergencyStopActive()) return false;
  try {
    const lexical = path.resolve(input.cwd, input.target);
    const canonical = resolveCanonicalRunPath(lexical);
    return resolveCanonicalRunPath(grant.requestedDirectory) === grant.directory
      && (isPathWithinRoot(lexical, grant.requestedDirectory) || isPathWithinRoot(lexical, grant.directory))
      && isPathWithinRoot(canonical, grant.directory)
      && !isProtectedWritePath(canonical, { projectRoot: grant.directory });
  } catch {
    return false;
  }
}
