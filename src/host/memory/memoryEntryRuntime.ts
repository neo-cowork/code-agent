import type {
  MemoryEntry,
  MemoryEntryEvidence,
  MemoryEntryDeleteRequest,
  MemoryEntryDeleteResult,
  MemoryEntryKind,
  MemoryEntryListResult,
  MemoryEntryScope,
  MemoryEntryStatus,
  MemoryEntryUpdateRequest,
  MemoryEntryUpdateResult,
  MemoryImportV2ApplyResult,
  MemoryExportV2Bundle,
  MemoryImportV2DryRunResult,
  MemoryMirrorRebuildResult,
  MemoryPackRequest,
  MemoryPackResult,
  PackedMemoryItem,
  MemoryChangeJournalContext,
  MemoryChangeJournalRow,
} from '../../shared/contract/memory';
import * as fs from 'fs/promises';
import type { MemoryRecord } from '../services/core/repositories';
import { getMemoryIndexPath } from '../lightMemory/indexLoader';
import {
  listMemoryFiles,
  readMemoryFile,
  rebuildLightMemoryIndex,
  writeLightMemoryFile,
  type LightMemoryFile,
} from '../lightMemory/lightMemoryIpc';
import { archiveSupersededManualMemory, sourceAfterEntryUpdate } from '../lightMemory/manualMemoryGuard';
import { hashInboxContent } from './knowledgeInboxDecision';
import { resolveProjectMemoryKey } from './projectMemoryKey';
import {
  mergeLightWithMirrorUsage,
  scopeMatches,
  scoreMemoryEntry,
  tokenizeQuery,
  expandTokensWithWordSegments,
  type ProjectMemoryMatch,
} from './memoryEntryScoring';
import { sanitizeMemoryContent } from '../utils/sanitizeMemoryContent';
import { renderDataDir } from '../config/renderDataDir';
import { guardSensitiveText } from '../security/sensitiveDataGuard';
import { MEMORY } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import { formatMemoryAgeLine, withPackedWrittenLine } from './memoryAge';
import { formatPackedMemoryStatus, isUserConfirmedActiveEntry, withMemoryBackgroundGuidance } from './memoryContextGuidance';
import {
  memoryEntryMetadata,
  metadataForMemoryEntry,
  sourceKindForLightFile,
} from './memoryEntryMetadata';

const runtimeLogger = createLogger('MemoryEntryRuntime');

export interface MemoryEntryDatabase {
  listMemories(options?: {
    type?: string;
    category?: string;
    source?: string;
    projectPath?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
    orderBy?: string;
    orderDir?: 'ASC' | 'DESC';
    includeArchived?: boolean;
    includeCandidates?: boolean;
  }): MemoryRecord[];
  createMemory(data: Omit<MemoryRecord, 'id' | 'accessCount' | 'createdAt' | 'updatedAt'>, journal?: MemoryChangeJournalContext): MemoryRecord;
  updateMemory(id: string, updates: Partial<MemoryRecord>, journal?: MemoryChangeJournalContext): MemoryRecord | null;
  /** BM25/FTS 关键词召回（roadmap 2.5）；缺省实现时混合召回静默跳过 */
  searchMemories?(query: string, options?: { limit?: number; applyDecay?: boolean }): MemoryRecord[];
  /** 变更日志聚合（N-MEM-JOURNAL-SOURCEJUMP）；缺省实现时列表不带「后台写入」标记 */
  latestMemoryChanges?(options?: { contentOnly?: boolean }): Array<Pick<MemoryChangeJournalRow, 'memoryId' | 'entryId' | 'actor' | 'operation' | 'timestamp'>>;
  /** 按 entryId 直查行，不依赖 updated_at 最新 N 行窗口（N-MEM-SOURCE-WRONG-FEEDBACK r2/r3）；必选，缺实现即编译错 */
  findMemoryByEntryId(entryId: string): MemoryRecord | null;
  /** 全量取带注入负反馈 metadata 的行（N-MEM-SOURCE-WRONG-FEEDBACK r2/r3）；必选 */
  listMemoriesWithInjectionFeedback(): MemoryRecord[];
  /** 全量 light 文件镜像行，不受 updated_at 最新 N 行窗口限制（返修 r2 I2）；缺省实现（测试替身）时镜像重建只看最新 1000 行 */
  listLightFileMirrors?(): MemoryRecord[];
}

export interface BuildActiveMemoryEntryInput {
  candidateId: string;
  content: string;
  title: string;
  source: string;
  reason: string;
  kind?: string;
  projectPath?: string | null;
  sessionId?: string | null;
  contentHash?: string;
  now?: number;
}

export function memoryEntryKindForInboxKind(kind: string | undefined): MemoryEntryKind {
  switch (kind) {
    case '候选项目知识':
      return 'project';
    case '失败复盘':
    case '可沉淀经验':
      return 'pattern';
    case '会话结论':
      return 'session';
    default:
      return 'reference';
  }
}

const LIGHT_TYPE_KINDS: Readonly<Record<string, MemoryEntryKind>> = {
  directive: 'directive',
  user: 'user',
  feedback: 'feedback',
  project: 'project',
  people: 'people',
};

const KIND_LIGHT_TYPES: Readonly<Partial<Record<MemoryEntryKind, string>>> = {
  directive: 'directive',
  user: 'user',
  feedback: 'feedback',
  project: 'project',
  people: 'people',
  pattern: 'project',
  session: 'project',
};

