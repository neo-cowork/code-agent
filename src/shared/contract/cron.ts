// ============================================================================
// Cron Types - Type definitions for scheduled tasks and heartbeats
// ============================================================================

/**
 * Cron job schedule types.
 *
 * `event` jobs have no croner instance and no `nextRunAt`: they are fired by
 * locally connected channel inbound messages (see `EventScheduleConfig`).
 */
export type CronScheduleType = 'at' | 'every' | 'cron' | 'event';

/** Execution location selected when a job is created. */
export type CronRunsOn = 'local' | 'cloud';

/**
 * Cron job status.
 *
 * `incomplete` records a local agent verdict of `cron_not_done`. The run produced
 * a digest and does not count as a scheduler failure or trigger retries.
 * `interrupted` marks an execution record whose process died mid-run (app crash/quit
 * before its terminal status could be persisted) — detected and applied at startup.
 * Distinct from `cancelled` (deliberate user action) and `failed` (the action itself
 * errored while the app was alive to observe it).
 */
export type CronJobStatus = 'pending' | 'running' | 'completed' | 'incomplete' | 'failed' | 'cancelled' | 'paused' | 'interrupted';

/**
 * Why a scheduled occurrence was recorded missed.
 * `interrupted` = it did start, but the process died mid-run（启动扫描据此停用而不整趟重跑）；
 * `app-offline` = it never started because the app was down through the whole trigger window.
 */
export type CronMissedReason = 'app-offline' | 'interrupted';

export interface CronMissedEvent {
  jobId: string;
  scheduledAt: number;
  reason: CronMissedReason;
}

/**
 * Time unit for interval-based scheduling.
 *
 * `weeks` is intentionally excluded (audit 复核 HIGH-2): cron cannot represent
 * "every N weeks" without an anchored calendar policy, so it is rejected at the
 * type layer here AND at the CronService runtime/DB-load layer. UI dropdown also
 * omits it. Use a cron expression for weekly calendar schedules.
 */
export type TimeUnit = 'seconds' | 'minutes' | 'hours' | 'days';

/**
 * Cron job definition
 */
export interface CronJobDefinition {
  /** Unique identifier for the job */
  id: string;
  /** Human-readable name for the job */
  name: string;
  /** Description of what this job does */
  description?: string;
  /** Schedule type: 'at' (one-time), 'every' (interval), or 'cron' (cron expression) */
  scheduleType: CronScheduleType;
  /** Schedule configuration */
  schedule: CronScheduleConfig;
  /** The action to execute */
  action: CronJobAction;
  /** Execution location. Frozen at creation; changing location requires a new job. */
  runsOn: CronRunsOn;
  /**
   * Optional per-run USD ceiling. This job-level gate is additive to the shared
   * unattended budget pool; it never replaces or disables that pool.
   * `null` on update clears a previously set value — JSON transport drops `undefined`
   * keys, which the host merge would read as "keep the old value".
   */
  maxRunBudget?: number | null;
  /**
   * Optional run-count cap (integer >= 1, local jobs only). The job auto-disables
   * with reason `max_runs_reached` once this many counted runs have finished.
   * `null` on update clears a previously set value (same JSON-transport reason as above).
   */
  maxRuns?: number | null;
  /**
   * Counted runs so far (one per settled run with terminal status completed/incomplete/failed,
   * including runs that went through the retry chain; cancelled runs, capacity-wait
   * runs, and connector sign-out skips before the first attempt do not count).
   * Read-only for callers; reset to 0 on re-enable.
   */
  runCount?: number;
  /** Whether the job is enabled */
  enabled: boolean;
  /** Maximum number of retries on failure */
  maxRetries?: number;
  /** Delay between retries in milliseconds */
  retryDelay?: number;
  /** Timeout for job execution in milliseconds */
  timeout?: number | null;
  /** Tags for categorization */
  tags?: string[];
  /** Custom metadata */
  metadata?: Record<string, unknown>;
  /** Optional Neo channel account type/name that receives this job's result. */
  resultChannel?: string;
  /**
   * Event automations only (N-TRIGGER-OBSERVE-MODE): `observe` evaluates events but
   * never sends anything outward; `auto` lets runs act. Missing on an event job
   * means `observe` (fail-closed). Ignored by createJob/updateJob — the only way to
   * reach `auto` is the explicit `setEventActionMode` user action.
   */
  actionMode?: CronEventActionMode;
  /** Computed next run timestamp. Returned by the runtime service; not persisted. */
  nextRunAt?: number;
  /** Mail source access issue. Returned by the runtime service; not persisted. */
  mailSourceIssue?: 'not-authorized' | 'authorization-pending';
  /** Created timestamp */
  createdAt: number;
  /** Last updated timestamp */
  updatedAt: number;
}

