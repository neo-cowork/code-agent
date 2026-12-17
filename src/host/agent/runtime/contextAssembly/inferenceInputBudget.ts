import type { ToolDefinition } from '../../../../shared/contract';
import type { ModelMessage } from '../../../agent/loopTypes';
import { estimateModelMessageTokens, estimateTokens } from '../../../context/tokenOptimizer';
import type { InferenceOptions } from '../../../model/types';

function estimateInferenceInputTokens(
  messages: ModelMessage[],
  tools: ToolDefinition[],
): number {
  const messageTokens = estimateModelMessageTokens(
    messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  );
  const toolTokens = tools.reduce((sum, tool) => {
    const schemaText = JSON.stringify({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    });
    return sum + estimateTokens(schemaText);
  }, 0);

  return messageTokens + toolTokens;
}

export function assertInputTokenBudget(
  messages: ModelMessage[],
  tools: ToolDefinition[],
  options: InferenceOptions | undefined,
): void {
  const maxInputTokens = options?.maxInputTokens;
  if (!maxInputTokens || maxInputTokens <= 0) return;

  const estimatedInputTokens = estimateInferenceInputTokens(messages, tools);
  if (estimatedInputTokens > maxInputTokens) {
    throw new Error(
      `Inference input token budget exceeded before provider request: estimated ${estimatedInputTokens} > max ${maxInputTokens}`,
    );
  }
}
