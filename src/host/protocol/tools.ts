// ============================================================================
// Protocol — Tool Schema Registry 接口定义
//
// 对齐 Claude Code CLI 2.1.88 leaked Tool.ts 的 4 参数签名：
//   call(args, context, canUseTool, parentMessage?, onProgress?)
//
// 设计要点（和 Codex/CC 对照）：
// 1. schema 和 handler 分开：schema 是纯声明，启动时全量注册；handler 是 lazy
//    构造的可执行体，首次调用时才实例化（支持 API client 懒加载）
// 2. ctx 承载"状态性依赖"（logger、cache、identity），不是所有依赖都塞进去
// 3. canUseTool 是独立参数而不是 ctx 字段。理由：权限策略可按 turn 变化（plan
//    模式切 code 模式），作为 closure 传入比作为 ctx mutable state 更安全
// 4. onProgress 独立参数。tool→UI 的反向进度流和 agent→UI 的正向事件流分开
// 5. protocol/tools.ts 不 import 任何业务模块（agent/tools/services/ipc/...）
//    只依赖 @shared/contract 和本层 protocol/events
// ============================================================================

import type {
  DirectiveMemoryWriteGrant,
  JSONSchema,
  ToolDescriptionContext as SharedToolDescriptionContext,
  ToolEmissionDescriptor,
  ToolPathAuthorityDescriptor,
  ToolStepLabelDeclaration,
} from '@shared/contract';
import type {
  ConversationExecutionIntent,
  WorkbenchToolScope,
} from '@shared/contract/conversationEnvelope';
import type { PermissionApprovalSource, PermissionDenialSource, PermissionRequestReason, PermissionRequestOrigin } from '@shared/contract/permission';
import type { SwarmRunScope } from '@shared/contract/swarm';
import type { WorkspaceScope } from '@shared/contract/project';
import type { AgentEvent } from './events';

// ----------------------------------------------------------------------------
// Schema 层 — 纯声明，启动时全量注册
// ----------------------------------------------------------------------------

export type ToolCategory =
  | 'fs'
  | 'shell'
  | 'network'
  | 'multiagent'
  | 'planning'
  | 'skill'
  | 'vision'
  | 'document'
  | 'excel'
  | 'mcp'
  | 'lsp';

export type PermissionLevel = 'read' | 'write' | 'execute' | 'network' | 'dangerous';

/** 一次调用对某个资源域的最低语义。声明的是资源，不是 permissionLevel。 */
export type ToolAccessKind = 'read' | 'write' | 'readwrite';

/**
 * 显式资源合同。argumentNames 与 expression 互斥；两者都省略表示固定的非路径资源，
 * 由解析器赋稳定域名。一个工具可以声明多项。
 */
export interface ToolAccessDeclaration {
  readonly kind: ToolAccessKind;
  /** 调用参数里承载路径或资源键的字段；多个字段组成同一项访问。 */
  readonly argumentNames?: readonly string[];
  /** 目标不是普通路径时的稳定表达式，例如 `mcp(server, tool, args.target)`。 */
  readonly expression?: string;
}

/**
 * argumentNames 与 expression 不能同时出现。返回 null 表示声明形状合法；
 * 不解析表达式，也不根据工具名推断。
 */
export function validateToolAccessDeclaration(
  declaration: ToolAccessDeclaration,
): string | null {
  if (declaration.kind !== 'read' && declaration.kind !== 'write' && declaration.kind !== 'readwrite') {
    return 'kind must be read, write, or readwrite';
  }
  const hasArguments = declaration.argumentNames !== undefined;
  const hasExpression = declaration.expression !== undefined;
  if (hasArguments && hasExpression) {
    return 'argumentNames and expression are mutually exclusive';
  }
  if (hasArguments && (declaration.argumentNames ?? []).length === 0) {
    return 'argumentNames must be non-empty when set';
  }
  if (hasArguments && (declaration.argumentNames ?? []).some((name) => name.trim() === '')) {
    return 'argumentNames must not contain an empty name';
  }
  if (hasExpression && (declaration.expression ?? '').trim() === '') {
    return 'expression must not be empty';
  }
  return null;
}

export type UntrustedContentPolicy = 'block' | 'annotate';