const KIND_CATEGORIES: Readonly<Partial<Record<MemoryEntryKind, string>>> = {
  directive: 'user_requirement',
  user: 'preference',
  feedback: 'user_requirement',
  project: 'flush_decision',
  people: 'preference',
  pattern: 'pattern',
  session: 'user_requirement',
};

function memoryEntryKindForLightType(type: string): MemoryEntryKind {
  return Object.hasOwn(LIGHT_TYPE_KINDS, type) ? LIGHT_TYPE_KINDS[type] : 'reference';
}

function lightTypeForMemoryEntryKind(kind: MemoryEntryKind): string {
  return KIND_LIGHT_TYPES[kind] ?? 'reference';
}

function categoryForMemoryEntryKind(kind: MemoryEntryKind): string {
  return KIND_CATEGORIES[kind] ?? 'reference';
}

function scopeForEntry(kind: MemoryEntryKind, projectPath?: string | null, sessionId?: string | null): MemoryEntryScope {
  if (sessionId && kind === 'session') return 'session';
  if (projectPath || kind === 'project' || kind === 'pattern') return 'project';
  return 'global';
}

function compactText(value: string | undefined, limit: number): string {
  const text = (value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
}

function clampNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value as number)));
}

function truncateForBudget(value: string, limit: number): { content: string; truncated: boolean } {
  if (value.length <= limit) return { content: value, truncated: false };
  return {
    content: `${value.slice(0, Math.max(0, limit - 18)).trimEnd()}\n... [truncated]`,
    truncated: true,
  };
}

function memoryEntryFingerprint(entry: MemoryEntry): string {
  return hashInboxContent([
    entry.kind,
    entry.scope,
    entry.status,
    entry.title,
    entry.summary,
    entry.content,
  ].join('\n'));
}

function antiLostInMiddleOrder(items: PackedMemoryItem[]): PackedMemoryItem[] {
  if (items.length <= 2) return items;
  const [first, second, ...rest] = items;
  return [first, ...rest, second];
}