/** Backward-compatible create input: omitted runsOn is normalized to local. */
export type CreateCronJobDefinition = Omit<
  CronJobDefinition,
  'id' | 'createdAt' | 'updatedAt' | 'runsOn' | 'mailSourceIssue'
> & { runsOn?: CronRunsOn };

/**
 * Schedule configuration based on schedule type
 */
export type CronScheduleConfig =
  | AtScheduleConfig
  | EveryScheduleConfig
  | CronExpressionConfig
  | EventScheduleConfig;

/**
 * One-time schedule at a specific time
 */
export interface AtScheduleConfig {
  type: 'at';
  /** ISO 8601 timestamp or Unix timestamp */
  datetime: string | number;
}

/**
 * Interval-based schedule
 */
export interface EveryScheduleConfig {
  type: 'every';
  /** Interval value */
  interval: number;
  /** Time unit. Runtime supports seconds/minutes/hours/days; weeks is legacy compatibility only. */
  unit: TimeUnit;
  /** Optional start time */
  startAt?: string | number;
  /** Optional end time */
  endAt?: string | number;
}

/**
 * Cron expression schedule
 */
export interface CronExpressionConfig {
  type: 'cron';
  /** Standard cron expression (5 or 6 fields) */
  expression: string;
  /** Timezone for the cron expression */
  timezone?: string;
}

/**
 * Event-triggered schedule: the job is fired by local events (channel inbound
 * messages, connector polling, or webhook deliveries pushed by the Neo cloud
 * relay), not by time. No listening port, no HTTP endpoint, no public callback
 * is involved on this machine.
 */
export type EventScheduleConfig =
  | EventChannelScheduleConfig
  | EventConnectorMailScheduleConfig
  | EventWebhookScheduleConfig;

/**
 * Action mode of an event automation (N-TRIGGER-OBSERVE-MODE).
 * - `observe` (default for new event automations): the run judges every event
 *   normally, but outbound side effects (external-side-effect tools, channel
 *   replies) are intercepted in the host and recorded as `would_act` decisions.
 * - `auto`: runs act. Reached only through an explicit, confirmed user action.
 * Records created before this field existed were stamped `auto` by a one-time DB
 * migration (schemaCronEventDecisions.ts), so they keep acting.
 */
export type CronEventActionMode = 'observe' | 'auto';

/** Per-event decision outcome recorded in the decision ledger. */
export type CronEventDecisionOutcome = 'acted' | 'would_act' | 'ignored' | 'dropped' | 'unavailable';

/**
 * One decision-ledger row (N-TRIGGER-OBSERVE-MODE).
 * `kind: 'event'` rows: exactly one per event that entered the batch window.
 * `kind: 'action'` rows: one per outbound action intercepted in observe mode
 * (decision is always `would_act`; carries tool/target/summary).
 */
export interface CronEventDecision {
  id: string;
  jobId: string;
  kind: 'event' | 'action';
  /** Platform message id / mail id / webhook delivery id (event rows). */
  eventId?: string;
  /** Event rows: user-readable sender/subject label when the source provides one. */
  eventLabel?: string;
  decision: CronEventDecisionOutcome;
  /** One-line reason (model-stated, drop cause or failure). */
  reason: string;
  /** Execution id of the run that judged (or reported) the event. */
  runId?: string;
  /**
   * Event rows: the schedule rule that admitted the event — the binding that
   * let it into the batch window (source + account + chat/mailbox). Derived
   * from the event schedule config; a model-stated `rule=` in the run's
   * per-event decision tag wins when present. Truncated like the reason.
   */
  matchedRule?: string;
  /** Action rows: intercepted tool name (`channel_reply` for result delivery). */
  tool?: string;
  /** Action rows: recipient / channel target when determinable. */
  target?: string;
  /** Action rows: one-line summary of what would have been sent (truncated). */
  summary?: string;
  createdAt: number;
}

