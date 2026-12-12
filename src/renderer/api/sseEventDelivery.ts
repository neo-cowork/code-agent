import type { UserQuestionRequest } from '../../shared/contract';
import { IPC_CHANNELS } from '../../shared/ipc';

type EventCallback = (...args: unknown[]) => void;

export function createSSEEventDelivery(listeners: ReadonlyMap<string, Set<EventCallback>>) {
  // The global stream can open before App registers its question listener.
  const undeliveredQuestions = new Map<string, UserQuestionRequest>();

  return {
    dispatch(channel: string, args: unknown): void {
      const callbacks = listeners.get(channel);
      if (channel === IPC_CHANNELS.USER_QUESTION_CLOSED && typeof args === 'object' && args && 'id' in args) {
        if (typeof args.id === 'string') undeliveredQuestions.delete(args.id);
      }
      if (channel === IPC_CHANNELS.USER_QUESTION_ASK && !callbacks?.size) {
        const request = args as UserQuestionRequest;
        undeliveredQuestions.set(request.id, request);
        return;
      }
      if (!callbacks) return;

      if (channel === IPC_CHANNELS.AGENT_EVENT_BATCH || channel === IPC_CHANNELS.CLOUD_QUEUE_CHANGED) {
        callbacks.forEach((callback) => callback(args));
        return;
      }

      const eventArgs: unknown[] = Array.isArray(args) ? args : [args];
      callbacks.forEach((callback) => callback(...eventArgs));
    },
    clearUndeliveredQuestions(): void {
      undeliveredQuestions.clear();
    },
    deliverUndeliveredQuestions(callback: EventCallback): void {
      const requests = [...undeliveredQuestions.values()];
      undeliveredQuestions.clear();
      requests.forEach(callback);
    },
  };
}
