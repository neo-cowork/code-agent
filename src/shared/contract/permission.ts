import { permissionReasonCopy } from '../i18n/permissionReasonText';

// ============================================================================
// Permission Types
// ============================================================================

/**
 * 权限预设类型
 * - strict: 最严格，所有操作需确认
 * - development: 开发模式，项目目录内自动批准
 * - ci: CI 环境，完全信任
 * - custom: 用户自定义
 */
export type PermissionPreset = 'strict' | 'development' | 'ci' | 'custom';

// 权限类型
export type PermissionType =
  | 'file_read'
  | 'file_write'
  | 'file_edit'
  | 'file_delete'
  | 'command'
  | 'dangerous_command'
  | 'network'
  | 'mcp'
  /** request_directory 工具：申请把工作区外的一个目录加为 Project Source */
  | 'directory_access';

/**
 * Host 对写入目标的 stat 结论。渲染层只消费这个字段，不得从原始 file_path 推断。
 * absent 仅表示 lstat/stat 的 ENOENT/ENOTDIR；工作区内新目标无需覆盖警告。
 * unknown / 缺省（含其他 stat 错误）一律按 regular 出覆盖警告（fail-closed）。
 */
export const FILE_TARGET_KINDS = ['device', 'regular', 'absent', 'unknown'] as const;
export type FileTargetKind = (typeof FILE_TARGET_KINDS)[number];

// 审批级别
export type ApprovalLevel =
  | 'once'      // 允许一次
  | 'deny'      // 拒绝
  | 'session'   // 本次会话允许（遗留：renderer 权限记忆；应用卡「本次对话允许」）
  | 'always'    // 始终允许（遗留：renderer 权限记忆；应用卡「始终允许」）
  | 'run'       // 到这次做完为止（N-PERM-GRANT-TIERS run 档，随 run 结束失效）
  | '24h'       // 24 小时内允许（N-PERM-GRANT-TIERS 24h 档，到期失效）
  | 'never';    // 永不允许

/** renderer 卡片沉淀用的终态；timeout / superseded 由 host 真源回传，不能靠 UI 计时猜。 */
export type PermissionDecision = ApprovalLevel | 'timeout' | 'superseded';

/**
 * Host 侧原因只传稳定 code + 窄 metadata；自由文本只放在 modelText，供模型上下文、
 * transcript 与审计日志保真。renderer 不得直接展示 modelText，新旧版本兼容时仅对
 * 完全没有 code 的旧载荷退回旧字符串路径。
 */
