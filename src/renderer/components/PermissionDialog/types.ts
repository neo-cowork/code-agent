// ============================================================================
// PermissionDialog - Type Definitions
// ============================================================================

import type { ReactNode } from 'react';
import type {
  FileTargetKind,
  PermissionBoundaryRef,
  PermissionDecision,
  PermissionRequest as ContractPermissionRequest,
  PermissionRequestReason,
} from '@shared/contract';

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
  /** request_directory：申请访问工作区外的文件夹（与 shared/contract 同口径）。 */
  | 'directory_access';

// 审批级别
export type ApprovalLevel =
  | 'once'      // 允许一次
  | 'run'       // 到这轮任务结束
  | '24h'       // 24 小时内允许
  | 'deny'      // 拒绝
  | 'session'   // 本次会话允许
  | 'always'    // 始终允许
  | 'never';    // 永不允许

// 危险等级
export type DangerLevel = 'normal' | 'warning' | 'danger';

// 权限请求详情
export interface PermissionRequestDetails {
  demoSend?: ContractPermissionRequest['details']['demoSend'];
  screenshotSend?: ContractPermissionRequest['details']['screenshotSend'];
  pluginId?: string;
  pluginName?: string;
  /** Host-resolved outbound masking result. */
  outboundMasked?: boolean;
  approvedBeforeRestart?: boolean;
  filePath?: string;
  imagePrompt?: string;
  /** Batch image_analyze paths or patterns. String entries only. */
  imagePaths?: string[];
  /** Host classification per imagePaths entry (same index); set only for a well-formed match of that entry. */
  imagePathDisplays?: Array<{ path: string; kind: 'upload' | 'temp'; rest: string } | undefined>;
  command?: string;
  description?: string;
  url?: string;
  oldContent?: string;
  newContent?: string;
  changes?: string;
  server?: string;
  toolName?: string;
  connectorAccess?: { connectorId: string; connectorName: string; access: 'read' | 'write' };
  connectorWriteTarget?: import('@shared/contract/connectorWriteTarget').ConnectorWriteTarget;
  localConnector?: { serverId: string; action?: 'read' | 'write' | 'delete' };
  purpose?: string;
  userRequest?: { text: string; truncated: boolean };
  startedByAutomation?: boolean;
  startedByFirstWake?: boolean;
  scheduledTaskName?: string;
  commandRiskLevel?: 'safe' | 'unknown' | 'low' | 'medium' | 'high' | 'critical';
  commandSecurityFlags?: string[];
  affectedPath?: string;
  affectedFileCount?: number;
  /** Host-owned：details.path 按真实上传 / 临时根分类的结论。 */
  pathDisplay?: { path: string; kind: 'upload' | 'temp'; rest: string };
  /** Host 对写入目标的 stat 结论；渲染层只消费，缺省按 regular。 */
  targetKind?: FileTargetKind;
  /** B4：external 工具的授权 target 精确串（收件人/频道 id）；有值时审批卡点一行去向。 */
  standingGrantTarget?: string;
    /** Host-only action + exact origin; null means one-time permission only. */
    browserSessionGrant?: { target: string | null; previousOrigins: string[] };
    /** 主进程判定：点允许后同类操作会被长期记住。 */
    alwaysAllow?: boolean;
    folderGrant?: string;
  /** computer_use 目标应用。有值且非 forceConfirm 时，审批卡按应用给三个选项。 */
  targetApp?: { bundleId?: string; name: string };
  /** ADR-067 D3：host 透传的 peer 消息触发标注；渲染层只消费，缺省不显示。 */
  triggeredByAgentMessage?: { senderAgentId?: string };
  /** N-HTTPREQ-CONNECTOR-CARD-DISCLOSE：http_request 连接器令牌写调用的原始参数与标记。 */
  method?: string;
  body?: string;
  connectorTokenAttached?: boolean;
  path?: string; // 兼容旧版 API
  /** Browser 上传审批：host 只给「.../<文件名>」的展示串，卡面只取文件名。 */
  file?: string;
  /** Host-owned exact calendar read scopes presented together on one batch confirmation card. */
  calendarBatchReadScopes?: ContractPermissionRequest['details']['calendarBatchReadScopes'];
  /** calendar 读取卡的时间窗与日历名（host 原参数透传，缺省走默认窗口）。 */
  from_ms?: unknown;
  to_ms?: unknown;
  calendar?: unknown;
  /** sleep_until / wake_on_event 卡的何时回来、等的自动化名与回来后要做的事（host 原参数透传，卡片按界面语言说人话）。 */
  until?: unknown;
  event?: unknown;
  reason?: unknown;
  /** request_directory 申请的访问档位（read_only / read_write）；旧形状可能写成 access。 */
  requestedAccess?: ContractPermissionRequest['details']['requestedAccess'];
  access?: string;
  /** set_role_proactivity：目标角色与改前/改后配置（宿主结构化数据，卡片按界面语言拼行）。 */
  roleId?: string;
  before?: unknown;
  after?: unknown;
  // E2: 确认门控预览
  preview?: {
    type: 'diff' | 'command' | 'network' | 'generic';
    before?: string;
    after?: string;
    diff?: string;
    summary: string;
  };
  sandbox?: {
    applied: boolean;
    degraded?: boolean;
    code: string;
    exception?: string;
  };
  /** 沙盒写放宽被拦路径。 */
  deniedPath?: string;
  /** 沙盒写放宽动作：sandbox_escalate_once 或 sandbox_escalate_dir_once。 */
  action?: string;
  /** ADR-088 敏感步骤交回（来源 @shared/contract）；有值时渲染交回卡。 */
  sensitiveStep?: {
    kind: 'password' | 'verification_code' | 'payment';
    elementLabel?: string;
    appName?: string;
  };
  /** 审批卡一句话摘要所需的对象字段（非可编辑工具不背整份 rawArgs，只透传安全对象名） */
  title?: string;
  subject?: string;
  status?: string;
  tasks?: unknown;
  taskId?: string;
  completionEvidence?: string;
  blockedReason?: string;
  cancelReason?: string;
  owner?: string;
  addBlockedBy?: unknown;
  addBlocks?: unknown;
  parentTaskId?: string;
  taskTitles?: ReadonlyMap<string, string>;
  memberNames?: ReadonlyMap<string, string>;
  to?: unknown;
  name?: string;
  /** ExcelAutomate 卡：automate 的具体操作、宏名与工作簿路径（问句按它们说人话，原名不上卡）。 */
  operation?: string;
  app?: string;
  document?: string;
  sheet?: string;
  table?: string;
  range?: string;
  index?: unknown;
  count?: unknown;
  macro_name?: string;
  file_path?: string;
  output_path?: string;
}

