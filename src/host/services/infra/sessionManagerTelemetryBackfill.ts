import type { Message } from '../../../shared/contract';
import { getDatabase } from '../core';
import { createLogger } from './logger';
import { findMissingTelemetryPromptRows, normalizeLoadedSessionMessages } from './sessionManagerNormalization';

interface TelemetryUserPromptRow {
  id: string;
  user_prompt: string;
  start_time: number | string;
  turn_source?: string | null;
}

interface ExistingUserMessageRow {
  content: string;
  timestamp?: number | string;
  is_meta?: number | boolean;
  isMeta?: boolean;
  metadata?: string | null;
}

interface AssistantToolCallsRow {
  tool_calls?: string | null;
}

interface TelemetryDelegationToolCallRow {
  arguments?: string | null;
  actual_arguments?: string | null;
}

const DELEGATION_TOOL_NAMES = new Set(['delegate_task', 'spawn_task', 'steer_task']);

const logger = createLogger('SessionManager');

function hasInternalMessageMetadata(raw: unknown): boolean {
  if (!raw) return false;
  let parsed: Record<string, unknown> | undefined;
  if (typeof raw === 'string') {
    try {
      const candidate: unknown = JSON.parse(raw);
      if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>;
    } catch {
      return false;
    }
  } else if (typeof raw === 'object') {
    parsed = raw as Record<string, unknown>;
  }
  if (!parsed) return false;
  return Boolean(parsed.relayedInput || parsed.memberInput || parsed.runtimeSteer || parsed.automation);
}

function collectDelegatedPromptFromArgs(args: unknown, out: string[]): void {
  if (!args) return;
  if (typeof args === 'string') {
    try {
      const parsed: unknown = JSON.parse(args);
      collectDelegatedPromptFromArgs(parsed, out);
      return;
    } catch {
      // Truncated JSON from telemetry_tool_calls.arguments: extract string prefix for prefix matching
      const match = /"(?:prompt|instruction)"\s*:\s*"((?:\\.|[^"\\])*)/u.exec(args);
      if (match?.[1]) {
        try {
          const decoded = JSON.parse(`"${match[1]}"`) as string;
          if (decoded.trim()) out.push(`${decoded.trim()}...[truncated]`);
        } catch {
          const unescaped = match[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
          if (unescaped) out.push(`${unescaped}...[truncated]`);
        }
      }
      return;
    }
  }
  if (typeof args !== 'object') return;
  const record = args as Record<string, unknown>;
  if (typeof record.prompt === 'string' && record.prompt.trim()) out.push(record.prompt);
  if (typeof record.instruction === 'string' && record.instruction.trim()) out.push(record.instruction);
}

function collectLegacyDelegatedPrompts(
  rawDb: NonNullable<ReturnType<ReturnType<typeof getDatabase>['getDb']>>,
  sessionId: string,
  authoritativeMessages?: readonly Message[],
): string[] {
  const prompts: string[] = [];

  for (const message of authoritativeMessages ?? []) {
    if (message.role !== 'assistant' || !Array.isArray(message.toolCalls)) continue;
    for (const call of message.toolCalls) {
      if (DELEGATION_TOOL_NAMES.has(call.name)) {
        collectDelegatedPromptFromArgs(call.arguments, prompts);
      }
    }
  }

  try {
    const assistantRows = rawDb.prepare(`
      SELECT tool_calls
      FROM messages
      WHERE session_id = ? AND role = 'assistant' AND tool_calls IS NOT NULL
    `).all(sessionId) as AssistantToolCallsRow[];
    for (const row of assistantRows) {
      if (typeof row.tool_calls !== 'string' || !row.tool_calls.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(row.tool_calls);
        if (!Array.isArray(parsed)) continue;
        for (const call of parsed) {
          if (!call || typeof call !== 'object') continue;
          const record = call as { name?: unknown; arguments?: unknown };
          if (typeof record.name === 'string' && DELEGATION_TOOL_NAMES.has(record.name)) {
            collectDelegatedPromptFromArgs(record.arguments, prompts);
          }
        }
      } catch {
        // ignore malformed tool_calls JSON
      }
    }
  } catch {
    // ignore if messages.tool_calls is unavailable in minimal test doubles
  }

  try {
    const telemetryToolRows = rawDb.prepare(`
      SELECT arguments, actual_arguments
      FROM telemetry_tool_calls
      WHERE session_id = ?
        AND name IN ('delegate_task', 'spawn_task', 'steer_task')
    `).all(sessionId) as TelemetryDelegationToolCallRow[];
    for (const row of telemetryToolRows) {
      if (typeof row.arguments === 'string') collectDelegatedPromptFromArgs(row.arguments, prompts);
      if (typeof row.actual_arguments === 'string') collectDelegatedPromptFromArgs(row.actual_arguments, prompts);
    }
  } catch {
    // ignore if telemetry_tool_calls table is absent in legacy/mock DB
  }

  try {
    const rawPayloadRows = rawDb.prepare(`
      SELECT p.content
      FROM telemetry_raw_payloads p
      INNER JOIN telemetry_tool_calls tc
        ON tc.id = p.ref_id
      WHERE p.session_id = ?
        AND p.ref_kind = 'tool_call'
        AND p.field IN ('arguments', 'actual_arguments')
        AND tc.name IN ('delegate_task', 'spawn_task', 'steer_task')
    `).all(sessionId) as Array<{ content?: string | null }>;
    for (const row of rawPayloadRows) {
      if (typeof row.content === 'string') collectDelegatedPromptFromArgs(row.content, prompts);
    }
  } catch {
    // ignore if telemetry_raw_payloads table is absent in legacy/mock DB
  }

  return prompts;
}