function renderPackedMemoryBlock(items: PackedMemoryItem[], writtenByEntryId: ReadonlyMap<string, string>, userConfirmedIds: ReadonlySet<string>, withGuidance = true): string {
  if (items.length === 0) return '';
  const block = [
    '<memory-pack>',
    ...items.map((item, index) => withPackedWrittenLine([
      `- [${index + 1}] ${item.title}${item.source.memoryId ? ` [#${item.source.memoryId}]` : ''}`,
      `  id: ${item.entryId}`,
      `  kind: ${item.kind}; scope: ${item.scope}; status: ${formatPackedMemoryStatus(item.status, userConfirmedIds.has(item.entryId))}; score: ${Math.round(item.score)}`,
      `  source: ${item.source.label || item.source.filePath || item.source.memoryId || item.source.kind}`,
      `  content: ${item.content.replace(/\n/g, '\n    ')}`,
    ], writtenByEntryId.get(item.entryId)).join('\n')),
    '</memory-pack>',
  ].join('\n');
  return withGuidance ? withMemoryBackgroundGuidance(block) : renderDataDir(block);
}

function sanitizePackedMemoryText(value: string): string {
  return value
    .split('\n')
    .map((line) => sanitizeMemoryContent(line))
    .join('\n');
}

const VALID_ENTRY_STATUSES = new Set<MemoryEntryStatus>([
  'candidate',
  'active',
  'rejected',
  'stale',
  'archived',
]);

const VALID_ENTRY_KINDS = new Set<MemoryEntryKind>([
  'directive',
  'user',
  'feedback',
  'project',
  'people',
  'reference',
  'session',
  'pattern',
]);

const VALID_ENTRY_SCOPES = new Set<MemoryEntryScope>([
  'global',
  'project',
  'session',
]);

function normalizeEntryStatus(value: MemoryEntryStatus | undefined, fallback: MemoryEntryStatus): MemoryEntryStatus {
  return value && VALID_ENTRY_STATUSES.has(value) ? value : fallback;
}

function normalizeEntryKind(value: MemoryEntryKind | undefined, fallback: MemoryEntryKind): MemoryEntryKind {
  return value && VALID_ENTRY_KINDS.has(value) ? value : fallback;
}

function normalizeEntryScope(value: MemoryEntryScope | undefined, fallback: MemoryEntryScope): MemoryEntryScope {
  return value && VALID_ENTRY_SCOPES.has(value) ? value : fallback;
}

function memoryEntryIdForLightFile(file: LightMemoryFile): string {
  return file.entryId || `light:${file.filename}`;
}

function memoryEntryIdForInbox(input: BuildActiveMemoryEntryInput): string {
  return `mem_entry_${hashInboxContent(`${input.candidateId}\n${input.content}`)}`;
}

function memoryEntryFilenameForId(id: string): string {
  const rawId = id.replace(/^mem_entry_/, '');
  return `memory-${rawId}.md`;
}

export function lightMemoryFileToEntry(file: LightMemoryFile): MemoryEntry {
  const kind = memoryEntryKindForLightType(file.type);
  const updatedAt = Date.parse(file.updatedAt) || Date.now();
  return {
    id: memoryEntryIdForLightFile(file),
    schemaVersion: 2,
    status: file.status || 'active',
    deprecatedBy: file.deprecatedBy ?? null,
    supersedes: file.supersedes ?? null,
    kind,
    scope: file.scope || scopeForEntry(kind, file.projectPath, file.sessionId),
    title: file.name || file.filename.replace(/\.md$/, ''),
    summary: file.description || compactText(file.content, 160),
    content: file.content,
    source: {
      kind: sourceKindForLightFile(file),
      sourceOfTruth: 'light_file',
      filePath: file.filename,
      label: renderDataDir(`~/.code-agent/memory/${file.filename}`),
      importProvenance: file.importProvenance ?? null,
    },
    evidence: [{ filePath: file.filename, source: file.source || 'light-memory' }],
    projectPath: file.projectPath ?? null,
    sessionId: file.sessionId ?? null,
    confidence: 1,
    createdAt: updatedAt,
    updatedAt,
  };
}

export function storedMemoryToEntry(memory: MemoryRecord): MemoryEntry {
  const meta = memoryEntryMetadata(memory);
  const kind = (meta?.kind as MemoryEntryKind | undefined)
    || (memory.type === 'user_preference' ? 'user' : memory.category === 'pattern' ? 'pattern' : 'project');
  const metadataStatus = meta?.status === 'candidate'
    || meta?.status === 'active'
    || meta?.status === 'rejected'
    || meta?.status === 'stale'
    || meta?.status === 'archived'
    ? meta.status
    : undefined;
  const status = normalizeEntryStatus(
    memory.status,
    metadataStatus || (memory.source === 'session_extracted' ? 'candidate' : 'active'),
  );
  const sourceOfTruth = meta?.sourceOfTruth === 'light_file' ? 'light_file' : 'db_memory';
  const evidence = Array.isArray(meta?.evidence)
    ? meta.evidence as MemoryEntryEvidence[]
    : [{ memoryId: memory.id, sessionId: memory.sessionId ?? null, source: memory.source }];

  return {
    id: typeof meta?.id === 'string' ? meta.id : `db:${memory.id}`,
    schemaVersion: 2,
    status,
    deprecatedBy: memory.deprecatedBy
      ?? (typeof meta?.deprecatedBy === 'string' ? meta.deprecatedBy : null),
    kind,
    scope: normalizeEntryScope(
      meta?.scope as MemoryEntryScope | undefined,
      scopeForEntry(kind, memory.projectPath ?? null, memory.sessionId ?? null),
    ),
    title: compactText(memory.summary || memory.content, 120) || memory.category,
    summary: compactText(memory.content, 180),
    content: memory.content,
    source: {
      kind: meta?.sourceKind === 'import' ? 'import' : 'db_memory',
      sourceOfTruth,
      filePath: typeof meta?.filePath === 'string' ? meta.filePath : null,
      memoryId: memory.id,
      label: sourceOfTruth === 'light_file' ? 'DB mirror of Light Memory' : 'legacy DB memory',
      importProvenance: meta?.importProvenance && typeof meta.importProvenance === 'object'
        ? meta.importProvenance as MemoryEntry['source']['importProvenance']
        : null,
    },
    evidence,
    projectPath: memory.projectPath ?? null,
    sessionId: memory.sessionId ?? null,
    confidence: memory.confidence,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
    accessCount: memory.accessCount,
    lastAccessedAt: memory.lastAccessedAt ?? null,
  };
}

export function buildActiveMemoryEntryFromInbox(input: BuildActiveMemoryEntryInput): MemoryEntry {
  const kind = memoryEntryKindForInboxKind(input.kind);
  const now = input.now ?? Date.now();
  const contentHash = input.contentHash || hashInboxContent(input.content);
  const id = memoryEntryIdForInbox(input);
  return {
    id,
    schemaVersion: 2,
    status: 'active',
    deprecatedBy: null,
    kind,
    scope: scopeForEntry(kind, input.projectPath, input.sessionId),
    title: compactText(input.title || input.content, 120) || id,
    summary: compactText(input.reason || input.content, 180) || input.title || id,
    content: input.content.trim(),
    source: {
      kind: 'knowledge_inbox',
      sourceOfTruth: 'light_file',
      filePath: memoryEntryFilenameForId(id),
      label: input.source || 'Knowledge Inbox',
    },
    evidence: [{
      candidateId: input.candidateId,
      contentHash,
      sessionId: input.sessionId ?? null,
      source: input.source || null,
    }],
    projectPath: input.projectPath ?? null,
    sessionId: input.sessionId ?? null,
    confidence: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/** 所有落盘到 light memory 文件的文本（手动添加 / 导入 / 编辑）统一过敏感串门。 */
function guardEntryText(value: string): string {
  return guardSensitiveText(value, { surface: 'memory', mode: 'local-persist' });
}

export async function writeEntryToLightMemory(
  entry: MemoryEntry,
  options: { directiveConfirmedByUser?: boolean } = {},
): Promise<LightMemoryFile> {
  const file = await writeLightMemoryFile({
    filename: entry.source.filePath || memoryEntryFilenameForId(entry.id),
    name: guardEntryText(entry.title),
    description: guardEntryText(entry.summary),
    type: lightTypeForMemoryEntryKind(entry.kind),
    content: guardEntryText(entry.content),
    entryId: entry.id,
    status: entry.status,
    deprecatedBy: entry.deprecatedBy,
    source: entry.source.kind,
    schemaVersion: entry.schemaVersion,
    scope: entry.scope,
    projectPath: entry.projectPath,
    sessionId: entry.sessionId,
    importProvenance: entry.source.importProvenance,
    directiveConfirmedByUser: options.directiveConfirmedByUser,
  });
  await rebuildLightMemoryIndex();
  return file;
}

export function createMemoryMirrorRecord(
  db: MemoryEntryDatabase,
  entry: MemoryEntry,
  options: {
    metadata?: Record<string, unknown>;
    category?: string;
    journal?: MemoryChangeJournalContext;
  } = {},
): MemoryRecord {
  return db.createMemory({
    type: entry.kind === 'user' ? 'user_preference' : 'project_knowledge',
    category: options.category || categoryForMemoryEntryKind(entry.kind),
    content: entry.content,
    summary: entry.title || entry.summary,
    source: 'user_defined',
    projectPath: entry.projectPath ?? undefined,
    sessionId: entry.sessionId ?? undefined,
    confidence: entry.confidence,
    status: entry.status,
    deprecatedBy: entry.deprecatedBy,
    metadata: {
      ...(options.metadata || {}),
      ...metadataForMemoryEntry(entry, 'light_file'),
    },
  }, options.journal);
}

/** 列表附带「最近一次变更」标记（后台写入可见）。读失败只 warn，不连累列表本身。 */
export function annotateLastChange(
  entries: MemoryEntry[],
  db: MemoryEntryDatabase | undefined,
  options?: { contentOnly?: boolean },
): void {
  if (!db || typeof db.latestMemoryChanges !== 'function') return;
  try {
    const changes = db.latestMemoryChanges(options);
    const byEntryId = new Map(changes.filter((change) => change.entryId).map((change) => [change.entryId as string, change]));
    const byMemoryId = new Map(changes.map((change) => [change.memoryId, change]));
    for (const entry of entries) {
      const change = byEntryId.get(entry.id)
        ?? (entry.source.memoryId ? byMemoryId.get(entry.source.memoryId) : undefined)
        ?? (entry.id.startsWith('db:') ? byMemoryId.get(entry.id.slice(3)) : undefined);
      if (change) {
        entry.lastChange = { actor: change.actor, operation: change.operation, timestamp: change.timestamp };
      }
    }
  } catch (error) {
    runtimeLogger.warn('Memory journal last-change annotation skipped', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function loadUnifiedMemoryEntries(db?: MemoryEntryDatabase): Promise<MemoryEntry[]> {
  const lightEntries = (await listMemoryFiles()).map(lightMemoryFileToEntry);
  const dbEntries = db
    ? db.listMemories({ includeArchived: true, includeCandidates: true, limit: 500, orderBy: 'updated_at', orderDir: 'DESC' }).map(storedMemoryToEntry)
    : [];
  return mergeLightWithMirrorUsage(lightEntries, dbEntries).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listUnifiedMemoryEntries(db?: MemoryEntryDatabase): Promise<MemoryEntryListResult> {
  const entries = await loadUnifiedMemoryEntries(db);
  annotateLastChange(entries, db);
  return {
    entries,
    sourceCounts: entries.reduce<Record<'light_file' | 'db_memory', number>>((acc, entry) => {
      acc[entry.source.sourceOfTruth] = (acc[entry.source.sourceOfTruth] || 0) + 1;
      return acc;
    }, { light_file: 0, db_memory: 0 }),
  };
}

export async function rebuildMemoryMirrorFromLightFiles(
  db: MemoryEntryDatabase,
  options: { journal?: MemoryChangeJournalContext; journalFilenames?: readonly string[] } = {},
): Promise<MemoryMirrorRebuildResult> {
  const files = await listMemoryFiles();
  const existingMirrors = (db.listLightFileMirrors?.() ?? db.listMemories({ includeArchived: true, includeCandidates: true, limit: 1000, orderBy: 'updated_at', orderDir: 'DESC' }))
    .filter((memory) => memoryEntryMetadata(memory)?.sourceOfTruth === 'light_file');
  const existingByEntryId = new Map<string, MemoryRecord>();
  const existingByFilePath = new Map<string, MemoryRecord>();

  for (const memory of existingMirrors) {
    const meta = memoryEntryMetadata(memory);
    if (typeof meta?.id === 'string') existingByEntryId.set(meta.id, memory);
    if (typeof meta?.filePath === 'string') existingByFilePath.set(meta.filePath, memory);
  }

  let created = 0;
  let updated = 0;
  let removed = 0;
  const skipped: MemoryMirrorRebuildResult['skipped'] = [];
  const journalFilenames = new Set(options.journalFilenames);

  for (const file of files) {
    try {
      const entry = lightMemoryFileToEntry(file);
      // A manual action only attributes the files it changed, even when it refreshes every mirror.
      const journal = options.journal?.actor !== 'user_manual' || journalFilenames.has(file.filename)
        ? options.journal
        : undefined;
      const existing = existingByEntryId.get(entry.id) || existingByFilePath.get(file.filename);
      if (existing) {
        const { memoryEntry } = metadataForMemoryEntry(entry, 'light_file');
        // 无变化直接跳过（rework r2 ①）：镜像回写是高频路径，no-op 也走 UPDATE 会
        // 顶起 updated_at 并给每条镜像记一行日志，淹没真实变更。updateMemory 内的
        // 快照判重是最终兜底，这里先省掉写本身。
        const unchanged = existing.content === entry.content
          && (existing.summary ?? null) === ((entry.title || entry.summary) ?? null)
          && existing.status === entry.status
          && existing.category === categoryForMemoryEntryKind(entry.kind)
          && (existing.deprecatedBy ?? null) === (entry.deprecatedBy ?? null)
          && existing.confidence === 1
          && JSON.stringify(existing.metadata?.memoryEntry ?? null) === JSON.stringify(memoryEntry);
        if (!unchanged) {
          db.updateMemory(existing.id, {
            content: entry.content,
            summary: entry.title || entry.summary,
            category: categoryForMemoryEntryKind(entry.kind),
            confidence: 1,
            status: entry.status,
            deprecatedBy: entry.deprecatedBy,
            metadata: {
              ...existing.metadata,
              memoryEntry,
            },
          }, journal);
          updated++;
        }
      } else {
        createMemoryMirrorRecord(db, entry, {
          category: categoryForMemoryEntryKind(entry.kind),
          journal,
        });
        created++;
      }
    } catch (error) {
      skipped.push({
        filename: file.filename,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // light 文件是真源：文件已被删除/改名的镜像行不能继续进注入候选，软归档（不硬删，文件回来时重建会复活）。
  const presentFilenames = new Set(files.map((file) => file.filename));
  const presentEntryIds = new Set(files.map(memoryEntryIdForLightFile));
  for (const memory of existingMirrors) {
    const meta = memoryEntryMetadata(memory);
    const filePathGone = typeof meta?.filePath !== 'string' || !presentFilenames.has(meta.filePath);
    const entryIdGone = typeof meta?.id !== 'string' || !presentEntryIds.has(meta.id);
    if (memory.status === 'archived' || !filePathGone || !entryIdGone) continue;
    db.updateMemory(memory.id, {
      status: 'archived',
      metadata: { ...memory.metadata, memoryEntry: { ...meta, status: 'archived' } },
    }, { actor: 'eviction', operation: 'evict' });
    removed++;
  }

  return {
    totalLightFiles: files.length,
    mirrored: created + updated,
    created,
    updated,
    removed,
    skipped,
  };
}

export async function packMemoryEntries(
  request: MemoryPackRequest,
  db?: MemoryEntryDatabase,
): Promise<MemoryPackResult> {
  const maxItems = clampNumber(request.maxItems, 8, 1, 30);
  const perItemCharLimit = clampNumber(request.perItemCharLimit, 900, 120, 5_000);
  const totalCharBudget = clampNumber(request.totalCharBudget, 4_000, 500, 30_000);
  const projectPerItemCharLimit = request.projectPerItemCharLimit !== undefined ? clampNumber(request.projectPerItemCharLimit, perItemCharLimit, 120, 5_000) : undefined;
  const projectTotalCharBudget = request.projectTotalCharBudget !== undefined ? clampNumber(request.projectTotalCharBudget, totalCharBudget, 500, 30_000) : undefined;
  const statuses = new Set<MemoryEntryStatus>(request.statuses?.length ? request.statuses : ['active']);
  const kinds = request.kinds?.length ? new Set<MemoryEntryKind>(request.kinds) : null;
  const sourceKinds = request.sourceKinds?.length ? new Set(request.sourceKinds) : null;
  const excludedEntryIds = new Set(request.excludeEntryIds || []);
  const query = (request.query || '').trim();
  const baseTokens = tokenizeQuery(query);
  const requireMatch = Boolean(request.requireQueryMatch) && baseTokens.length > 0;
  const tokens = requireMatch ? expandTokensWithWordSegments(query, baseTokens) : baseTokens;
  const entries = await loadUnifiedMemoryEntries(db);

  // 混合召回（roadmap 2.5）：listUnifiedMemoryEntries 的 DB 侧只取最近窗口，
  // 有 query 时用 BM25 通道把窗口外的相关旧记忆补进候选（按 entry.id 去重）。
  if (query && typeof db?.searchMemories === 'function') {
    try {
      const known = new Set(entries.map((entry) => entry.id));
      const recalled = db.searchMemories(query, { limit: MEMORY.PACK_BM25_RECALL_LIMIT });
      for (const record of recalled) {
        const entry = storedMemoryToEntry(record);
        if (!known.has(entry.id)) {
          known.add(entry.id);
          entries.push(entry);
        }
      }
    } catch {
      // 召回失败不阻塞 packing，最近窗口候选仍然可用
    }
  }
  annotateLastChange(entries, db, { contentOnly: true });

  // N-MEM-PROJECTKEY：项目记忆按仓库身份键匹配（git-common-dir + 仓内相对路径），
  // 同仓 worktree 根共享分区、仓内子目录隔离；存储仍写原始 projectPath，永不抛错。
  // 只对 scope=project 的条目解析键，分批限流避免首轮 pack 并发拉起大量 git 进程（PR#2177 Nit）。
  const requestProjectMemoryKey = request.projectPath
    ? await resolveProjectMemoryKey(request.projectPath)
    : undefined;
  const entryMemoryKeys = new Map<string, string>();
  const projectEntries = entries.filter((entry) => entry.scope === 'project' && entry.projectPath);
  for (let i = 0; i < projectEntries.length; i += MEMORY.PACK_KEY_RESOLVE_CONCURRENCY) {
    await Promise.all(
      projectEntries
        .slice(i, i + MEMORY.PACK_KEY_RESOLVE_CONCURRENCY)
        .map(async (entry) => {
          entryMemoryKeys.set(entry.id, await resolveProjectMemoryKey(entry.projectPath as string));
        }),
    );
  }
  const projectMatch: ProjectMemoryMatch = { requestKey: requestProjectMemoryKey, entryKeys: entryMemoryKeys };

  const candidates = entries
    .filter((entry) => statuses.has(entry.status))
    .filter((entry) => !excludedEntryIds.has(entry.id))
    .filter((entry) => !kinds || kinds.has(entry.kind))
    .filter((entry) => !sourceKinds || sourceKinds.has(entry.source.kind))
    .filter((entry) => scopeMatches(entry, request, projectMatch))
    .map((entry) => {
      const scored = scoreMemoryEntry(entry, request, projectMatch, tokens);
      return { entry, score: scored.score, reasons: scored.reasons };
    })
    .filter((item) => tokens.length === 0 || item.score > 0)
    .filter((item) => !requireMatch || item.reasons.some((reason) => reason.startsWith('query-match:')))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.entry.updatedAt - a.entry.updatedAt;
    });

  const selected: PackedMemoryItem[] = [];
  const writtenByEntryId = new Map<string, string>();
  const userConfirmedEntryIds = new Set<string>();
  const packedAtMs = Date.now();
  let usedChars = 0;
  let usedProjectChars = 0;
  for (const candidate of candidates) {
    if (selected.length >= maxItems) break;
    const useProjectBudget = projectTotalCharBudget !== undefined && candidate.entry.scope === 'project';
    const remainingBudget = useProjectBudget ? projectTotalCharBudget - usedProjectChars : totalCharBudget - usedChars;
    if (remainingBudget <= 0) {
      if (projectTotalCharBudget === undefined) break;
      continue;
    }
    const cap = Math.min(useProjectBudget ? (projectPerItemCharLimit ?? perItemCharLimit) : perItemCharLimit, remainingBudget);
    const safeContent = sanitizePackedMemoryText(candidate.entry.content);
    const packed = truncateForBudget(safeContent, cap);
    const item: PackedMemoryItem = {
      entryId: candidate.entry.id,
      title: candidate.entry.title,
      kind: candidate.entry.kind,
      scope: candidate.entry.scope,
      status: candidate.entry.status,
      score: candidate.score,
      scoreReasons: candidate.reasons,
      source: candidate.entry.source,
      evidence: candidate.entry.evidence,
      content: packed.content,
      originalChars: safeContent.length,
      packedChars: packed.content.length,
      truncated: packed.truncated,
    };
    if (candidate.entry.kind !== 'directive') {
      writtenByEntryId.set(candidate.entry.id, formatMemoryAgeLine(candidate.entry.updatedAt, packedAtMs));
    }
    if (isUserConfirmedActiveEntry(candidate.entry)) userConfirmedEntryIds.add(candidate.entry.id);
    selected.push(item);
    if (useProjectBudget) usedProjectChars += item.packedChars;
    else usedChars += item.packedChars;
  }

  const ordered = antiLostInMiddleOrder(selected);
  return {
    query,
    totalCandidates: candidates.length,
    selectedCount: ordered.length,
    totalChars: ordered.reduce((sum, item) => sum + item.packedChars, 0),
    budget: totalCharBudget + (usedProjectChars > 0 ? (projectTotalCharBudget ?? 0) : 0),
    items: ordered,
    block: renderPackedMemoryBlock(ordered, writtenByEntryId, userConfirmedEntryIds, request.backgroundGuidance !== false),
  };
}

export async function exportMemoryBundleV2(db?: MemoryEntryDatabase): Promise<MemoryExportV2Bundle> {
  const listed = await listUnifiedMemoryEntries(db);
  let indexContent: string | null;
  const indexPath = getMemoryIndexPath();
  try {
    indexContent = await fs.readFile(indexPath, 'utf-8');
  } catch {
    indexContent = null;
  }

  return {
    schemaVersion: 2,
    exportedAt: Date.now(),
    entries: listed.entries,
    index: {
      path: indexPath,
      content: indexContent,
    },
    evidenceManifest: listed.entries.map((entry) => ({
      entryId: entry.id,
      evidence: entry.evidence,
      source: entry.source,
    })),
    sourceCounts: listed.sourceCounts,
  };
}

export async function dryRunImportMemoryBundleV2(
  bundle: MemoryExportV2Bundle,
  db?: MemoryEntryDatabase,
): Promise<MemoryImportV2DryRunResult> {
  const existing = (await listUnifiedMemoryEntries(db)).entries;
  const existingById = new Map(existing.map((entry) => [entry.id, entry]));
  const seenIncoming = new Set<string>();
  const items: MemoryImportV2DryRunResult['items'] = [];

  for (const incoming of bundle.entries || []) {
    if (incoming.schemaVersion !== 2 || !incoming.id || !incoming.content) {
      items.push({
        entryId: incoming.id || '(missing-id)',
        status: 'skip',
        reason: 'invalid-entry',
        incomingTitle: incoming.title,
      });
      continue;
    }
    if (seenIncoming.has(incoming.id)) {
      items.push({
        entryId: incoming.id,
        status: 'skip',
        reason: 'duplicate-in-bundle',
        incomingTitle: incoming.title,
        sourceOfTruth: incoming.source.sourceOfTruth,
      });
      continue;
    }
    seenIncoming.add(incoming.id);

    const current = existingById.get(incoming.id) ?? lookupStoredEntry(db, incoming.id);
    if (current && memoryEntryFingerprint(incoming) === memoryEntryFingerprint(current)) {
      items.push({
        entryId: incoming.id,
        status: 'skip',
        reason: 'same-content',
        incomingTitle: incoming.title,
        existingTitle: current.title,
        sourceOfTruth: incoming.source.sourceOfTruth,
      });
      continue;
    }

    if (incoming.status === 'active' && incoming.scope === 'project' && !incoming.projectPath?.trim()) {
      items.push({
        entryId: incoming.id,
        status: 'skip',
        reason: 'invalid-entry',
        incomingTitle: incoming.title,
        sourceOfTruth: incoming.source.sourceOfTruth,
      });
      continue;
    }

    if (!current) {
      items.push({
        entryId: incoming.id,
        status: 'add',
        reason: 'new-entry',
        incomingTitle: incoming.title,
        sourceOfTruth: incoming.source.sourceOfTruth,
      });
      continue;
    }

    if (current.source.sourceOfTruth === 'light_file' && incoming.source.sourceOfTruth !== 'light_file') {
      items.push({
        entryId: incoming.id,
        status: 'conflict',
        reason: 'incoming-would-replace-light-source',
        incomingTitle: incoming.title,
        existingTitle: current.title,
        sourceOfTruth: incoming.source.sourceOfTruth,
      });
      continue;
    }

    items.push({
      entryId: incoming.id,
      status: 'update',
      reason: 'same-id-different-content',
      incomingTitle: incoming.title,
      existingTitle: current.title,
      sourceOfTruth: incoming.source.sourceOfTruth,
    });
  }

  return {
    schemaVersion: 2,
    incomingCount: bundle.entries?.length ?? 0,
    existingCount: existing.length,
    added: items.filter((item) => item.status === 'add').length,
    updated: items.filter((item) => item.status === 'update').length,
    conflicted: items.filter((item) => item.status === 'conflict').length,
    skipped: items.filter((item) => item.status === 'skip').length,
    items,
  };
}

function memoryRecordInputForImportedEntry(entry: MemoryEntry): Omit<MemoryRecord, 'id' | 'accessCount' | 'createdAt' | 'updatedAt'> {
  return {
    type: entry.kind === 'user' ? 'user_preference' : 'project_knowledge',
    category: categoryForMemoryEntryKind(entry.kind),
    content: entry.content,
    summary: entry.title || entry.summary,
    source: 'user_defined',
    projectPath: entry.projectPath ?? undefined,
    sessionId: entry.sessionId ?? undefined,
    confidence: entry.confidence,
    status: entry.status,
    deprecatedBy: entry.deprecatedBy,
    metadata: metadataForMemoryEntry(entry, entry.source.sourceOfTruth),
  };
}

function lookupStoredEntry(db: MemoryEntryDatabase | undefined, id: string): MemoryEntry | undefined {
  const record = db?.findMemoryByEntryId(id) ?? db?.findMemoryByEntryId(`db:${id}`);
  return record ? storedMemoryToEntry(record) : undefined;
}

async function findEntry(db: MemoryEntryDatabase, id: string): Promise<MemoryEntry | undefined> {
  const stored = lookupStoredEntry(db, id);
  if (stored?.source.sourceOfTruth === 'db_memory') return stored;
  return (await listMemoryFiles()).map(lightMemoryFileToEntry)
    .find((entry) => entry.id === (stored?.id ?? id)) ?? stored;
}

function stripConfirmedDraftTitleSuffix(title: string): string {
  return title.replace(/\s*（init-memory\s*草稿）\s*$/i, '').replace(/\s*\(init-memory\s+draft\)\s*$/i, '').trim() || title;
}

function buildUpdatedMemoryEntry(current: MemoryEntry, request: MemoryEntryUpdateRequest): MemoryEntry {
  const status = normalizeEntryStatus(request.status, current.status);
  const approvingCandidate = current.status === 'candidate' && status === 'active';
  const title = request.title !== undefined
    ? compactText(request.title, 120) || current.title
    : approvingCandidate ? stripConfirmedDraftTitleSuffix(current.title) : current.title;
  const content = request.content !== undefined ? request.content.trim() || current.content : current.content;
  const summary = request.summary !== undefined ? compactText(request.summary, 180) || compactText(content, 180) : current.summary;
  const kind = normalizeEntryKind(request.kind, current.kind);
  return {
    ...current,
    status,
    deprecatedBy: request.status === 'active' ? null : request.deprecatedBy !== undefined ? request.deprecatedBy : current.deprecatedBy,
    kind,
    scope: normalizeEntryScope(request.scope, current.scope),
    projectPath: request.projectPath !== undefined ? request.projectPath?.trim() || null : current.projectPath,
    title,
    summary,
    content,
    updatedAt: Date.now(),
  };
}

export async function updateMemoryEntry(
  db: MemoryEntryDatabase,
  request: MemoryEntryUpdateRequest,
  options: { journal?: MemoryChangeJournalContext } = {},
): Promise<MemoryEntryUpdateResult> {
  const current = await findEntry(db, request.entryId);
  if (!current) throw new Error(`Memory entry not found: ${request.entryId}`);

  const next = buildUpdatedMemoryEntry(current, request);
  if (next.status === 'active' && next.scope === 'project' && !next.projectPath?.trim()) {
    throw new Error('MEMORY_PROJECT_BINDING_REQUIRED');
  }
  if (current.source.sourceOfTruth === 'light_file') {
    const filename = current.source.filePath || memoryEntryFilenameForId(current.id);
    // The automatic-writer guard compares this provenance with the next writer: a status change keeps it,
    // a user edit of an automatic writer's text drops it (sourceAfterEntryUpdate), nothing restamps it.
    const onDisk = await readMemoryFile(filename);
    const file = await writeLightMemoryFile({
      filename,
      name: guardEntryText(next.title),
      description: guardEntryText(next.summary),
      type: lightTypeForMemoryEntryKind(next.kind),
      content: guardEntryText(next.content),
      entryId: next.id,
      status: next.status,
      deprecatedBy: next.deprecatedBy,
      supersedes: current.supersedes,
      source: sourceAfterEntryUpdate(onDisk ? onDisk.source : current.source.kind, current, request),
      schemaVersion: next.schemaVersion,
      scope: next.scope,
      projectPath: next.projectPath,
      sessionId: next.sessionId,
      importProvenance: next.source.importProvenance,
    });
    const archived = current.status === 'candidate' && file.status === 'active'
      ? await archiveSupersededManualMemory(file)
      : null;
    await rebuildLightMemoryIndex();
    const mirrorRebuild = await rebuildMemoryMirrorFromLightFiles(db, {
      journal: options.journal,
      journalFilenames: archived ? [file.filename, archived.filename] : [file.filename],
    });
    return {
      entry: {
        ...lightMemoryFileToEntry(file),
        evidence: current.evidence,
        projectPath: next.projectPath,
        sessionId: next.sessionId,
        confidence: current.confidence,
        createdAt: current.createdAt,
      },
      mirrorRebuild,
    };
  }

  const record = db.findMemoryByEntryId(current.id)
    ?? (current.source.memoryId ? db.findMemoryByEntryId(`db:${current.source.memoryId}`) : null);
  if (!record) throw new Error(`Memory record not found for entry: ${request.entryId}`);
  const updated = db.updateMemory(record.id, {
    category: categoryForMemoryEntryKind(next.kind),
    content: next.content,
    summary: next.title || next.summary,
    confidence: next.confidence,
    projectPath: next.projectPath ?? undefined,
    status: next.status,
    deprecatedBy: next.deprecatedBy,
    metadata: {
      ...record.metadata,
      ...metadataForMemoryEntry({
        ...next,
        source: {
          ...next.source,
          sourceOfTruth: 'db_memory',
          memoryId: record.id,
        },
      }, 'db_memory'),
    },
  }, options.journal);
  if (!updated) throw new Error(`Memory record update failed: ${record.id}`);

  return {
    entry: storedMemoryToEntry(updated),
  };
}

export async function deleteMemoryEntry(
  db: MemoryEntryDatabase,
  request: MemoryEntryDeleteRequest,
  options: { journal?: MemoryChangeJournalContext } = {},
): Promise<MemoryEntryDeleteResult> {
  const current = await findEntry(db, request.entryId);
  if (!current) return { deleted: false };
  const archived = await updateMemoryEntry(db, {
    entryId: request.entryId,
    status: 'archived',
    deprecatedBy: null,
  }, { journal: options.journal });
  return {
    // Backward-compatible field name: removed from active recall, retained on disk/DB.
    deleted: archived.entry.status === 'archived',
    sourceOfTruth: current.source.sourceOfTruth,
    mirrorRebuild: archived.mirrorRebuild,
  };
}

async function writeImportedLightEntry(entry: MemoryEntry): Promise<string> {
  const file = await writeLightMemoryFile({
    filename: entry.source.filePath || memoryEntryFilenameForId(entry.id),
    name: guardEntryText(entry.title),
    description: guardEntryText(entry.summary),
    type: lightTypeForMemoryEntryKind(entry.kind),
    content: guardEntryText(entry.content),
    entryId: entry.id,
    status: entry.status,
    deprecatedBy: entry.deprecatedBy,
    source: entry.source.kind,
    schemaVersion: entry.schemaVersion,
    scope: entry.scope,
    projectPath: entry.projectPath,
    sessionId: entry.sessionId,
    importProvenance: entry.source.importProvenance,
  });
  return file.filename;
}

export async function applyImportMemoryBundleV2(
  bundle: MemoryExportV2Bundle,
  db: MemoryEntryDatabase,
  options: { allowConflicts?: boolean } = {},
): Promise<MemoryImportV2ApplyResult> {
  const dryRun = await dryRunImportMemoryBundleV2(bundle, db);
  const incomingById = new Map((bundle.entries || []).map((entry) => [entry.id, entry]));
  const canApply = (diff: MemoryImportV2DryRunResult['items'][number]) => diff.status === 'add'
    || diff.status === 'update'
    || (diff.status === 'conflict' && options.allowConflicts);
  const writtenFiles: string[] = [];
  let applied = 0;
  let created = 0;
  let updatedApplied = 0;
  let skippedApply = 0;
  let lightChanged = false;

  for (const diff of dryRun.items) {
    const entry = incomingById.get(diff.entryId);
    if (!entry || !canApply(diff)) {
      skippedApply++;
      continue;
    }

    if (entry.source.sourceOfTruth === 'light_file') {
      const filename = await writeImportedLightEntry(entry);
      writtenFiles.push(filename);
      lightChanged = true;
    } else {
      const existing = db.findMemoryByEntryId(entry.id) ?? db.findMemoryByEntryId(`db:${entry.id}`);
      if (existing) {
        db.updateMemory(existing.id, {
          category: categoryForMemoryEntryKind(entry.kind),
          content: entry.content,
          summary: entry.title || entry.summary,
          confidence: entry.confidence,
          projectPath: entry.projectPath ?? undefined,
          status: entry.status,
          deprecatedBy: entry.deprecatedBy,
          metadata: {
            ...existing.metadata,
            ...metadataForMemoryEntry(entry, entry.source.sourceOfTruth),
          },
        }, { actor: 'import' });
      } else {
        db.createMemory(memoryRecordInputForImportedEntry(entry), { actor: 'import' });
      }
    }

    applied++;
    if (diff.status === 'add') created++;
    else updatedApplied++;
  }

  const mirrorRebuild = lightChanged
    ? await rebuildMemoryMirrorFromLightFiles(db, { journal: { actor: 'import' } })
    : undefined;
  if (lightChanged) {
    await rebuildLightMemoryIndex();
  }

  return {
    ...dryRun,
    applied,
    created,
    updatedApplied,
    skippedApply,
    writtenFiles,
    mirrorRebuild,
  };
}
