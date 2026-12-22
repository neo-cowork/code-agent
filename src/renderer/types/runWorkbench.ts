import type { PermissionLevel } from '@shared/contract/tool';
import type { LongTaskUiStatus } from '@shared/contract/productClosure';
import type { TaskBlockedCategory } from '@shared/contract/planning';
import type { OutcomeKey } from '../i18n/outcomeWords';

export type RunUiStatus =
  | 'planning'
  | 'running'
  | 'waiting_approval'
  | 'using_tools'
  | 'verifying'
  | 'completed'
  | 'blocked'
  | 'cancelled';

export interface RunIdentity {
  sessionId: string | null;
  turnId: string | null;
  runId: string | null;
  streamRunId: string | null;
  parentRunId?: string | null;
  agentId?: string | null;
  status: RunUiStatus;
}

export interface RunUiState {
  identity: RunIdentity;
  /** 当前/最近回合的用户指令，用作 Overview 的实时 run 指针标题。 */
  title?: string;
  status: RunUiStatus;
  phase: string;
  activeToolName?: string;
  waitingApprovalId?: string;
  /** 已过语义化清洗的阻塞说明（ADR-050 依赖 A）；为空时用 blockedReasonCategory 兜底 */
  blockedReason?: string;
  blockedReasonCategory?: TaskBlockedCategory;
  completionSignal?: string;
  /** 系统回收（长时间无进展）而非用户停止；仅 status='cancelled' 时出现 */
  terminalReason?: 'idle_reaped' | 'client_disconnect';
  /** 本轮已收尾工具步骤里未恢复失败的条数 / 总数；后续同目标成功会恢复失败，终态词的唯一输入 */
  toolStepOutcome?: { failed: number; total: number; deniedByUser?: number };
  /** 本轮交给后台的任务（按 toolCallId 对上）全部结束且有失败/取消时的终态词键；仍有在跑或都成功时缺省 */
  delegatedTerminal?: OutcomeKey;
  /** 本轮交给后台的任务（同一 toolCallId 过滤）仍有未结束项；表头据此保持进行中 */
  delegatedPending?: boolean;
  /** 当前轮起止时间（来自 TraceTurn），Overview Run header 的用时来源 */
  startedAt?: number;
  endedAt?: number;
}

export interface LoopDecisionView {
  runId: string | null;
  step: number;
  action: string;
  reason: string;
  expectedNextAction?: string;
  blockedReason?: string;
  blockedReasonCategory?: TaskBlockedCategory;
}

export type ToolCapabilitySource =
  | 'builtin'
  | 'mcp'
  | 'skill'
  | 'connector'
  | 'computer'
  | 'memory'
  | 'unknown';

export interface ToolCapabilityView {
  id: string;
  label: string;
  source: ToolCapabilitySource;
  callable: boolean;
  deniedByUser?: boolean;
  permissionLevel?: PermissionLevel | 'unknown';
  blockedReason?: string;
  blockedReasonCategory?: TaskBlockedCategory;
  activatedForTurn: boolean;
}

export interface TaskRecord {
  id: string;
  scope: 'session' | 'global' | 'scheduled';
  title: string;
  /** 后台任务账本来源；渲染层据此决定标题是否需要折叠成本地化兜底名 */
  source?: import('@shared/contract/backgroundTask').Task['source'];
  /** 已按会话账本全集编号的展示名（助手 1/2）；缺省时渲染层按 source+title 现算 */
  displayTitle?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'blocked' | 'cancelled' | 'needs_decision' | 'user_action';
  steps: Array<{
    title: string;
    status: 'pending' | 'in_progress' | 'completed' | 'blocked' | 'cancelled' | 'needs_decision' | 'user_action';
    blockedByTitles?: string[];
    blockedTaskTitles?: string[];
    /** 已过语义化清洗的阻塞说明（ADR-050）；为空时用 blockedReasonCategory 的文案兜底 */
    blockedReason?: string;
    blockedReasonCategory?: TaskBlockedCategory;
  }>;
  waitingApproval?: boolean;
  ownerRunId?: string | null;
  sourceThreadId?: string | null;
  resumeHint?: string;
  /** resumeHint 是 raw 日志被清洗掉时（ADR-050）的语义类别；渲染层用 taskBlockedReason[category] 兜底 */
  resumeHintCategory?: TaskBlockedCategory;
  outputRefs?: TaskRecordOutputRef[];
  /** 终态失败（后台任务 failed/expired/orphaned）：status 仍为 blocked，面板标签显示「失败」 */
  failed?: boolean;
  /** 失败行的终态词键：有就按它取徽章词（删除没成功 → 未完成），缺省仍是「失败」 */
  outcomeKey?: OutcomeKey;
  cronIncomplete?: boolean;
  /** 删除未完成时，与聊天回执共用账本任务 ID 和结束时间来识别重试。 */
  ledgerTaskId?: string;
  leftoverPaths?: string[];
  completedAt?: number;
  /** 后台任务失败原因的类别；渲染层据此给出「下一步」一句 */
  failureCategory?: TaskBlockedCategory;
  failureNextStep?: string;
  /** 失败的原始报错全文；行上默认不显示，点开「查看原始报错」才渲染 */
  failureDetail?: string;
}

export interface TaskRecordOutputRef {
  id: string;
  taskId?: string;
  type: string;
  label: string;
  pathOrUrl?: string;
  size?: number;
}

export interface SubagentRunView {
  id: string;
  parentRunId: string | null;
  role: string;
  model?: string;
  status: LongTaskUiStatus;
  inputSummary: string;
  lastOutput: string;
  resultSummary?: string;
  handoff?: string;
}

export interface MemoryActivityEvent {
  runId: string | null;
  action: 'used' | 'created' | 'updated' | 'deleted';
  memoryId: string;
  filename?: string;
  title: string;
  reason: string;
  sourceSessionId?: string;
  targetPath?: string;
  confidence?: number;
}

export interface OutputArtifactView {
  id: string;
  runId: string | null;
  kind: 'file' | 'artifact' | 'link' | 'note';
  title: string;
  pathOrUrl?: string;
  previewState: 'available' | 'missing' | 'unknown';
  provenance: string;
}

export interface RunWorkbenchModel {
  run: RunUiState;
  loopDecisions: LoopDecisionView[];
  tools: ToolCapabilityView[];
  tasks: TaskRecord[];
  subagents: SubagentRunView[];
  memoryActivities: MemoryActivityEvent[];
  outputs: OutputArtifactView[];
}