export enum HostReasonCode {
  PermissionClassifierAllowed = 'PERMISSION_CLASSIFIER_ALLOWED',
  PermissionClassifierConfirmationRequired = 'PERMISSION_CLASSIFIER_CONFIRMATION_REQUIRED',
  PermissionClassifierDenied = 'PERMISSION_CLASSIFIER_DENIED',
  PermissionHighRiskActionBlocked = 'PERMISSION_HIGH_RISK_ACTION_BLOCKED',
  PermissionUnregisteredActionBlocked = 'PERMISSION_UNREGISTERED_ACTION_BLOCKED',
  PermissionPolicyConfirmationRequired = 'PERMISSION_POLICY_CONFIRMATION_REQUIRED',
  PermissionSkillBoundaryConfirmationRequired = 'PERMISSION_SKILL_BOUNDARY_CONFIRMATION_REQUIRED',
  PermissionFileOutsideWorkspaceConfirmationRequired = 'PERMISSION_FILE_OUTSIDE_WORKSPACE_CONFIRMATION_REQUIRED',
  PermissionUncertainWriteTargetConfirmationRequired = 'PERMISSION_UNCERTAIN_WRITE_TARGET_CONFIRMATION_REQUIRED',
  PermissionReadOnlyConfirmationRequired = 'PERMISSION_READ_ONLY_CONFIRMATION_REQUIRED',
  PermissionCommandAnalysisFailed = 'PERMISSION_COMMAND_ANALYSIS_FAILED',
  PermissionClassifierFailed = 'PERMISSION_CLASSIFIER_FAILED',
  PermissionDeniedByUser = 'PERMISSION_DENIED_BY_USER',
  PermissionDeniedNoApprovalUi = 'PERMISSION_DENIED_NO_APPROVAL_UI',
  PermissionDeniedPeerOriginUnattended = 'PERMISSION_DENIED_PEER_ORIGIN_UNATTENDED',
  PermissionPeerOriginConfirmationRequired = 'PERMISSION_PEER_ORIGIN_CONFIRMATION_REQUIRED',
  PermissionDeniedPeermsgLaunder = 'PERMISSION_DENIED_PEERMSG_LAUNDER',
  PermissionLaunderRetryConfirmationRequired = 'PERMISSION_LAUNDER_RETRY_CONFIRMATION_REQUIRED',
  PermissionBrowserSubmitClickConfirmationRequired = 'PERMISSION_BROWSER_SUBMIT_CLICK_CONFIRMATION_REQUIRED',
  PermissionBrowserKeySubmitConfirmationRequired = 'PERMISSION_BROWSER_KEY_SUBMIT_CONFIRMATION_REQUIRED',
  PermissionDeniedTimeout = 'PERMISSION_DENIED_TIMEOUT',
  PermissionDeniedCancelled = 'PERMISSION_DENIED_CANCELLED',
  PermissionDeniedFailClosed = 'PERMISSION_DENIED_FAIL_CLOSED',
  PermissionDeniedScripted = 'PERMISSION_DENIED_SCRIPTED',
  PermissionDeniedUserRule = 'PERMISSION_DENIED_USER_RULE',
  PermissionDeniedSafetyRule = 'PERMISSION_DENIED_SAFETY_RULE',
  DecisionPolicy = 'DECISION_POLICY',
  DecisionGuard = 'DECISION_GUARD',
  DecisionClassifier = 'DECISION_CLASSIFIER',
  DecisionApproval = 'DECISION_APPROVAL',
  DecisionHook = 'DECISION_HOOK',
  RoutingMatched = 'ROUTING_MATCHED',
  RoutingNoMatchFallback = 'ROUTING_NO_MATCH_FALLBACK',
  RoutingRequestedUnavailable = 'ROUTING_REQUESTED_UNAVAILABLE',
  RoutingExternalEngineUnsupported = 'ROUTING_EXTERNAL_ENGINE_UNSUPPORTED',
  GoalAbortRuntimeFailure = 'GOAL_ABORT_RUNTIME_FAILURE',
  GoalAbortTurnLimit = 'GOAL_ABORT_TURN_LIMIT',
  GoalAbortTokenBudget = 'GOAL_ABORT_TOKEN_BUDGET',
  GoalAbortTimeBudget = 'GOAL_ABORT_TIME_BUDGET',
  GoalAbortUnreachable = 'GOAL_ABORT_UNREACHABLE',
  GoalReleasedCheckUnavailable = 'GOAL_RELEASED_CHECK_UNAVAILABLE',
  GoalReleasedCheckFailed = 'GOAL_RELEASED_CHECK_FAILED',
  GoalReleasedReviewUnavailable = 'GOAL_RELEASED_REVIEW_UNAVAILABLE',
  GoalReleasedReviewFailed = 'GOAL_RELEASED_REVIEW_FAILED',
  GoalReleasedFileUnfixed = 'GOAL_RELEASED_FILE_UNFIXED',
  GoalAbortRepeatedAction = 'GOAL_ABORT_REPEATED_ACTION',
  OsSandboxApplied = 'OS_SANDBOX_APPLIED',
  OsSandboxDegraded = 'OS_SANDBOX_DEGRADED',
  OsSandboxUnavailable = 'OS_SANDBOX_UNAVAILABLE',
  UploadExpired = 'UPLOAD_EXPIRED',
  ToolArgsInvalid = 'TOOL_ARGS_INVALID',
  ForeignDataDir = 'FOREIGN_DATA_DIR',
  SubagentStepDenied = 'SUBAGENT_STEP_DENIED',
  PermissionSkippedAfterUserDenial = 'PERMISSION_SKIPPED_AFTER_USER_DENIAL',
}

export interface HostReasonPayload {
  code: HostReasonCode;
  metadata?: Record<string, string | number | boolean | null | undefined>;
  modelText: string;
}

export type HostReasonValue = HostReasonPayload | string;

export function createHostReason(
  code: HostReasonCode,
  modelText: string,
  metadata?: HostReasonPayload['metadata'],
): HostReasonPayload {
  return {
    code,
    ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    modelText,
  };
}

export function isHostReasonPayload(value: unknown): value is HostReasonPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<HostReasonPayload>;
  return typeof candidate.code === 'string'
    && (Object.values(HostReasonCode) as string[]).includes(candidate.code)
    && typeof candidate.modelText === 'string';
}

