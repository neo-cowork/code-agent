// ============================================================================
// Memory Types - 记忆管理相关类型定义
// ============================================================================

/**
 * 记忆分类
 * - about_me: 关于用户的身份信息
 * - preference: 用户的偏好设置
 * - frequent_info: 常用信息（邮箱、模板等）
 * - learned: AI 学习到的模式和经验
 */
export type MemoryCategory = 'about_me' | 'preference' | 'frequent_info' | 'learned';

/**
 * 记忆来源
 * - explicit: 用户明确提供
 * - learned: AI 自动学习
 */
export type MemorySource = 'explicit' | 'learned';

/**
 * 记忆条目
 */
export interface MemoryItem {
  id: string;
  content: string;
  category: MemoryCategory;
  source: MemorySource;
  confidence: number; // 0-1, learned 类型需要
  createdAt: number;
  updatedAt: number;
  sourceSessionId?: string;
  sourceContext?: string;
  tags?: string[];
  projectPath?: string;
}

export type MemoryEntryStatus = 'candidate' | 'active' | 'rejected' | 'stale' | 'archived';

export type MemoryEntryKind =
  | 'directive'
  | 'user'
  | 'feedback'
  | 'project'
  | 'people'
  | 'reference'
  | 'session'
  | 'pattern';

export type MemoryEntryScope = 'global' | 'project' | 'session';

export type MemoryEntrySourceOfTruth = 'light_file' | 'db_memory';

export type MemoryEntrySourceKind =
  | 'light_file'
  | 'db_memory'
  | 'knowledge_inbox'
  | 'recent_conversation'
  | 'precompact_flush'
  | 'import'
  | 'manual';

export type MemoryImportAdapterId =
  | 'codex-local-custom'
  | 'claude-code'
  | 'grok-build'
  | 'qwen-code'
  | 'gemini-cli';

type MemoryImportProviderAlias = 'zai' | 'deepseek';

export interface MemoryImportProvenance {
  sourceVendor: string;
  sourceHarness: MemoryImportAdapterId;
  sourceVersion?: string | null;
  sourcePath: string;
  sourceScope: string;
  sourceHash: string;
  sourceMtime: number;
  sourceFormat: string;
  sourceMetadata: Record<string, unknown>;
  verifiedOnDevice: boolean;
  modelProvider?: MemoryImportProviderAlias | null;
}

export interface MemoryEntryEvidence {
  sessionId?: string | null;
  messageId?: string | null;
  filePath?: string | null;
  toolCallId?: string | null;
  flushHash?: string | null;
  candidateId?: string | null;
  memoryId?: string | null;
  contentHash?: string | null;
  source?: string | null;
}

export interface MemoryEntrySourceRef {
  kind: MemoryEntrySourceKind;
  sourceOfTruth: MemoryEntrySourceOfTruth;
  filePath?: string | null;
  memoryId?: string | null;
  label?: string | null;
  importProvenance?: MemoryImportProvenance | null;
}

interface MemoryImportInstructionCandidate {
  id: string;
  adapterId: MemoryImportAdapterId;
  title: string;
  content: string;
  sourcePath: string;
  reason: 'instruction-file' | 'directive-confirmation-required';
  contentHash: string;
  sourceMetadata: Record<string, unknown>;
}

interface MemoryImportSkippedItem {
  adapterId: MemoryImportAdapterId;
  sourcePath: string;
  reason: string;
  /** Present for content-dedupe skips so sync ledgers can suppress them without paths. */
  contentHash?: string;
}

interface MemoryImportDryRunCandidate {
  id: string;
  entry: MemoryEntry;
  disposition: 'add' | 'skip';
  reason: 'new-content' | 'duplicate-content-hash';
}

export interface MemoryImportDryRunResult {
  scannedAdapters: MemoryImportAdapterId[];
  candidates: MemoryImportDryRunCandidate[];
  instructions: MemoryImportInstructionCandidate[];
  skipped: MemoryImportSkippedItem[];
  summary: {
    discoveredMemory: number;
    readyToImport: number;
    duplicates: number;
    instructionOnly: number;
    archived: number;
  };
}

export interface MemoryImportDryRunRequest {
  adapterIds?: MemoryImportAdapterId[];
  modelProvider?: MemoryImportProviderAlias | null;
}

