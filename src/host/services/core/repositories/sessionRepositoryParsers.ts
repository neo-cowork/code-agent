// ============================================================================
// SessionRepository parsers — SQL 片段 / JSON 解析 / row-mapper（零行为改动）
// 从 SessionRepository.ts 拆出；SessionRepository 各方法 import 使用。
// ============================================================================

import type { Session, SessionStatus, TokenUsage, Message, ModelProvider, ToolCall } from '../../../../shared/contract';
import type BetterSqlite3 from 'better-sqlite3';
import { normalizeAgentEngineSession } from '../../../../shared/contract/agentEngine';
import { collectAttachmentPersistenceMetrics, sanitizeAttachmentsForPersistence, stripInlineAttachmentBlocks } from '../../../../shared/utils/messageAttachments';
import { extractArtifacts } from '../../../agent/artifactExtractor';
import { createLogger } from '../../infra/logger';
import { generateFallbackShortDescription } from '../../../model/providers/shared';
import type { StoredSession } from '../../../protocol/types';

const logger = createLogger('SessionRepositoryParsers');

type SQLiteRow = Record<string, unknown>;

export function activeMessageWhere(alias = 'm'): string {
  return `COALESCE(${alias}.visibility, 'active') = 'active'`;
}

/**
 * Read the active turn author, with the owning session user as the legacy
 * fallback for clients that do not persist messages.author_user_id yet.
 */
export function getLatestUserAuthorId(
  db: BetterSqlite3.Database,
  sessionId: string,
): string | null {
  const row = db.prepare(`
    SELECT COALESCE(m.author_user_id, s.user_id) AS author_user_id
    FROM sessions s
    LEFT JOIN messages m
      ON m.session_id = s.id
      AND m.role = 'user'
      AND ${activeMessageWhere('m')}
    WHERE s.id = ?
    ORDER BY m.timestamp DESC, m.rowid DESC
    LIMIT 1
  `).get(sessionId) as SQLiteRow | undefined;
  return typeof row?.author_user_id === 'string' && row.author_user_id.trim()
    ? row.author_user_id
    : null;
}

export function loopInternalMessageWhere(alias = 'm'): string {
  return `COALESCE(${alias}.content, '') NOT LIKE '%【循环模式 · 第%轮】%' AND COALESCE(${alias}.content, '') NOT LIKE '%[[LOOP_WAIT]]%'`;
}

export function visibleHistoryMessageWhere(alias = 'm'): string {
  return `${activeMessageWhere(alias)} AND COALESCE(${alias}.is_meta, 0) = 0 AND ${loopInternalMessageWhere(alias)}`;
}

export function normalizeStoredTimestamp(
  value: number | string | undefined,
  fallback: number,
): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * 入库 choke point：保证没有 schema stepLabel 的 ToolCall 都有 shortDescription（产品
 * 视角语义短句）。任何上游路径——messageProcessor / TaskManager.turnState 重构造 /
 * web mode persist / subagent 透传——丢字段时这里统一兜底，避免 UI 看到 stale 旧消息时
 * fallback 到机械拼接；有 stepLabel 的工具由 renderer i18n 负责，不生成英文机械文案。
 */
export function ensureToolCallShortDescription(toolCalls: ToolCall[] | undefined): ToolCall[] | undefined {
  if (!toolCalls) return toolCalls;
  return toolCalls.map((tc) => ({
    ...tc,
    shortDescription: tc.shortDescription
      ?? (tc.stepLabel ? undefined : generateFallbackShortDescription(tc.name, tc.arguments ?? {})),
  }));
}

export function buildAttachmentMetadata(attachments: Message['attachments']): Message['attachments'] | undefined {
  const sanitized = sanitizeAttachmentsForPersistence(attachments);
  const metrics = collectAttachmentPersistenceMetrics(attachments, sanitized);
  if (metrics.strippedDataUrlCount > 0 || metrics.persistedDataUrlChars > 0) {
    logger.debug('Attachment persistence media profile', metrics);
  }
  return sanitized;
}

export function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return 'null';
  }
}

