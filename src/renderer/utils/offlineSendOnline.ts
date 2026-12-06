import { useSyncExternalStore } from 'react';

let onlineTick = 0;
const listeners = new Set<() => void>();

function handleOnline(): void {
  onlineTick += 1;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('online', handleOnline);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('online', handleOnline);
  };
}

function getOnlineTick(): number {
  return onlineTick;
}

export function useOfflineSendOnlineTick(): number {
  return useSyncExternalStore(subscribe, getOnlineTick, () => 0);
}

export function captureOfflineSendRecovery(eventStreamRevision: number) {
  return { eventStreamRevision, onlineTick };
}
