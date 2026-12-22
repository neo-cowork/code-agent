// 关在沙盒里的普通命令直接跑、不问；要联网的在每个文件夹问一次，可以「始终允许」。
// 存到工作文件夹之外也按文件夹记。删除和往外发不在承诺里，仍逐次问；
// 命令想写到文件夹外，走原有的沙盒扩权卡。
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { isKnownToolPath, resolveSandboxNetworkPolicy } from '../sandbox/networkPolicy';
import { resolveOsSandboxDecision, type OsSandboxPermissionMode } from '../sandbox/osSandboxPolicy';
import { isForbiddenWriteNameUnderRoot, isSensitiveCredentialPath } from '../sandbox/sensitivePaths';
import { containWriteFenceWorkspaceRoot, isGuardedProjectWrite, isOsWriteFenceAvailable } from '../sandbox/writeFence';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { parseShellCommand, type ShellExecution } from '../security/commandParse';
import { allowOnlyOnce, programName, withoutHeredocBody } from '../security/commandReach';
import { classifyCommand, splitCompoundCommand, validateCommand } from '../security/commandSafety';
import { expandTilde } from '../tools/utils/resolveInputPath';

// 用登录凭据操作远端的命令行：沙盒管不到远端后果，不并进文件夹授权（仍可按命令前缀记住）。
const REMOTE_CLIS = new Set(['ssh', 'lark-cli', 'tmeet', 'gh', 'glab', 'aws', 'gcloud', 'az', 'kubectl', 'vercel', 'wrangler', 'netlify', 'kill', 'killall', 'pkill']);

// 「联网下载」只认得这些形状；部署、上传、脚本自己联网都不在内，逐次问。
const INSTALLS: Record<string, RegExp> = {
  pip: /^(?:install|download)$/, pip3: /^(?:install|download)$/, uv: /^(?:add|sync)$/,
  npm: /^(?:install|i|ci|add)$/, pnpm: /^(?:install|i|add)$/, yarn: /^(?:install|add)$/, bun: /^(?:install|add)$/,
  git: /^(?:clone|fetch|pull)$/, go: /^get$/, cargo: /^fetch$/, gem: /^install$/, bundle: /^install$/,
};
// 会把本机文件、凭据带出去，或换掉执行程序的下载参数。
const DOWNLOAD_RISK: Record<string, RegExp> = {
  wget: /^-[ie]|^--(?:config|input-file|execute|load-cookies|use-askpass|certificate|private-key|user|password)(?:=|$)/,
  git: /^-[cu]|^--(?:config|upload-pack|template)(?:=|$)|^ext::/,
};
// 能和下载写在同一条命令里的本地整理动作；脚本解释器不在内，整条命令联网时它也能联网。
const LOCAL_STEPS = new Set(['cd', 'mkdir', 'ls', 'echo', 'printf', 'pwd', 'cat', 'head', 'tail', 'wc', 'file', 'which', 'test', '[', 'true', 'date', 'cp', 'mv', 'unzip', 'gunzip', 'tar', 'shasum', 'md5']);
const TAR_RUNS = /^--(?:to-command|checkpoint|use-compress|info-script|new-volume|rsh|rmt)|^-?[a-zA-Z]*[IF]/;
// 命令里点名了 .env（含内联脚本里的）：里面通常是密钥。脚本文件里的读取由严沙盒禁读。
const NAMES_ENV_FILE = /(?<![\w.-])\.env(?!\.(?:example|sample|template)\b)(?:\.[\w-]+)*(?![\w-])/;
const PROJECT_META = /(?:^|[/=])\.(?:git|husky|code-agent|agents|codex|claude)(?:\/|$)/i;
// 会换掉解释器/加载器/后续命令查找身份的段首赋值；普通业务变量（MODE=1 等）仍按普通命令判。
const EXECUTION_IDENTITY_ASSIGNMENT = /^(?:PATH|CDPATH|ENV|BASH_ENV|SHELLOPTS|GCONV_PATH|LOCPATH|BASH_FUNC_[^=]*|LD_[A-Z0-9_]+|DYLD_[A-Z0-9_]+)=/;
const WRITE_DISCARDS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

function isDownload({ program, args }: ShellExecution): boolean {
  const name = programName(program);
  if (/^python[\d.]*$/.test(name) && args[0] === '-m') {
    // python3 -m pip install … 就是 pip install …；建虚拟环境常和它写在一起
    return args[1] === 'venv' || (args[1] === 'pip' && isDownload({ program: 'pip', args: args.slice(2) } as ShellExecution));
  }
  if (name === 'source' || name === '.') return args.length === 1 && /(?:^|\/)\.?v?env\/bin\/activate$/.test(args[0]);
  if (args.some((arg) => DOWNLOAD_RISK[name]?.test(arg) || PROJECT_META.test(arg))) return false;
  return name === 'curl' || name === 'wget' || Boolean(INSTALLS[name]?.test(args[0] ?? ''));
}