export function hostReasonModelText(reason: HostReasonValue): string {
  return typeof reason === 'string' ? reason : reason.modelText;
}

/** 一次审批所属轮次的来源描述（host AgentMessageOrigin 的跨端投影，ADR-067 D3）；仅本文件投影用，不外导。 */
interface PermissionTurnOrigin {
  senderKind: 'user' | 'orchestrator' | 'peer-agent' | 'dependency';
  senderAgentId?: string;
  sessionId?: string;
  runId?: string;
  turnId?: string;
}

/**
 * 审批请求的执行侧溯源（host 内部字段，N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）。
 * ToolExecutor 在构造审批请求时打上，orchestratorPermissions 记进「Approval request raised」
 * 日志后立刻剥离——绝不进 permission_request 事件，也绝不进 pending_approvals 载荷。
 */
export interface PermissionRequestOrigin {
  /** 构造本次审批的执行器来源（ToolExecutorConfig.ledgerOrigin：desktop / subagent / ...）。 */
  ledgerOrigin?: import('../constants/toolLedger').ToolLedgerOrigin;
  /**
   * GAP-001 skill allowed-tools 边界强制本次审批时随身携带的边界快照。
   * source 仅在执行边界提供来源时记录。
   */
  skillBoundary?: {
    skillName: string;
    allowedTools: string[];
    strict?: boolean;
    source?: import('./agentSkill').SkillSource;
  };
  /**
   * Host-only parallel tool-batch correlation used when an environment blocker
   * withdraws sibling approval waiters. Consumed before the request is emitted
   * or persisted; never part of the renderer/ledger contract.
   */
  toolBatch?: {
    runId: string;
    batchId: string;
    toolCallId: string;
  };
}

