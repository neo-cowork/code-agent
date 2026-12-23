import * as os from 'node:os';
import path from 'node:path';
import { resolveCanonicalRunPath } from '../../runtime/runContext';
import { isPathWithinRoot } from '../../runtime/workspaceScope';
import { resolveSandboxNetworkPolicy } from '../../sandbox/networkPolicy';
import { parseShellCommand } from '../../security/commandParse';
import { detectScreenshotFailureCause } from '../../permissions/envAssist/screenshotFailureCause';
import { isAppleEventsDenied } from '../../connectors/native/appleScriptFailure';
import { containsAppleScriptCommand } from '../../permissions/shellDesktopAutomation';

const SANDBOX_DENIAL_PATTERN = /\bEPERM\b|Operation not permitted/i;
const SYSTEM_EXECUTABLE_PATH_PATTERN = /^\/(?:bin|sbin|usr\/bin|usr\/sbin|System\/Library|System\/Volumes)\//;

function expandLeadingTildeAndPathVars(rawPath: string, workingDirectory?: string): string {
  const home = os.homedir();
  if (rawPath === '~') return home;
  if (rawPath.startsWith('~/')) return path.join(home, rawPath.slice(2));
  let expanded = rawPath
    .replace(/\$\{HOME\}|\$HOME(?=$|[\\/])/g, home)
    .replace(/\$\{TMPDIR\}|\$TMPDIR(?=$|[\\/])/g, () => (process.env.TMPDIR || os.tmpdir()).replace(/[\\/]+$/, ''));
  if (workingDirectory) {
    expanded = expanded.replace(/\$\{PWD\}|\$PWD(?=$|[\\/])/g, workingDirectory.replace(/[\\/]+$/, ''));
  }
  return expanded;
}

function normalizedDiagnosticPathVariants(rawPath: string, workingDirectory?: string): Set<string> {
  const variants = new Set<string>();
  const trimmed = rawPath.trim();
  if (!trimmed) return variants;
  const expanded = expandLeadingTildeAndPathVars(trimmed, workingDirectory);
  if (path.isAbsolute(expanded)) {
    const resolved = path.resolve(expanded);
    variants.add(resolved);
    if (resolved === '/tmp' || resolved.startsWith('/tmp/')) variants.add(`/private${resolved}`);
    else if (resolved === '/private/tmp' || resolved.startsWith('/private/tmp/')) variants.add(resolved.slice('/private'.length));
    try {
      variants.add(resolveCanonicalRunPath(resolved));
    } catch {
      // Keep lexical resolved path when canonical resolution is unavailable.
    }
    return variants;
  }
  if (workingDirectory) {
    const resolved = path.resolve(workingDirectory, expanded);
    variants.add(resolved);
    try {
      variants.add(resolveCanonicalRunPath(resolved));
    } catch {
      // Keep lexical resolved path when canonical resolution is unavailable.
    }
    return variants;
  }
  variants.add(path.normalize(expanded));
  return variants;
}

const SHELL_VAR_TOKEN_RE = /\$(?:\{[^}]+\}|\([^)]+\)|[A-Za-z_][A-Za-z0-9_]*|[0-9@#?*!$])/;
const SHELL_VAR_SPLIT_RE = /(\$(?:\{[^}]+\}|\([^)]+\)|[A-Za-z_][A-Za-z0-9_]*|[0-9@#?*!$]))/g;

function normalizeTemplateWithVars(templatePath: string): string {
  const posixPath = templatePath.replace(/\\/g, '/');
  const rawSegments = posixPath.split('/');
  const out: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '' && out.length === 0) {
      out.push('');
      continue;
    }
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      const prev = out[out.length - 1];
      if (prev === undefined || prev === '') continue;
      if (SHELL_VAR_TOKEN_RE.test(prev)) {
        // "$D/.." still resolves to an arbitrary ancestor path prefix; keep a wildcard token.
        out[out.length - 1] = '${__VAR__}';
      } else if (prev !== '..') {
        out.pop();
      } else {
        out.push('..');
      }
      continue;
    }
    out.push(seg);
  }
  return out.join('/') || '/';
}