export interface MemoryImportApplyRequest {
  adapterIds?: MemoryImportAdapterId[];
  candidateIds?: string[];
  modelProvider?: MemoryImportProviderAlias | null;
}

export interface MemoryImportApplyResult {
  imported: number;
  skipped: number;
  writtenFiles: string[];
  entries: MemoryEntry[];
  mirrorRebuild: MemoryMirrorRebuildResult;
}

export interface MemoryImportDirectiveConfirmRequest {
  instructionId: string;
  adapterIds?: MemoryImportAdapterId[];
}

export interface MemoryImportDirectiveConfirmResult {
  instructionId: string;
  confirmed: boolean;
  imported: boolean;
  /** confirmed=false 的原因分流（N-EXTHISTORY-IMPORT-K1A-FU1）：headless 无界面时 UI 提示「去 App 里确认」 */
  notConfirmedReason?: 'declined' | 'timeout' | 'headless-no-ui';
  entry?: MemoryEntry;
  mirrorRebuild?: MemoryMirrorRebuildResult;
}

export interface MemoryEntryBatchReviewRequest {
  entryIds: string[];
  decision: 'approve' | 'reject';
}

export interface MemoryEntryBatchReviewResult {
  updated: MemoryEntry[];
  skipped: Array<{ entryId: string; reason: string }>;
}

/** /init-memory 产出的固定草稿主题（id = hash(projectDir + topic)，重跑稳定） */
export type ProjectMemoryDraftTopic = 'purpose' | 'key-files' | 'conventions';

/** 回复下方记忆来源行的用户负反馈类型（N-MEM-SOURCE-WRONG-FEEDBACK）：不对 / 过时了。 */
export type MemoryInjectionUserFlagKind = 'wrong' | 'outdated';

/**
 * 已退出自动注入的原因（N-MEM-EVICT-NEVER-READ）：从没被用过 / 用过但很久没再用 /
 * 用户在回复下标记了不对或过时（user_* 优先于用量原因）；since = 开始暂停的时刻。
 */
export interface MemoryEntryInjectionPause {
  reason: 'never_used' | 'stale_used' | 'user_wrong' | 'user_outdated';
  since: number;
}

/** DB 行 metadata.injectionFeedback 的形状：kind 缺失 = 当前无标记（count 保留累计次数，撤销不清零）。 */
export interface MemoryInjectionFeedbackMetadata {
  kind?: MemoryInjectionUserFlagKind;
  at?: number;
  count?: number;
}

// ---------------------------------------------------------------------------
// 记忆变更日志（N-MEM-JOURNAL-SOURCEJUMP）：memories 表每次 create/update/delete/
// evict 追加一行，只 INSERT/SELECT，永不改旧行。后台改的记忆要看得见、可回溯。
// ---------------------------------------------------------------------------

/** 触发日志行的操作：create/update/delete 跟随仓储方法；evict = 来源消失后的镜像清退。 */
export type MemoryChangeOperation = 'create' | 'update' | 'delete' | 'evict';

/** 谁改的这条记忆；调用点说不清时记 unknown（清单见单据证据档）。 */
export type MemoryChangeActor =
  | 'user_manual'
  | 'auto_review'
  | 'role_wake'
  | 'dream'
  | 'eviction'
  | 'import'
  | 'unknown';

/** 写入侧随调用点携带的 journal 上下文（MemoryRepository 写方法的可选参数）。 */
export interface MemoryChangeJournalContext {
  actor: MemoryChangeActor;
  sessionId?: string | null;
  /** 仅「来源消失后清退镜像」的调用点标 evict；缺省按仓储方法推 create/update/delete。 */
  operation?: Extract<MemoryChangeOperation, 'evict'>;
}

/** 一条变更日志。before/afterContent 是 {summary,status,content} 的截断快照 JSON。 */
export interface MemoryChangeJournalRow {
  id: number;
  timestamp: number;
  operation: MemoryChangeOperation;
  memoryId: string;
  entryId: string | null;
  actor: MemoryChangeActor;
  beforeContent: string | null;
  afterContent: string | null;
  sessionId: string | null;
}

export interface MemoryChangeJournalRequest {
  entryId?: string;
  memoryId?: string;
  limit?: number;
}

export interface MemoryChangeJournalResult {
  rows: MemoryChangeJournalRow[];
}

