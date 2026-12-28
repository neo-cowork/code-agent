// ============================================================================
// sealBouncedToolCalls — 门把整批工具调用打回（不执行）时，把调用和结果补进历史
//
// 背景：goal 闸 / artifact 修复闸早退 'continue' 时，模型本轮发出的 tool_use 既没落库也没有
// tool_result，下一轮上下文里这些调用凭空消失，模型不知道自己做过什么、只会原样重发
// （dogfood：MiMo 33 批被吞）。写法对齐 handleUnavailableToolCalls / forceFinalSeal：
// 先落 assistant 消息，再落合成的失败 tool 消息。
// ============================================================================

import { inabilityGatePrompt, isBackgroundWakeRun } from './backgroundWakeMessage';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getInabilityReplyGuidance } from '../../../shared/inabilityReplyContract';
import { isBashToolName } from '../../tools/toolNames';
import {
  foregroundActionDenialFinalMessage,
  foregroundDelegationDenialFinalMessage,
  foregroundDeletionDenialFinalMessage,
  formatForegroundShellDenialFinalMessage,
} from '../../../shared/i18n/foregroundShellDenial';
import { isRoleMaterialRead } from '../../services/roleAssets/roleMaterialPaths';
import { serializeToolResultsForModel } from '../../tools/toolResultMessageContent';
import type { Message, ToolCall, ToolResult } from '../../../shared/contract';
import type { ModelResponse } from '../loopTypes';
import { sanitizeToolCallsForHistory } from '../messageHandling/converter';
import type { ContextAssembly } from './contextAssembly';
import type { RuntimeContext } from './runtimeContext';
import { attachTurnQualityMetadata } from './turnQuality';
import { userFacingMessage } from './narrationSuppression';

const BOUNCE_REASONS = {
  goal: '本批工具调用未执行：完成验证未通过，具体原因见随后的系统提示，请先按提示修复。',
  denied: getInabilityReplyGuidance,
  repair: '本批工具调用未执行：目标产物已通过重新验证，修复模式已解除，请按需重新发起所需操作。',
} as const;

// Match the delegation steps shown by the renderer's isDelegationTool.
const DELEGATION_TOOLS = new Set(['delegate_task', 'spawn_agent', 'delegate_session']);

const CONNECTOR_DELETIONS = new Set(['calendar_delete_event', 'reminders_delete']);

function denialMessage(name: string, locale: 'zh' | 'en', skipped: boolean): string {
  if (DELEGATION_TOOLS.has(name)) return foregroundDelegationDenialFinalMessage[locale];
  if (isBashToolName(name)) return formatForegroundShellDenialFinalMessage(locale);
  if (!skipped && CONNECTOR_DELETIONS.has(name)) return foregroundDeletionDenialFinalMessage[locale];
  return foregroundActionDenialFinalMessage[locale];
}

/**
 * A role's background-material read that was skipped only because of a denied sibling. The answer
 * depends on it, so the model must send it again instead of answering without it.
 */
export const SKIPPED_MATERIAL_READ_GUIDANCE = 'This background material read has not run yet. Before replying, send this MemoryRead call again '
  + 'by itself with the same arguments, without the other calls from that batch, then answer from what it returns. '
  + 'This comes before any instruction to answer directly.';

export function isSkippedMaterialRead(ctx: RuntimeContext, call: ToolCall, deniedCallIds: ReadonlySet<string>): boolean {
  return Boolean(ctx.agentId) && !deniedCallIds.has(call.id) && isRoleMaterialRead(call);
}