// 权限请求
export interface PermissionRequest {
  id: string;
  sessionId?: string;
  /** Background execution identity for correlating approvals to a subagent slot. */
  agentId?: string;
  runId?: string;
  parentToolUseId?: string;
  /**
   * 轮次来源链（ADR-067 D3；host toolExecutor 在 ask 时透传 options.turnOrigin）。
   * 后台代理的审批卡以 origin.runId 指回发起这次委派的运行（delegate_task 任务的
   * id/runId 即该 runId），渲染端据此把「审批卡未决」对回具体任务
   * （N-APPROVAL-PENDING-STATUS-COPY）。
   */
  turnOrigin?: PermissionTurnOrigin[];
  /**
   * 宿主标记：这条审批来自后台任务 lane（delegate_task 等；与停车行的 backgroundLane 同源）。
   * delegate_task 的请求没有顶层 runId/agentId，渲染端靠它在前台 run 结束时留住这张卡，
   * 而不依赖后台任务 store 此刻刷没刷到该任务（N-FIX-E2E-NIGHTLY-F06-20261129）。
   */
  backgroundLane?: true;
  /** Requester stamped by the host for a background task lane. */
  backgroundTask?: { id: string; title?: string };
  /** Host marker for an interactive approval independent of an assistant turn. */
  outsideAgentTurn?: true;
  /**
   * Host-owned anchor: id of the user message of the turn that started this call.
   * toolExecutor sets it from its own execution options; never trusted from tool arguments.
   * The approval card's userRequest quote is resolved against this row, never the newest row.
   */
  sourceMessageId?: string;
  forceConfirm?: boolean;
  /** Host-only opening read scope. Missing mail account means all accounts. */
  privateRead?: { category: 'mail' | 'calendar' | 'reminders' | 'meeting_records'; account?: string };
  /**
   * N-RESIDENT-SCHEDULE-KEEPALIVE-DAEMON-FU1 返修 r2：forceConfirm 的成因标记。
   * true 仅当 W3 写边界 ask（boundaryAskForcesConfirmation）是唯一成因且无 peer 触发；
   * 只读档 / guardFabric / 保护路径 / 不确定目标 / 确认门 任一在场则缺席。
   * 定时任务写授权（cronWriteGrant）只放行这一种 forceConfirm 形态，其余照旧人工。
   */
  forceConfirmBoundaryOnly?: boolean;
  type: PermissionType;
  tool: string;
  details: {
    /** Built only by the host from the intercepted request. */
    demoSend?: import('./demoRun').DemoSend;
    screenshotSend?: {
      provider: string;
      model: string;
      scope: 'screen' | 'window' | 'region';
      sha256: string;
      toolCallId?: string;
    };
    /** Raw id of the plugin that registered this tool, when applicable. */
    pluginId?: string;
    /** Host-resolved display name of the plugin that registered this tool. */
    pluginName?: string;
    /** Host-only snapshot field names: prefilled context, not proposed update arguments. */
    calendarApprovalSnapshotFields?: string[];
    /** Host-only values the update target holds before approval. Empty location = it had none. */
    calendarApprovalOriginal?: { title?: string; start_ms?: number; end_ms?: number; location?: string };
    /**
     * Host-owned exact native calendar read scopes presented together on one batch confirmation card.
     * Renderer displays this list; it must never be trusted from tool/model arguments.
     */
    calendarBatchReadScopes?: Array<{
      action: 'get_status' | 'list_calendars' | 'list_events';
      calendar?: string;
      from_ms?: number;
      to_ms?: number;
      limit?: number;
    }>;
    /** Host-resolved only; true when outbound sensitive data was masked. */
    outboundMasked?: boolean;
    /** Host-resolved card annotation for the same draft after a restart. */
    approvedBeforeRestart?: boolean;
    path?: string;
    filePath?: string;
    /** Browser upload approval: host-built ".../<file name>" display string; never an absolute path. */
    file?: string;
    command?: string;
    description?: string;
    url?: string;
    changes?: string;
    /** 事件回复（N-TRIGGER-OBSERVE-ACTION-CONTRACT-DESIGN）：宿主绑定的去向（群名）与本会发出的正文。 */
    replyDestination?: string;
    replyText?: string;
    oldContent?: string;
    newContent?: string;
    server?: string;
    toolName?: string;
    /** Host catalog classification; never trusted from tool arguments or renderer input. */
    connectorAccess?: { connectorId: string; connectorName: string; access: 'read' | 'write' };
    /** Host-owned: which document, sheet and cells an online-document write changes; never trusted from tool arguments. */
    connectorWriteTarget?: import('./connectorWriteTarget').ConnectorWriteTarget;
    /** Host-owned classification for built-in in-process MCP connectors; never trusted from tool arguments. */
    localConnector?: { serverId: string; action?: 'read' | 'write' | 'delete' };
    purpose?: string;
    /** Host-owned quote of the user message of the turn that started this call; never trusted from tool arguments. */
    userRequest?: { text: string; truncated: boolean };
    /** Host-owned: the session was started by a scheduled/background task, so there is no user quote. */
    startedByAutomation?: boolean;
    startedByFirstWake?: boolean;
    /** Host-owned: display name of the scheduled task that started this session; never trusted from tool arguments. */
    scheduledTaskName?: string;
    /** commandSafety 结果；未识别却需确认时由执行层覆写为 unknown，供审批卡生成人话后果。 */
    commandRiskLevel?: 'safe' | 'unknown' | 'low' | 'medium' | 'high' | 'critical';
    commandSecurityFlags?: string[];
    /** 删除类命令在 host 侧解析并盘点出的目标证据。 */
    affectedPath?: string;
    affectedFileCount?: number;
    /** Host-owned：details.path 按真实上传 / 临时根分类的结论；渲染层只据此用位置词显示。 */
    pathDisplay?: { path: string; kind: 'upload' | 'temp'; rest: string };
    /** Host-owned: one pathDisplay per params.paths entry (same index); unclassified entries are empty (null after JSON). */
    pathDisplays?: Array<{ path: string; kind: 'upload' | 'temp'; rest: string } | null | undefined>;
    /**
     * Host 对 file_path 做 path.resolve + stat 后的目标种类。
     * 渲染层只消费：device 出设备文案；regular / unknown / 缺省一律覆盖警告。
     */
    targetKind?: FileTargetKind;
    /**
     * B4：external 工具的授权 target 精确串（收件人/频道 id 等）。由 toolExecutor 在需人工审批时
     * 透传，供停车审批卡出「每次都允许发 <target>」铸权入口；模型侧无入口（no-self-grant）。
     */
    standingGrantTarget?: string;
    /** Host-only exact scope for 24h terminal/process grants. Null means the command cannot be safely stored. */
    commandGrantTarget?: string | null;
    /** Host-only：这次询问时已记住的授权本可放行（没有任何强制确认）。同任务后来点的授权覆盖到它时自动放行。 */
    grantEligible?: boolean;
    /** Host-only：点允许后同类操作会被长期记住，卡上写「始终允许」；缺省只管这一次。 */
    alwaysAllow?: boolean;
    /** 「始终允许」管到哪个文件夹（host 算出，覆盖模型自报）。 */
    folderGrant?: string;
    /** Host-only action + exact origin; null means one-time permission only. */
    browserSessionGrant?: { target: string | null; previousOrigins: string[] };
    /**
     * computer_use 的目标应用。有此字段时审批卡按应用给「始终 / 本次对话 / 拒绝」，
     * 不走工具级会话记忆。bundleId 缺省时按应用名匹配。
     */
    targetApp?: { bundleId?: string; name: string };
    /** directory_access：申请的访问档位（request_directory 工具透传） */
    requestedAccess?: 'read_only' | 'read_write';
    /**
     * ADR-067 D3：本轮输入含 peer-agent 消息时由 toolExecutor 透传，审批卡必须标明
     * 「此动作由 agent X 的消息触发」；senderAgentId 缺省 = 来源未铸 id 的 peer 消息。
     */
    triggeredByAgentMessage?: { senderAgentId?: string };
    /**
     * N-HTTPREQ-CONNECTOR-CARD-DISCLOSE：http_request 携带已连接 OAuth 连接器令牌的
     * 写调用透传原始参数（method/body），审批卡据此展示「以你的身份写入」与请求内容。
     */
    method?: string;
    body?: string;
    connectorTokenAttached?: boolean;
    /** E2: 确认门控预览信息 */
    preview?: {
      type: 'diff' | 'command' | 'network' | 'generic';
      before?: string;
      after?: string;
      diff?: string;
      summary: string;
    };
    /** OS sandbox decision for bash; renderer i18n maps `code`. */
    sandbox?: {
      applied: boolean;
      degraded?: boolean;
      code: string;
      exception?: string;
    };
    /** 沙盒写放宽被拦路径。渲染层单独一行展示，不并进命令后果。 */
    deniedPath?: string;
    /** 沙盒写放宽动作：sandbox_escalate_once 或 sandbox_escalate_dir_once。 */
    action?: string;
    /**
     * ADR-088 敏感步骤交回：这一步 Neo 永不代执行，交回用户亲手完成。有此字段 =
     * 审批卡渲染成交回卡（reasonCode=SensitiveStepHandback），应答永不铸造任何授权。
     * 只含展示元数据；被键入的文本绝不进任何载荷（规格 docs/architecture/sensitive-step-handback.md §3）。
     */
    sensitiveStep?: {
      kind: 'password' | 'verification_code' | 'payment';
      /** 目标元素 label（公开界面元数据，非秘密本体） */
      elementLabel?: string;
      /** 展示用应用名（交回卡 {app} 变量）；不是 targetApp，不参与任何授权铸造 */
      appName?: string;
    };
  };
  /** 人类可读原因文案（向后兼容，旧路径仍只读此字段） */
  reason?: string;
  /** 结构化原因码（可追溯/可测试/可 i18n，与 `reason` 文案并行，optional 向后兼容） */
  reasonCode?: PermissionRequestReason;
  /** User-facing data boundary shown in permission and privacy surfaces. */
  boundary?: import('./permissionBoundary').PermissionBoundaryRef;
  /**
   * 停车审批的参数预览（已脱敏 + 截断，N-PARKED-APPROVAL-SURVIVE-RESTART-PERSIST）。
   * 由 parkApproval 构建后随 permission_request 事件下发给会话内审批卡；交互审批路径不产此字段。
   */
  argsPreview?: string;
  /**
   * 账本形参数指纹 + 忠实标记（N-PARKED-APPROVAL-SURVIVE-RESTART-RESUME）：由 toolExecutor 在
   * 需审批时计算并随请求上抛，parkApproval 落进停车 payload；renderer 不消费。
   */
  argsFingerprint?: string;
  ledgerFaithful?: boolean;
  timestamp: number;
  dangerLevel?: 'normal' | 'warning' | 'danger';
  /**
   * B1：对外可见副作用（EXTERNAL）风险类——离开本机、发出去收不回的动作（发邮件/发 IM 消息）。
   * 由 toolExecutor 在需人工审批时打上；仅用于审批卡作用域提示（与停车审批收件箱同口径），
   * 不参与任何 allow/deny/ask 裁决。非 external 时属性缺省（≠ null）。
   */
  riskClass?: 'external';
  /**
   * N-PERM-NL-RULES-K2：这条审批来自「交回我亲手做」一句话规则（handback）。卡面换
   * handback 文案与两键（我做完了 / 让 Neo 做这一次）；无人值守停车走同一 flag 进
   * 收件箱行与通知文案。只改呈现与文案，不改变裁决优先级。
   */
  handback?: boolean;
  /** Decision trace: why this permission was requested (populated on deny/ask) */
  decisionTrace?: import('./decisionTrace').DecisionTrace;
  /**
   * Host-internal 执行侧溯源（PermissionRequestOrigin）：只在 orchestratorPermissions 的
   * 「Approval request raised」日志里消费，emit/persist 前剥掉；渲染端契约与停车载荷都不含它。
   */
  origin?: PermissionRequestOrigin;
  /** host/renderer 已完成本次裁决；同一 permission_request 事件以加法字段回传终态。 */
  resolved?: boolean;
  /** 用户选择，或 host 的 timeout / superseded 结果；仅 resolved=true 时有意义。 */
  decision?: PermissionDecision;
  /** 本机点下决定的时刻（毫秒）；渲染端用它给「已答、结果未到」的工具行一个有限宽限，不进协议。 */
  answeredAt?: number;
  /** 裁决来自另一个面（手机 companion）；桌面据此收卡，不记成本机点击。 */
  resolvedBy?: 'companion';
}