/** 该条记忆最近一次变更（仅列表接口附带，供「后台写入」标记）。 */
interface MemoryEntryLastChange {
  actor: MemoryChangeActor;
  operation: MemoryChangeOperation;
  timestamp: number;
}

export interface MemoryEntry {
  id: string;
  schemaVersion: 2;
  status: MemoryEntryStatus;
  /** Replacement entry, when an archive was superseded by a newer memory. */
  deprecatedBy?: string | null;
  /** Light Memory filename replaced when this candidate is adopted. */
  supersedes?: string | null;
  kind: MemoryEntryKind;
  scope: MemoryEntryScope;
  title: string;
  summary: string;
  content: string;
  source: MemoryEntrySourceRef;
  evidence: MemoryEntryEvidence[];
  projectPath?: string | null;
  sessionId?: string | null;
  confidence: number;
  createdAt: number;
  updatedAt: number;
  /** MemoryRead 回写的使用度（DB 行带；light 条目继承其镜像行）。recall pack 排序用。 */
  accessCount?: number;
  lastAccessedAt?: number | null;
  /** 仅列表接口附带：该条当前不进自动注入（库里仍在，MemoryRead/搜索照常可取）。 */
  injectionPaused?: MemoryEntryInjectionPause;
  /** 仅列表接口附带：被用户标记「不对/过时了」的累计次数（撤销标记不清零；>0 才带）。 */
  userFlagCount?: number;
  /** 仅列表接口附带：最近一次变更日志（有则给「后台写入」标记；无日志/读失败不带）。 */
  lastChange?: MemoryEntryLastChange;
  /** 仅作用域冲突候选附带：指向原条目与基线新鲜度（不得经通用编辑器状态改写激活）。 */
  scopedCandidate?: {
    targetEntryId: string;
    stale: boolean;
    baseHash: string;
  };
}

export interface MemoryEntryListResult {
  entries: MemoryEntry[];
  sourceCounts: Record<MemoryEntrySourceOfTruth, number>;
}

export interface MemoryMirrorRebuildResult {
  totalLightFiles: number;
  mirrored: number;
  created: number;
  updated: number;
  /** 对应 light 文件已不存在、被软归档的镜像行数 */
  removed: number;
  skipped: Array<{ filename: string; reason: string }>;
}

// ----------------------------------------------------------------------------
// 自动整理历史（N-MEM-CONSOLIDATION-HISTORY-UNDO）
// ----------------------------------------------------------------------------

/** 一次整理里的一组合并：来源卡片 + 合并产物卡片（名字已解析成人话，非文件名）。 */
export interface MemoryTidyMergeView {
  sources: Array<{ filename: string; name: string }>;
  result: { filename: string; name: string; summary: string };
}

/** 一次整理里被降级的冲突卡片。restorable=false 表示记录里没存原文，只能看不能自动还原。 */
export interface MemoryTidyConflictView {
  source: { filename: string; name: string };
  reason: string;
  restorable: boolean;
}

/** 设置页「最近整理」列表的一行（同一次运行的多行流水已按 auditId 合并，取终态）。 */
export interface MemoryTidyRunView {
  auditId: string;
  at: number;
  outcome: 'pending' | 'applied' | 'failed' | 'no-op' | 'skipped';
  reason: string;
  mergeCount: number;
  conflictCount: number;
  /** 本次整理净收起的记忆条数（before.fileCount - after.fileCount）。 */
  netPutAway: number;
  merges: MemoryTidyMergeView[];
  conflicts: MemoryTidyConflictView[];
  restored: boolean;
  restoredAt: number | null;
  /** 是否可以一键恢复原样。 */
  restorable: boolean;
  /** restorable=false 时的原因 code（renderer 按 code 出人话文案）。 */
  blockedCode?: 'already-restored' | 'not-applied' | 'snapshot-missing';
}

/** 最近一次演练（开关关着时的定时检查）会改什么的预览。 */
export interface MemoryTidyPreviewView {
  at: number;
  wouldChangeNothing: boolean;
  reason: string;
  merges: MemoryTidyMergeView[];
  conflicts: MemoryTidyConflictView[];
}

export interface MemoryTidyHistoryResult {
  /** 最近的真实整理记录，新在前。 */
  runs: MemoryTidyRunView[];
  /** 最近一次演练的预览；从未演练过为 null。 */
  preview: MemoryTidyPreviewView | null;
}

