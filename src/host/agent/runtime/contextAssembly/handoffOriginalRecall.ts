import type { CompactionSource, ToolDefinition } from '../../../../shared/contract';
import { CORE_TOOLS, DEFERRED_TOOLS_META } from '../../../services/toolSearch/deferredTools';
import { getProtocolToolSchemas } from '../../../tools/protocolToolRegistration';
import { isToolAvailable } from '../../../tools/modules/network/toolAvailability';
import { filterToolDefinitionsByWorkbenchScope } from '../../../tools/workbenchToolScope';
import { filterToolDefinitionsByStrictSkillBoundary } from '../../../tools/skillBoundaryScope';
import { filterToolsByRunPolicy } from '../toolRunPolicy';
import { isArtifactRepairMode } from './artifactRepairProjection';
import type { ContextAssemblyCtx } from './shared';

const AUTO_HANDOFF_PREFIX =
  '[Context Handoff] Another language model worked on this task and produced the following summary. Use this to build on the work already done.';

const AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE =
  ' If the summary lacks an exact path, error, number or command you need, you MUST search this session’s original messages before answering: use ToolSearch with query="select:EpisodicRecall", then call EpisodicRecall with session_scope="current" and relevant keywords.';

const TOOL_SEARCH_NAME = 'ToolSearch';
const EPISODIC_RECALL_NAME = 'EpisodicRecall';

/**
 * Evaluate whether the current run can actually discover/load and invoke
 * EpisodicRecall via ToolSearch when delivering an auto-compaction handoff.
 * Runs the same runtime policy gates as inference so a stored handoff never
 * advertises tools after memory turns off or the tool face narrows.
 */
export function canUseOriginalRecallForRun(ctx: ContextAssemblyCtx): boolean {
  if (ctx.runtime.memoryMode === 'off' || ctx.runtime.control?.forceFinalResponseReason) return false;
  if (isArtifactRepairMode(ctx)) return false;

  const schemas = getProtocolToolSchemas();
  const search = schemas.find(schema => schema.name === TOOL_SEARCH_NAME);
  const recall = schemas.find(schema => schema.name === EPISODIC_RECALL_NAME);
  if (!search || !recall) return false;

  if (!isToolAvailable(TOOL_SEARCH_NAME) || !isToolAvailable(EPISODIC_RECALL_NAME)) {
    return false;
  }

  if (
    ctx.runtime.enableToolDeferredLoading
    && (!CORE_TOOLS.some(name => name === TOOL_SEARCH_NAME)
      || !DEFERRED_TOOLS_META.some((meta) => meta.name === EPISODIC_RECALL_NAME))
  ) {
    return false;
  }

  // Both operations must still be reads. This projection is only used by policy filters.
  if (search.permissionLevel !== 'read' || recall.permissionLevel !== 'read') return false;
  let candidates: ToolDefinition[] = [search, recall].map(schema => ({
    name: schema.name,
    description: schema.description,
    inputSchema: schema.inputSchema as unknown as ToolDefinition['inputSchema'],
    outputSchema: schema.outputSchema,
    requiresPermission: schema.requiresPermission ?? false,
    permissionLevel: 'read',
    readOnly: schema.readOnly,
  }));
  candidates = filterToolDefinitionsByWorkbenchScope(candidates, ctx.runtime.toolScope);
  candidates = filterToolDefinitionsByStrictSkillBoundary(candidates, ctx.runtime.turn.skillToolBoundary);
  candidates = filterToolsByRunPolicy(candidates, ctx.runtime);

  const surviving = new Set(candidates.map((tool) => tool.name));
  return surviving.has(TOOL_SEARCH_NAME) && surviving.has(EPISODIC_RECALL_NAME);
}

/**
 * Project a stored compaction handoff message for the current model turn.
 * Always strips any stale recall sentence before re-evaluating availability so
 * later runs under stricter policies cannot leak unavailable tool instructions.
 */
export function applyAutoHandoffOriginalRecall(
  content: string,
  compactionSource: CompactionSource | undefined,
  canUseOriginalRecall: boolean,
): string {
  const normalized = content.includes(AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE)
    ? content.replace(AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE, '')
    : content;

  if (
    !canUseOriginalRecall
    || compactionSource !== 'auto_threshold'
    || !normalized.startsWith(AUTO_HANDOFF_PREFIX)
  ) {
    return normalized;
  }

  return `${AUTO_HANDOFF_PREFIX}${AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE}${normalized.slice(AUTO_HANDOFF_PREFIX.length)}`;
}

// Force-final and model fallback can remove tools after message assembly.
export function reconcileHandoffTools(
  messages: { role: string; content: unknown }[],
  tools: readonly ToolDefinition[],
  deferred: boolean,
): void {
  if (tools.some(tool => tool.name === TOOL_SEARCH_NAME)
    && (deferred || tools.some(tool => tool.name === EPISODIC_RECALL_NAME))) return;
  for (const message of messages) {
    if (message.role === 'system' && typeof message.content === 'string'
      && message.content.startsWith(AUTO_HANDOFF_PREFIX + AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE)) {
      message.content = message.content.replace(AUTO_HANDOFF_ORIGINAL_RECALL_GUIDANCE, '');
    }
  }
}
