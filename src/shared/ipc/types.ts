// ============================================================================
// IPC Types - 业务类型定义
// ============================================================================

import type {
  AppServiceRunOptions,
  Message,
  MessageAttachment,
  ModelConfig,
  PermissionResponse,
  TodoItem,
} from '../contract';
import type { ConversationEnvelopeContext } from '../contract/conversationEnvelope';
import type { EffortLevel } from '../contract/agent';
import type { AgentTrajectoryCollectionMetadataPatch } from '../contract/agentTrajectory';

import type {
  ObjectiveMetrics,
  SubjectiveAssessment,
} from '../contract/sessionAnalytics';

// 带附件的消息请求
export interface AgentMessageRequest {
  content: string;
  sessionId?: string;
  attachments?: MessageAttachment[];
  searchEnabled?: boolean;
  thinkingEnabled?: boolean;
  effortLevel?: EffortLevel;
  options?: AppServiceRunOptions;
  context?: ConversationEnvelopeContext;
}

export interface AgentCancelRequest {
  runId?: string;
  sessionId?: string;
  /** 显式「放弃」停靠 run；不带时对 waiting/user_stop 停靠是 no-op（Stop 幂等）。 */
  abandonParked?: boolean;
  /** Timestamp of the background panel row whose Stop button was clicked. */
  backgroundStopAt?: number;
  /** The user took the computer back while Neo was operating it; the next request tells the model so. */
  origin?: 'computer_takeover';
}

/** The runs that operate the desktop right now, each with the time of its last signal. */
export interface CuaTakeoverSnapshot {
  at: number;
  windows: Array<{ takeoverId: string; ownerSessionId: string; pointerHeld: boolean; at: number }>;
}

export interface AgentPermissionResponseRequest {
  requestId: string;
  response: PermissionResponse;
  sessionId?: string;
  /** N-WRITEBACK-EDIT：审批卡编辑态改过的参数；只随 response='allow' 一起送。 */
  updatedArgs?: Record<string, unknown>;
}

// 会话分析结果（客观指标 + 历史评测 + SSE事件摘要）
export interface SessionAnalysisResult {
  sessionInfo: {
    title: string;
    modelProvider: string;
    modelName: string;
    startTime: number;
    endTime?: number;
    workingDirectory: string;
    status: string;
    turnCount: number;
    totalTokens: number;
    estimatedCost: number;
  } | null;
  objective: ObjectiveMetrics;
  previousEvaluations: {
    id: string;
    timestamp: number;
    overallScore: number;
    grade: string;
  }[];
  latestEvaluation: {
    id: string;
    sessionId: string;
    timestamp: number;
    objective: ObjectiveMetrics;
    subjective: SubjectiveAssessment | null;
  } | null;
  eventSummary: {
    eventStats: Record<string, number>;
    toolCalls: Array<{ name: string; success: boolean; duration?: number }>;
    thinkingContent: string[];
    errorEvents: Array<{ type: string; message: string }>;
    timeline: Array<{ time: number; type: string; summary: string }>;
  } | null;
}

// ----------------------------------------------------------------------------
// TaskList IPC Types
// ----------------------------------------------------------------------------

export type TaskItemStatusIpc = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface TaskItemIpc {
  id: string;
  subject: string;
  description: string;
  status: TaskItemStatusIpc;
  assignee?: string;
  priority: number;
  dependencies: string[];
  createdAt: number;
  updatedAt: number;
  result?: string;
  error?: string;
}

export interface TaskListStateIpc {
  tasks: TaskItemIpc[];
  autoAssign: boolean;
  requireApproval: boolean;
}

export interface TaskListEventIpc {
  type: string;
  task?: TaskItemIpc;
  taskId?: string;
  changes?: Partial<TaskItemIpc>;
  assignee?: string;
  reason?: string;
  result?: string;
  error?: string;
  state?: TaskListStateIpc;
}

// ----------------------------------------------------------------------------
// Additional Types for IPC
// ----------------------------------------------------------------------------

export interface SessionExport {
  id: string;
  title: string;
  modelConfig: ModelConfig;
  workingDirectory?: string;
  messages: Message[];
  todos: TodoItem[];
}

export interface SessionReviewItemsRequest {
  sessionIds: string[];
  includeReviewed?: boolean;
  limitPerSession?: number;
}

export interface AgentTrajectoryQualitySummariesRequest {
  sessionIds: string[];
}

export interface AgentTrajectoryCollectionUpdateRequest {
  sessionId: string;
  patch: AgentTrajectoryCollectionMetadataPatch;
}

/**
 * Memory Record - 记忆可视化
 */
