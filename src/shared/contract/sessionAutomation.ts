// ============================================================================
// Session Automation — 会话级自动化闭环契约
// ============================================================================

import type {
  CronMissedReason,
  DeniedApprovalReplayResult,
  UnattendedApprovalDenial,
} from './cron';

export type SessionAutomationType = 'cron' | 'heartbeat' | 'loop' | 'role_wake' | 'goal_phase' | 'external_event';

/** Cron 运行结果头部行解析出的紧急档位（N-CRON-INBOX-URGENCY-TIER）：must_today 置顶、can_wait 次之、fyi 兜底。 */
export type CronUrgency = 'must_today' | 'can_wait' | 'fyi';

/**
 * N-CRON-RUN-COMPLETED-BUT-DENIED：无人值守运行里有命令没获批准且没有产出。
 * 执行状态保持 completed（拒绝不是任务失败，不触发重试/自动停用），由这个标记
 * 让运行列表/详情/待过目收件箱把绿色「成功」换成琥珀色「需处理」。
 * reason 归并自 hostReason.code：user=真人拒、timeout=等批准超时、
 * cancelled=运行取消/重启作废、other=其余（fail-closed、无审批界面等）。
 */
export type CronPermissionDeniedReason = 'user' | 'timeout' | 'cancelled' | 'other';

export interface CronPermissionDeniedMarker {
  /** 被拒的 ask 级工具调用条数（= steps.length）。 */
  count: number;
  /** 其他来源已成功产出部分报告（如晨间简报已汇总已读来源），不宣称「没有产出」。 */
  partialReport?: boolean;
  steps: Array<{
    /** 工具内部名（bash / mcp__… 等）。 */
    tool: string;
    /** 一句话摘要（命令/路径，<=80 字符，已经过审批预览同款脱敏）。 */
    summary: string;
    reason: CronPermissionDeniedReason;
  }>;
}

export type SessionAutomationStatus =
  | 'active'
  | 'running'
  | 'completed'
  | 'pending_review'
  | 'failed'
  | 'paused'
  | 'cancelled'
  | 'skipped'
  | 'archived';

export type SessionAutomationEventKind =
  | 'created'
  | 'running'
  | 'missed'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped'
  | 'stage_ready'
  /** Event automation switched between observe and auto (N-TRIGGER-OBSERVE-MODE). */
  | 'action_mode_changed';

export interface SessionAutomationNextStageConfig {
  /** Explicit prompt to send back into the source session when this automation reaches a terminal success state. */
  prompt?: string;
  /** Optional human label used in feedback messages. */
  title?: string;
  /** Future extension point for goal-mode launches; prompt is the only executable field in this slice. */
  goal?: string;
}

/**
 * B4 target 粒度长期授权规则。人工在停车审批卡点「每次都允许发 <target>」铸造，挂在
 * 该 automation 上（随 automation 归档/删除即撤权）。匹配 = (tool, target) 精确串，
 * 无 glob 无前缀模糊：target 不同必仍走审批（防 URL 变体/路径穿越绕过提权）。
 */
export interface StandingGrant {
  /** 工具内部名（精确匹配，如 mail_send / mcp__lark__im.v1.message.create） */
  tool: string;
  /** 授权目标精确串（白名单）——不同即须重新审批 */
  target: string;
  /** 铸造时间戳（epoch ms） */
  grantedAt: number;
  /** 可选过期时刻（epoch ms）；过期的授权不列出也不匹配。铸造面（过期档 UI）是后续单。 */
  expiresAt?: number;
}

/**
 * 记录的进程归属戳（N-LOOP-DURABLE）：进入 running 时由执行进程写入 config_json。
 * 启动收口只对「归属进程已确认消失」的残留动手；判不出归属（无戳/不合法）保持原样
 * 不动——宁可漏收，不可误杀。
 */
export interface SessionAutomationOwnerStamp {
  /** 归属进程 pid。 */
  pid: number;
  /** 归属进程启动身份，用于排除 pid 复用；取不到时缺省（退化为存在性检查）。
   *  旧字段 processStartAtMs（Date.now() - etime 反推的墙钟）已退役：存量行解析后
   *  无身份字段，判活按「身份确认不了 ⇒ alive」退化处理。 */
  processIdentity?: SessionAutomationOwnerIdentity;
  /** 盖戳时间（epoch ms）。 */
  stampedAt: number;
}