// 权限请求
export interface PermissionRequest extends Pick<ContractPermissionRequest, 'backgroundTask' | 'backgroundLane' | 'privateRead'> {
  id: string;
  sessionId?: string;
  agentId?: string;
  forceConfirm?: boolean;
  tool: string;
  type: PermissionType;
  reason?: string;
  /** 结构化原因码（来源 @shared/contract，禁止本地复制枚举以防漂移） */
  reasonCode?: PermissionRequestReason;
  /** 停车审批参数预览（host 已脱敏 + 截断）；缺省不渲染该块。 */
  argsPreview?: string;
  boundary?: PermissionBoundaryRef;
  details: PermissionRequestDetails;
  /** N-WRITEBACK-EDIT：host 默认分支把工具原参数整份放在 details 里；可编辑工具的查看/编辑态读这份 */
  rawArgs?: Record<string, unknown>;
  dangerLevel?: DangerLevel;
  /** B1：EXTERNAL 风险类（离开本机、发出去收不回）；有值时审批卡出作用域提示。 */
  riskClass?: 'external';
  /** N-PERM-NL-RULES-K2：handback（交回我亲手做）审批——卡面换两键（我做完了 / 让 Neo 做这一次）。 */
  handback?: boolean;
  timestamp?: number;
  /** Decision trace: why this permission was requested */
  decisionTrace?: import('@shared/contract').DecisionTrace;
  resolved?: boolean;
  decision?: PermissionDecision;
}

// 权限配置
export interface PermissionConfig {
  icon: ReactNode;
  color: string;
  bgColor: string;
  borderColor: string;
}

// 审批选项
export interface ApprovalOption {
  level: ApprovalLevel;
  label: string;
  shortcut: string;
  icon: ReactNode;
  color: string;
  show: boolean;
}