export interface MemoryRecord {
  id: string;
  type:
    | 'user_preference'
    | 'code_pattern'
    | 'project_knowledge'
    | 'conversation'
    | 'tool_usage'
    | 'desktop_activity'
    | 'workspace_activity'
    | 'ocr_result'
    | 'photo_archive';
  category: string;
  content: string;
  summary: string;
  source: 'auto_learned' | 'user_defined' | 'session_extracted';
  projectPath: string | null;
  sessionId: string | null;
  confidence: number;
  accessCount: number;
  lastAccessedAt: number | null;
  createdAt: number;
  updatedAt: number;
  metadata: Record<string, unknown>;
  status: 'candidate' | 'active' | 'rejected' | 'stale' | 'archived';
  deprecatedBy: string | null;
}

export interface MemoryListFilter {
  type?: MemoryRecord['type'];
  category?: string;
  source?: MemoryRecord['source'];
  currentProjectOnly?: boolean;
  currentSessionOnly?: boolean;
  limit?: number;
  offset?: number;
  orderBy?: 'created_at' | 'updated_at' | 'access_count' | 'confidence';
  orderDir?: 'ASC' | 'DESC';
}

export interface MemorySearchOptions {
  type?: MemoryRecord['type'];
  category?: string;
  limit?: number;
}

export interface MemoryStatsResult {
  total: number;
  byType: Record<string, number>;
  bySource: Record<string, number>;
  byCategory: Record<string, number>;
}

export interface MCPStatus {
  connectedServers: string[];
  toolCount: number;
  resourceCount: number;
  promptCount: number;
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: unknown;
  serverName: string;
}

export interface MCPResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  serverName: string;
}

export type ConnectorLifecycleAction =
  | 'repair_permissions'
  | 'disconnect'
  | 'remove';

/**
 * 原生连接器（calendar/mail/reminders/photos）状态句的稳定 code。host 只下发 code，
 * 句子由 renderer i18n 目录翻译；host 不再为这四个连接器写面向用户的 detail/error 文案。
 */
export type NativeConnectorDetailCode =
  | 'platform_unsupported'
  | 'unchecked'
  | 'ready'
  | 'automation_not_authorized'
  | 'awaiting_permission'
  | 'not_found'
  | 'timeout'
  | 'read_failed'
  | 'probe_failed'
  | 'calendar_undecided'
  | 'calendar_denied'
  | 'calendar_write_only'
  | 'calendar_restricted'
  | 'calendar_desktop_only'
  | 'photos_failed'
  | 'photos_unavailable';

export interface ConnectorStatusSummary {
  id: string;
  label: string;
  connected: boolean;
  readiness?: 'unchecked' | 'ready' | 'failed' | 'unavailable';
  detail?: string;
  error?: string;
  checkedAt?: number;
  /** 授权通过但账号/日历/列表为空（mail/calendar/reminders），见 host ConnectorStatus 同名字段 */
  noAccessibleItems?: boolean;
  /** failed 时的结构化原因：not_authorized = macOS 自动化授权被拒 */
  errorCode?: 'not_authorized';
  /** 原生连接器状态句的稳定 code；renderer 按 code 查文案目录，无 code 则不显示状态句 */
  detailCode?: NativeConnectorDetailCode;
  /** EventKit pane. Calendar sets it when access is denied or write-only. */
  settingsPane?: 'calendars';
  actions?: ConnectorLifecycleAction[];
  capabilities: string[];
}

/** Settings 页面使用：可启用的原生连接器目录，以及当前是否已启用 */
export interface NativeConnectorInventoryItem {
  id: string;
  label: string;
  enabled: boolean;
}

export interface CacheStats {
  totalEntries: number;
  hitCount: number;
  missCount: number;
  hitRate: number;
}

export interface DataStats {
  sessionCount: number;
  messageCount: number;
  toolExecutionCount: number;
  knowledgeCount: number;
  databaseSize: number; // bytes
  cacheEntries: number;
}

// ----------------------------------------------------------------------------
// Test Report types (CLI 评测报告)
// ----------------------------------------------------------------------------

export interface TestReportListItem {
  fileName: string;
  filePath: string;
  timestamp: number;
  model: string;
  provider: string;
  total: number;
  passed: number;
  failed: number;
  partial: number;
  averageScore: number;
}

export interface TestExpectation {
  type: string;
  description: string;
  weight: number;
  critical?: boolean;
  params: Record<string, unknown>;
}

export interface TestExpectationResult {
  expectation: TestExpectation;
  passed: boolean;
  evidence: { actual: string; expected: string };
  duration: number;
}

export interface TestToolExecution {
  tool: string;
  input: Record<string, unknown>;
  output: string;
  success: boolean;
  duration: number;
  timestamp: number;
}

export interface TestCaseResult {
  testId: string;
  description: string;
  status: 'passed' | 'failed' | 'partial' | 'skipped';
  duration: number;
  startTime: number;
  endTime: number;
  toolExecutions: TestToolExecution[];
  responses: string[];
  errors: string[];
  turnCount: number;
  score: number;
  failureReason?: string;
  /** Pipeline failure stage (from failure funnel analysis) */
  failureStage?: string;
  reference_solution?: string;
  /** Stability metrics (present when trialsPerCase > 1) */
  variance?: number;
  stdDev?: number;
  unstable?: boolean;
  expectationResults?: TestExpectationResult[];
  category?: string;
  difficulty?: string;
}