export function parseStoredJson<T>(value: unknown): T | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(value) as unknown as T;
  } catch {
    return undefined;
  }
}

export function parseJsonArray(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 路由决策随消息落库：Message.modelDecision 存进 messages.metadata.modelDecision（无新列/迁移），
 * 与其他 metadata key 合并而不覆盖；既有决策在后续只改 metadata 的更新里保留（existingJson）。
 */
export function serializeMessageMetadata(
  metadata: Message['metadata'] | null | undefined,
  modelDecision: Message['modelDecision'] | undefined,
  existingJson?: unknown,
): string | null {
  const { modelDecision: storedDecision, ...storedRest } = parseStoredJson<Record<string, unknown>>(existingJson) ?? {};
  const base = metadata === undefined
    ? (Object.keys(storedRest).length > 0 ? storedRest : undefined)
    : metadata?.taskOutcome
      ? { ...storedRest, ...metadata }
      : metadata;
  const decision = modelDecision ?? storedDecision;
  if (!base && !decision) return null;
  return JSON.stringify(decision ? { ...base, modelDecision: decision } : base);
}

function splitStoredMessageMetadata(raw: unknown): Pick<Message, 'metadata' | 'modelDecision'> {
  const parsed = parseStoredJson<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== 'object' || !('modelDecision' in parsed)) {
    return { metadata: parsed as Message['metadata'] };
  }
  const { modelDecision, ...rest } = parsed;
  return {
    metadata: Object.keys(rest).length > 0 ? (rest as Message['metadata']) : undefined,
    ...(modelDecision && typeof modelDecision === 'object' ? { modelDecision: modelDecision as Message['modelDecision'] } : {}),
  };
}

export function rowToMessage(row: SQLiteRow): Message {
  const content = stripInlineAttachmentBlocks((row.content as string) || '');
  const artifacts = row.role === 'assistant' ? extractArtifacts(content) : [];
  return {
    id: row.id as string,
    role: row.role as Message['role'],
    content,
    timestamp: row.timestamp as number,
    visibility: (row.visibility as Message['visibility']) || 'active',
    hiddenByRewindId: (row.hidden_by_rewind_id as string) || undefined,
    hiddenAt: (row.hidden_at as number) || undefined,
    toolCalls: parseStoredJson<Message['toolCalls']>(row.tool_calls),
    toolResults: parseStoredJson<Message['toolResults']>(row.tool_results),
    responsesOutput: parseStoredJson<Message['responsesOutput']>(row.responses_output),
    attachments: sanitizeAttachmentsForPersistence(parseStoredJson<Message['attachments']>(row.attachments)),
    thinking: (row.thinking as string) || undefined,
    effortLevel: (row.effort_level as Message['effortLevel']) || undefined,
    contentParts: parseStoredJson<Message['contentParts']>(row.content_parts),
    ...splitStoredMessageMetadata(row.metadata),
    ...(row.is_meta ? { isMeta: true } : {}),
    compaction: parseStoredJson<Message['compaction']>(row.compaction),
    ...(artifacts.length > 0 ? { artifacts } : {}),
  };
}

