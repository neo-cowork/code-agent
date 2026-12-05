import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import type { QueuedInput } from '@shared/contract/queuedInput';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from './ipcService';

const enqueueListeners = new Set<(sessionId: string) => void>();

export function subscribeToViewEnqueue(listener: (sessionId: string) => void): () => void {
  enqueueListeners.add(listener);
  return () => { enqueueListeners.delete(listener); };
}

export async function enqueueQueuedInput(
  id: string,
  sessionId: string,
  envelope: ConversationEnvelope,
): Promise<QueuedInput> {
  return ipcService.invokeDomain<QueuedInput>(
    IPC_DOMAINS.QUEUED_INPUT,
    'enqueue',
    { id, sessionId, envelope: { ...envelope, clientMessageId: id } },
  );
}

export function notifyViewEnqueue(sessionId: string): void {
  enqueueListeners.forEach((listener) => listener(sessionId));
}
