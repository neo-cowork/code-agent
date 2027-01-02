import type { Message } from '@shared/contract';
import { getConnectorExitDisplayFields } from '@shared/i18n/connectorReconnect';

type StoredResult = NonNullable<Message['toolResults']>[number];

function recoverUserMessage(name: string, result: StoredResult): StoredResult {
  if (result.success !== false || result.userMessage !== undefined || !result.error) return result;
  const fields = getConnectorExitDisplayFields(name, result.metadata?.code, result.error);
  return fields ? { ...result, ...fields } : result;
}

/**
 * 把消息流里独立到达的 toolResults 回填到对应 toolCall.result 上。
 * 历史加载 / 追加消息 / 向上翻页三条路径共用。
 */
export function hydrateToolCallResults(messages: Message[]): Message[] {
  const resultsByToolCallId = new Map<string, StoredResult>();

  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (result.toolCallId) {
        resultsByToolCallId.set(result.toolCallId, result);
      }
    }
  }

  return messages.map((message) => {
    if (!message.toolCalls?.length) {
      return message;
    }

    let changed = false;
    const toolCalls = message.toolCalls.map((toolCall) => {
      const stored = toolCall.result ?? resultsByToolCallId.get(toolCall.id);
      if (!stored) return toolCall;
      const result = recoverUserMessage(toolCall.name, stored);
      if (result === toolCall.result) return toolCall;
      changed = true;
      return { ...toolCall, result };
    });

    return changed ? { ...message, toolCalls } : message;
  });
}