export interface ToolDescriptionContext extends SharedToolDescriptionContext {
  readonly provider?: string;
  readonly model?: string;
}

export type ProgramRange = readonly [number, number];

/** What a program receives in place of display text. The host issues every field. */
export interface ProgramPage {
  readonly ok: true;
  readonly data: unknown;
  readonly coverage: {
    readonly scopeId: string;
    readonly snapshot: string;
    /** About the whole source: `truncated` ended early, `unknown` cannot be vouched for. */
    readonly state: 'complete' | 'more' | 'truncated' | 'unknown';
    readonly next?: string;
    readonly coveredRanges: readonly ProgramRange[];
    readonly observed: number;
    readonly expected?: number;
  };
  readonly sourceRefs: readonly string[];
}

export interface ProgramFailure {
  readonly ok: false;
  readonly code: string;
  readonly retryable: boolean;
  readonly execution: 'not_started' | 'completed' | 'unknown';
}

/** Facts a handler reports with its data. Paths stay in the host ledger. */
export type ProgramSource = {
  readonly snapshot: string;
  /** Rows or entries on this page, then everything this cursor chain returned. */
  readonly ranges: readonly ProgramRange[];
  readonly covered: readonly ProgramRange[];
  /** Known only once the end of the source was reached. */
  readonly total?: number;
  readonly next?: string;
  /** Reasons the source cannot be called complete even when every range is covered. */
  readonly flaws?: readonly string[];
} & ({ readonly file: string } | { readonly targets: readonly string[] });

/** Present only while a program's child call runs. Direct calls never see it. */
export interface ProgramPort {
  readonly id: string;
  /** Whether a path, once its links are followed, stays in this program's workspace. */
  allows(target: string): boolean;
  /** Reports the file and version a handler opened, whether or not a page follows. */
  opened(file: string, snapshot: string): void;
  page(data: unknown, source: ProgramSource): ProgramPage;
}

/** Host-only planning declaration. Ordinary schemas grant no programmatic access. */
export interface ProgrammaticDeclaration extends ToolSchema {
  readonly children: readonly {
    readonly schema: ToolSchema;
    readonly version: number;
    readonly scope: 'workspace';
    readonly effect: 'read';
    readonly signature: string;
  }[];
}

/** One run's program budget. Every program in the run spends it together. */
export interface ProgramBudget {
  run(program: {
    readonly code: string;
    readonly parentId: string;
    readonly depth: number;
    readonly signal: AbortSignal;
    readonly deadlineAt: number;
    readonly timeoutMs?: number;
    readonly remainingOutputBytes?: number;
    /** When true, oversized values up to frameBytes are returned to the host for preview/archive delivery. */
    readonly allowOversizeOutput?: boolean;
    readonly names: readonly string[];
    /** A host-owned page boundary. The program can never select or configure it. */
    readonly read: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  }): Promise<ProgramRunOutcome>;
}

export type ProgramRunOutcome =
  | { ok: true; result: unknown; stats: ProgramStats }
  | { ok: false; error: string; stats: ProgramStats }
  // Refused before a process existed: nothing ran, so there is nothing to report.
  | { ok: false; error: string };

/** Module-internal: read these through ProgramRunOutcome. */
interface ProgramStats {
  readonly pid: number;
  readonly peakRss: number;
  readonly cpuMs: number;
  readonly peakBacklog: number;
  readonly calls: number;
  readonly peakActive: number;
}

export type ProgramOutcomeStatus = 'complete' | 'partial' | 'failed' | 'cancelled' | 'unknown';
export type ProgramOutcomeDelivery = 'full' | 'preview' | 'unavailable';

interface ProgramOutcomeRedactionScope {
  readonly path: string;
  readonly reason: 'sensitive_key' | 'secret_pattern' | 'host_path' | 'input_sanitizer';
  readonly critical: boolean;
}

export interface ProgramOutcomeUnresolvedItem {
  readonly code: string;
  readonly ref?: string;
  readonly ranges?: readonly (readonly [number, number | null])[];
  readonly count?: number;
}

export interface ProgramOutcomeCheckedItem {
  readonly ref: string;
  readonly kind: 'text' | 'listing';
  readonly ranges: readonly ProgramRange[];
  readonly total?: number;
  readonly complete: boolean;
}