/**
 * Channel event schedule: the job is fired by inbound messages of a channel
 * account already connected on this machine (ChannelManager).
 */
export interface EventChannelScheduleConfig {
  type: 'event';
  /** Event source; only locally connected channels exist today. */
  source: 'channel';
  /** Bound channel account id — only this account's messages trigger the job. No wildcard. */
  accountId: string;
  /** Optional chat restriction; unset means any chat on the bound account. */
  chatId?: string;
  /** Event kind; only inbound 'message' exists today. */
  eventName: 'message';
  /** Events arriving within this window merge into one run (seconds). Default 10, max 300. */
  batchWindowSec?: number;
  /** Minimum spacing between two runs (seconds). Default 60, floor 30. */
  minRunIntervalSec?: number;
  /** Optional one-sentence filter: only events matching it start a run (max 200 chars). */
  prefilter?: string;
  /** Rolling one-hour cap on started runs. Default 20. */
  maxRunsPerHour?: number;
}

/**
 * Connector mail event schedule (N-TRIGGER-CONNECTOR-MAIL): the job is fired by
 * new unread messages found by polling a local Mail account (macOS Mail via the
 * mail connector). Same local-only stance as channel events: nothing leaves the
 * machine, mail content only ever enters the untrusted payload block.
 *
 * connector 'mailbox' (N-CONNECTOR-AGENTMAIL-FORWARD-TASK) polls the direct IMAP
 * mailbox instead: new UIDs above a UIDVALIDITY+UID watermark, read or unread,
 * one run per mail. Only the host-managed mail-forward job uses it.
 */
export interface EventConnectorMailScheduleConfig {
  type: 'event';
  /** Event source: locally polled connectors. */
  source: 'connector';
  /** 'mail' = macOS Mail connector; 'mailbox' = the direct IMAP mailbox connector. */
  connector: 'mail' | 'mailbox';
  /** Mail account name as listed by the mail connector, or the mailbox address. No wildcard. */
  accountId: string;
  /** Mailbox to watch; default 'INBOX' (ids are per-mailbox numbers). */
  mailbox?: string;
  /** Event kind; only 'message' (new mail) exists today. */
  eventName: 'message';
  /** Poll cadence (seconds). Default 60, floor 30. */
  pollIntervalSec?: number;
  /** Events arriving within this window merge into one run (seconds). Default 10, max 300. */
  batchWindowSec?: number;
  /** Minimum spacing between two runs (seconds). Default 60, floor 30. */
  minRunIntervalSec?: number;
  /** Optional one-sentence filter: only events matching it start a run (max 200 chars). */
  prefilter?: string;
  /** Rolling one-hour cap on started runs. Default 20. */
  maxRunsPerHour?: number;
}

/**
 * Webhook event schedule (N-CRON-WEBHOOK-CLOUD-HOOK): the job is fired by
 * deliveries that the Neo cloud relay pushes over the existing cloud event
 * stream. External systems POST to a per-job hook URL on the relay; Neo never
 * listens on a port itself, and the request body only ever enters the
 * untrusted payload block. No accountId: the hook URL/token pair is the
 * binding (minted per job by the relay, shown once, regenerable).
 */
export interface EventWebhookScheduleConfig {
  type: 'event';
  /** Event source: deliveries relayed from the Neo cloud webhook relay. */
  source: 'webhook';
  /** Event kind; only inbound hook deliveries ('message') exist today. */
  eventName: 'message';
  /** Events arriving within this window merge into one run (seconds). Default 10, max 300. */
  batchWindowSec?: number;
  /** Minimum spacing between two runs (seconds). Default 60, floor 30. */
  minRunIntervalSec?: number;
  /** Optional one-sentence filter: only events matching it start a run (max 200 chars). */
  prefilter?: string;
  /** Rolling one-hour cap on started runs. Default 20. */
  maxRunsPerHour?: number;
}

/** Cumulative counters shown on an event automation's detail page. */
export interface CronEventStats {
  /** Times the one-sentence prefilter was asked to judge a batch. */
  prefilterCalls: number;
  /** Events the prefilter said not to handle. */
  prefilterSkipped: number;
  /** Events postponed because the hourly run cap was reached. */
  heldByCap: number;
}

/** mail 源账号/邮箱目录的账号项（mail connector list_accounts 的 data 项形状）。 */
export interface CronMailSourceAccount {
  name: string;
}

