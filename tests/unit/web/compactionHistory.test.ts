import { expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { toCachedSessionMessages } from '../../../src/web/helpers/sessionCache';

function row(id: string, role: Message['role'], fields?: Partial<Message>): Message {
  return { id, role, timestamp: 1, content: id, ...fields };
}

function marker(id: string, compactedMessageIds?: string[], survivorMessageIds?: string[]): Message {
  return row(id, 'system', {
    compaction: {
      type: 'compaction', content: id, timestamp: 2, source: 'auto_threshold',
      compactedMessageCount: 12, compactedTokenCount: 600, compactedMessageIds,
      ...(survivorMessageIds ? { survivorMessageIds } : {}),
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

// Pinned plain text and a latest user instruction that the span crossed stay verbatim
// after the marker at commit time; an append-only marker names them so a reload keeps them too.
it('keeps the survivors a boundary names right after it and drops the rest of the span', () => {
  const pinned = row('pinned', 'user');
  const instruction = row('instruction', 'user');
  const persisted = [
    row('a', 'user'), pinned, row('b', 'assistant'), instruction, row('c', 'tool'),
    marker('handoff', ['a', 'pinned', 'b', 'instruction', 'c'], ['pinned', 'instruction']),
    row('tail', 'user'),
  ];
  expect(projectInferenceHistory(toCachedSessionMessages(persisted)).map(message => message.id))
    .toEqual(['handoff', 'pinned', 'instruction', 'tail']);
  expect(projectInferenceHistory(persisted).slice(1, 3)).toEqual([pinned, instruction]);
});

// A commit that rewrites storage files its survivors after the marker; older markers do not name them.
it('keeps survivors a rewriting commit stored after the marker even when the marker does not name them', () => {
  const rewritten = [marker('manual', ['a', 'b', 'c']), row('b', 'user'), row('tail', 'assistant')];
  expect(projectInferenceHistory(rewritten).map(message => message.id)).toEqual(['manual', 'b', 'tail']);
});

it('lets a later boundary decide again about survivors of an earlier one', () => {
  const superseded = [
    row('a', 'user'), row('b', 'user'),
    marker('first', ['a', 'b'], ['b']),
    row('x', 'user'),
    marker('second', ['first', 'b', 'x']),
    row('tail', 'user'),
  ];
  expect(projectInferenceHistory(superseded).map(message => message.id)).toEqual(['second', 'tail']);
  const stillKept = [...superseded.slice(0, 4), marker('second', ['first', 'b', 'x'], ['b']), superseded[5]];
  expect(projectInferenceHistory(stillKept).map(message => message.id)).toEqual(['second', 'b', 'tail']);
});