export interface ProgramOutcomeEvidence {
  readonly sourceRefs: readonly string[];
  /** Number of sourceRefs omitted to fit the remaining output byte budget. */
  readonly omittedSourceRefs?: number;
  /** Number of eligible summary statistics not included in the bounded summary. */
  readonly omittedSummaryStats?: number;
  /** Number of redaction scopes omitted to fit the output byte budget. */
  readonly omittedRedactedScopes?: number;
  /** Host-recorded tool names whose reads produced this outcome (never script-supplied). */
  readonly sourceTools?: readonly string[];
  readonly unresolved: readonly string[];
  /** Number of unresolved codes omitted because even the smallest envelope had no room for them. */
  readonly omittedUnresolved?: number;
  readonly unresolvedDetails?: readonly ProgramOutcomeUnresolvedItem[];
  readonly calls: number;
  readonly checked?: readonly ProgramOutcomeCheckedItem[];
  readonly coverageState?: 'complete' | 'partial' | 'unknown';
}

export interface ProgramOutcomePreviewMeta {
  readonly originalBytes: number;
  readonly deliveredBytes: number;
  readonly budgetBytes: number;
  readonly archiveAvailable: boolean;
  readonly archiveFailureCode?: string;
  readonly summaryStats?: Readonly<Record<string, number | string | boolean>>;
  /** Last eligible field in the original value; keep it across L1 re-compression. */
  readonly summaryTailKey?: string;
}

/**
 * Host-issued synchronous program outcome. Status, delivery, coverage evidence,
 * redaction scope and untrusted taint are all decided by the host and cannot be
 * forged or cleared by script return values.
 */
export interface ProgramOutcome {
  readonly kind: 'program_outcome';
  readonly version: 1;
  readonly status: ProgramOutcomeStatus;
  readonly value?: unknown;
  readonly evidence: ProgramOutcomeEvidence;
  readonly redacted: boolean;
  readonly redactedScopes?: readonly ProgramOutcomeRedactionScope[];
  readonly delivery: ProgramOutcomeDelivery;
  readonly artifactId?: string;
  readonly untrusted: boolean;
  readonly untrustedSourceRefs?: readonly string[];
  readonly errorCode?: string;
  readonly previewMeta?: ProgramOutcomePreviewMeta;
}

/** The request's plan for one declared parent call. */
export interface ProgramPlan {
  /** Child tools this request bound. */
  readonly children: readonly string[];
  readonly turn: ProgramBudget;
  /** Remaining context-derived inline output budget in UTF-8 bytes, capped at 32 KiB. */
  readonly remainingOutputBytes?: number;
  /** The session, turn, principal and workspace the request was assembled for. */
  readonly scope: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly workspace: string;
    readonly principalId?: string;
  };
}

/**
 * Host-issued handle for one declared parent call. The engine hands it to the executor,
 * which hands it to the handler. Tool arguments can never produce one.
 */