/**
 * cron:listMailSources 的结果（N-TRIGGER-MAIL-CREATE-ENTRY-K1）：编辑器与 /schedule
 * 确认卡的「新邮件」触发源账号/邮箱下拉数据源。ok:false 的 reason 与
 * createDefaultMailReader 的失败分类同构（缺件 ≠ 未授权 ≠ 平台不支持 ≠ 读取失败），
 * 供渲染层给出可区分的提示；这是可用性信息而非 IPC 错误，走 success:true + data。
 */
export type CronMailSourcesResult =
  | {
    ok: true;
    /** mail connector 列出的本机 Mail 账户。 */
    accounts: CronMailSourceAccount[];
    /** 每个账户的可监听邮箱名（list_mailboxes）；单账户失败降级为空数组（其余账户照常）。 */
    mailboxesByAccount: Record<string, string[]>;
  }
  | {
    ok: false;
    reason: 'connector-not-enabled' | 'not-authorized' | 'unsupported-platform' | 'read-error';
    /** 失败细节（探测/读取的原始错误文本），只用于展示与日志，不参与判定。 */
    detail?: string;
  };

/**
 * Action types for cron jobs
 */
export interface DemonstrationAction {
  type: 'demonstration';
  skillId: string;
  hash: string;
  roleId: string;
  startUrl: string;
  folder: string;
  answers: ('lastWeek' | { text: string })[];
  stop?: 'revoked' | 'expert' | 'folder' | 'changed' | 'disabled';
}

export type CronJobActionType = 'demonstration' | 'shell' | 'tool' | 'agent' | 'webhook' | 'ipc' | 'memory-consolidation' | 'role-wake';

/**
 * Cron job action definition
 */
export type CronJobAction =
  | DemonstrationAction
  | ShellAction
  | ToolAction
  | AgentAction
  | WebhookAction
  | IpcAction
  | MemoryConsolidationAction
  | RoleWakeAction;

/**
 * Shell command action
 */
export interface ShellAction {
  type: 'shell';
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  usePty?: boolean;
}

/**
 * Tool execution action
 */
export interface ToolAction {
  type: 'tool';
  toolName: string;
  parameters: Record<string, unknown>;
}

/**
 * Agent execution action
 */
export interface AgentAction {
  type: 'agent';
  agentType: string;
  prompt: string;
  context?: Record<string, unknown>;
  /**
   * 以该持久化角色身份跑（roles/<roleId>/ 目录名）。设置后执行时注入
   * L0 角色定义（agentOverrideId）+ L1 记忆索引/资料架（buildRoleContextBlock →
   * turnSystemContext），复用 wakeRole 已验证的主会话链注入路径。
   * 角色不存在时降级为默认 agent 跑并告警，不中断任务（A6 D5）。
   */
  roleId?: string;
  /**
   * 产出归档到该项目资料库（projectId 或 'global'）。缺省不归档，保持现有
   * 任务行为零扰动（A6 D6）。填了才在跑完后复用 LibraryService 归档，标签「定稿」。
   */
  libraryProjectId?: string;
  /**
   * 用户自定义的「今天必须处理」判据（一句话，trim 后非空才生效，上限
   * CRON_URGENCY_CRITERIA.MAX_CHARS）。设置后 cron agent prompt 里 urgency 分档的
   * must_today 定义替换为这句话；缺省用内置定义，产出 prompt 字节不变
   * （N-CRON-MORNING-TRIAGE-URGENCY-RULE）。
   */
  urgencyCriteria?: string;
  /** Personal skill names explicitly enabled for this task; command approvals are unchanged. */
  allowedPersonalSkillIds?: string[];
  /**
   * 用户设定的「什么变化才值得通知」判据（一句话，trim 后非空才生效，上限
   * CRON_URGENCY_CRITERIA.MAX_CHARS——与 urgencyCriteria 同一收口）。设置后：
   * 运行 prompt 追加「仅当满足该判据才输出 <cron_alert>」的指令；成功运行的
   * 最终正文无该标记时跳过完成系统通知与通道推送（执行仍 completed、仍进
   * 历史与待过目收件箱，标记为 notifySuppressed）。失败与登录墙通知永不受
   * 此门约束。缺省时 prompt 与通知行为与旧版逐字节相同
   * （N-CRON-RESTATE-HUMAN-WHEN）。
   */
  notifyWhen?: string;
  /**
   * Optional user-confirmed direct-mailbox digest subscription on a local scheduled
   * report (N-CONNECTOR-AGENTMAIL-PHASE2-DIGEST). Off by default when omitted.
   */
  mailboxDigest?: MailboxDigestSubscription;
}