export function rowToSession(row: SQLiteRow): StoredSession {
  let lastTokenUsage: TokenUsage | undefined;
  if (row.last_token_usage) {
    try {
      lastTokenUsage = parseStoredJson<TokenUsage>(row.last_token_usage);
    } catch (err: unknown) {
      logger.warn('[DB] Failed to parse last_token_usage JSON:', err instanceof Error ? err.message : String(err));
    }
  }

  let workbenchProvenance: Session['workbenchProvenance'] | undefined;
  if (row.workbench_provenance) {
    try {
      workbenchProvenance = JSON.parse(row.workbench_provenance as string) as Session['workbenchProvenance'];
    } catch (err: unknown) {
      logger.warn('[DB] Failed to parse workbench_provenance JSON:', err instanceof Error ? err.message : String(err));
    }
  }

  let origin: Session['origin'] | undefined;
  if (row.origin) {
    const parsedOrigin = parseJsonObject(row.origin);
    if (typeof parsedOrigin.kind === 'string') {
      const metadata = parsedOrigin.metadata && typeof parsedOrigin.metadata === 'object' && !Array.isArray(parsedOrigin.metadata) ? (parsedOrigin.metadata as Record<string, unknown>) : undefined;
      origin = {
        kind: parsedOrigin.kind as NonNullable<Session['origin']>['kind'],
        id: typeof parsedOrigin.id === 'string' ? parsedOrigin.id : undefined,
        name: typeof parsedOrigin.name === 'string' ? parsedOrigin.name : undefined,
        metadata
      };
    }
  }

  const engine = row.agent_engine ? normalizeAgentEngineSession(parseJsonObject(row.agent_engine)) : normalizeAgentEngineSession(null);

  const isArchived = row.status === 'archived';
  const isDeleted = Boolean(row.is_deleted);

  return {
    id: row.id as string,
    userId: row.user_id == null ? null : String(row.user_id),
    title: row.title as string,
    modelConfig: {
      provider: row.model_provider as ModelProvider,
      model: row.model_name as string
    },
	    workingDirectory: row.working_directory as string | undefined,
	    type: (row.session_type as Session['type']) || 'chat',
	    origin,
	    metadata: parseStoredJson<Session['metadata']>(row.metadata),
	    parentSessionId: row.parent_session_id as string | undefined,
    sourceRunId: row.source_run_id as string | undefined,
    engine,
    memoryMode: row.memory_mode === 'off' ? 'off' : 'auto',
    suppressedMemoryEntryIds: parseJsonArray(row.suppressed_memory_entry_ids),
    readOnly: Boolean(row.read_only),
    retryOfSessionId: row.retry_of_session_id as string | undefined,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    messageCount: (row.message_count as number) || 0,
    turnCount: (row.turn_count as number) || 0,
    workspace: row.workspace as string | undefined,
    workbenchProvenance,
    status: (row.status as SessionStatus) || 'idle',
    lastTokenUsage,
    isArchived,
    archivedAt: isArchived ? (row.updated_at as number) : undefined,
    isDeleted,
    gitBranch: row.git_branch as string | undefined,
    executionMode: row.execution_mode === 'worktree' ? 'worktree' : 'local',
    projectId: (row.project_id as string) || undefined
  };
}

/**
 * Bound-query the newest eligible conversational turns (user/assistant, active,
 * non-meta, non-automation, non-compacted, non-blank) directly in SQLite and
 * return them in chronological order (timestamp ASC, rowid ASC).
 */
export function readRecentConversationalMessages(
  db: BetterSqlite3.Database,
  sessionId: string,
  limit: number,
): Message[] {
  const safeLimit = Math.floor(limit);
  if (!Number.isFinite(safeLimit) || safeLimit <= 0) return [];
  const rows = db.prepare(`
    SELECT * FROM messages
    WHERE session_id = ?
      AND role IN ('user', 'assistant')
      AND ${activeMessageWhere('messages')}
      AND COALESCE(is_meta, 0) = 0
      AND (compaction IS NULL OR TRIM(compaction) = '' OR TRIM(compaction) = 'null')
      AND LENGTH(TRIM(COALESCE(content, ''), ' ' || char(9) || char(10) || char(13))) > 0
      AND (
        metadata IS NULL
        OR NOT json_valid(metadata)
        OR (
          COALESCE(json_extract(metadata, '$.source'), '') != 'automation'
          AND (json_extract(metadata, '$.automation') IS NULL OR json_extract(metadata, '$.automation') = 0 OR json_extract(metadata, '$.automation') = '')
          AND COALESCE(json_extract(metadata, '$.isMeta'), 0) != 1
          AND (json_extract(metadata, '$.compacted') IS NULL OR json_extract(metadata, '$.compacted') = 0 OR json_extract(metadata, '$.compacted') = '')
        )
      )
    ORDER BY timestamp DESC, rowid DESC
    LIMIT ?
  `).all(sessionId, safeLimit) as SQLiteRow[];
  return rows.reverse().map((row) => rowToMessage(row));
}
