import type { Message } from '../../shared/contract';

type HistoryRow = Pick<Message, 'id' | 'role' | 'compaction' | 'visibility' | 'isMeta'>;

/** Project only at inference time. Even a superseded marker can cover earlier originals. */
export function projectInferenceHistory<T extends HistoryRow>(messages: readonly T[]): T[] {
  const active = messages.filter(message => !message.isMeta && message.visibility !== 'rewound');
  const covered = new Set<string>();
  for (const message of active) {
    if (message.role !== 'system' || message.compaction?.type !== 'compaction') continue;
    const ids = message.compaction.compactedMessageIds;
    if (Array.isArray(ids)) {
      for (const id of ids) covered.add(id);
    }
  }
  return covered.size ? active.filter(message => !covered.has(message.id)) : active;
}