/** Explicit opt-in subscription to one exact sender + literal subject prefix on a connected mailbox. */
export interface MailboxDigestSubscription {
  enabled: boolean;
  /** Bound connected mailbox address (normalized lower-case). */
  accountId: string;
  /** Exact normalized sender email address (lower-case bare address). */
  senderAddress: string;
  /** Literal subject prefix (trimmed, non-empty). */
  subjectPrefix: string;
}

/** One verified item rendered into the scheduled report's subscription updates section. */
export interface MailboxDigestRunEntry {
  itemKey: string;
  uidValidity: number;
  uid: number;
  senderAddress: string;
  source: string;
  subject: string;
  summary: string;
}

/** Structured outcome persisted on cron_executions.result for a mailbox-digest report run. */
export interface MailboxDigestRunResult {
  status: 'items' | 'empty' | 'read_failed' | 'partial_read_failed';
  entries: MailboxDigestRunEntry[];
  errorCode?: string;
}

/**
 * Webhook action
 */
export interface WebhookAction {
  type: 'webhook';
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
}

/**
 * IPC message action
 */
export interface IpcAction {
  type: 'ipc';
  channel: string;
  payload: unknown;
}

/**
 * Light Memory consolidation action — runs the compress-without-loss pass over
 * ~/.code-agent/memory/ using the quick model. An internal maintenance job; does
 * not spin up a full agent session.
 */
export interface MemoryConsolidationAction {
  type: 'memory-consolidation';
  /** When true, compute the plan + diff but do not write to disk. */
  dryRun?: boolean;
}

/**
 * Role wake action — 角色主动性 cadence 触发器（内部文档）。
 * cron 到点后调 roleProactivityService.wakeRole() 执行完整醒来循环
 * （带记忆实例化 → 检查履历产物 → 推进/汇报/建议/沉默 → 写回销毁）。
 */
export interface RoleWakeAction {
  type: 'role-wake';
  /** 持久化角色 ID（roles/<roleId>/ 目录名） */
  roleId: string;
  /**
   * 云端调度环境（option A：创建时显式设置，缺失 => 云端声明被拒）。
   * 只被云端声明链读取；本地醒来行为不读这个字段。
   */
  environmentId?: string;
}

/**
 * Why an execution ran. Schedule-triggered runs keep this undefined (or carry
 * `{ kind: 'schedule' }`); event-triggered runs describe the triggering events.
 */
export interface CronExecutionTrigger {
  kind: 'event' | 'schedule';
  /**
   * Event source: 'channel' (locally connected channel messages), 'connector'
   * (local connector polling), or 'webhook' (deliveries pushed by the Neo
   * cloud webhook relay; these carry no accountId — the hook URL is the binding).
   */
  source?: 'channel' | 'connector' | 'webhook';
  /** Connector id; present iff source === 'connector'. */
  connector?: 'mail' | 'mailbox';
  /** Channel account or mail account whose messages fired the run. */
  accountId?: string;
  /** Number of events carried into this run. */
  eventCount?: number;
  /** Events dropped (queue overflow or per-run cap) instead of carried. */
  droppedCount?: number;
  /** Platform message ids of the carried events. */
  eventIds?: string[];
  /** True when any carried event arrived via a group listen binding (no @-mention needed). */
  listen?: boolean;
  /**
   * Host-bound reply destinations for channel events (N-TRIGGER-OBSERVE-ACTION-CONTRACT-DESIGN):
   * one per carried channel event, mapping the event id to the chat it came from. The
   * reply_to_event tool resolves its destination from this table only — never from model
   * params. Absent for mail/webhook runs (they keep mail_send / no reply action).
   */
  replyTargets?: CronEventReplyTarget[];
  /**
   * Mail-forward route (connector 'mailbox'): the one forwarded mail this run handles
   * becomes its own session, run as the routed expert, in a folder holding its attachments.
   */
  mailForward?: CronMailForwardRoute;
}