function buildVariableTemplateRegex(templatePath: string): RegExp {
  const parts = templatePath.replace(/\\/g, '/').split(SHELL_VAR_SPLIT_RE);
  const regexBody = parts
    .map((part, idx) => (SHELL_VAR_TOKEN_RE.test(part)
      ? (idx === 0 && part === '${__VAR__}' ? '.*' : '.+')
      : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${regexBody}$`);
}

function variableRedirectTemplateMatches(rawTarget: string, candidatePath: string, workingDirectory?: string): boolean {
  const expanded = expandLeadingTildeAndPathVars(rawTarget.trim(), workingDirectory);
  if (!SHELL_VAR_TOKEN_RE.test(expanded)) return false;
  // Never allow an unexpanded variable redirect template to match a system executable denial (e.g. /bin/ps).
  if (SYSTEM_EXECUTABLE_PATH_PATTERN.test(candidatePath)) return false;
  const templatePath = !expanded.startsWith('/') && !expanded.startsWith('$') && workingDirectory
    ? `${workingDirectory.replace(/[\\/]+$/, '')}/${expanded.replace(/^\.\//, '')}`
    : expanded;
  const matchers = [buildVariableTemplateRegex(templatePath)];
  const normalizedTemplate = normalizeTemplateWithVars(templatePath);
  if (normalizedTemplate !== templatePath.replace(/\\/g, '/')) {
    matchers.push(buildVariableTemplateRegex(normalizedTemplate));
  }
  const candidateForms = new Set<string>([
    expandLeadingTildeAndPathVars(candidatePath.trim(), workingDirectory).replace(/\\/g, '/'),
  ]);
  for (const variant of normalizedDiagnosticPathVariants(candidatePath, workingDirectory)) {
    candidateForms.add(variant.replace(/\\/g, '/'));
  }
  for (const candidate of candidateForms) {
    if (matchers.some((matcher) => matcher.test(candidate))) return true;
  }
  return false;
}

function diagnosticPathsMatch(left: string, right: string, workingDirectory?: string): boolean {
  const leftVariants = normalizedDiagnosticPathVariants(left, workingDirectory);
  if (leftVariants.size === 0) return false;
  const rightVariants = normalizedDiagnosticPathVariants(right, workingDirectory);
  for (const variant of leftVariants) {
    if (rightVariants.has(variant)) return true;
  }
  return variableRedirectTemplateMatches(left, right, workingDirectory);
}

function isInvokedCommandPath(
  executions: ReturnType<typeof parseShellCommand>['executions'],
  candidatePath: string,
  workingDirectory?: string,
): boolean {
  const candidateVariants = normalizedDiagnosticPathVariants(candidatePath, workingDirectory);
  const candidateBase = path.posix.basename(candidatePath.replace(/\\/g, '/'));
  for (const exec of executions) {
    for (const prog of [exec.originalProgram, exec.program]) {
      if (!prog) continue;
      if (prog.includes('/') || prog.includes('\\')) {
        for (const variant of normalizedDiagnosticPathVariants(prog, workingDirectory)) {
          if (candidateVariants.has(variant)) return true;
        }
      } else if (SYSTEM_EXECUTABLE_PATH_PATTERN.test(candidatePath) && prog === candidateBase) {
        return true;
      }
    }
  }
  return false;
}

function isExplicitCommandRedirectTarget(
  command: string | undefined,
  candidatePath: string,
  workingDirectory?: string,
): boolean {
  if (!command) return false;
  const parsed = parseShellCommand(command);
  if (parsed.parsingFailed) {
    // Only match explicit redirect targets using full normalized path equality (or safe variable template).
    for (const match of command.matchAll(/(?:^|[^<])>>?\s*(?:'([^']+)'|"([^"]+)"|([^\s;&|]+))/g)) {
      const targetPath = match[1] ?? match[2] ?? match[3];
      if (targetPath && diagnosticPathsMatch(targetPath, candidatePath, workingDirectory)) {
        return true;
      }
    }
    return false;
  }
  const candidateIsInvoked = isInvokedCommandPath(parsed.executions, candidatePath, workingDirectory);
  return parsed.writeTargets.some((target) => {
    if (target.source !== 'redirect') return false;
    const expanded = expandLeadingTildeAndPathVars(target.path.trim(), workingDirectory);
    if (SHELL_VAR_TOKEN_RE.test(expanded)) {
      if (candidateIsInvoked) return false;
      return variableRedirectTemplateMatches(target.path, candidatePath, workingDirectory);
    }
    return diagnosticPathsMatch(target.path, candidatePath, workingDirectory);
  });
}

/**
 * Path from a sandbox write denial. npm also prints `error path <file>` for
 * ENOENT and other codes; those lines are not a denied write unless the
 * failure text itself is EPERM / Operation not permitted.
 *
 * When `command` is supplied, shell-prefixed `Operation not permitted` lines
 * (such as macOS Seatbelt blocking execution of setuid `/bin/ps`:
 * `bash: /bin/ps: Operation not permitted`) are verified against the command's
 * actual output redirections so a denied binary exec is never misreported as a
 * file write escalation.
 */
export function sandboxDeniedWritePath(
  failureText: string,
  command?: string,
  workingDirectory?: string,
): string | undefined {
  if (!SANDBOX_DENIAL_PATTERN.test(failureText)) return undefined;
  return readSandboxDeniedWritePath(failureText, command, workingDirectory);
}

/**
 * Python raises the same `PermissionError: [Errno 1] Operation not permitted:
 * '<path>'` for reads and writes alike (open, os.stat, os.listdir …), so the
 * error line alone cannot prove a denied write. The traceback frames above it
 * must name a write call; otherwise a seatbelt read denial (os.stat on
 * ~/.npmrc …) would open the widen card and re-run with a write grant the
 * still-denied read cannot use (PR #2420 review).
 */
const PYTHON_PERMISSION_ERROR_PATTERN = /\bPermissionError:\s*\[Errno\s+1\]\s+Operation not permitted:\s*['"]([^'"\r\n]+)['"]/gi;
const PYTHON_WRITE_CALL_PATTERN = new RegExp(
  [
    // open(p, 'w'/'wb'/'a'/'x'/'r+'…) / ZipFile(p, 'w'): the mode literal must
    // contain w/a/x/+; a bare 'r'/'rb' mode or no mode at all is a read.
    String.raw`\b(?:open|ZipFile)\s*\([^()\r\n]*(?:,\s*|\bmode\s*=\s*)['"][rwaxbt+]*[wax+][rwaxbt+]*['"]`,
    // calls that write by name alone (os.* and pathlib/zipfile methods share them)
    String.raw`\b(?:makedirs|mkdir|rmdir|remove|unlink|rename|replace|truncate|chmod|lchmod|chown|symlink|link|utime|touch|write|writelines|writestr|write_text|write_bytes|symlink_to|hardlink_to)\s*\(`,
  ].join('|'),
  'i',
);

function pythonDeniedWritePath(failureText: string): { path: string; innermostCall: string } | undefined {
  for (const match of failureText.matchAll(PYTHON_PERMISSION_ERROR_PATTERN)) {
    const frames = pythonTracebackSourceLines(failureText, match.index);
    if (frames?.some((line) => PYTHON_WRITE_CALL_PATTERN.test(line))) {
      return { path: match[1] as string, innermostCall: frames[0] ?? '' };
    }
  }
  return undefined;
}

/**
 * Source lines of the traceback block ending at `errorIndex`, innermost frame
 * first, or undefined when the exception is not preceded by a traceback (a bare
 * re-quoted error line proves nothing either way). Frame headers
 * (`File "…", line N`), the `~~~^^^` anchors under them and blank separators
 * are skipped; the `Traceback` header ends the block, and an earlier exception
 * line or chain separator (`During handling …`) invalidates it, so frames of a
 * previous exception cannot vouch for this one.
 */
function pythonTracebackSourceLines(text: string, errorIndex: number): string[] | undefined {
  const lines = text.slice(0, errorIndex).split(/\r?\n/);
  const source: string[] = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? '';
    if (!line.trim()) continue;
    if (/^[\s~^!_.]+$/.test(line)) continue; // `~~~^^^` anchors / `____` separators
    if (/^\s*File\s+"/.test(line)) continue; // frame header (source may follow)
    if (/^\s*Traceback\b/.test(line)) return source; // block start reached
    // A previous exception's message or a chained-exception separator: frames
    // above it belong to that exception, not this one.
    if (/^\s*(?:[A-Za-z_][\w.]*\s*:|During handling|The above exception)/.test(line)) return undefined;
    source.push(line);
  }
  return undefined; // ran off the top without a Traceback header
}

/**
 * Only shapes that prove a *write* was denied may open the widen-sandbox card.
 * The generic `<cmd>: <path>: Operation not permitted` form also comes from
 * macOS TCC / deniedReadRoots read denials (`find: ~/Library/Mail: …`); offering
 * a write grant there lies about the cause and re-runs the whole command for
 * nothing (PR #2191 review). That form stays diagnostics-only.
 */
const NODE_WRITE_ERROR_PATTERN = /\bEPERM\b[^\r\n]*?\b(open|mkdir|rmdir|unlink|rename|chmod|chown|copyfile|symlink|link|truncate|utimes)\s+['"]([^'"\r\n]+)['"]/gi;

/**
 * Node raises the SAME `Error: EPERM: operation not permitted, open '<path>'`
 * for a seatbelt read denial and a write denial; only the stack frames under
 * the error line tell them apart (`at Object.readFileSync` vs
 * `at Object.writeFileSync`) — the same ambiguity PR #2420 resolved for Python
 * tracebacks. Frames naming a read API with no write API among them prove the
 * denied call was a read, and a write grant the still-denied read cannot use
 * must not be offered (it would point the user at a credential file).
 */
const NODE_READ_FRAME_PATTERN = /\b(?:readFile\w*|createReadStream|ReadStream|readdir\w*|opendir\w*)\b/;
const NODE_WRITE_FRAME_PATTERN = /\b(?:writeFile\w*|appendFile\w*|createWriteStream|WriteStream)\b/;

/**
 * Stack lines directly under a Node error line: `    at …` frames (sync and
 * `at async …`), plus the `Emitted 'error' event on <Stream> instance at:`
 * header an unhandled stream error prints instead — that header names the
 * stream class (ReadStream / WriteStream), so it counts as a frame. Anything
 * else (the `errno` property block, a blank line, a re-quoted message) ends
 * the block; no frames below the error line proves nothing either way.
 */
function nodeErrorFramesBelow(text: string, errorIndex: number): string[] | undefined {
  const lines = text.slice(errorIndex).split(/\r?\n/);
  const frames: string[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!/^\s*(?:at\s|Emitted\s)/.test(line)) break;
    frames.push(line);
  }
  return frames.length > 0 ? frames : undefined;
}

function nodeOpenDeniedByRead(text: string, errorIndex: number): boolean {
  const frames = nodeErrorFramesBelow(text, errorIndex);
  if (!frames) return false;
  return frames.some((line) => NODE_READ_FRAME_PATTERN.test(line))
    && !frames.some((line) => NODE_WRITE_FRAME_PATTERN.test(line));
}

function readSandboxDeniedWritePath(
  failureText: string,
  command?: string,
  workingDirectory?: string,
): string | undefined {
  for (const match of failureText.matchAll(NODE_WRITE_ERROR_PATTERN)) {
    // The `open` shape alone is ambiguous between a read and a write denial;
    // only proven-read frames (read API and no write API) skip the match. No
    // frames or ambiguous frames (`at Object.openSync`) keep today's result.
    if (match[1] === 'open' && match.index !== undefined && nodeOpenDeniedByRead(failureText, match.index)) continue;
    // `copyfile '<src>' -> '<dst>'` prints the FIRST quoted operand as the
    // source, which is also `req->path` for BOTH errors (libuv uv__fs_copyfile),
    // so a read-denied source and a write-denied destination are byte-identical
    // apart from the paths. A write grant can only ever target the destination,
    // and a grant on the source would ask the user to allow writing a file it
    // merely fails to read; the destination is therefore the only operand we
    // return. Residual (accepted): a read-denied source still yields a card
    // whose retry cannot succeed — misleading, but never a grant on the source.
    if (match[1] === 'copyfile') {
      const rest = match.index !== undefined ? failureText.slice(match.index + match[0].length) : '';
      const dest = /^\s*->\s*['"]([^'"\r\n]+)['"]/.exec(rest)?.[1];
      if (!dest) continue;
      return dest;
    }
    return match[2];
  }

  const pythonWrite = pythonDeniedWritePath(failureText);
  if (pythonWrite) return pythonWrite.path;

  const npmErrorPath = /(?:^|\n)(?:npm (?:error|ERR!)\s+)?path\s+([^\r\n]+)/im.exec(failureText)?.[1]?.trim();
  if (npmErrorPath) return npmErrorPath;

  // shell redirection: `/bin/sh: /path: Operation not permitted`, `bash: line 1: /path: …`, `zsh: operation not permitted: /path`
  // Guard against denied binary execution (e.g. `bash: /bin/ps: Operation not permitted` under macOS Seatbelt):
  // the shell prints the exact same line format when execve returns EPERM!
  const shellRedirect = /(?:^|\n)(?:\/\S*\/)?(?:bash|sh|zsh|dash)(?:-?[\d.]*)?(?::\s+line\s+\d+)?:\s+((?:~|\/)[^:\r\n]+):\s+Operation not permitted\b/im.exec(failureText)?.[1]?.trim()
    ?? /(?:^|\n)zsh:\s+operation not permitted:\s+((?:~|\/)[^\r\n]+)/im.exec(failureText)?.[1]?.trim();
  if (shellRedirect) {
    if (command !== undefined) {
      if (isExplicitCommandRedirectTarget(command, shellRedirect, workingDirectory)) return shellRedirect;
    } else if (!SYSTEM_EXECUTABLE_PATH_PATTERN.test(shellRedirect)) {
      return shellRedirect;
    }
  }

  // write utilities: `mkdir: /path: Operation not permitted`, `cp: /path: …`
  const writeUtilityPath = /(?:^|\n)(?:mkdir|touch|cp|mv|rm|rmdir|tee|install|ln|chmod|chown|truncate)(?:\s+\S+)?:\s+((?:~|\/)[^:\r\n]+):\s+Operation not permitted\b/im.exec(failureText)?.[1]?.trim();
  if (writeUtilityPath) return writeUtilityPath;

  // chmod's real shapes put prose after the first colon, so the write-utilities
  // form above misses them: macOS/BSD `chmod: Unable to change file mode on
  // <path>: Operation not permitted` (the path may contain spaces) and GNU
  // `chmod: changing permissions of '<path>': Operation not permitted` — on
  // macOS GNU coreutils installs as `gchmod` and prefixes the line with it.
  return /(?:^|\n)chmod:\s+Unable to change file mode on\s+((?:~|\/).+?):\s+Operation not permitted\b/im.exec(failureText)?.[1]?.trim()
    ?? /(?:^|\n)g?chmod:\s+changing permissions of\s+'((?:~|\/)[^'\r\n]+)':\s+Operation not permitted\b/im.exec(failureText)?.[1]?.trim();
}

/**
 * True when the denied write was creating a directory (node `mkdir` EPERM,
 * shell `mkdir: <path>: Operation not permitted`, or a Python traceback whose
 * innermost frame names `mkdir`/`makedirs`). A seatbelt subpath grant on a
 * directory that does not exist yet lets the retry create it and write any name
 * inside, so policy must treat the missing path as a directory (PR #2191 review).
 */
export function sandboxDeniedWriteCreatesDirectory(failureText: string): boolean {
  if (!SANDBOX_DENIAL_PATTERN.test(failureText)) return false;
  if (/\bEPERM\b[^\r\n]*?\bmkdir\s+['"]/i.test(failureText)) return true;
  if (/(?:^|\n)mkdir:\s+(?:~|\/)[^:\r\n]+:\s+Operation not permitted\b/im.test(failureText)) return true;
  const pythonWrite = pythonDeniedWritePath(failureText);
  return pythonWrite !== undefined && /\b(?:makedirs|mkdir)\s*\(/.test(pythonWrite.innermostCall);
}

function readSandboxDeniedPath(failureText: string): string | undefined {
  const nodeErrorPath = /\bEPERM\b[^\r\n]*?\b(?:open|mkdir|unlink|rename|scandir|stat|lstat|access|chmod|chown)\s+['"]([^'"\r\n]+)['"]/i.exec(failureText)?.[1];
  if (nodeErrorPath) return nodeErrorPath;

  const npmErrorPath = /(?:^|\n)(?:npm (?:error|ERR!)\s+)?path\s+([^\r\n]+)/im.exec(failureText)?.[1]?.trim();
  if (npmErrorPath) return npmErrorPath;

  return /(?:^|\n)[^:\r\n]+:\s+((?:~|\/)[^:\r\n]+):\s+Operation not permitted\b/im.exec(failureText)?.[1]?.trim();
}

export function diagnoseSandboxDenial(input: {
  failureText: string;
  sandboxed?: boolean;
  workingDirectory?: string;
  command?: string;
}): string | undefined {
  if (!input.sandboxed || !SANDBOX_DENIAL_PATTERN.test(input.failureText)) return undefined;

  const deniedPath = readSandboxDeniedPath(input.failureText);
  const insideWorkspace = !deniedPath || !path.isAbsolute(deniedPath) || (input.workingDirectory !== undefined && isPathWithinRoot(deniedPath, input.workingDirectory));
  if (insideWorkspace && /[\\/]?\.env(?:\.[\w-]+)?['"]?(?:$|\s|:)/m.test(deniedPath ?? input.failureText)) {
    return '沙盒拒绝：没有请用户确认过的命令读不了 .env（里面通常是密钥）。下一步：把 .env 的路径直接写进命令里（例如作为脚本参数），会请用户确认。';
  }
  if (insideWorkspace && /(?:^|[\\/])\.(?:git|husky)(?:[\\/'":]|$)/m.test(deniedPath ?? input.failureText)) {
    return '沙盒拒绝：这条命令没有逐次请用户确认，不能改 .git 或 .husky。下一步：装依赖时加 --ignore-scripts 重试；确实要改就单独用一条写明该路径的命令，会请用户确认。';
  }
  if (
    deniedPath
    && SYSTEM_EXECUTABLE_PATH_PATTERN.test(deniedPath)
    && !isExplicitCommandRedirectTarget(input.command, deniedPath, input.workingDirectory)
  ) {
    return `沙盒限制：当前沙盒不允许执行系统受限程序 ${deniedPath}（例如查询其他进程信息），并非写入该文件。请改用工作区内或隔离工具检查。`;
  }
  return deniedPath
    ? `沙盒拒绝：${deniedPath}（沙盒只允许写 ${input.workingDirectory ?? '工作目录'} 与临时目录）。原文件内容没有被改动。下一步：请用户在对话里确认要写入这个位置（或写明「输出目录：路径」），也可以先把文件写到工作目录内再交付。`
    : '沙盒拒绝了工作目录外的写入';
}

const NETWORK_DENIAL_PATTERN = /\bURLError\b|\bgetaddrinfo\b|\bENOTFOUND\b|\bconnect EPERM\b|NameResolutionError|NewConnectionError|\bConnectError\b|nodename nor servname/;
const NETWORK_DENIAL_HINT = '沙盒拒绝：脚本里不能直接联网。下一步：先用 curl -o 把内容下载到工作目录（会请用户确认），再让脚本处理本地文件；只是读网页就用网页读取工具。';

export interface BashFailureDiagnosticsInput {
  command: string;
  message?: string;
  stdout?: string;
  stderr?: string;
  signal?: NodeJS.Signals | null;
  code?: number | string | null;
  durationMs?: number;
  sandboxed?: boolean;
  workingDirectory?: string;
  /** Host platform / environment used to gate the macOS privacy (TCC) hint; defaults to the live process. */
  platform?: string;
  env?: Record<string, string | undefined>;
}

// AppleScript System Events refusals: the launching app (Neo, not the script
// runner) lacks Accessibility permission.
// Bare -1719 (errAEIllegalIndex, "Invalid index") and -1002 (NSURLErrorUnsupportedURL)
// are ambiguous; only the wording or the unambiguous AX code -25211 counts.
const ACCESSIBILITY_DENIAL_PATTERN = /(?<!\d)-25211(?!\d)|not allowed assistive access|not allowed to send keystrokes/i;
const SCREENCAPTURE_COMMAND_PATTERN = /(?:^|[\s;&|(`/])screencapture\b/;

/**
 * One 诊断 line naming the System Settings page when macOS privacy (TCC)
 * refused a Bash-launched screen capture or AppleScript. No line over SSH (no GUI
 * session: a permission switch cannot fix that) or on non-darwin hosts.
 */
function diagnoseTccDenial(input: {
  command: string;
  failureText: string;
  platform: string;
  env: Record<string, string | undefined>;
}): string | undefined {
  if (input.platform !== 'darwin') return undefined;
  const usesScreencapture = SCREENCAPTURE_COMMAND_PATTERN.test(input.command);
  const usesOsascript = containsAppleScriptCommand(input.command);
  if (!usesScreencapture && !usesOsascript) return undefined;
  const cause = detectScreenshotFailureCause({ platform: input.platform, env: input.env, message: input.failureText });
  if (cause.kind === 'ssh_session_no_gui') return undefined;
  if (usesOsascript && isAppleEventsDenied(input.failureText)) {
    return '诊断：macOS 拒绝了 Neo 控制其他应用（自动化权限未开）。请到「系统设置 > 隐私与安全性 > 自动化」打开 Neo，再试。';
  }
  if (usesOsascript && ACCESSIBILITY_DENIAL_PATTERN.test(input.failureText)) {
    return '诊断：macOS 拒绝了 Neo 模拟键鼠操作（辅助功能权限未开）。请到「系统设置 > 隐私与安全性 > 辅助功能」打开 Neo，再试。';
  }
  if (usesScreencapture && cause.kind === 'screen_recording_permission') {
    return '诊断：macOS 拒绝了截屏（屏幕录制权限未开）。请到「系统设置 > 隐私与安全性 > 屏幕录制」打开 Neo，再试。';
  }
  return undefined;
}

const SELF_KILL_SIGNALS = new Set<NodeJS.Signals>(['SIGTERM', 'SIGKILL']);
const KILL_COMMAND_PATTERN = /\b(?:pkill|killall|kill)\b/;
const NODE_TOOL_PATTERN = /\b(npx|node|npm)\b/;
const MISSING_COMMAND_PATTERN = /\bENOENT\b|command not found|not found/i;

export function diagnoseBashFailure(input: BashFailureDiagnosticsInput): string[] {
  const diagnostics: string[] = [];
  const signal = input.signal ?? undefined;
  const durationMs = input.durationMs ?? Number.POSITIVE_INFINITY;

  if (
    signal
    && SELF_KILL_SIGNALS.has(signal)
    && durationMs < 1000
    && KILL_COMMAND_PATTERN.test(input.command)
  ) {
    diagnostics.push(
      '诊断：命令可能用 kill/pkill/killall 终止了当前 shell 进程；如果目标是清理其他进程，请避免匹配当前 bash，或改用更精确的 PID。',
    );
  }

  const nodeTool = input.command.match(NODE_TOOL_PATTERN)?.[1];
  const failureText = [input.message, input.stdout, input.stderr].filter(Boolean).join('\n');

  // 命令里没有 curl / pip 这类联网程序时沙盒断网：脚本里的请求会失败，别把它说成写到了文件夹外。
  const networkDenied = input.sandboxed && NETWORK_DENIAL_PATTERN.test(failureText)
    && !resolveSandboxNetworkPolicy({ command: input.command });
  const sandboxDenial = networkDenied ? NETWORK_DENIAL_HINT : diagnoseSandboxDenial({
    failureText,
    sandboxed: input.sandboxed,
    workingDirectory: input.workingDirectory,
    command: input.command,
  });
  if (sandboxDenial) diagnostics.push(sandboxDenial);

  const tccDenial = diagnoseTccDenial({
    command: input.command,
    failureText,
    platform: input.platform ?? process.platform,
    env: input.env ?? process.env,
  });
  if (tccDenial) diagnostics.push(tccDenial);

  if (nodeTool && MISSING_COMMAND_PATTERN.test(failureText)) {
    diagnostics.push(
      `诊断：${nodeTool} 启动失败，可能是 Node.js 依赖或可执行文件缺失（ENOENT / command not found）。建议先确认依赖已安装，并检查 PATH / node_modules。`,
    );
  }

  if (String(input.code) === '137') {
    diagnostics.push(
      '诊断：exit 137 通常表示进程可能被系统 OOM killer 终止（内存不足）。建议降低并发、减少构建规模，或改用后台任务观察输出。',
    );
  }

  return diagnostics;
}

/** TCC hint for a COMPLETED command (exit 0 via `; echo`, `|| true`, `2>&1 | tail`): matches stdout+stderr. */
export function diagnoseCompletedBashTcc(input: {
  command: string;
  stdout?: string;
  stderr?: string;
  platform?: string;
  env?: Record<string, string | undefined>;
}): string[] {
  const line = diagnoseTccDenial({
    command: input.command,
    failureText: [input.stdout, input.stderr].filter(Boolean).join('\n'),
    platform: input.platform ?? process.platform,
    env: input.env ?? process.env,
  });
  return line ? [line] : [];
}

export function appendFailureDiagnostics(message: string, diagnostics: string[]): string {
  if (diagnostics.length === 0) return message;
  return `${message}\n\n${diagnostics.join('\n')}`;
}