function onlyDownloads(command: string, executions: readonly ShellExecution[]): boolean {
  return !/\$\(|`|[<>]\(/.test(command)
    && executions.every((execution) => execution.wrappers.length === 0 && isKnownToolPath(execution.program) && !execution.environmentAssignments?.length
      && (isDownload(execution) || (LOCAL_STEPS.has(programName(execution.program))
        && !execution.args.some((arg) => PROJECT_META.test(arg) || (programName(execution.program) === 'tar' && TAR_RUNS.test(arg))))));
}

// 会把文件搬进或解压进工作文件夹的步骤，不能和「允许写 .git」搭在一起。
const MOVES_FILES = new Set(['cp', 'mv', 'unzip', 'gunzip', 'tar']);
const POST_CD_READ_STEPS = new Set(['cd', 'ls', 'echo', 'printf', 'pwd', 'cat', 'head', 'tail', 'wc', 'file', 'which', 'test', '[', 'true', 'date', 'shasum', 'md5']);
const isGit = ({ program }: ShellExecution): boolean => programName(program) === 'git';

function resolveContainedCdTarget(args: readonly string[], cwd: string, root: string): string | undefined {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === '--') {
      index += 1;
      break;
    }
    if (/^-[LP]+$/.test(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) return undefined;
    break;
  }
  if (args.length - index !== 1) return undefined;
  const target = args[index];
  if (!target || target === '-' || target.startsWith('~') || /[$`*?{}]/.test(target) || PROJECT_META.test(target)) {
    return undefined;
  }
  try {
    const nextCwd = resolveCanonicalRunPath(path.resolve(cwd, target));
    return isPathWithinRoot(nextCwd, root) && !isGuardedProjectWrite(nextCwd, cwd, root) ? nextCwd : undefined;
  } catch {
    return undefined;
  }
}

function cdSegmentsStayContained(
  parsed: ReturnType<typeof parseShellCommand>,
  canonicalCwd: string,
  root: string,
): boolean {
  let cwd = canonicalCwd;
  let sawCd = false;
  for (const execution of parsed.executions) {
    const name = programName(execution.program);
    if (name === 'cd') {
      const nextCwd = resolveContainedCdTarget(execution.args, cwd, root);
      if (!nextCwd) return false;
      cwd = nextCwd;
      sawCd = true;
      continue;
    }
    // cd 改了后续段的相对路径基准，parseShellCommand 的写目标与脚本内部路径不再对齐初始目录；只留纯查看步。
    if (sawCd && (
      !POST_CD_READ_STEPS.has(name)
      || (name === 'printf' && execution.args.some((arg) => arg.startsWith('-v')))
      || execution.args.some((arg) => PROJECT_META.test(arg))
    )) {
      return false;
    }
  }
  return !sawCd || parsed.writeTargets.every((target) => WRITE_DISCARDS.has(target.path));
}

/** git 下载加只读的本地步骤：只有它需要写 .git，仓库里自带的 .husky 等目录也要能落盘。 */
export function isRepositoryDownload(command: string): boolean {
  const parsed = parseShellCommand(command);
  if (parsed.parsingFailed || parsed.trailingOperator || parsed.uncertain.length > 0) return false;
  const { executions, segments } = parsed;
  // 放开 .git 时不许再夹带写文件：改子仓库的 .git/config 就能让以后的 git 命令执行别的程序。
  if (segments.some((segment) => segment.redirects.some((target) => target.path !== '/dev/null'))) return false;
  return executions.some(isGit) && onlyDownloads(command, executions)
    && executions.every((execution) => isGit(execution)
      || (LOCAL_STEPS.has(programName(execution.program)) && !MOVES_FILES.has(programName(execution.program))));
}

