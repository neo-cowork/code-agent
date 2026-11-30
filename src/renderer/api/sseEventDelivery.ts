import { IPC_CHANNELS } from '../../shared/ipc';

type EventCallback = (...args: unknown[]) => void;

export function createSSEEventDelivery(listeners: ReadonlyMap<string, Set<EventCallback>>) {
  // The global stream can open before App registers its question listener.
  const undeliveredQuestions: unknown[] = [];

  return {
    dispatch(channel: string, args: unknown): void {
      const callbacks = listeners.get(channel);
      if (channel === IPC_CHANNELS.USER_QUESTION_ASK && !callbacks?.size) {
        undeliveredQuestions.push(args);
        return;
      }
      if (!callbacks) return;

      if (channel === IPC_CHANNELS.AGENT_EVENT_BATCH) {
        callbacks.forEach((callback) => callback(args));
        return;
      }

      const eventArgs: unknown[] = Array.isArray(args) ? args : [args];
      callbacks.forEach((callback) => callback(...eventArgs));
    },
    clearUndeliveredQuestions(): void {
      undeliveredQuestions.length = 0;
    },
    deliverUndeliveredQuestions(callback: EventCallback): void {
      for (const args of undeliveredQuestions.splice(0)) {
        callback(args);
      }
    },
  };
}
