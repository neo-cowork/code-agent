/**
 * Deferred-tool index budget and ToolSearch injection ceilings.
 * SINGLE_INJECTION_TOKEN_CEILING bounds automatic keyword injection
 * (result text plus one newly loaded full schema). Overflow tells the model
 * to select:name and does not trim that schema.
 * EXPLICIT_SELECT_INJECTION_TOKEN_CEILING bounds the same total for select:.
 * Measured 2026-09-23 on 100 loadable builtin schemas, dynamic descriptions,
 * and the real agent catalog. Largest bare wire is TaskManager at 2024
 * (deepseek strict), longest select text is ProposeCanvasOps at 95, largest
 * paired total is TaskManager at 2081. AgentSpawn with that catalog plus 30
 * extra agents is 3074. The ceiling is 3074 + 95 + 131 so a full schema, its
 * result text, a modest catalog, and a cloud description edit still fit.
 * A larger user schema fails with the measured total.
 */
export const DEFERRED_TOOL_LOADING = {
  SUMMARY_TOKEN_BUDGET: 1200,
  SINGLE_INJECTION_TOKEN_CEILING: 520,
  EXPLICIT_SELECT_INJECTION_TOKEN_CEILING: 3300,
  SEARCH_DEFAULT_MAX_RESULTS: 3,
  SEARCH_MAX_RESULTS_HARD_CAP: 5,
  IDLE_ROUNDS_BEFORE_EVICTION: 3,
  CLEAR_LEAD_SCORE_GAP: 0.25,
} as const;

/** 文件配置 */
export const FILE = {
  /** 最大文件大小 (10MB) */
  MAX_SIZE: 10 * 1024 * 1024,
  /** 最大行数 */
  MAX_LINES: 10000,
  /** 默认编码 */
  ENCODING: 'utf-8' as const,
  /** 最大读取字符数 */
  MAX_READ_CHARS: 100000,
} as const;

/** MCP read_resource 普通文本资源返回上限（字符数；ui:// 与 MCP Apps HTML 不返回正文） */
export const MCP_RESOURCE_READ_MAX_CHARS = 32_000;

/** Bash 工具配置 */
export const BASH = {
  /** 默认超时 (2 分钟) */
  DEFAULT_TIMEOUT: 120000,
  /** 最大超时 (10 分钟) */
  MAX_TIMEOUT: 600000,
  /** 后台命令（background shell / PTY）单任务最长运行时间 (30 分钟)；前台上限仍是 MAX_TIMEOUT */
  BACKGROUND_MAX_RUNTIME: 30 * 60 * 1000,
  /** 短档前台超时 (10 秒)：channel / cron / role-wake 会话；env CODE_AGENT_BASH_SHORT_TIMEOUT_MS 可覆盖 */
  SHORT_TIER_TIMEOUT: 10000,
  /** Unknown-window fallback; model-bound Bash results use resolveToolResultBudget. */
  MAX_OUTPUT_LENGTH: 30000,
  /** 最大缓冲区大小 (10MB) */
  MAX_BUFFER: 10 * 1024 * 1024,
  /** shell 进程 exit 后等待 stdio 'close'（管道 EOF）的兜底窗口；
   *  超过则用 exit 结果 settle，防止被命令后台化、持有 stdout 管道的子进程让 'close' 永不触发 */
  POST_EXIT_DRAIN_MS: 150,
  /** 超时/abort 先发 SIGTERM，宽限此时长后整组仍未退出则升级 SIGKILL */
  KILL_GRACE_MS: 2000,
  /** rtk rewrite 子进程超时（fail-closed 退回原命令） */
  RTK_REWRITE_TIMEOUT: 500,
} as const;

/**
 * UTF-8 编码注入（windows-support.md 决策：PowerShell 5.1 为兼容地板）。
 * 中文 Windows 上 PS 5.1 默认用 OEM 代码页（GBK）写 stdout/管道，中文输出乱码；
 * pwsh 7 默认 UTF-8，注入幂等无副作用。
 */
export const WINDOWS_SHELL_ENCODING_PRELUDE =
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8';

/** 进程树终止：信号升级与整树退出确认（killProcessTree） */
export const SHELL_KILL = {
  /** SIGTERM 后宽限此时长，整树仍未退出则升级 SIGKILL */
  GRACE_MS: 2000,
  /** 整树存活探测间隔 */
  POLL_INTERVAL_MS: 50,
  /**
   * SIGKILL 之后仍探到存活的最长等待。真正杀不掉的进程（不可中断睡眠）不该
   * 无限期挂住停机，超过此时长记 warn 后返回——放弃是显式的，不是静默的。
   */
  CONFIRM_TIMEOUT_MS: 10000,
} as const;

/** Grep 工具配置 */
export const GREP = {
  /** 默认超时 (30 秒) */
  DEFAULT_TIMEOUT: 30000,
  /** 最大匹配行长度 */
  MAX_LINE_LENGTH: 500,
  /** 单文件最大匹配数 */
  MAX_MATCHES_PER_FILE: 100,
  /** 总最大匹配数 */
  MAX_TOTAL_MATCHES: 200,
  /** EAGAIN 重试标志 — 降级为单线程 */
  EAGAIN_RETRY_THREADS: 1,
  /** -A / -B / -C 上限（防止 LLM 写出爆炸性的 context=10000） */
  MAX_CONTEXT_LINES: 10,
  /** 结果行里文件名最长能占多少字符（Linux PATH_MAX），再往后只会是正文 */
  MAX_PATH_LENGTH: 4096,
} as const;