export interface MemoryTidyRestoreRequest {
  auditId: string;
}

/** 恢复被拒绝的原因 code（稳定 code，renderer 翻译；不往 UI 抛异常；仅本文件 MemoryTidyRestoreResult 引用）。 */
type MemoryTidyRestoreRefusal =
  | 'run-not-found'
  | 'not-applied'
  | 'already-restored'
  | 'snapshot-missing'
  | 'source-file-missing'
  | 'restore-failed';

export interface MemoryTidyRestoreResult {
  ok: boolean;
  /** ok=false 时的拒绝原因；ok=true 时缺省。 */
  code?: MemoryTidyRestoreRefusal;
  /** 英文诊断明细（日志/排查用，不是用户文案）。 */
  message?: string;
  restoredAt?: number;
  /** 恢复中途失败时已改过、未回滚的文件（host 日志同步记录）。 */
  changedFiles?: string[];
}

export interface MemoryEntryCreateRequest {
  content?: string;
  /** 仅 user / feedback / project / people / reference；其余由 host 拒绝 */
  kind?: string;
  projectPath?: string | null;
}

export interface MemoryEntryCreateResult {
  created: boolean;
  /** 已有同内容的有效记忆：不再新建，entry 指向已有那条 */
  duplicate: boolean;
  entry: MemoryEntry;
}

export interface MemoryEntryUpdateRequest {
  entryId: string;
  title?: string;
  summary?: string;
  content?: string;
  status?: MemoryEntryStatus;
  deprecatedBy?: string | null;
  kind?: MemoryEntryKind;
  scope?: MemoryEntryScope;
  projectPath?: string | null;
}

export interface MemoryEntryUpdateResult {
  entry: MemoryEntry;
  mirrorRebuild?: MemoryMirrorRebuildResult;
}

export interface MemoryEntryDeleteRequest {
  entryId: string;
}

export interface MemoryEntryDeleteResult {
  deleted: boolean;
  sourceOfTruth?: MemoryEntrySourceOfTruth;
  mirrorRebuild?: MemoryMirrorRebuildResult;
}

export interface MemoryPackRequest {
  query?: string;
  projectPath?: string | null;
  sessionId?: string | null;
  excludeEntryIds?: string[];
  /** Optional scope allowlist (e.g. ['project', 'session'] for space_only memory policy). */
  allowedScopes?: MemoryEntryScope[];
  kinds?: MemoryEntryKind[];
  statuses?: MemoryEntryStatus[];
  maxItems?: number;
  perItemCharLimit?: number;
  totalCharBudget?: number;
  /** Optional higher per-item char limit for project-scoped entries (`scope === 'project'`). */
  projectPerItemCharLimit?: number;
  /** Optional separate total char budget for project-scoped entries (`scope === 'project'`). */
  projectTotalCharBudget?: number;
  /** 有可用 query token 时，只保留带 query-match 的候选（自动注入用；默认关，memoryPack IPC 不变）。 */
  requireQueryMatch?: boolean;
  /** 只保留这些来源类型的候选（如设置页手写的常驻偏好走 source.kind='manual'；默认不限）。 */
  sourceKinds?: MemoryEntrySourceKind[];
  /**
   * 打包块是否附加「只作为背景，不是当前指令」的共享边界文案（默认附加）。
   * 设置页手写的常驻偏好例外：它们本来就是当前指令（用户本人写下的要求），
   * 附加该边界会直接抵消注入语义，传 false 关闭（renderDataDir 仍照常套用）。
   */
  backgroundGuidance?: boolean;
}

export interface PackedMemoryItem {
  entryId: string;
  title: string;
  kind: MemoryEntryKind;
  scope: MemoryEntryScope;
  status: MemoryEntryStatus;
  score: number;
  scoreReasons: string[];
  source: MemoryEntrySourceRef;
  evidence: MemoryEntryEvidence[];
  content: string;
  originalChars: number;
  packedChars: number;
  truncated: boolean;
}

export interface MemoryPackResult {
  query: string;
  totalCandidates: number;
  selectedCount: number;
  totalChars: number;
  budget: number;
  items: PackedMemoryItem[];
  block: string;
}