export interface ProgramCall {
  /** The live parent call this handle was issued for. It starts nothing under another id. */
  readonly parentCallId: string;
  /**
   * `drift`: identity, workspace or version moved since the request.
   * `revoked`: current authorization no longer admits the request's plan.
   */
  state(): 'valid' | 'drift' | 'revoked';
  /** True once this handle started its one program. A spent handle starts nothing. */
  spent(): boolean;
  /** Hands over the plan once, and only while it is valid. */
  take(): ProgramPlan | undefined;
}

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  /** 动态描述，运行时计算（例如注入当前日期）。有则优先于 description */
  readonly dynamicDescription?: (ctx?: ToolDescriptionContext) => string;
  /** 用户可见步骤行的稳定语义声明；具体中英文文案由 renderer i18n 提供。 */
  readonly stepLabel?: ToolStepLabelDeclaration;
  readonly inputSchema: JSONSchema;
  /** 工具成功产出的 JSON Schema。 */
  readonly outputSchema: JSONSchema;
  readonly category: ToolCategory;
  readonly permissionLevel: PermissionLevel;
  /** Optional per-result token budget; replaces the model-window-derived L1 value. */
  readonly resultBudgetTokens?: number;
  /** 单次调用满足文字前台「短时 × 低副作用」边界；前台只按此声明筛选，禁止按工具名推断。 */
  readonly allowInTextForeground?: true;
  /**
   * 工具输出可能包含外部不可信内容时必须显式选择处理档位。
   * block: 扫描命中高风险内容时阻断；annotate: 保留正文并注入带来源的安全标注。
   * 省略表示工具不读取外部不可信内容。
   */
  readonly readsUntrustedContent?: UntrustedContentPolicy;
  /** 文件写目标的声明式来源；不按工具名枚举权限。 */
  readonly pathAuthority?: readonly ToolPathAuthorityDescriptor[];
  /** 成功执行后登记补偿的显式 effect；禁止按工具名推断。 */
  readonly emission?: ToolEmissionDescriptor;
  /**
   * 覆盖默认权限推导。省略时仍按 permissionLevel !== 'read' 处理。
   * 只用于工具本身就是用户确认入口的场景，避免“先批准提问，才能看到提问”的递归门。
   */
  readonly requiresPermission?: boolean;
  /**
   * 声明依赖哪些 API key。Registry 启动时可做预校验，缺失则 schema 自动降级或标灰。
   * 例：['PERPLEXITY_API_KEY', 'EXA_API_KEY']（任一满足即可）
   */
  readonly requiresApiKey?: readonly string[];
  /** 幂等 hint（read-only tool），用于缓存和 plan-mode 判断 */
  readonly readOnly?: boolean;
  /**
   * 声明该工具绝不读写会话工作目录（纯会话内交互或自维护存储）。缺省 = 未知 =
   * 懒开目录按会写处理（fail-safe：cwd 缺失会让 Bash/Process 派发失败）。
   * 仅引擎侧懒开落盘判定消费，不进模型可见工具 schema。
   */
  readonly touchesWorkDirectory?: false;
  /** 显式资源访问。缺省时由折叠器从旧标记推导，调度按折叠结果分段。 */
  readonly accesses?: readonly ToolAccessDeclaration[];
  /**
   * 工具会阻塞执行，等待用户在当前会话界面当场输入或选择。
   * 通话等无法操作会话 UI 的形态据此收窄工具面。
   */
  readonly requiresUserPresence?: boolean;
  /** 同一工具在 provider / 兼容层使用的其他调用名。 */
  readonly aliases?: readonly string[];
  /** 是否可在 plan mode 下使用（read-only + 不触发外部副作用） */
  readonly allowInPlanMode?: boolean;
}

/**
 * 不可信内容工具的声明形状。该类型刻意从 ToolSchema 中移除可选字段再补成必填，
 * 防止工具作者通过默认值或对象展开静默继承处理档位。
 */
export type UntrustedContentToolSchema = Omit<ToolSchema, 'readsUntrustedContent'> & {
  readonly readsUntrustedContent: UntrustedContentPolicy;
};

// ----------------------------------------------------------------------------
// Handler 层 — 首次调用 lazy 构造
// ----------------------------------------------------------------------------