// 权限响应（兼容旧版）
// - allow_standing：批准本次并记住长期授权。external 工具在无人值守 automation 上
//   铸造 (工具, target)；computer_use 带 targetApp 时记住该应用（交互会话没有 automation
//   也能记）。铸造只由人工点击触发，模型侧无入口。
// - allow_run / allow_24h（N-PERM-GRANT-TIERS）：host 侧 toolGrantStore 的两档工具授权。
//   allow_run 只对 (会话, 工具[, target]) 生效到本轮 run 结束；allow_24h 全局生效 24 小时。
//   两者在放行语义上等价 allow（isApproveResponse），改过参数的应答仍只配一次性放行。
// - user_did_it（N-PERM-NL-RULES-K2）：handback 审批的「我做完了」裁决——用户按自己的
//   一句话规则亲自完成了这一步；工具不执行，模型收到「用户会/已亲自做，不要重试，
//   继续其他工作」的工具结果，run 不进失败态。
export type PermissionResponse = 'allow' | 'allow_session' | 'allow_run' | 'allow_24h' | 'allow_standing' | 'deny' | 'user_did_it';

/**
 * 放行语义判定（N-PERM-GRANT-TIERS 收口）：所有「允许」形态——含 allow_run/allow_24h
 * 两档工具授权——都算 approve。各消费点（审批岛 / web dev 路由等）统一走这里，
 * 新增档位时不会再出现「某处 switch 忘了加值」把用户点的允许当拒绝。
 */