/** 这条命令的影响出不了工作文件夹（删除、外发、高危、进不了沙盒的除外）时，返回文件夹；否则 undefined（照常逐次问）。 */
export function commandFolder(command: unknown, input: {
  workingDirectory: string;
  workspaceRoot: string | undefined;
  permissionMode: OsSandboxPermissionMode;
}): string | undefined {
  if (typeof command !== 'string' || !command.trim() || allowOnlyOnce(command) || NAMES_ENV_FILE.test(command)) return undefined;
  // ponytail: 没问过的命令要进严沙盒（confined），目前只有 macOS 有；bwrap 补上只读名单后再放开 Linux。
  if (process.platform !== 'darwin') return undefined;
  const root = containWriteFenceWorkspaceRoot(input.workspaceRoot ?? input.workingDirectory);
  let canonicalCwd: string;
  try {
    canonicalCwd = resolveCanonicalRunPath(input.workingDirectory);
  } catch {
    return undefined;
  }
  if (!root || !isPathWithinRoot(canonicalCwd, root)) return undefined;
  if (!resolveOsSandboxDecision({
    command, permissionMode: input.permissionMode, unattended: false, writeFence: false,
    evalRealRoot: false, multiRoot: false, sandboxAvailable: isOsWriteFenceAvailable(),
  }).sandboxed) return undefined;
  const shell = withoutHeredocBody(command);
  const segments = splitCompoundCommand(shell);
  if (!segments?.length) return undefined;
  const parsed = parseShellCommand(shell);
  if (parsed.parsingFailed || parsed.trailingOperator || parsed.uncertain.length > 0) return undefined;
  if (!cdSegmentsStayContained(parsed, canonicalCwd, root)) return undefined;
  if (parsed.writeTargets.some((target) => isGuardedProjectWrite(target.path, input.workingDirectory, root))) return undefined;
  // 沙盒能拦住越界写，但命令的意图已经出了工作文件夹；按既有口径先问，不把失败当无害。
  if (parsed.writeTargets.some((target) => {
    if (WRITE_DISCARDS.has(target.path)) return false;
    if (target.uncertain || target.path.startsWith('~')) return true;
    return !isPathWithinRoot(path.resolve(input.workingDirectory, target.path), root);
  })) return undefined;
  if (parsed.executions.some((execution) => (
    execution.environmentAssignments?.some((assignment) => EXECUTION_IDENTITY_ASSIGNMENT.test(assignment))
    || [execution.program, ...execution.wrappers].some((program) => program.includes('/') && !isKnownToolPath(program))
  ))) return undefined;
  if (parsed.executions.some(({ program, args }) => REMOTE_CLIS.has(programName(program))
    || (programName(program) === 'git' && (args.includes('remote') || args.includes('config'))))) return undefined;
  // 和 bash 用同一份判断：带 git 的组合要么沙盒放开 .git，要么照旧问，不能给了授权又写不进去。
  if (resolveSandboxNetworkPolicy({ command })
    && !(parsed.executions.some(isGit) ? isRepositoryDownload(command) : onlyDownloads(command, parsed.executions))) return undefined;
  if (segments.some((segment) => classifyCommand(segment) === 'delegated')) return undefined;
  return ['high', 'critical'].includes(validateCommand(shell).riskLevel) ? undefined : root;
}

function systemTempRoots(): string[] {
  const candidates = [os.tmpdir()];
  if (process.platform !== 'win32') {
    candidates.push('/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp');
  }
  const roots = new Set<string>();
  for (const dir of candidates) {
    try {
      roots.add(resolveCanonicalRunPath(dir));
    } catch {
      roots.add(path.resolve(dir));
    }
  }
  return [...roots];
}

function isOutsideWorkspaceSystemTempFolder(target: string, folder: string, workingDirectory: string): boolean {
  let canonicalCwd: string;
  try {
    canonicalCwd = resolveCanonicalRunPath(workingDirectory);
  } catch {
    canonicalCwd = path.resolve(workingDirectory);
  }
  const inTempRoot = systemTempRoots().some(
    (tempRoot) => isPathWithinRoot(folder, tempRoot) || isPathWithinRoot(target, tempRoot),
  );
  if (!inTempRoot) return false;
  // 只要目标路径或目标文件夹本身不位于当前工作区内，任何系统临时目录一律禁止长期授权。
  return !isPathWithinRoot(target, canonicalCwd) || !isPathWithinRoot(folder, canonicalCwd);
}

/** 存到工作文件夹之外时，可以长期允许的目标文件夹。主目录本身、系统临时目录、数据目录和钩子/凭据类文件名不给。 */
export function saveFolder(filePath: unknown, workingDirectory: string): string | undefined {
  if (typeof filePath !== 'string' || !filePath) return undefined;
  try {
    const target = resolveCanonicalRunPath(path.resolve(workingDirectory, filePath));
    const folder = containWriteFenceWorkspaceRoot(path.dirname(target));
    // 隐藏目录（.git、.husky、.ssh…）、Library 和系统临时目录（/tmp/...）不发跨会话永久文件夹授权，逐次问。
    if (!folder || target.split(path.sep).some((part) => part.startsWith('.') || part === 'Library')) return undefined;
    if (isOutsideWorkspaceSystemTempFolder(target, folder, workingDirectory)) return undefined;
    return isForbiddenWriteNameUnderRoot(target, folder) || isGuardedProjectWrite(target, workingDirectory, folder) ? undefined : folder;
  } catch {
    return undefined;
  }
}

