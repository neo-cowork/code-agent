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

const OLD_GUIDANCE =
  ' If the summary lacks an exact path, error, number or command you need, you MUST search this session’s original messages before answering: use ToolSearch with query="select:EpisodicRecall", then call EpisodicRecall with session_scope="current" and relevant keywords.';

const SEARCH_RULE =
  ' This summary is lossy. “None”, “no errors” and “all context here” describe only the summary. When asked about earlier wording, decisions, or an exact path, error, number or command, and always before saying something is absent from this conversation, you MUST search this session’s original messages before answering. Plain queries match literal phrases. Search a distinctive name alone first, without adding topic words. If needed, retry a shorter term before answering. Ignore matches that merely repeat the question. Quote only what you find. If no relevant original is found, say you searched and did not find it. Stop there. Never infer what was never sent or describe the entire chat from partial matches.';
const DIRECT_GUIDANCE = SEARCH_RULE +
  ' Call EpisodicRecall directly with session_scope="current". For a recall Goal, put EpisodicRecall in evidence.commands. The completion summary is shown to the user: repeat only the answer in the language of the question, without tool names, arguments, IDs or internal state.';
const DEFERRED_GUIDANCE = SEARCH_RULE +
  ' If EpisodicRecall is listed, call it directly. Otherwise load it first via ToolSearch with query="select:EpisodicRecall". Use session_scope="current".';

function stripGuidance(content: string): string {
  if (!content.startsWith(AUTO_HANDOFF_PREFIX)) return content;
  let body = content.slice(AUTO_HANDOFF_PREFIX.length);
  for (const guidance of [OLD_GUIDANCE, DIRECT_GUIDANCE, DEFERRED_GUIDANCE]) {
    if (body.startsWith(guidance)) body = body.slice(guidance.length);
  }
  return AUTO_HANDOFF_PREFIX + body;
}

const TOOL_SEARCH_NAME = 'ToolSearch';
const EPISODIC_RECALL_NAME = 'EpisodicRecall';

/**
 * Evaluate whether the current run can actually discover/load and invoke
 * EpisodicRecall directly or via ToolSearch when delivering an auto-compaction handoff.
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
  const direct = ctx.runtime.foregroundToolFace && ctx.runtime.allowedToolNames?.includes(EPISODIC_RECALL_NAME);
  return surviving.has(EPISODIC_RECALL_NAME) && (direct === true || surviving.has(TOOL_SEARCH_NAME));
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
  preloaded: boolean,
): string {
  const normalized = stripGuidance(content);

  if (
    !canUseOriginalRecall
    || compactionSource !== 'auto_threshold'
    || !normalized.startsWith(AUTO_HANDOFF_PREFIX)
  ) {
    return normalized;
  }

  return `${AUTO_HANDOFF_PREFIX}${preloaded ? DIRECT_GUIDANCE : DEFERRED_GUIDANCE}${normalized.slice(AUTO_HANDOFF_PREFIX.length)}`;
}

// Keep the answer rule close to the result even when a long retained tail
// separates the handoff from the user's question. Never persist this note.
export function recallAnswerReminder(ctx: ContextAssemblyCtx): string | undefined {
  const { goalMode, messages, memoryMode } = ctx.runtime;
  if ((!goalMode && !ctx.runtime.foregroundToolFace) || memoryMode !== 'auto') return;
  const succeeded = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.visibility === 'rewound' || message.isMeta) continue;
    if (message.role === 'user') break;
    for (const result of message.toolResults ?? []) {
      if (result.success) succeeded.add(result.toolCallId);
    }
    if (!message.toolCalls?.some(call => call.name === EPISODIC_RECALL_NAME && call.arguments?.session_scope === 'current' && succeeded.has(call.id))) continue;
    if (!messages.some(m => m.role === 'system' && !m.isMeta && m.visibility !== 'rewound'
      && m.compaction?.source === 'auto_threshold')) return;
    if (!goalMode && !canUseOriginalRecallForRun(ctx)) return;
    return 'For a request to quote an earlier message verbatim, answer and complete in the language of that question. '
      + 'Use only the original quote if found. If results are empty, unrelated, or repeat the question, '
      + 'use only this sentence in the user’s language: “I searched this chat and could not find the requested text.” '
      + 'Do not characterize the rest of the conversation.'
      + (goalMode ? ' Copy that same user-facing answer into the completion summary. Keep all technical details of the lookup in the evidence field only.' : '');
  }
}

// Force-final and model fallback can remove tools after message assembly.
export function reconcileHandoffTools(
  messages: { role: string; content: unknown }[],
  tools: readonly ToolDefinition[],
  deferred: boolean,
): void {
  const direct = tools.some(tool => tool.name === EPISODIC_RECALL_NAME);
  const available = direct || (deferred && tools.some(tool => tool.name === TOOL_SEARCH_NAME));
  for (const message of messages) {
    if (message.role !== 'system' || typeof message.content !== 'string') continue;
    const normalized = stripGuidance(message.content);
    if (normalized === message.content) continue;
    message.content = available
      ? applyAutoHandoffOriginalRecall(normalized, 'auto_threshold', true, direct)
      : normalized;
  }
}
