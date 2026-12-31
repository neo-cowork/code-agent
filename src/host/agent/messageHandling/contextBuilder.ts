// ============================================================================
// Context Builder - Build enhanced system prompts with RAG
// ============================================================================

import * as os from 'os';
import { readPromptClock, resolveTimeZone } from '../../prompts/promptClock';
import { formatTodayAnchor } from '../../../shared/todayAnchor';
import { execSync } from 'child_process';
import { getAppName, getAppVersion, isPackaged } from '../../platform/appPaths';
import { getEnvCapabilities } from '../../services/core/envCapabilities';
import { isComputerUseCapabilityInstalledSync } from '../../plugins/builtin/computerUse/installState';
import { isCuaStateV2Enabled } from '../../mcp/cuaStateConfig';

// 长生命周期进程里 workingDirectory 会不断变多，三个模块级 Map 缓存若无上限
// 会无界增长；上限内按插入序（FIFO）驱逐最旧条目即可，不追求 LRU 精度。
const CONTEXT_CACHE_MAX_ENTRIES = 64;

/** 超上限时驱逐 Map 迭代序（插入序）最前的一个 key，再写入新条目 */
function setWithCap<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  if (!map.has(key) && map.size >= max) {
    const oldestKey = map.keys().next().value as K | undefined;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

/** 测试用：读取三个缓存当前大小，验证容量上限生效 */
export function __getContextCacheSizesForTest(): {
  gitRepo: number;
  gitContext: number;
  environmentBlock: number;
} {
  return {
    gitRepo: gitRepoCache.size,
    gitContext: gitContextCache.size,
    environmentBlock: environmentBlockCache.size,
  };
}

export { CONTEXT_CACHE_MAX_ENTRIES };

// ----------------------------------------------------------------------------
// Working Directory Context
// ----------------------------------------------------------------------------

// Cache git repo detection per directory (avoids repeated execSync calls)
const gitRepoCache = new Map<string, boolean>();

function isGitRepo(dir: string): boolean {
  const cached = gitRepoCache.get(dir);
  if (cached !== undefined) return cached;
  try {
    execSync('git rev-parse --is-inside-work-tree', { cwd: dir, stdio: 'pipe', timeout: GIT_CMD_TIMEOUT_MS });
    setWithCap(gitRepoCache, dir, true, CONTEXT_CACHE_MAX_ENTRIES);
    return true;
  } catch {
    setWithCap(gitRepoCache, dir, false, CONTEXT_CACHE_MAX_ENTRIES);
    return false;
  }
}

// ----------------------------------------------------------------------------
// Git Context (GAP-010)
// 课程 H3 五项优化之一："Git 上下文自动加载——注入分支名/commit/diff"
// 约 100-200 token 换 agent 对仓库状态的基础感知（cowork 场景下用户说
// "继续昨天的活"时尤其有用）。分支/commit/dirty 状态是易变信息，用 TTL
// 缓存而非永久缓存，避免每轮 prompt assembly 跑 3 次 execSync。
// ----------------------------------------------------------------------------

const GIT_CMD_TIMEOUT_MS = 3000;
const GIT_CONTEXT_TTL_MS = 30_000;
const GIT_RECENT_COMMITS_COUNT = 5;

interface GitContextInfo {
  isRepo: boolean;
  branch?: string;
  recentCommits?: string[];
  dirtyFileCount?: number;
}

const gitContextCache = new Map<string, { info: GitContextInfo; fetchedAt: number }>();

function runGit(dir: string, args: string): string | null {
  try {
    return execSync(`git ${args}`, { cwd: dir, stdio: 'pipe', timeout: GIT_CMD_TIMEOUT_MS })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

function getGitContext(dir: string): GitContextInfo {
  const cached = gitContextCache.get(dir);
  if (cached && Date.now() - cached.fetchedAt < GIT_CONTEXT_TTL_MS) return cached.info;

  if (!isGitRepo(dir)) {
    const info: GitContextInfo = { isRepo: false };
    setWithCap(gitContextCache, dir, { info, fetchedAt: Date.now() }, CONTEXT_CACHE_MAX_ENTRIES);
    return info;
  }

  const branch = runGit(dir, 'branch --show-current') || undefined;
  const log = runGit(dir, `log --oneline -${GIT_RECENT_COMMITS_COUNT}`);
  const recentCommits = log ? log.split('\n').filter(Boolean) : undefined;
  const status = runGit(dir, 'status --porcelain');
  const dirtyFileCount = status === null
    ? undefined
    : status
      ? status.split('\n').filter(Boolean).length
      : 0;

  const info: GitContextInfo = { isRepo: true, branch, recentCommits, dirtyFileCount };
  setWithCap(gitContextCache, dir, { info, fetchedAt: Date.now() }, CONTEXT_CACHE_MAX_ENTRIES);
  return info;
}

/** 测试用：清空 git 上下文缓存 */
export function resetGitContextCache(): void {
  gitRepoCache.clear();
  gitContextCache.clear();
}

/** 把 git 上下文渲染成 env block 里的多行文本 */
function renderGitContext(git: GitContextInfo): string {
  if (!git.isRepo) return 'Is directory a git repo: No';

  const lines = ['Is directory a git repo: Yes'];
  lines.push(`Current branch: ${git.branch || '(detached HEAD)'}`);
  if (git.dirtyFileCount !== undefined) {
    lines.push(
      git.dirtyFileCount > 0
        ? `Working tree: dirty (${git.dirtyFileCount} file(s) changed)`
        : 'Working tree: clean',
    );
  }
  if (git.recentCommits && git.recentCommits.length > 0) {
    lines.push('Recent commits:');
    for (const commit of git.recentCommits) {
      lines.push(`  ${commit}`);
    }
  }
  return lines.join('\n');
}

/**
 * Build environment info block (Claude Code style <env> block)
 * Injected once per prompt assembly — ~100-250 tokens, zero tool calls saved.
 *
 * 工作目录和能力列表不变时，<env> 在同一时区的同一天内保持字节稳定。
 * 本地午夜后首次构建时重建一次，日期每天只引起一次前缀缓存未命中，
 * 定时运行按同一时刻换算宿主日期。易变的 git 状态由 buildGitStatusBlock 注入动态尾巴。
 *
 * 如果启动时探针已跑完（getEnvCapabilities 返回非 null），还会追加一个
 * <env-capabilities> 块列出本地可用的 CLI，并提示模型用 Bash + `--help` 探索。
 * caps 从 pending → 就绪时允许重建一次（一次性合法前缀变化）。
 */
const environmentBlockCache = new Map<string, string>();

function formatLocalRelativeDates(year: number, month: number, day: number): string {
  const labels = ['Today (今天)', 'Tomorrow (明天)', 'Day after tomorrow (后天)', 'Three days from today (大后天)'];
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' });
  return labels.map((label, offset) => {
    const date = new Date(Date.UTC(year, month - 1, day + offset));
    return `${label}: ${date.toISOString().slice(0, 10)} (${weekday.format(date)})`;
  }).reverse().join('; ');
}

function buildEnvironmentBlock(workingDirectory: string, _foregroundToolFace: boolean): string {
  // Calendar and Reminders interpret *_local in the host zone, even for a remote job zone.
  const { now, timeZone: promptZone } = readPromptClock();
  const timeZone = resolveTimeZone();
  const clockLabel = promptZone === timeZone ? '' : 'Host clock for local tool inputs only (use the scheduled date for the report):\n';
  const { isoDate: today, weekday, year, month, day } = formatTodayAnchor(now, timeZone, 'en');
  const caps = getEnvCapabilities();
  const cacheKey = `${today}\0${timeZone}\0${clockLabel}\0${workingDirectory}\0${caps ? caps.map((c) => c.name).join(',') : '\x01caps-pending'}`;
  const cached = environmentBlockCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const platform = process.platform;                    // darwin / linux / win32
  const osVersion = `${os.type()} ${os.release()}`;    // Darwin 25.2.0
  const shell = process.env.SHELL || process.env.COMSPEC || 'unknown';
  const utcOffset = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(now).find((part) => part.type === 'timeZoneName')?.value.replace('GMT', 'UTC') ?? 'UTC';

  const baseBlock = `<env>
Working directory: ${workingDirectory}
Is directory a git repo: ${isGitRepo(workingDirectory) ? 'Yes' : 'No'}
Platform: ${platform}
OS Version: ${osVersion}
Default Shell: ${shell}
Home Directory: ${os.homedir()}
${clockLabel}Today's date: ${today} (${weekday})
Local timezone: ${timeZone} (${utcOffset})
Local relative dates: ${formatLocalRelativeDates(year, month, day)}. Match the whole term before calling tools: 大后天 = today + 3 days, not 后天 (+2).
</env>`;

  let block = baseBlock;
  if (caps && caps.length > 0) {
    const cliList = caps.map((c) => c.name).join(', ');
    const capsBlock = `<env-capabilities>
Local CLIs detected on PATH: ${cliList}
Use these locally installed CLIs directly via Bash instead of searching for or downloading external binaries (e.g. use local ffmpeg/ffprobe for video/audio, python3 for programmatic image/chart/deck generation when no remote image API is configured). When built-in tools (WebFetch / Glob / Grep / Read / Edit / Write) don't fit your need, invoke these via Bash and probe unfamiliar CLIs with \`<cli> --help\` before using.
</env-capabilities>`;
    block = `${baseBlock}\n\n${capsBlock}`;
  }

  // 超限时驱逐最早写入的条目，旧日期的 block 也随之淘汰；重建时使用当日日期。
  setWithCap(environmentBlockCache, cacheKey, block, CONTEXT_CACHE_MAX_ENTRIES);
  return block;
}

/** 测试用：清空 env block 冻结缓存 */
export function resetEnvironmentBlockCache(): void {
  environmentBlockCache.clear();
}

/**
 * git 状态块（分支 / working tree dirty / 最近 commit，GAP-010 的易变部分）。
 * 不进 system prompt，由 contextAssembly 放进每请求重建的动态尾巴消息，
 * 模型仍然免跑 git status/log 就有仓库状态感知。非 git 目录返回空串。
 */
export function buildGitStatusBlock(workingDirectory: string): string {
  if (!workingDirectory) return '';
  const gitContext = getGitContext(workingDirectory);
  if (!gitContext.isRepo) return '';
  return `<git_status>\n${renderGitContext(gitContext)}\n</git_status>`;
}

// 右栏共用交互终端指引（terminal_* 工具族）：desktop/web 两档共用同一段措辞，避免分叉。
// 一次性命令仍走 Bash；terminal_* 是 deferred 工具（deferredTools.ts 刻意不进 CORE_TOOLS），
// 须经 ToolSearch 加载——terminal_* 不加 allowInTextForeground，前台工具面保持小。
const TERMINAL_RAIL_GUIDANCE = `Users interact mainly through a visual chat interface, and a shared interactive terminal is available in the right rail.
Drive it with the terminal_* tools — terminal_open first — only to run a CLI the user has already logged into, to keep a persistent interactive session, or when the user explicitly asks for "in the terminal"; one-off commands still go to Bash.
terminal_* tools are deferred: load them via ToolSearch before use.`;

/**
 * Build runtime mode block — tells the model whether it's running in GUI or CLI,
 * and provides self-awareness about the app itself (name, version, source location).
 * This prevents the model from:
 * 1. Thinking in CLI terms when inside a desktop app
 * 2. Not knowing it IS Agent Neo when asked to fix its own bugs
 */
export function buildRuntimeModeBlock(workingDirectory?: string, foregroundToolFace = false): string {
  const isCLIOnly = process.env.CODE_AGENT_CLI_MODE === 'true'
    && process.env.CODE_AGENT_WEB_MODE !== 'true';
  const isWebMode = process.env.CODE_AGENT_WEB_MODE === 'true';

  // Self-awareness: app identity and source code location
  let appIdentity = '';
  try {
    const appName = getAppName() || 'Agent Neo';
    const appVersion = getAppVersion() || 'unknown';
    const packed = isPackaged();
    // In dev mode: source = process.cwd(); packaged: source = app.getAppPath()
    // 评测沙箱（eval-sandbox 用 git archive 把整个仓库复制成工作目录，并设 CODE_AGENT_EVAL_REAL_ROOT）
    // 本身就是源码副本：再指回原仓会把模型引出沙箱——09-02 L3 真跑里模型先去
    // ~/…/code-agent/casebank-* 找题目目录，找不到就 find / 全盘搜，三道先确认题全超时。
    const evalSandboxIsSourceCopy = Boolean(process.env.CODE_AGENT_EVAL_REAL_ROOT);
    const sourcePath = packed || evalSandboxIsSourceCopy ? '' : process.cwd();
    appIdentity = `\nYou ARE the "${appName}" application (v${appVersion}).`;
    if (sourcePath && sourcePath !== workingDirectory) {
      appIdentity += `\nYour own source code is at: ${sourcePath}`;
      appIdentity += `\nUse that path only when asked about Neo's code or to fix Neo itself. For app usage questions, give visible on-screen steps without mentioning source files, components or that path.`;
    }
  } catch {
    // electron not available (test env)
  }

  if (isCLIOnly) {
    return `\n\n<runtime_mode>
You are running in CLI mode (terminal). The user interacts via command line.
GUI features (screenshot, browser_action) are unavailable.${appIdentity}
</runtime_mode>`;
  }

  if (foregroundToolFace) {
    const mode = isWebMode ? 'the Agent Neo app-host web runtime' : 'the desktop GUI application';
    const teaching = !isCuaStateV2Enabled() && isComputerUseCapabilityInstalledSync()
      ? `\nIMPORTANT — Mac app how-to / teaching rule (overrides "answer explanations directly"): Whenever the user asks how to do something, or to be taught or shown, in an app on this Mac, do not answer from memory or write tutorial steps first (even if they did not say "show me where"). First write ONE short visible sentence in your reply text (in the user’s language, never leave text empty) asking the user to click that app window to bring it to the front, and in the same turn call delegate_task (no file output) with this workflow: ${NATIVE_TEACHING_WORKFLOW} General questions (cooking, languages, concepts), questions about Neo itself, and web pages keep their current route (do not delegate). If the helper reports that the app is not open, say so and answer in words.` : '';
    return `\n\n<runtime_mode>\nYou are running in ${mode}. Users interact through a visual chat interface.${appIdentity}${teaching}\n</runtime_mode>`;
  }

  // Computer-use 操作协议：仅当 cua-driver 启用时注入，避免污染普通会话的上下文预算。
  // 实现 内部文档 §3（任务分流）+ §11（快照不变量/错误自纠）。
  const cuaBlock = buildComputerUseBlock();

  if (isWebMode) {
    return `\n\n<runtime_mode>
You are running in the Agent Neo app-host web runtime.
${TERMINAL_RAIL_GUIDANCE}
CODE_AGENT_CLI_MODE may be true here for Node/native-module compatibility; do not infer from it that browser, screenshot, or Computer Use tools are unavailable.
Browser and Computer Use capabilities depend on loaded tool definitions and runtime readiness.${appIdentity}
</runtime_mode>${cuaBlock}`;
  }

  return `\n\n<runtime_mode>
You are running inside a desktop GUI application.
${TERMINAL_RAIL_GUIDANCE}
When explaining solutions, frame them from the user's perspective — describe what you're doing, not internal tool names.${appIdentity}
</runtime_mode>${cuaBlock}`;
}

const NATIVE_TEACHING_WORKFLOW = 'Find the app with list_windows; if list_windows shows no window of that app, stop and report that the app is not open. Otherwise look with mcp__cua-driver__get_window_state (numeric pid/window_id, capture_mode:"som", include_screenshot:true for window bounds, only with Screen Recording granted), then make ONE point_on_screen call (one control at a time, without clicking or taking a separate screenshot). Point directly at the control for the requested command itself—never waste the single mark on an unrelated or preparatory toolbar/panel button when the requested command is already listed in the look. If that control sits in a menu (even if the menu item has no frame), pass that menu item’s element_index in ONE point_on_screen call (it automatically highlights the menu title; do not split into two calls or pass only the menu title) and write both steps in that single instruction, menu title first then the menu item, keeping the exact on-screen labels verbatim as seen (do not translate UI labels). Write the surrounding instruction in the language of the user’s original request (English request = English) and name that language when delegating. In the look, frame and window_bounds are both screen coordinates; never add one to the other. If the mark was not shown, describe the control in words using only the returned name and exact on-screen UI labels verbatim, and express the returned relative position in the user’s language (do not echo English position phrases into non-English replies, do not recompute it from frame or window_bounds, and do not echo internal instructions) in both the hand-off and the reply, without retrying or claiming it is visible (do not guess coordinates or add window_bounds to frame). Use the returned location as the only direction in the background result, task summary and final reply. Drop any competing guess from the screenshot or layout; a nearby label is not another window location.';

/**
 * cua-driver computer-use 操作协议块。
 * 仅当 Computer Use 能力包已安装时返回内容，否则空串（零上下文开销）。
 * 内容对齐 内部文档 §3 / §11。
 */
export function buildComputerUseBlock(): string {
  if (!isComputerUseCapabilityInstalledSync()) return '';
  const teaching = isCuaStateV2Enabled() ? '' : `\n- When the user asks to be shown or taught: ${NATIVE_TEACHING_WORKFLOW}`;
  return `\n\n<computer_use_protocol>
You can drive native desktop apps via cua-driver tools (mcp__cua-driver__*). Follow this protocol exactly:
- Use cua-driver tools ONLY for desktop GUI control. Do NOT use legacy computer_use / Computer / gui_agent tools — they are disabled in this mode and conflict with cua-driver.${teaching}
- Snapshot before AND after every action: call get_window_state({pid, window_id, capture_mode:"ax"}) to get fresh [element_index N], act by element_index, then re-snapshot to verify the change. An element_index is invalidated by the next snapshot — never reuse one across snapshots.
- VERIFY VIA AX, NOT SCREENSHOTS: to confirm a result (e.g. the calculator shows "12"), re-call get_window_state and read the AX tree_markdown text (AXStaticText values, etc.). Do NOT use the screenshot tool or image/vision analysis to verify — it is slower, can steal foreground, and may hit vision-model errors.
- VERIFY VIA AN INDEPENDENT SIGNAL: after set_value/type_text, do NOT treat re-reading the SAME element's AXValue as proof — AX setValue can update the attribute without firing the app's change handlers (same-channel write+read false-passes). Confirm through a signal that depends on the input taking real effect: a downstream element changed (result text, validation state, a button becoming enabled), or the next step succeeding. If no independent signal exists, prefer type_text (real keystrokes) over set_value and say you could not fully verify.
- Prefer AX/element_index over pixel coordinates. Keep capture_mode:"ax" (AX tree only, no screenshot, no Screen Recording needed); only use "som"/"vision" if AX genuinely lacks the info AND Screen Recording is granted.
- Background, no focus steal: launch_app runs apps in the background. Do NOT activate / foreground / bring_to_front an app unless the user explicitly asked — operate on the background window via element_index.
- Web pages / browser tasks: use the browser_action tool (Playwright), NOT cua-driver — cua's background DOM clicks degrade on Chromium-based windows.
- On error, the tool returns an actionable hint (e.g. stale index → re-snapshot; AXPress failed → try a menu/confirm equivalent). Follow it. If the post-action snapshot shows no change, treat it as a silent failure and retry rather than assuming success.
</computer_use_protocol>`;
}

/**
 * Inject working directory context + environment info into system prompt
 */
export function injectWorkingDirectoryContext(
  basePrompt: string,
  workingDirectory: string,
  isDefaultWorkingDirectory: boolean,
  foregroundToolFace = false,
): string {
  // Environment block (platform, OS, shell, date, git)
  const envBlock = buildEnvironmentBlock(workingDirectory, foregroundToolFace);

  const workingDirInfo = isDefaultWorkingDirectory
    ? `**File Path Rules**:
- **Relative paths** (e.g., \`game/index.html\`) → resolved against working directory
- **Absolute paths** (e.g., \`/Users/xxx/project/file.txt\`) → used directly
- **Home paths** (e.g., \`~/Desktop/file.txt\`) → expanded to user's home directory

**When user intent is UNCLEAR about location**, use \`AskUserQuestion\`:
\`\`\`json
{
  "questions": [
    {
      "header": "保存位置",
      "question": "你想把文件保存在哪里？",
      "options": [
        { "label": "默认工作区", "description": "${workingDirectory}（任务产物的默认位置）" },
        { "label": "桌面", "description": "~/Desktop" },
        { "label": "下载文件夹", "description": "~/Downloads" }
      ]
    }
  ]
}
\`\`\`

**Task deliverables default to the working directory** — do not save them to ~/Downloads or
~/Desktop unless the user explicitly picks that location.

**When user intent is CLEAR**, just use the appropriate path directly.`
    : `Use relative paths (resolved against working directory) or absolute paths.`;

  const workingDirBoundaryInfo = `**Working Directory Boundary**:
- Treat the working directory as the default base for relative file paths, not as the full boundary of the user's task.
- If the user asks about this Mac, local disk, caches, downloads, apps, processes, or other machine-level state, inspect the relevant absolute paths under the home directory instead of asking for a project path just because the working directory is empty or unrelated.
- If the previous assistant turn promised to continue work (for example ended after a colon or "let me check") and the user says "继续", "看呀", or a similar short confirmation, continue from the already established task scope and latest tool results.
- Do not quote or paraphrase a phrase as the user's wording unless the user actually wrote it.`;

  return `${basePrompt}\n\n${envBlock}\n\n${workingDirInfo}\n\n${workingDirBoundaryInfo}`;
}

// ----------------------------------------------------------------------------
// RAG Context Building
// ----------------------------------------------------------------------------

export interface RAGContextOptions {
  includeCode?: boolean;
  includeKnowledge?: boolean;
  includeConversations?: boolean;
  maxTokens?: number;
}

/**
 * Build enhanced system prompt with RAG context
 *
 * Legacy RAG / hybrid search / proactive context / core memory modules removed.
 * Returns basePrompt unchanged — Light Memory handles context injection separately.
 */
export async function buildEnhancedSystemPrompt(
  basePrompt: string,
  _userQuery: string,
  _isSimpleTaskMode: boolean
): Promise<string> {
  return basePrompt;
}
