import type { Message } from '../../../shared/contract';
import { getDatabase } from '../core';
import { createLogger } from './logger';
import { findMissingTelemetryPromptRows } from './sessionManagerNormalization';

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
    const missingTelemetryRows = findMissingTelemetryPromptRows(telemetryRows, existingRows);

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
