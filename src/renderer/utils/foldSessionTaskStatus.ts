import type { ToolCall } from '@shared/contract';
import type { TraceNode } from '@shared/contract/trace';
import { readSessionTask } from './sessionTaskPresentation';

function statusPayloadKey(
  name: string | undefined,
  succeeded: boolean,
  hasOutput: boolean,
  metadata: Record<string, unknown> | undefined,
): string | null {
  if (name !== 'task_status' || !succeeded || !hasOutput) return null;
  const payload = readSessionTask(metadata);
  return payload?.outcome === 'status' ? JSON.stringify(payload) : null;
}

/** Presentation only: preserve the original calls and their model-visible results. */
export function foldSessionTaskStatus(toolCalls: readonly ToolCall[]): {
  toolCall: ToolCall;
  count: number;
}[] {
  const groups: { toolCall: ToolCall; count: number }[] = [];
  let activeKey: string | null = null;
  let activeAnchor: { toolCall: ToolCall; count: number } | null = null;
  for (const toolCall of toolCalls) {
    if (toolCall.name !== 'task_status') {
      groups.push({ toolCall, count: 1 });
      continue;
    }
    const key = statusPayloadKey(
      toolCall.name,
      toolCall.result?.success === true,
      toolCall.result?.output !== undefined,
      toolCall.result?.metadata,
    );
    if (key !== null && key === activeKey && activeAnchor !== null) {
      activeAnchor.count += 1;
    } else {
      const entry = { toolCall, count: 1 };
      groups.push(entry);
      activeKey = key;
      activeAnchor = key !== null ? entry : null;
    }
  }
  return groups;
}

/**
 * Turn-level unchanged `task_status` poll folding (presentation only).
 * Later identical successful `outcome === 'status'` polls fold into the first
 * anchor `task_status` in the same turn across intervening prose, thinking,
 * and other tools; any changed payload or failed/unfinished/invalid/non-status
 * `task_status` resets the anchor.
 */
export function foldTurnSessionTaskStatus(nodes: readonly TraceNode[]): {
  absorbedNodeIds: ReadonlySet<string>;
  countsByCallId: ReadonlyMap<string, number>;
} {
  const absorbedNodeIds = new Set<string>();
  const countsByCallId = new Map<string, number>();
  let activeKey: string | null = null;
  let activeAnchorCallId: string | null = null;
  for (const node of nodes) {
    if (node.type !== 'tool_call' || node.toolCall?.name !== 'task_status') {
      continue;
    }
    const tc = node.toolCall;
    const key = statusPayloadKey(
      tc.name,
      tc.success !== false,
      tc.result !== undefined,
      tc.metadata,
    );
    if (key !== null && key === activeKey && activeAnchorCallId !== null) {
      absorbedNodeIds.add(node.id);
      countsByCallId.set(activeAnchorCallId, (countsByCallId.get(activeAnchorCallId) ?? 1) + 1);
    } else {
      activeKey = key;
      activeAnchorCallId = key !== null ? tc.id : null;
      if (key !== null) {
        countsByCallId.set(tc.id, 1);
      }
    }
  }
  return { absorbedNodeIds, countsByCallId };
}