/** Per-mail session route for a mail-forward run. */
export interface CronMailForwardRoute {
  /** Expert the mail was routed to; absent = plain Neo. */
  roleId?: string;
  /** Session title: the subject without the @name. */
  title: string;
  /** Working folder made for this mail; attachments are saved in it. */
  workingDirectory?: string;
  /** The attachments saved there before the run: the mail's input, never the run's output. */
  inputFiles?: string[];
  /**
   * Original sender, present only when the user allowed a result reply: the run may then
   * mail_send it one result (approval first). Absent = the run's mail tools are withheld.
   */
  replyTo?: string;
  /** Result reply was requested, but the selected expert cannot send mail. */
  replyWithheld?: true;
  reference?: import('./mailboxForward').MailboxForwardReference;
}

/** Per-event reply destination carried by a channel-event run trigger. */
export interface CronEventReplyTarget {
  /** Carried event id (platform message id) this destination answers. */
  eventId: string;
  /** Chat the event came from (platform receive id, e.g. Feishu oc_/ou_). */
  chatId: string;
  /** Human-readable chat name when the platform provided one (group name). */
  chatName?: string;
}

/**
 * Cron job execution record
 */
export interface CronJobExecution {
  /** Unique execution ID */
  id: string;
  /** Reference to the job */
  jobId: string;
  /** Execution-location snapshot resolved when the run was created. */
  runsOn?: CronRunsOn;
  /** Session generated by this execution when the action runs an agent */
  sessionId?: string;
  /** Execution status */
  status: CronJobStatus;
  /** Scheduled execution time */
  scheduledAt: number;
  /** Actual start time */
  startedAt?: number;
  /** Completion time */
  completedAt?: number;
  /** Duration in milliseconds */
  duration?: number;
  /** Execution result */
  result?: unknown;
  /** Failure message, or cron_not_done for an incomplete run */
  error?: string;
  /** Retry attempt number (0 = first attempt) */
  retryAttempt: number;
  /** Exit code for shell commands */
  exitCode?: number;
  /** Actual model cost of this run in USD (local runs, from the scoped cost meter); undefined = no model call happened or a cloud run. */
  cost?: number;
  /** True when the run used a flat-fee / free-quota (zero-priced) model and measured no USD cost: show "not billed in USD", never a dollar figure. Unset on rows recorded before this field existed. */
  flatFee?: true;
  /** Trigger descriptor: why this run happened (event runs only). */
  trigger?: CronExecutionTrigger;
  /** Result-push outcome: acknowledged, unconfirmed, intentionally skipped, or no destination configured. */
  pushNote?: CronPushNote;
}

export const CRON_PUSH_NOTES = [
  'pushed', 'delivery-unconfirmed', 'duplicate', 'unchanged', 'empty-body', 'empty-result', 'observe-mode', 'quiet-watch-round', 'notify-quiet-round', 'no_delivery_channel',
] as const;
export type CronPushNote = (typeof CRON_PUSH_NOTES)[number];

/**
 * Unattended approval denial recorded when a parked approval times out after
 * the degrade window and the cron run continues to completion.
 */
export interface UnattendedApprovalDenial {
  /** Original pending_approvals row id so the user can approve and re-run this step once. */
  approvalId?: string;
  tool: string;
  displayAction?: string;
  argsPreview?: string;
  requestedAt: number;
  code: string;
}

export type CronApprovalContinuationState =
  | 'waiting_for_run'
  | 'running'
  | 'finished'
  | 'stopped'
  | 'declined';

export type CronApprovalContinuationStopReason =
  | 'run_ended'
  | 'working_directory_unavailable'
  | 'expert_unavailable'
  | 'budget_exhausted'
  | 'interrupted_by_restart'
  | 'send_failed'
  | 'step_unavailable'
  | 'stopped_midway'
  | 'continuation_failed';

type DeniedApprovalReplayStatus =
  | 'waiting_for_run'
  | 'continuing'
  | 'succeeded'
  | 'failed'
  | 'declined';

/** Supplementary outcome persisted on the execution record after late approval & continuation. */
export interface DeniedApprovalReplayResult {
  approvalId: string;
  tool: string;
  status: DeniedApprovalReplayStatus;
  executedAt: number;
  output?: string;
  error?: string;
  continuationState?: CronApprovalContinuationState;
  continuationSummary?: string;
  continuationReason?: string;
}

