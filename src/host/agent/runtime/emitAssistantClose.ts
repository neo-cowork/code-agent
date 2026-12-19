import type { Message } from '../../../shared/contract';
import type { ModelResponse } from '../loopTypes';
import type { ContextAssembly } from './contextAssembly';
import type { RuntimeContext } from './runtimeContext';
import { attachTurnQualityMetadata } from './turnQuality';

export async function emitAssistantClose(
  ctx: RuntimeContext,
  contextAssembly: ContextAssembly,
  response: ModelResponse,
  content: string,
): Promise<void> {
  const finalMessage: Message = {
    id: contextAssembly.generateId(),
    role: 'assistant',
    content,
    timestamp: Date.now(),
    effortLevel: ctx.turn.effortLevel,
    metadata: attachTurnQualityMetadata(ctx, undefined, response),
    ...(ctx.historyVisibility === 'meta' ? { isMeta: true } : {}),
  };
  await contextAssembly.addAndPersistMessage(finalMessage);
  ctx.onEvent({ type: 'message', data: finalMessage });
  ctx.telemetryAdapter?.onTurnEnd(ctx.turn.currentTurnId, '', response.thinking, ctx.contextHealth.currentSystemPromptHash);
  ctx.onEvent({ type: 'turn_end', data: { turnId: ctx.turn.currentTurnId } });
}