export function isApprovePermissionResponse(response: PermissionResponse): boolean {
  return response === 'allow'
    || response === 'allow_session'
    || response === 'allow_standing'
    || response === 'allow_run'
    || response === 'allow_24h';
}

/**
 * 审批响应投递结果——「点了允许之后到底发生了什么」的唯一口径。
 *
 * 2026-07-26 真机：整条投递链（HTTP → IPC → TaskManager → Orchestrator）**每一层失败
 * 都不留痕，成功也不留痕**，于是「点击没到 host」和「到了但没生效」在日志里长得一模一样，
 * 排查整整卡在这个区分上。所以每层都必须回报自己死在哪一步，而不是 void + 静默 return。
 */
export type PermissionDeliveryOutcome =
  /** 已交给持有该 pending promise 的 orchestrator */
  | 'delivered'
  /** orchestrator 在，但它没有这个 requestId（已超时删除 / 已被抢答 / id 打错） */
  | 'unknown_request'
  /** 该 session 没有活跃 orchestrator（进程重启后内存里的 pending promise 已不存在） */
  | 'no_orchestrator'
  /** 请求没带 sessionId，且当前也没有活跃会话可兜底 */
  | 'no_session'
  /**
   * 内存里的 pending promise 还在、宿主 run 也还活着，只是台账这一次写不进去
   * （瞬时 SQLITE_BUSY 等）。**与 `'unknown_request'` 严格分开**：后者的含义是
   * 「宿主没有这条请求」，上层据此把台账行 fail-closed 收掉；把瞬时写失败混进去，
   * 用户点的「允许」会被翻成永久 rejected，还附一句「owning run is no longer alive」
   * 这种与事实相反的理由，此后该审批再也裁决不了。这是可重试的中间态，
   * 调用方必须原样保留台账行和内存 promise，让用户再点一次。
   */
  | 'storage_unavailable';