export interface ToolHandler<Args = Record<string, unknown>, Output = unknown> {
  readonly schema: ToolSchema;
  execute(
    args: Args,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<Output>>;
}

/**
 * 每个 tool 文件 export 的形态。Registry 通过 dynamic import 拉这个模块。
 * createHandler 可同步或异步 — 需要 init API client 的走 async。
 * 泛型默认 Record<string, unknown>/unknown，特化模块可声明精确参数类型。
 */
export interface ToolModule<Args = Record<string, unknown>, Output = unknown> {
  readonly schema: ToolSchema;
  createHandler(): ToolHandler<Args, Output> | Promise<ToolHandler<Args, Output>>;
}

// ----------------------------------------------------------------------------
// Context — 注入的只读依赖（对应 CC ToolUseContext 瘦身版）
// ----------------------------------------------------------------------------

/** The browser a click or key press was checked against. `relayTarget` identifies the lent tab. */
export interface CheckedBrowserTarget {
  readonly engine: 'managed' | 'relay';
  readonly relayTarget: string | null;
}

export interface ToolContext {
  /** Native Run identity only; Agent Team identity lives in swarmRunScope. */
  readonly runId?: string;
  /** Native parent used for child-agent settlement, distinct from a surface owner. */
  readonly spawnParentRunId?: string;
  /** Stoppable background helper that owns a question in the parent session. */
  readonly questionAgentId?: string;
  /** Only the pending background question's UI wait, between locked execution phases. */
  waitForBackgroundAnswer?: <T>(answer: Promise<T>) => Promise<T>;
  readonly questionTask?: { id: string; name: string };
  /** Conversation turn that owns this tool call and its durable projections. */
  readonly turnId?: string;
  /** Stable user message that originated this native turn. */
  readonly sourceMessageId?: string;
  /** Host-only original request used for helper names, not approval or routing. */
  readonly spawnNamingUserPrompt?: string;
  readonly sessionId: string;
  /** Immutable authorization/artifact boundary for this run. */
  readonly workspace?: string;
  readonly workspaceScope?: WorkspaceScope;
  /**
   * Classifier skip-confirm for in-project writes carries an OS write-fence obligation.
   * Bash must wrap; wrap failure is SANDBOX_UNAVAILABLE, never a naked run.
   */
  readonly requiresOsWriteFence?: boolean;
  /** 按文件夹授权免确认的命令：必须真的关进沙盒，关不进去就不执行。 */
  readonly requiresOsSandbox?: boolean;
  /** Canonical workspaceRoot the classifier used for the in-zone check. */
  readonly writeFenceWorkspaceRoot?: string;
  /** Host roots denied by the same OS sandbox profile (eval may provide one). */
  readonly deniedReadRoots?: readonly string[];
  /** Host-issued: a browser action must stop when it would now run somewhere other than where it was checked. */
  readonly checkedBrowserTarget?: CheckedBrowserTarget;
  /** Opaque host PolicyEnforcer bound for this call (null = no policy file); bash sandbox escalation must not read the process singleton. */
  readonly policyEnforcer?: unknown;
  /**
   * N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE：写边界开关沿 spawn 链下传。
   * subagentToolRuntime 自建 ToolExecutor 不走 forRun，不传子代理就绕过边界。
   * 只在开着时出现（true）；关着时字段缺省，context 形状与 main 一致。
   */
  readonly restrictWritesToWorkspace?: boolean;
  readonly workingDir: string;
  readonly abortSignal: AbortSignal;
  /** 当前 run 的工具拒绝集，ToolSearch 不得借延迟加载把它们重新带回。 */
  readonly deniedToolNames?: readonly string[];
  /** 当前 run 的工具白名单（CLI --tools 等）；spawn_agent 收窄子代理工具面时与之交集。 */
  readonly allowedToolNames?: readonly string[];
  /** 本轮 allowedToolNames 只是会话指挥台前台 brain 自己的工具面（ADR-059），不是 run 级硬边界：子代理不继承它，按角色声明拿工具（N-SUBAGENT-WEBSEARCH-INHERIT）。 */
  readonly foregroundToolFace?: boolean;
  readonly foregroundAutoMcpServerIds?: readonly string[];
  /** 本次 LLM 请求实际下发的工具名列表（来自 requestManifest）；缺省表示未知。 */
  readonly requestToolNames?: readonly string[];
  /** 通道访客轮标记：ToolSearch 据此不搜出白名单外的工具。 */
  readonly channelGuest?: import('../../shared/contract/channel').ChannelGuestTurn;
  /** Opaque run-scoped SkillDiscoveryService handle. */
  readonly skillDiscoveryService?: unknown;
  /** Opaque run-scoped telemetry owner for spawned agents. */
  readonly telemetryCollector?: unknown;
  /** Approved Neo Tag / external-trigger context; authoring tools must fail closed when present. */
  readonly neoTag?: import('../../shared/contract/tag').NeoTagRunContext;

  /** 轻量 logger 接口，不耦合 services/infra/logger 实现 */
  readonly logger: Logger;

