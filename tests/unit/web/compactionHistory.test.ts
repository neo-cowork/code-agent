import { expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { toCachedSessionMessages } from '../../../src/web/helpers/sessionCache';

function row(id: string, role: Message['role'], fields?: Partial<Message>): Message {
  return { id, role, timestamp: 1, content: id, ...fields };
}

function marker(id: string, compactedMessageIds?: string[]): Message {
  return row(id, 'system', {
    compaction: {
      type: 'compaction', content: id, timestamp: 2, source: 'auto_threshold',
      compactedMessageCount: 12, compactedTokenCount: 600, compactedMessageIds,
    },
  });
}

const exchange = [
  row('call', 'assistant', { toolCalls: [{ id: 'lookup', name: 'Read', arguments: {} }] }),
  row('result', 'tool', { toolResults: [{ toolCallId: 'lookup', success: true, output: 'value' }] }),
];

it('unions overlapping and superseded boundaries without splitting the surviving exchange', () => {
  const latest = marker('latest', ['first', 'b', 'c']);
  const persisted = [
    row('a', 'user'), row('b', 'assistant'), marker('first', ['a', 'b']),
    exchange[0], row('meta', 'user', { isMeta: true }), exchange[1],
    row('ordinary', 'system'), row('c', 'user'), latest,
    { ...marker('inactive', ['call']), visibility: 'rewound' as const },
    { ...marker('hidden', ['result']), isMeta: true },
  ];
  const cached = toCachedSessionMessages(persisted);
  expect(projectInferenceHistory(cached)).toMatchObject([...exchange, latest]);
  expect(cached.map(message => message.id)).toContain('a');
  expect(projectInferenceHistory(persisted)).toEqual([...exchange, persisted[6], latest]);
});

it('does not infer coverage from age or counts in legacy and unmarked sessions', () => {
  const plain = [row('old', 'user'), ...exchange];
  const legacy = [...plain, marker('legacy')];
  expect(projectInferenceHistory(toCachedSessionMessages(plain))).toMatchObject(plain);
  expect(projectInferenceHistory(toCachedSessionMessages(legacy))).toMatchObject(legacy);
});
