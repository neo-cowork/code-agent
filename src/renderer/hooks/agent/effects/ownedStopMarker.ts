import type { Message } from '@shared/contract';
import { getNumberField, getStringField, isRecord } from './streamEventNormalizers';
import type { ConversationStreamEventActions } from './streamEventTypes';

export function applyOwnedStopMarker(data: unknown, actions: ConversationStreamEventActions): boolean {
  if (!isRecord(data) || data.role !== 'assistant' || data.content !== '[cancelled]') return false;
  const metadata = data.metadata;
  if (!isRecord(metadata) || !isRecord(metadata.workbench)) return false;
  const cancellation = metadata.workbench.runCancellation;
  if (!isRecord(cancellation) || cancellation.status !== 'cancelled' || cancellation.reason !== 'user_cancelled') return false;

  const userId = getStringField(cancellation, 'userMessageId');
  const id = getStringField(data, 'id');
  const timestamp = getNumberField(data, 'timestamp');
  if (!userId || !id || timestamp === undefined) return false;

  const messages = actions.getMessages();
  if (messages.some((message) => message.id === id)) return true;
  const ownerIndex = messages.findIndex((message) => message.role === 'user' && message.id === userId);
  if (ownerIndex < 0) return true;

  const nextUser = messages.findIndex((message, index) => index > ownerIndex && message.role === 'user');
  const end = nextUser < 0 ? messages.length : nextUser;
  const turnId = isRecord(metadata.correlation) ? getStringField(metadata.correlation, 'turnId') : undefined;
  const turnMessages = messages.slice(ownerIndex + 1, end);
  const draft = turnMessages.find((message) =>
    message.role === 'assistant' && message.id === turnId && !message.content && !message.toolCalls?.length,
  );
  const marker: Message = {
    ...draft,
    id,
    role: 'assistant',
    content: '[cancelled]',
    timestamp,
    metadata: { ...draft?.metadata, ...metadata },
  };
  actions.setMessages([
    ...messages.slice(0, ownerIndex + 1),
    ...turnMessages.filter((message) => message !== draft),
    marker,
    ...messages.slice(end),
  ]);
  return true;
}