  // --- Agent/Subagent 身份（CC agentId/agentType 对应）---
  readonly agentId?: string;
  readonly agentType?: string;
  /** 当前 agent 在 spawn 链路中的嵌套深度（主 agent = 0）。 */
  readonly spawnDepth?: number;
  /** 会话级 spawn 深度覆盖；执行层会 clamp 到硬上限。 */
  readonly spawnMaxDepth?: number;
  /**
   * 父执行器的「一律走审批 handler」契约。true = 分类器判 approve 也不许自动放行。
   * 委派工具必须原样透传给子代理执行器，否则子代理里分类器自动放行的工具不进审批链。
   */
  readonly forcePermissionHandler?: boolean;
  /** 根 agent / 根 session 的 spawn tree id，整棵树共享同一并发槽位池。 */
  readonly spawnTreeId?: string;
  /** Agent Team 的不可变 run/tree scope；不得覆盖 Native runId，嵌套 spawn 必须原样透传。 */
  readonly swarmRunScope?: SwarmRunScope;
  /** 超额 spawn 等待 tree 槽位的超时时间。 */
  readonly spawnQueueTimeoutMs?: number;
  /** 父 agent 启动时间，用于按父剩余时间收紧子 agent 执行窗口。 */
  readonly spawnParentStartedAt?: number;
  /** 父 agent 执行超时时间，用于计算子 agent 可用剩余窗口。 */
  readonly spawnParentTimeoutMs?: number;
  /** 父 agent 当前剩余预算，作为子 agent 的预算上限。 */
  readonly parentRemainingBudget?: number;
  /** SpawnGuard tree parent id; separate from agentId, which is used by tool isolation. */
  readonly spawnParentAgentId?: string;
  /** Suppress idle parent wakeups for background subagents spawned from controlled loops. */
  readonly suppressBackgroundSubagentIdleWake?: boolean;

  // --- 文件读取缓存（CC readFileState 对应）---
  readonly fileCache?: FileReadCache;

  // --- 工具决策历史（CC toolDecisions 对应，做幂等和重复检测）---
  readonly toolDecisions?: ReadonlyMap<string, ToolDecision>;

  /** 发射 AgentEvent 到 UI/IPC（CC addNotification/setToolJSX 归一版）*/
  emit(event: AgentEvent): void;

  // --------------------------------------------------------------------------
  // P0-5 全量迁移所需字段（P0-5 ctx 扩展，2026-04-12）
  //
  // 设计原则：
  // 1. 纯函数类型 / 简单接口 → 直接结构化定义在本文件
  // 2. 业务 service（hookManager/planningService 等）→ 用 unknown opaque
  //    避免 protocol 层 import 业务模块，生产 tool 在使用点做 cast
  // 3. 全部 optional：POC 工具不需要的字段不用知道存在
  // --------------------------------------------------------------------------

  /** 工具内二次调用模型（PPT/WebFetch 等需要） */
  readonly modelCallback?: ModelCallbackFn;

  /** 当前 tool_use 的 ID，subagent 追踪用 */
  readonly currentToolCallId?: string;

  /** Plan mode 控制器，给 EnterPlanMode/ExitPlanMode 用 */
  readonly planMode?: PlanModeController;
  /**
   * The request's plan for a declared program's parent call. Issued by the host for the
   * outermost call only: a child never carries its parent's plan, and no argument can
   * supply one. Absent = no program may start.
   */
  readonly programCall?: ProgramCall;

  /** subagent 上下文 snapshot（仅当 tool 在 subagent 内运行时设置）*/
  readonly subagent?: SubagentSnapshot;

  // ── opaque service handles（业务类型不导出到 protocol，cast at use site）──
  /** HookManager 引用，用 cast: `ctx.hookManager as HookManager` */
  readonly hookManager?: unknown;
  /** PlanningService 引用，用 cast: `ctx.planningService as PlanningService` */
  readonly planningService?: unknown;
  /** ModelConfig 引用，用 cast: `ctx.modelConfig as ModelConfig` */
  readonly modelConfig?: unknown;