/**
 * 进程启动身份读数：同一进程恒定、不随系统校时漂移，两侧同源做相等比较。
 * 跨口径数值不可比较 → 判活按「身份确认不了 ⇒ alive」处理。
 */
export interface SessionAutomationOwnerIdentity {
  /**
   * 读数口径：linux = /proc/<pid>/stat 的 starttime（开机以来 tick，开机时钟域）；
   * darwin = ps lstart（内核在 exec 时记录的启动墙钟快照，之后校时不回写）。
   * 数值只在该口径内有意义，禁止跨口径比较或换算成日期时钟。
   */
  source: 'linux-proc-stat-starttime' | 'darwin-ps-lstart';
  /** 该口径下的原始读数（linux = tick 数，darwin = epoch ms）。 */
  value: number;
}

export interface SessionAutomationConfig extends Record<string, unknown> {
  createdVia?: string;
  /** 绑定的专家（cron 任务绑定了角色时由桥写入；收件箱据此显示专家名）。 */
  roleId?: string;
  /** Execution location snapshot for review-inbox presentation. */
  runsOn?: 'local' | 'cloud';
  /** 进程归属戳（见 SessionAutomationOwnerStamp）；进入终态时清除。 */
  ownerProcess?: SessionAutomationOwnerStamp;
  interruptedByRestart?: boolean;
  sourceMessageId?: string;
  handoffPrompt?: string;
  nextStage?: SessionAutomationNextStageConfig;
  /** 最近一次成功运行的待过目标记；用户过目/归档后清除。recurring 任务记录保持 active，靠它进待审收件箱。
   *  urgency/urgencyRaw 自结果头部行透传（N-CRON-INBOX-URGENCY-TIER）；老记录没有这两个字段，按 fyi 呈现，
   *  urgencyRaw 仅在头部行存在但值不合法时保留原文。 */
  pendingReview?: {
    resultSessionId?: string;
    at: number;
    urgency?: CronUrgency;
    urgencyRaw?: string;
    /**
     * artifactCount + summaryLine 是老记录就有的。artifacts 在落库时写入（最多 10 条）：
     * 相对路径按运行会话工作目录解析成绝对路径；解析不了的 openable=false，原文保留。
     * 没有 artifacts 的老记录只渲染计数行。
     */
    digest?: {
      artifactCount: number;
      summaryLine?: string;
      /** Explicit item labels in a triage summary. Review and notification remain per run. */
      triage?: { items: Array<{ urgency: CronUrgency; text: string }>; notes?: string };
      /** Complete result summary for click-to-expand, without the urgency header. */
      summaryText?: string;
      notDone?: true;
      artifacts?: Array<{ path: string; openable: boolean }>;
    };
    /** 到达运行次数上限后由 cron 记录的待过目原因。 */
    maxRunsReached?: { maxRuns: number; summary?: string };
    /** 无人值守运行发现连接器登录丢失：按连接器记最近一次写入的本地日历日（YYYY-MM-DD），同日去重；summary（面向用户，每个连接器一句）只属于 summaryDay 那一天。 */
    connectorLost?: { days: Record<string, string>; summary?: string; summaryDay?: string };
    mailboxFollowUpDue?: {
      day: string;
      items: Array<{ id: string; sessionId: string; counterparty: string | null; promise: string | null; dueDate: string }>;
    };
    /** 有命令没获批准且无产出的运行标记（N-CRON-RUN-COMPLETED-BUT-DENIED）：收件箱据此显示「需处理」。 */
    permissionDenied?: CronPermissionDeniedMarker;
    /** 关联的 cron 执行 id（供待过目收件箱对超时降级拒绝的步骤触发单独重跑）。 */
    executionId?: string;
    /** 无人值守审批超时降级拒绝的步骤（排除 mail_send 草稿），供收件箱展示「批准并重跑这一步」。 */
    unattendedApprovalDenials?: UnattendedApprovalDenial[];
    /** 用户批准并单独重跑后补回的结果，写回后按钮消失并展示补充结果。 */
    deniedApprovalReplays?: DeniedApprovalReplayResult[];
  };
  /** 最近一次无人值守运行遇到登录墙；用户过目后清除。 */
  loginWall?: { siteOrigin: string; at: number };
  /**
   * 启动时发现漏跑且无法回写源会话时，由自动化收件箱承接。
   * webhook 源（N-CRON-WEBHOOK-CLOUD-HOOK）复用同一承接位：中继排队超 24h 过期的
   * 投递以 reason 'webhook-expired' + count 落待过目。收件箱按 reason 分支：
   * webhook-expired 显示丢弃条数，不复用「应用离线」（应用当时可以一直在线）。
   */
  missedNotice?: {
    scheduledAt: number;
    reason: CronMissedReason | 'webhook-expired';
    /** webhook-expired 专属：过期丢弃的投递条数。 */
    count?: number;
  };
  /** B4：本 automation 上人工铸造的 target 粒度长期授权规则。删/archive 即失效（消费时按 status 钳制）。 */
  standingGrants?: StandingGrant[];
}