export function backfillMissingTelemetryUserPrompts(
  sessionId: string,
  authoritativeMessages?: readonly Message[],
): number {
  const db = getDatabase();
  const rawDb = db.getDb();
  if (!rawDb) return 0;

  try {
    const telemetryRows = rawDb.prepare(`
      SELECT id, user_prompt, start_time, turn_source
      FROM telemetry_turns
      WHERE session_id = ?
        AND COALESCE(turn_type, 'user') = 'user'
        AND (turn_source IS NULL OR TRIM(turn_source) = '' OR turn_source = 'user')
        AND user_prompt IS NOT NULL
        AND TRIM(user_prompt) != ''
      ORDER BY start_time ASC, turn_number ASC, id ASC
    `).all(sessionId) as TelemetryUserPromptRow[];
    if (telemetryRows.length === 0) return 0;

    const dbUserRows = rawDb.prepare(`
      SELECT content, timestamp, is_meta, metadata
      FROM messages
      WHERE session_id = ? AND role = 'user'
    `).all(sessionId) as ExistingUserMessageRow[];
    const mappedDbRows = dbUserRows.map((row) => ({
      content: row.content,
      timestamp: row.timestamp,
      isMeta: Boolean(row.is_meta || row.isMeta || hasInternalMessageMetadata(row.metadata)),
    }));
    const existingRows = authoritativeMessages
      ? [
          ...authoritativeMessages
            .filter((message) => message.role === 'user')
            .map((message) => ({
              content: message.content,
              timestamp: message.timestamp,
              isMeta: Boolean(message.isMeta || hasInternalMessageMetadata(message.metadata)),
            })),
          ...mappedDbRows.filter((row) => row.isMeta),
        ]
      : mappedDbRows;
    const hasLegacyNullTurnSource = telemetryRows.some((row) => !row.turn_source?.trim());
    const delegatedPrompts = hasLegacyNullTurnSource
      ? collectLegacyDelegatedPrompts(rawDb, sessionId, authoritativeMessages)
      : [];
    const missingTelemetryRows = findMissingTelemetryPromptRows(telemetryRows, existingRows, {
      delegatedPrompts,
    });

    for (const row of missingTelemetryRows) {
      const timestamp = Number(row.start_time);
      db.addMessage(
        sessionId,
        {
          id: `telemetry-user-${row.id}`,
          role: 'user',
          content: row.user_prompt,
          metadata: { telemetryRecovered: true },
          timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        },
        { skipTimestampUpdate: true },
      );
    }

    if (missingTelemetryRows.length > 0) {
      db.reconcileMessageProjectionOrder(
        sessionId,
        'SessionManager telemetry backfill chronological reconciliation',
      );
      logger.info('Backfilled missing user prompts from telemetry', {
        sessionId,
        inserted: missingTelemetryRows.length,
      });
    }
    return missingTelemetryRows.length;
  } catch (error) {
    logger.warn('Failed to backfill user prompts from telemetry', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

/**
 * 读取历史消息时对已落库的 R3 历史 telemetryRecovered 委派指令做规范化隐藏（标记 isMeta=true），
 * 仅在待返回消息包含非 meta 的 telemetry-user-* / telemetryRecovered 记录时才补充查询同会话上下文。
 */
export function normalizePersistedSessionMessages(
  sessionId: string,
  messages: Message[],
): Message[] {
  const hasCandidate = messages.some(
    (message) => message.role === 'user'
      && !message.isMeta
      && (message.metadata?.telemetryRecovered === true || message.id.startsWith('telemetry-user-')),
  );
  if (!hasCandidate) return messages;

  const db = getDatabase();
  const rawDb = db.getDb?.();
  if (!rawDb) {
    return normalizeLoadedSessionMessages(messages);
  }

  const metaPrompts: string[] = [];
  const delegatedPrompts = collectLegacyDelegatedPrompts(rawDb, sessionId, messages);
  const nonUserTurnIds = new Set<string>();

  try {
    const dbUserRows = rawDb.prepare(`
      SELECT content, is_meta, metadata
      FROM messages
      WHERE session_id = ? AND role = 'user'
    `).all(sessionId) as ExistingUserMessageRow[];
    for (const row of dbUserRows) {
      if (row.is_meta || row.isMeta || hasInternalMessageMetadata(row.metadata)) {
        if (typeof row.content === 'string' && row.content.trim()) {
          metaPrompts.push(row.content);
        }
      }
    }
  } catch {
    // ignore if messages query is unavailable in minimal test doubles
  }

  try {
    const nonUserRows = rawDb.prepare(`
      SELECT id
      FROM telemetry_turns
      WHERE session_id = ?
        AND (
          COALESCE(turn_type, 'user') != 'user'
          OR (turn_source IS NOT NULL AND TRIM(turn_source) != '' AND LOWER(TRIM(turn_source)) != 'user')
        )
    `).all(sessionId) as Array<{ id?: string | null }>;
    for (const row of nonUserRows) {
      if (typeof row.id === 'string' && row.id.trim()) {
        nonUserTurnIds.add(row.id.trim());
      }
    }
  } catch {
    // ignore if telemetry_turns is unavailable in legacy/mock DB
  }

  return normalizeLoadedSessionMessages(messages, {
    metaPrompts,
    delegatedPrompts,
    nonUserTurnIds,
  });
}