  /**
   * ToolResolver 引用（用 cast: `ctx.resolver as ToolResolver`）。
   * 工具内需要调度兄弟工具（例如 DocEdit → ppt_edit）或 spawn subagent 时，
   * 走 ctx.resolver 而不是 import 单例——避免硬耦合到 dispatch 单例并方便测试
   * 注入 mock。
   */
  readonly resolver?: unknown;
  /**
   * 嵌套工具再入口（PTC / Code Mode）：把一次工具调用送回**签发本 context 的那个
   * ToolExecutor 实例**，走完整 execute()——pre-execute / 审批 / guards / 收缩档
   * 一条不落，与模型直接调该工具完全同路。
   *
   * 与 `ctx.resolver.execute` 的区别是承重的：resolver 是旁路（跳过审批与守卫），
   * 只适合工具内部的实现细分派；模型能左右调用什么、调多少次的场景（PTC 脚本）
   * 必须走这里。
   *
   * 收缩档不需要另行传递：同一个 executor 实例 = 同一份 permissionModeOverride /
   * 拓扑 / 审批通道，options 原样透传 = 同一份 subagentPolicy。**复制一份收缩档
   * 往下游引，就是给它留漂移的机会。**
   *
   * 只在最外层的工具调用上签发；由它发起的嵌套调用拿不到（一层封顶，防递归）。
   * 缺省 = 通道关闭（fail-closed）。
   */
  readonly executeTool?: (
    toolName: string,
    params: Record<string, unknown>,
    // Host controls only. Never spread script arguments into this object.
    controls?: { signal?: AbortSignal; deadline?: AbortSignal; revoked?: AbortSignal; cpuLimit?: AbortSignal },
  ) => Promise<{ success: boolean; error?: string; result?: unknown }>;
  /** Set for a program's child: return `page` instead of formatting text. */
  readonly program?: ProgramPort;
  /** 当前 turn 的显式工具作用域 */
  readonly toolScope?: WorkbenchToolScope;
  /** 当前 turn 的结构化执行意图 */
  readonly executionIntent?: ConversationExecutionIntent;
  /** Run-scoped trace context, injected by the dispatch boundary. */
  readonly traceContext?: unknown;
  /** Literal file grants minted by ToolExecutor for this approved rm call. */
  readonly approvedSandboxWriteFile?: string | readonly string[];
  /** ToolExecutor 针对本次记忆目录写入签发的一次性授权。 */
  readonly directiveMemoryWriteGrant?: DirectiveMemoryWriteGrant;
}

// ----------------------------------------------------------------------------
// 新字段类型定义
// ----------------------------------------------------------------------------

export type ModelCallbackFn = (prompt: string) => Promise<string>;

export interface PlanModeController {
  isActive(): boolean;
  enter(reason?: string): void;
  exit(reason?: string): void;
}

export interface SubagentSnapshot {
  readonly agentId?: string;
  readonly agentName?: string;
  readonly agentRole?: string;
  readonly parentSessionId?: string;
  readonly currentToolCallId?: string;
  readonly modifiedFiles?: ReadonlySet<string>;
  // messages/todos/attachments 是 unknown[] —— 协议层不知道 Message/Todo/Attachment
  // 类型（在 shared/contract，不应被 protocol 反向 import）。生产 tool cast 后用。
  readonly messages?: readonly unknown[];
  readonly todos?: readonly unknown[];
  readonly attachments?: readonly unknown[];
}

export interface Logger {
  debug(msg: string, meta?: unknown): void;
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  error(msg: string, meta?: unknown): void;
}

export interface FileReadCache {
  get(absPath: string): { content: string; mtimeMs: number } | undefined;
  set(absPath: string, content: string, mtimeMs: number): void;
}

export interface ToolDecision {
  toolName: string;
  input: Record<string, unknown>;
  timestamp: number;
  result: 'allow' | 'deny';
}

// ----------------------------------------------------------------------------
// 权限闭包 — 独立参数，非 ctx 字段
// ----------------------------------------------------------------------------

export interface CanUseToolRequestHint {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly runId?: string;
  readonly parentToolUseId?: string;
  readonly forceConfirm?: boolean;
  readonly type?: 'file_read' | 'file_write' | 'file_edit' | 'command' | 'network' | 'dangerous_command' | 'directory_access';
  readonly tool?: string;
  readonly details?: Record<string, unknown>;
  readonly reason?: string;
  readonly reasonCode?: PermissionRequestReason;
  readonly dangerLevel?: 'normal' | 'warning' | 'danger';
  readonly decisionTrace?: unknown;
  /** Host-internal 执行侧溯源（ledgerOrigin / skill 边界快照）；只进审批日志，不进 renderer 事件。 */
  readonly origin?: PermissionRequestOrigin;
  /** True when a child ToolExecutor records its own ledger row for this forwarded ask. */
  readonly ledgerRecordedByChild?: boolean;
}

export type CanUseToolFn = (
  toolName: string,
  input: Record<string, unknown>,
  reason?: string,
  requestHint?: CanUseToolRequestHint,
) => Promise<CanUseToolResult>;

export type CanUseToolResult =
  | { allow: true; approvalSource?: PermissionApprovalSource }
  | { allow: false; reason: string; denialSource?: PermissionDenialSource };

// ----------------------------------------------------------------------------
// 进度回调 — 独立参数，非 ctx 字段
// ----------------------------------------------------------------------------

export type ToolProgressFn = (progress: ToolProgress) => void;

export interface ToolProgress {
  stage: 'starting' | 'running' | 'completing';
  percent?: number;
  detail?: string;
}

// ----------------------------------------------------------------------------
// 执行结果
// ----------------------------------------------------------------------------

export type ToolResult<Output = unknown> =
  | { ok: true; output: Output; page?: ProgramPage; meta?: Record<string, unknown> }
  | { ok: false; error: string; userMessage?: string; code?: string; meta?: Record<string, unknown> };

// ----------------------------------------------------------------------------
// Registry 接口（main/tools/registry.ts 实现）
// ----------------------------------------------------------------------------

export interface ToolRegistry {
  /** 启动时注册 schema + 懒加载 loader。幂等 */
  register(schema: ToolSchema, loader: ToolLoader): void;