/** AskUserQuestion 在 provider / 兼容层的两个等价名字。 */
export const ASK_USER_QUESTION_TOOL_NAMES = ['AskUserQuestion', 'ask_user_question'] as const;

/** Calls whose narration is needed to answer a question card in chat. */
export function callOpensUserQuestionCard(call: { name: string; arguments?: unknown }): boolean {
  if (ASK_USER_QUESTION_TOOL_NAMES.some((name) => name === call.name) || call.name === 'ProposeVideoOps') {
    return true;
  }
  const args = call.arguments;
  return call.name === 'ProposeSlidesOps' && args !== null && typeof args === 'object'
    && 'illustrate' in args && args.illustrate === true;
}

/** 后台任务本身已经占用一个执行槽，不允许再从槽内派生子代理或创建平行任务面板。 */
export const MULTIAGENT_TOOL_NAMES = [
  'Task',
  'TaskManager',
  'spawn_agent',
  'AgentSpawn',
  'wait_agent',
  'collect_agent',
  'close_agent',
  'send_input',
  'agent_message',
  'teammate',
  'workflow_orchestrate',
  'workflow',
  'plan_review',
] as const;

/**
 * 工具结果落盘配置 (GAP-009)
 *
 * 截断 = 信息永久丢失，agent 想再看只能重跑命令；
 * 落盘 = 上下文留摘要+路径，agent 可用 Read/Grep 回查。
 */
export const TOOL_RESULT_SPILL = {
  ARCHIVE_TOOL_NAME: 'read_tool_result_archive',
  /** ~/.code-agent/ 下的临时目录名 */
  TMP_DIR: 'tmp',
  /** session 临时目录下的工具结果子目录名 */
  SUBDIR: 'tool-results',
  /** 无 session 上下文时的目录名 */
  SHARED_SESSION: 'shared',
  /** 单文件最大落盘字节数（10MB，防止异常超大输出写爆磁盘） */
  MAX_SPILL_BYTES: 10 * 1024 * 1024,
  /** 落盘文件名单段最大字符数，避免结构化调用 ID 超出文件系统单段限制 */
  MAX_FILENAME_SEGMENT: 48,
  /**
   * 落盘提示的标识前缀。
   * 同时用于：防重复落盘（toolResultSpill）+ 压缩豁免（tokenOptimizer 提取后拼回，
   * 否则 compressToolResult 的尾部预算 ~30 token 会把带长路径的提示行整体吞掉）。
   */
  NOTICE_MARKER: '[Full output saved to:',
  /** 严格作用域归档（如 PTC ProgramOutcome）默认保留期：24 小时 */
  STRICT_ARCHIVE_TTL_MS: 24 * 60 * 60 * 1000,
  /** 常规工具结果落盘默认最大保留期：7 天 */
  RETENTION_MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000,
  /** 落盘目录总量上限：512 MiB，超额按最旧优先回收 */
  RETENTION_MAX_TOTAL_BYTES: 512 * 1024 * 1024,
  /** read_tool_result_archive 分块读取默认字符数 */
  ARCHIVE_CHUNK_DEFAULT_CHARS: 8_192,
  /** read_tool_result_archive 分块读取单次上限字符数 */
  ARCHIVE_CHUNK_MAX_CHARS: 16_384,
} as const;

/** Hook stdout token budgets by event. */
export const HOOK_OUTPUT_BUDGET = {
  DEFAULT_TOKENS: 4000,
  SESSION_START_TOKENS: 12000,
} as const;

/** Codex 会话挖掘配置 */
export const CODEX_SESSION = {
  /** Codex 会话存储目录 */
  DIR: '~/.codex/sessions',
  /** 学习回溯天数 */
  LEARNING_LOOKBACK_DAYS: 7,
  /** 每次扫描的最大会话数 */
  MAX_SESSIONS_PER_SCAN: 50,
  /** 单行最大字符数（超过截断） */
  MAX_LINE_LENGTH: 500_000,
} as const;

/**
 * 启动时探测的本地 CLI 候选清单。
 *
 * 探针并行跑 `which X`，检测命中的 CLI 暴露给模型（写入 system prompt 的
 * <env-capabilities> 块）。设计原则：
 * - 只暴露探到的（缺失就不出现），新装 CLI 重启即生效
 * - 不点名"小红书用 opencli" 这类硬规则，给清单 + discovery 原则
 * - 新增 CLI 在这里加一行，不改代码
 */
export const PROBED_CLI_CANDIDATES: readonly string[] = [
  // 运行时 / 脚本
  'python3', 'node',
  // 数据处理 / 文本
  'jq', 'yq', 'rg', 'fd', 'sqlite3',
  // 网页抓取 / 反爬
  'opencli', 'jina',
  // 文档 / OCR
  'mineru', 'pdftotext', 'pandoc', 'soffice', 'tesseract',
  // 媒体
  'ffmpeg', 'ffprobe', 'imagemagick',
  // 网络
  'curl', 'wget', 'http',
  // VCS / 包管理（部分系统不带）
  'gh', 'hub',
] as const;

/** 探针超时（每个 which 调用），避免启动卡死 */
export const ENV_PROBE_TIMEOUT_MS = 1500;