type DeniedApprovalReplayUnavailableReason =
  | 'not_found'
  | 'excluded_tool'
  | 'args_unavailable'
  | 'ledger_missing'
  | 'fingerprint_mismatch'
  | 'working_directory_unavailable'
  | 'expert_unavailable'
  | 'budget_exhausted'
  | 'run_ended';

export type DeniedApprovalReplayOutcome =
  | { status: 'queued'; replay: DeniedApprovalReplayResult }
  | { status: 'continuing'; replay: DeniedApprovalReplayResult }
  | { status: 'executed'; replay: DeniedApprovalReplayResult }
  | { status: 'already_replayed'; replay?: DeniedApprovalReplayResult }
  | { status: 'declined'; replay?: DeniedApprovalReplayResult }
  | { status: 'unavailable'; reason: DeniedApprovalReplayUnavailableReason };

/**
 * Heartbeat configuration
 */
export interface HeartbeatConfig {
  /** Unique identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Interval in milliseconds */
  interval: number;
  /** The check to perform */
  check: HeartbeatCheck;
  /** Expected result condition */
  expectation?: HeartbeatExpectation;
  /** Alert configuration */
  alert?: HeartbeatAlert;
  /** Whether enabled */
  enabled: boolean;
  /** Consecutive failures before alert */
  failureThreshold?: number;
  /** Created timestamp */
  createdAt: number;
  /** Last updated timestamp */
  updatedAt: number;
}

/**
 * Heartbeat check types
 */
export type HeartbeatCheck =
  | ShellHealthCheck
  | HttpHealthCheck
  | ToolHealthCheck;

/**
 * Shell-based health check
 */
export interface ShellHealthCheck {
  type: 'shell';
  command: string;
  cwd?: string;
  expectedExitCode?: number;
}

/**
 * HTTP health check
 */
export interface HttpHealthCheck {
  type: 'http';
  url: string;
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  expectedStatus?: number | number[];
  timeout?: number;
}

/**
 * Tool-based health check
 */
export interface ToolHealthCheck {
  type: 'tool';
  toolName: string;
  parameters: Record<string, unknown>;
}

/**
 * Heartbeat expectation
 */
export interface HeartbeatExpectation {
  /** Check output contains this string */
  contains?: string;
  /** Check output matches this regex */
  matches?: string;
  /** Check output equals this value */
  equals?: string;
  /** Custom validation function (serialized) */
  customValidator?: string;
}

/**
 * Heartbeat alert configuration
 */
export interface HeartbeatAlert {
  /** Alert via IPC to renderer */
  ipc?: boolean;
  /** Alert via system notification */
  notification?: boolean;
  /** Alert via webhook */
  webhook?: string;
  /** Custom alert action */
  customAction?: CronJobAction;
}

/**
 * Heartbeat status record
 */
export interface HeartbeatStatus {
  /** Reference to heartbeat config */
  heartbeatId: string;
  /** Current status */
  status: 'healthy' | 'unhealthy' | 'unknown';
  /** Last check time */
  lastCheckAt?: number;
  /** Last successful check time */
  lastSuccessAt?: number;
  /** Last failure time */
  lastFailureAt?: number;
  /** Consecutive failures */
  consecutiveFailures: number;
  /** Last error message */
  lastError?: string;
  /** Uptime percentage (last 24 hours) */
  uptimePercentage?: number;
}

/**
 * Cron service statistics
 */
export interface CronServiceStats {
  /** Total jobs registered */
  totalJobs: number;
  /** Active (enabled) jobs */
  activeJobs: number;
  /** Jobs by status */
  jobsByStatus: Record<Exclude<CronJobStatus, 'incomplete'>, number> & { incomplete?: number };
  /** Total executions */
  totalExecutions: number;
  /** Successful executions */
  successfulExecutions: number;
  /** Failed executions */
  failedExecutions: number;
  /** Success rate percentage */
  successRate: number;
  /** Success rate after accounting for local runs that reported an incomplete outcome. */
  outcomeSuccessRate?: number;
  /** Total heartbeats */
  totalHeartbeats: number;
  /** Healthy heartbeats */
  healthyHeartbeats: number;
}
/** Transient receipt check; timeout suggests a permission check, not a confirmed diagnosis. */
export interface CronGroupListenCheck {
  status: 'idle' | 'waiting' | 'connected' | 'timed_out';
  startedAt?: number;
  deadlineAt?: number;
}