type ParkedDecision = {
  outcome: 'unknown_request' | 'no_orchestrator';
  resumed: 'executed' | 'denied' | 'already_present' | 'not_executed' | 'closed' | 'lost_race';
};

export type PermissionServiceResult = PermissionDeliveryOutcome | ParkedDecision;

export type PermissionHostReply = ParkedDecision | {
  outcome: PermissionDeliveryOutcome | typeof import('../constants/cronErrors').CLOUD_CRON_APPROVAL_RETRY;
};

/** Web unwraps successful data and forwards the failure envelope. */
export type PermissionInvokeReply = PermissionHostReply
  | { requestId: string; sessionId?: string | null; source: string; decision?: 'approved' | 'rejected' }
  | { requestId: string; sessionId?: string | null; outcome: PermissionDeliveryOutcome }
    & ({ resumed: ParkedDecision['resumed'] } | { closed: true })
  | { success: false; error: { code: string; message: string } };


/**
 * 「这次审批是被谁拒的」——`'user'` 之外**全部是机器做的判断**。
 *
 * 2026-08-15 立此类型的原因：`toolExecutor` 的 ask-denied 分支把 reason 写死成 `'user'`，
 * 而 `/api/run`（桌面 renderer 每次发送都走这条）的审批处理器是 `createCLIPermissionHandler`，
 * 需要真人确认时自动拒绝，用户没有看到审批卡。
 * 账本把机器拒的记成人拒的，事后审计分不出来（与 08-13「devModeAutoApprove 冒名 user」同族）。
 *
 * 判据来源必须是**处理器自己回报**，不许按调用方名字枚举——那种清单一加新入口就漏。
 */
export type PermissionDenialSource =
  /** 真人在审批界面上点了拒绝 */
  | 'user'
  /** 同一条用户消息（或同一无人值守 run）内真人刚拒绝过同族工具，host 守卫自动拦截（不出卡） */
  | 'goal-sticky-host'
  /** 运行环境没有审批界面（非交互 CLI / web headless），需确认的一律 fail-closed 自动拒 */
  | 'no-approval-ui'
  /** 审批请求已发出但无人应答，超时自动拒 */
  | 'timeout'
  /** 会话取消 / 新消息到达，挂起的审批被统一解除 */
  | 'cancelled'
  /** 依赖不可用（停车台账等），按安全侧默认拒 */
  | 'fail-closed'
  /** 评测脚本按预设策略拒绝 */
  | 'scripted';

/** 「这次审批是谁批准的」；机器批准必须显式自报，不能沿用真人批准的默认值。 */
export type PermissionApprovalSource =
  /** 真人在审批界面上点了允许 */
  | 'user'
  /** dev 槽里的 devModeAutoApprove 机器放行 */
  | 'dev-auto-approve'
  /** 评测脚本按预设策略批准 */
  | 'scripted'
  /** CLI --permission-mode auto：分类器判安全后由审批处理器机器放行（见 src/cli/permissionPolicy.ts） */
  | 'cli-auto-approve'
  | 'unattended-readonly'
  | 'auto-approve-level'
  /** 定时任务面板预授权文件夹内的 file_write/file_edit 放行（N-RESIDENT-SCHEDULE-KEEPALIVE-DAEMON-FU1） */
  | 'schedule-write-grant'
  | 'skip-permissions'
  | 'noninteractive'
  | 'session-allowlist'
  | 'unspecified';

/** 审批处理器的富返回值。裸 boolean 仍然合法，批准来源未知时不归因给真人。 */
export interface PermissionAskResult {
  approved: boolean;
  /** 仅 approved=true 时有意义；缺省按 `'unspecified'` 解释。 */
  approvalSource?: PermissionApprovalSource;
  /** 仅 approved=false 时有意义；缺省按 `'user'` 解释。 */
  denialSource?: PermissionDenialSource;
  /**
   * N-PERM-NL-RULES-K2：handback 审批点了「我做完了」（user_did_it）。工具不执行；
   * message 是回给模型的说明（用户亲自做、不要重试、继续别的活），消费端以成功形
   * 落结果，不按失败记。
   */
  userDidIt?: boolean;
  /** 给模型看的真实原因文案；缺省由 `permissionDenialError` 按 denialSource 生成。 */
  message?: string;
  /**
   * N-WRITEBACK-EDIT：用户在审批卡上改过的参数（仅可编辑工具、仅 'allow' 一次性放行时有）。
   * toolExecutor 用 `applyEditedArgs` 合并校验后替换派发参数——改后的就是真正下发给工具的那份，
   * 不经模型重写。校验失败按 fail-closed 拒绝。
   */
  updatedArgs?: Record<string, unknown>;
}