export interface TestRunReport {
  runId: string;
  startTime: number;
  endTime: number;
  duration: number;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  partial: number;
  averageScore: number;
  results: TestCaseResult[];
  environment: {
    generation: string;
    model: string;
    provider: string;
    workingDirectory: string;
  };
  performance: {
    avgResponseTime: number;
    maxResponseTime: number;
    totalToolCalls: number;
    totalTurns: number;
  };
  evalFeedback?: unknown;
  gitCommit?: string;
  /** Stability metrics (present when trialsPerCase > 1) */
  unstableCaseCount?: number;
  averageStdDev?: number;
}

export type EvalAnnotationErrorType =
  | 'tool_misuse'
  | 'reasoning_error'
  | 'incomplete_output'
  | 'hallucination'
  | 'security_violation';

export interface EvalAnnotationPayload {
  id: string;
  caseId: string;
  round: number;
  timestamp: string;
  errorTypes: EvalAnnotationErrorType[];
  rootCause: string;
  severity: 1 | 2 | 3 | 4 | 5;
  annotator: string;
}

export interface AxialCodingEntryIpc {
  errorType: EvalAnnotationErrorType;
  count: number;
  avgSeverity: number;
  caseIds: string[];
}

// ----------------------------------------------------------------------------
// Cross-session search types (跨会话搜索)
// ----------------------------------------------------------------------------

/** 「本项目」范围描述符：主机在 SQL 层按它过滤整库（语义同侧栏 getProjectSearchKey）。 */
export interface CrossSessionSearchProjectScope {
  projectId?: string | null;
  workingDirectory?: string | null;
}

export interface CrossSessionSearchOptions {
  /** Maximum results to return */
  limit?: number;
  /** Search only in specific sessions */
  sessionIds?: string[];
  /** Search only sessions of one project (whole history, filtered in SQL before LIMIT) */
  projectScope?: CrossSessionSearchProjectScope;
  /** Filter by message role */
  role?: 'user' | 'assistant' | 'system';
  /** Case-sensitive search */
  caseSensitive?: boolean;
  /** Also search archived sessions (default false: archived sessions are excluded) */
  includeArchived?: boolean;
}

export interface CrossSessionSearchResultItem {
  /** Session ID */
  sessionId: string;
  /** Session title (for display) */
  sessionTitle?: string;
  /** Session last-updated time (ms), from the DB — present even for sessions outside the sidebar's loaded page */
  sessionUpdatedAt?: number;
  /** Whether the session is archived */
  sessionArchived?: boolean;
  /** Message id for in-session jump/highlight */
  messageId?: string;
  /** Message index in the searched session */
  messageIndex?: number;
  /** Conversation turn number containing the matched message */
  turnNumber?: number;
  /** Message role */
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Message timestamp */
  timestamp: number;
  /** First match character offset within message content */
  matchOffset?: number;
  /** Relevance score (0-1) */
  relevance: number;
  /** Highlighted content snippet */
  snippet: string;
  /** Match count in this message */
  matchCount: number;
}

export interface CrossSessionSearchTitleMatch {
  sessionId: string;
  title: string;
  updatedAt: number;
  /** Visible history count. Older hosts may omit it. */
  messageCount?: number;
  /** Present (true) only when the matched session is archived */
  archived?: boolean;
}

export interface CrossSessionSearchResults {
  /** Search query */
  query: string;
  /** Total matches found */
  totalMatches: number;
  /** Number of sessions with matches */
  sessionsWithMatches: number;
  /** Individual results */
  results: CrossSessionSearchResultItem[];
  /** Search time (ms) */
  searchTime: number;
  /** Whether results were truncated */
  truncated: boolean;
  /** Sessions whose title contains the query (non-archived); optional for older hosts */
  titleMatches?: CrossSessionSearchTitleMatch[];
}

/** Reopen a kept result page by navigating to its URL, or by showing the saved HTML. */
export type KeptResultReopenMode = 'url' | 'snapshot';

export type KeptResultPageReason = 'keep_result_page' | 'takeover';

/**
 * getKeptResultPage view. The `none` state is unchanged (no reopenMode).
 * `snapshotHtml` is included only when the request sets includeSnapshot;
 * the 30-second poll must not receive the HTML.
 */
export type KeptResultPageSnapshot =
  | { state: 'none'; url: null; title: null; reason: null }
  | {
      state: 'kept' | 'closed';
      url: string;
      title: string;
      reason: KeptResultPageReason;
      reopenMode: KeptResultReopenMode;
      snapshotHtml?: string;
    };
