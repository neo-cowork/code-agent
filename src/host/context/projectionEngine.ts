// ============================================================================
// ProjectionEngine — Generates API view by projecting transcript through state
// ============================================================================
// Design principle: "projection over mutation"
// - Takes an immutable transcript and a CompressionState
// - Returns a new array representing the API view — original is NEVER mutated
// - Projection order: collapses → snips → microcompacts → budgets (pass-through)
// ============================================================================

import { CompressionState, type CollapsedSpan } from './compressionState';
import { compactText } from './layers/microcompact';

export interface ProjectableMessage {
  id: string;
  sourceMessageId?: string;
  role: string;
  content: string;
  [key: string]: unknown;
}

function stripToolProtocolFields(message: ProjectableMessage): ProjectableMessage {
  const cleanMessage = { ...message };
  delete cleanMessage.toolCalls;
  delete cleanMessage.toolCallId;
  return cleanMessage;
}

export class ProjectionEngine {
  /**
   * Pure function: projects transcript through compression state.
   * Original transcript is not mutated.
   */
  projectMessages(
    transcript: ProjectableMessage[],
    state: CompressionState,
    protectedMessageIds?: ReadonlySet<string>,
  ): ProjectableMessage[] {
    if (transcript.length === 0) return [];

    const snapshot = state.getSnapshot();

    // Build a set of all collapsed message IDs for fast lookup,
    // and a map from first-message-id → span for replacement.
    const collapsedFirstIds = new Map<string, CollapsedSpan>();
    const collapsedOtherIds = new Set<string>();

    for (const span of snapshot.collapsedSpans) {
      if (span.messageIds.length === 0) continue;
      const [first, ...rest] = span.messageIds;
      collapsedFirstIds.set(first, span);
      for (const id of rest) {
        collapsedOtherIds.add(id);
      }
    }

    const autocompactTargetIds = new Set<string>();
    for (const commit of state.getCommitsByLayer('autocompact')) {
      for (const id of commit.targetMessageIds) {
        autocompactTargetIds.add(id);
      }
    }

    const result: ProjectableMessage[] = [];

    for (const msg of transcript) {
      const projectionId = msg.sourceMessageId ?? msg.id;

      // --- Apply collapses ---
      if (collapsedOtherIds.has(projectionId)) {
        // Non-first messages of a span are removed
        continue;
      }

      const collapsedSpan = collapsedFirstIds.get(projectionId);
      if (collapsedSpan) {
        const summaryMsg: ProjectableMessage = {
          ...stripToolProtocolFields(msg),
          role: 'system',
          content: `[collapsed: ${collapsedSpan.messageIds.length} turns] ${collapsedSpan.summary}`,
        };
        result.push(summaryMsg);
        continue;
      }

      // --- Apply snips ---
      if (snapshot.snippedIds.has(projectionId)) {
        result.push({
          ...msg,
          content: '[snipped: message compressed]',
        });
        continue;
      }

      // --- Re-apply microcompacts ---
      if (
        snapshot.microcompactedIds.has(projectionId)
        && !autocompactTargetIds.has(projectionId)
        && !protectedMessageIds?.has(msg.id)
        && !protectedMessageIds?.has(projectionId)
      ) {
        result.push({
          ...msg,
          content: compactText(msg.content),
        });
        continue;
      }

      // --- Budgeted results: pass-through (already truncated at commit time) ---
      // No transformation needed — the truncated content is already in the transcript.

      result.push(msg);
    }

    return result;
  }
}