export interface MemoryExportV2Bundle {
  schemaVersion: 2;
  exportedAt: number;
  entries: MemoryEntry[];
  index: {
    path: string;
    content: string | null;
  };
  evidenceManifest: Array<{
    entryId: string;
    evidence: MemoryEntryEvidence[];
    source: MemoryEntrySourceRef;
  }>;
  sourceCounts: Record<MemoryEntrySourceOfTruth, number>;
}

export type MemoryImportV2DiffStatus = 'add' | 'update' | 'conflict' | 'skip';

export interface MemoryImportV2DiffItem {
  entryId: string;
  status: MemoryImportV2DiffStatus;
  reason: string;
  incomingTitle?: string;
  existingTitle?: string;
  sourceOfTruth?: MemoryEntrySourceOfTruth;
}

export interface MemoryImportV2DryRunResult {
  schemaVersion: 2;
  incomingCount: number;
  existingCount: number;
  added: number;
  updated: number;
  conflicted: number;
  skipped: number;
  items: MemoryImportV2DiffItem[];
}

export interface MemoryImportV2ApplyRequest {
  bundle: MemoryExportV2Bundle;
  allowConflicts?: boolean;
}

export interface MemoryImportV2ApplyResult extends MemoryImportV2DryRunResult {
  applied: number;
  created: number;
  updatedApplied: number;
  skippedApply: number;
  writtenFiles: string[];
  mirrorRebuild?: MemoryMirrorRebuildResult;
}

/**
 * 记忆统计
 */
export interface MemoryStats {
  total: number;
  byCategory: Record<MemoryCategory, number>;
  recentlyAdded: number; // 最近 7 天
  learnedCount: number;
  explicitCount: number;
}

/**
 * 记忆导出格式
 */
export interface MemoryExport {
  version: number;
  exportedAt: number;
  items: MemoryItem[];
}

/**
 * 分类信息（用于 UI 展示）
 */
export interface MemoryCategoryInfo {
  key: MemoryCategory;
  icon: string;
  label: string;
  description: string;
}

/**
 * 记忆分类配置
 */
export const MEMORY_CATEGORIES: MemoryCategoryInfo[] = [
  {
    key: 'about_me',
    icon: '👤',
    label: '关于我',
    description: '身份、角色、沟通风格',
  },
  {
    key: 'preference',
    icon: '⭐',
    label: '我的偏好',
    description: '格式、风格、工具偏好',
  },
  {
    key: 'frequent_info',
    icon: '📋',
    label: '常用信息',
    description: '邮箱、模板、常用数据',
  },
  {
    key: 'learned',
    icon: '💡',
    label: '学到的经验',
    description: 'AI 观察到的模式和习惯',
  },
];

/**
 * 记忆学习事件（用于通知 UI）
 */
export interface MemoryLearnedEvent {
  /** 事件 ID */
  id: string;
  /** 学习的内容 */
  content: string;
  /** 分类 */
  category: string;
  /** 学习类型 */
  type: string;
  /** 置信度 */
  confidence: number;
  /** 是否需要用户确认 */
  needsConfirmation: boolean;
  /** 时间戳 */
  timestamp: number;
}

/**
 * 记忆确认请求（用于用户确认学习到的记忆）
 */
/** 确认卡的一行内容：只带值与「已知形状」，不带任何工具名/参数名；措辞由 renderer 按语言出。 */
export type MemoryConfirmViewItem =
  | { kind: 'remember'; text: string }
  | { kind: 'description'; text: string }
  | { kind: 'name'; text: string }
  | { kind: 'replaces' }
  | { kind: 'delete'; title: string }
  | { kind: 'command'; text: string }
  | { kind: 'path'; text: string }
  | { kind: 'body'; text: string }
  | { kind: 'change'; from: string; to: string }
  | { kind: 'line'; text: string };

export interface MemoryConfirmView {
  items: MemoryConfirmViewItem[];
}

export interface MemoryConfirmRequest {
  /** 请求 ID */
  id: string;
  /** 内容 */
  content: string;
  /** 分类 */
  category: string;
  /** 类型 */
  type: string;
  /** directive = 用户明确拍板的规则；memory = 普通个性化记忆 */
  authority?: 'directive' | 'memory';
  /** directive 确认卡的结构化内容（语言中立）；缺省时 renderer 回退显示 content */
  view?: MemoryConfirmView;
  /** 置信度 */
  confidence: number;
  /** 时间戳 */
  timestamp: number;
}