export type RequestPermissionResult = boolean | PermissionAskResult;

/** 归一化审批处理器返回值：裸 boolean 的 false 记为真人拒绝（旧契约语义）。 */
export function normalizePermissionAskResult(
  result: RequestPermissionResult,
): PermissionAskResult & { denialSource: PermissionDenialSource | undefined } {
  if (typeof result === 'boolean') {
    return { approved: result, denialSource: result ? undefined : 'user' };
  }
  return {
    ...result,
    denialSource: result.approved ? undefined : (result.denialSource ?? 'user'),
  };
}

// ============================================================================
// Permission Request Reason (enumerated, traceable, i18n-able)
// ============================================================================

/**
 * 权限确认请求的结构化原因码。
 *
 * 与人类可读的 `PermissionRequest.reason` 文案并行存在：`reasonCode` 用于可追溯
 * （日志/审计/对账）、可测试（断言分类正确）、可 i18n（文案由 `permissionReasonText`
 * 集中映射）。旧序列化的 request 没有 `reasonCode` 字段 —— 字段为 optional，
 * 渲染层在 `reason` 文案缺失且 `reasonCode` 缺失时不应崩溃（见 PermissionCard fallback）。
 */
export enum PermissionRequestReason {
  /** 写入工作区目录之外的文件 */
  FileWriteOutsideWorkspace = 'file_write_outside_workspace',
  FileWriteOutsideHome = 'file_write_outside_home',
  ProtectedSettingsWrite = 'protected_settings_write',
  OutboundSend = 'outbound_send',
  /** 写目标无法解析，且运行已配置路径禁止 */
  UncertainWriteTargetWithPathDeny = 'uncertain_write_target_with_path_deny',
  /** 执行 Shell 命令（潜在高风险操作面） */
  ShellHighRisk = 'shell_high_risk',
  /** 访问外部网络资源 */
  NetworkEgress = 'network_egress',
  /** 调用 MCP 服务器工具 */
  McpTool = 'mcp_tool',
  /** 敏感步骤交回用户（ADR-088：密码/验证码/支付 Neo 永不代做，交回用户亲手完成） */
  SensitiveStepHandback = 'sensitive_step_handback',
  /** 未归类的原因（兜底；default 工具分支统一落此值，避免空白原因） */
  Unknown = 'unknown',
}

/**
 * Bind each reason code to a fallback message. The renderer localizes Full access reasons.
 *
 * switch 穷尽所有枚举值，
 * 末尾的 `never` 守卫保证：未来给枚举新增值却忘了补文案时，TypeScript 编译报错。
 */
export function permissionReasonText(code: PermissionRequestReason, language: 'zh' | 'en' = 'zh'): string {
  switch (code) {
    case PermissionRequestReason.FileWriteOutsideWorkspace:
      return permissionReasonCopy.FileWriteOutsideWorkspace[language];
    case PermissionRequestReason.FileWriteOutsideHome:
      return permissionReasonCopy.FileWriteOutsideHome[language];
    case PermissionRequestReason.ProtectedSettingsWrite:
      return permissionReasonCopy.ProtectedSettingsWrite[language];
    case PermissionRequestReason.OutboundSend:
      return permissionReasonCopy.OutboundSend[language];
    case PermissionRequestReason.UncertainWriteTargetWithPathDeny:
      return permissionReasonCopy.UncertainWriteTargetWithPathDeny[language];
    case PermissionRequestReason.ShellHighRisk:
      return permissionReasonCopy.ShellHighRisk[language];
    case PermissionRequestReason.NetworkEgress:
      return permissionReasonCopy.NetworkEgress[language];
    case PermissionRequestReason.McpTool:
      return permissionReasonCopy.McpTool[language];
    case PermissionRequestReason.SensitiveStepHandback:
      return permissionReasonCopy.SensitiveStepHandback[language];
    case PermissionRequestReason.Unknown:
      return permissionReasonCopy.Unknown[language];
    default: {
      // 穷尽性守卫：新增枚举值未补文案时此处编译报错
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}