export interface SessionAutomationRecord {
  id: string;
  /** 源会话 id；null = 面板/API 创建（无会话回流，仅生命周期与待过目） */
  sourceSessionId: string | null;
  type: SessionAutomationType;
  status: SessionAutomationStatus;
  title: string;
  cadenceLabel?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  sourceRefId?: string;
  resultSessionId?: string;
  config?: SessionAutomationConfig;
  createdAt: number;
  updatedAt: number;
}

export interface SessionAutomationSummaryItem {
  id: string;
  type: SessionAutomationType;
  status: SessionAutomationStatus;
  title: string;
  cadenceLabel?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  sourceRefId?: string;
  resultSessionId?: string;
}

export interface SessionAutomationSessionSummary {
  sessionId: string;
  total: number;
  activeCount: number;
  runningCount: number;
  nextRunAt?: number;
  label?: string;
  tooltip: string;
  items: SessionAutomationSummaryItem[];
}

export interface SessionAutomationMessageMetadata {
  /** Only the explicit composer or /loop handoff text. Never grants preapproval. */
  userAuthoredHandoff?: boolean;
  automationId: string;
  automationType: SessionAutomationType;
  event: SessionAutomationEventKind;
  sourceSessionId: string;
  sourceRefId?: string;
  resultSessionId?: string;
  status?: SessionAutomationStatus;
  title?: string;
  cadenceLabel?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  handoffPrompt?: string;
  nextStage?: SessionAutomationNextStageConfig;
  /** role_wake：为什么值得打扰；缺失时 UI 显示「这条没有记录理由」 */
  rationale?: string;
  evidence?: string;
  rationaleMissing?: boolean;
  /** The role read its background materials for this report. The user sees it; roles in other conversations do not get it. */
  fromRoleMaterials?: boolean;
}

export interface UpsertSessionAutomationInput {
  id?: string;
  sourceSessionId: string | null;
  type: SessionAutomationType;
  status?: SessionAutomationStatus;
  title: string;
  cadenceLabel?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  sourceRefId?: string;
  resultSessionId?: string;
  config?: SessionAutomationConfig;
}

/** 无人值守停车可见性（N-CRON-UNATTENDED-BASH-PARK-STUCK）：一条「等批准」运行（已 join 到 cron 任务）。 */
export interface AwaitingApprovalRun {
  /** Real scheduled job id only; absent for first/event/cadence role wakes. */
  jobId?: string;
  /** Wake execution/session identity, independent of the cron job namespace. */
  runKey?: string;
  runKind?: 'role_wake';
  title?: string;
  executionId: string | null;
  requestId: string;
  sessionId?: string;
  requestedAt: number;
  /** Approval tool identity, used to present a path or command without exposing raw arguments. */
  tool?: string;
  /** 已脱敏的命令/路径预览（argsPreview ?? argsSummary），没有则不带。 */
  commandPreview?: string;
  /** 模型给出的单步人话说明（仅经渲染层安全过滤后展示）。 */
  displayAction?: string;
}

/** A human-resolved approval shown as a durable receipt in an unattended run session. */
export interface ResolvedParkedApprovalReceipt {
  /** Append-only permission ledger row id; stable React key for this receipt. */
  id: number;
  decision: 'approved' | 'rejected';
  toolName: string;
  /** Short command/path summary from the permission ledger (at most 80 characters). */
  summary: string;
  /** A recorded argument, not an old display fallback, even if it equals the tool name. */
  summaryIsTarget?: true;
  /** Epoch milliseconds when the resolved decision was recorded. */
  resolvedAt: number;
}

/** Persisted wake lifecycle and approval outcome, without inventing a cron execution. */
export interface RoleWakeRunStatus {
  run: SessionAutomationRecord;
  approvalTimedOut: boolean;
}