  /** 返回所有已注册 schema，用于生成 LLM 可见的 tool 列表 */
  getSchemas(): readonly ToolSchema[];

  /** 按权限/模式过滤 schema（CC getTools 对应）*/
  getSchemasForMode(opts: ToolFilterOptions): readonly ToolSchema[];

  /** 首次调用时 lazy 加载 handler 并缓存实例 */
  resolve(name: string): Promise<ToolHandler>;

  /** 是否已注册 */
  has(name: string): boolean;

  /** 注销一个已注册工具（用于插件卸载/热重载）。返回是否实际删除 */
  unregister(name: string): boolean;

  /** 测试/热重载用 */
  reset(): void;
}

// ToolLoader 返回具体 tool 模块。用 unknown 泛型参数接纳任意特化形态 —
// 运行时 execute 前由 handler 内部做参数校验与窄化。
export type ToolLoader = () => Promise<ToolModule<Record<string, unknown>, unknown>>;

export interface ToolFilterOptions {
  /** 仅返回 readOnly === true 的 tool（plan mode）*/
  readOnly?: boolean;
  /** 仅返回指定分类 */
  categories?: readonly ToolCategory[];
  /** 按名称黑名单过滤（对应 CC filterToolsByDenyRules）*/
  deny?: ReadonlySet<string>;
}

// ----------------------------------------------------------------------------
// Tool behavior / data shapes
// P0-5 phase C: sink these "data shape" types out of tools/ so consumers
// (agent/runtime/*, context/*) import contracts from protocol — even though
// the runtime implementations necessarily stay in tools/ because they hold
// module-scoped singletons.
// ----------------------------------------------------------------------------

/**
 * Execution phase classification for a tool call.
 * Used by agent telemetry + plan-mode gating.
 *
 * - `explore`: read-only, information gathering
 * - `edit`: modifies files
 * - `execute`: runs commands or spawns subagents
 * - `other`: planning, memory, MCP, etc.
 */
export type ExecutionPhase = 'explore' | 'edit' | 'execute' | 'other';

/**
 * Structured data fingerprint for xlsx/csv/etc.
 * Anchors tool output so later turns can't hallucinate row counts or columns.
 * Runtime store lives in tools/dataFingerprint.ts.
 */
export interface DataFingerprint {
  filePath: string;
  readTime: number;
  sheetName?: string;
  rowCount: number;
  columnNames: string[];
  /** 列名 → 首行值 */
  sampleValues: Record<string, string>;
  numericRanges?: Record<string, { min: number; max: number }>;
  /** 低基数列（≤20 unique）→ 唯一值列表 */
  categoricalValues?: Record<string, string[]>;
  /** 列名 → 空值计数 */
  nullCounts?: Record<string, number>;
  /** 完全重复的行数 */
  duplicateRowCount?: number;
}

/**
 * Lightweight tool fact extracted from bash/web_fetch/etc. outputs.
 * Injected into compaction recovery as ground truth.
 */
export interface ToolFact {
  /** 工具名或文件路径 */
  source: string;
  readTime: number;
  /** 关键事实文本（每条 < 100 字） */
  facts: string[];
}