interface HtmlValidationPathResolution {
  readonly candidatePath: string;
  readonly canonicalPath: string | null;
  readonly inWorkspace: boolean;
  readonly canonicalWorkspace: string | null;
  readonly reason?: 'missing_path' | 'not_found' | 'outside_workspace' | 'symlink_escape' | 'sensitive_path';
}

/**
 * Resolve and validate an HTML path for `validate_html_in_app` using `realpathSync`.
 * Shared by authorization (`ToolExecutor` / `permissionRequestBuilder` / `folderGrant`)
 * and execution (`validateHtmlInApp`) so approval and file reads bind the exact same canonical target.
 */
export function resolveHtmlValidationPath(
  rawPath: unknown,
  cwd: string,
  workspaceRoot: string | undefined,
): HtmlValidationPathResolution {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) {
    return {
      candidatePath: '',
      canonicalPath: null,
      inWorkspace: false,
      canonicalWorkspace: null,
      reason: 'missing_path',
    };
  }

  const candidatePath = path.resolve(cwd, expandTilde(trimmed));
  let lexicalWorkspace: string | null = null;
  let canonicalWorkspace: string | null = null;
  if (workspaceRoot) {
    lexicalWorkspace = path.resolve(workspaceRoot);
    try {
      canonicalWorkspace = fs.realpathSync(lexicalWorkspace);
    } catch {
      try {
        canonicalWorkspace = resolveCanonicalRunPath(lexicalWorkspace);
      } catch {
        canonicalWorkspace = lexicalWorkspace;
      }
    }
  }

  const lexicallyInside = Boolean(
    canonicalWorkspace
    && lexicalWorkspace
    && (isPathWithinRoot(candidatePath, lexicalWorkspace) || isPathWithinRoot(candidatePath, canonicalWorkspace)),
  );

  let canonicalPath: string;
  try {
    canonicalPath = fs.realpathSync(candidatePath);
  } catch {
    return {
      candidatePath,
      canonicalPath: null,
      inWorkspace: false,
      canonicalWorkspace,
      reason: canonicalWorkspace && !lexicallyInside ? 'outside_workspace' : 'not_found',
    };
  }

  let canonicalHome: string;
  try {
    canonicalHome = fs.realpathSync(os.homedir());
  } catch {
    canonicalHome = path.resolve(os.homedir());
  }

  if (canonicalWorkspace) {
    const canonicallyInside = isPathWithinRoot(canonicalPath, canonicalWorkspace);
    if (!canonicallyInside) {
      return {
        candidatePath,
        canonicalPath,
        inWorkspace: false,
        canonicalWorkspace,
        reason: lexicallyInside ? 'symlink_escape' : 'outside_workspace',
      };
    }
    if (!lexicallyInside) {
      return {
        candidatePath,
        canonicalPath,
        inWorkspace: false,
        canonicalWorkspace,
        reason: 'outside_workspace',
      };
    }
    if (isSensitiveCredentialPath(canonicalPath, { homeDir: canonicalHome, projectRoot: canonicalWorkspace })) {
      return {
        candidatePath,
        canonicalPath,
        inWorkspace: false,
        canonicalWorkspace,
        reason: 'sensitive_path',
      };
    }
    return {
      candidatePath,
      canonicalPath,
      inWorkspace: true,
      canonicalWorkspace,
    };
  }

  if (isSensitiveCredentialPath(canonicalPath, { homeDir: canonicalHome })) {
    return {
      candidatePath,
      canonicalPath,
      inWorkspace: false,
      canonicalWorkspace: null,
      reason: 'sensitive_path',
    };
  }
  return {
    candidatePath,
    canonicalPath,
    inWorkspace: false,
    canonicalWorkspace: null,
  };
}

/**
 * Resolve a canonical in-workspace HTML path for run-scoped `validate_html_in_app` grants.
 * Returns null for inline HTML, outside-workspace paths, symlink escapes, or sensitive paths.
 */
export function resolveInWorkspaceHtmlValidationTarget(
  toolName: string,
  params: Record<string, unknown>,
  cwd: string,
  workspaceRoot: string | undefined,
): string | null {
  if (toolName !== 'validate_html_in_app') return null;
  const resolved = resolveHtmlValidationPath(params.htmlPath, cwd, workspaceRoot);
  return resolved.inWorkspace ? resolved.canonicalPath : null;
}