export async function sealBouncedToolCalls(
  deps: { ctx: RuntimeContext; contextAssembly: ContextAssembly; readOnlyCheck?: boolean },
  response: ModelResponse,
  toolCalls: ToolCall[],
  kind: keyof typeof BOUNCE_REASONS,
  /** denied 类：被禁用的调用 id；其余调用标为「同批跳过」，与 trace 里 TOOL_DISABLED_FOR_RUN / TOOL_BATCH_SKIPPED 对齐。 */
  deniedCallIds?: Set<string>,
  /** denied 类：已在同一轮交给后台任务的调用 id（交接成功才传）；封口码用 HANDED_OFF_TO_BACKGROUND，不再读作「没执行」。 */
  handedOffCallIds?: Set<string>,
  /** The background task row's toolCallId, so the UI can read the handed-off step's outcome from that task. */
  handoffTaskToolCallId?: string,
): Promise<'continue'> {
  const { ctx, contextAssembly } = deps;
  const userPrompt = inabilityGatePrompt(ctx);
  // The model also reads the sealed result. Keep the inability contract out of both channels.
  const denial = () => deps.readOnlyCheck ? 'TOOL_DISABLED_FOR_RUN' : BOUNCE_REASONS.denied(userPrompt, 'zh');
  const reason = kind === 'denied' ? denial() : BOUNCE_REASONS[kind];
  if (toolCalls.length === 0) return 'continue';
  const assistantMessage: Message = {
    id: contextAssembly.generateId(),
    role: 'assistant',
    content: response.content || '',
    timestamp: Date.now(),
    toolCalls: sanitizeToolCallsForHistory(toolCalls),
    thinking: response.thinking,
    effortLevel: ctx.turn.effortLevel,
    inputTokens: response.usage?.inputTokens,
    outputTokens: response.usage?.outputTokens,
    metadata: attachTurnQualityMetadata(ctx, undefined, response),
  };
  await contextAssembly.addAndPersistMessage(assistantMessage);
  ctx.onEvent({ type: 'message', data: userFacingMessage(assistantMessage) });

  // 汇报轮里被拦下的整批（越出本轮工具面的调用 + 同批跳过）标 backgroundWake：模型随即改用只读查看
  // 并给出答案时，renderer 不再显示这条「没有执行」（failureRecovery.dropSelfCorrectedWakeBounces）。
  const wakeBatch = deniedCallIds !== undefined && isBackgroundWakeRun(ctx);
  const goalCompletionBounce = kind === 'goal' && toolCalls.some(({ name }) => name === 'attempt_completion');
  const results: ToolResult[] = toolCalls.map((toolCall) => {
    if (handedOffCallIds?.has(toolCall.id)) {
      return {
        toolCallId: toolCall.id,
        success: false,
        error: 'HANDED_OFF_TO_BACKGROUND',
        duration: 0,
        metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', ...(handoffTaskToolCallId ? { handoffTaskToolCallId } : {}) },
      };
    }
    const skipped = deniedCallIds !== undefined && !deniedCallIds.has(toolCall.id);
    const locale = kind === 'denied' || skipped ? getHostUiLocale() : undefined;
    const userMessage = locale && denialMessage(toolCall.name, locale, skipped);
    const resend = deniedCallIds !== undefined && isSkippedMaterialRead(ctx, toolCall, deniedCallIds);
    return {
      toolCallId: toolCall.id,
      success: false,
      error: resend ? SKIPPED_MATERIAL_READ_GUIDANCE : skipped && deps.readOnlyCheck ? 'TOOL_BATCH_SKIPPED' : reason,
      ...(userMessage ? { userMessage } : {}),
      duration: 0,
      metadata: {
        skipped: true,
        bounced: true,
        ...(deniedCallIds ? { code: deniedCallIds.has(toolCall.id) ? 'TOOL_DISABLED_FOR_RUN' : 'TOOL_BATCH_SKIPPED' } : {}),
        ...(wakeBatch ? { backgroundWake: true } : {}),
        ...(goalCompletionBounce && toolCall.name !== 'attempt_completion' ? { code: 'GOAL_COMPLETION_BATCH_SKIPPED' } : {}),
      },
    };
  });
  const toolMessage: Message = {
    id: contextAssembly.generateId(),
    role: 'tool',
    content: serializeToolResultsForModel(results),
    timestamp: Date.now(),
    toolResults: results,
  };
  await contextAssembly.addAndPersistMessage(toolMessage);
  ctx.onEvent({ type: 'message', data: toolMessage });
  return 'continue';
}
