import { expect, it } from 'vitest';
import type { CompactionBlock, Message } from '../../../src/shared/contract';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { toCachedSessionMessages } from '../../../src/web/helpers/sessionCache';

function row(id: string, role: Message['role'], fields?: Partial<Message>): Message {
  return { id, role, timestamp: 1, content: id, ...fields };
}

function marker(id: string, compactedMessageIds?: string[], fields: Partial<CompactionBlock> = {}): Message {
  return row(id, 'system', {
    compaction: {
      type: 'compaction', content: id, timestamp: 2, source: 'auto_threshold',
      compactedMessageCount: compactedMessageIds?.length ?? 0, compactedTokenCount: 600, compactedMessageIds,
      ...fields,
    },
  });
}

const exchange = [
  row('call', 'assistant', { toolCalls: [{ id: 'lookup', name: 'Read', arguments: {} }] }),
  row('result', 'tool', { toolResults: [{ toolCallId: 'lookup', success: true, output: 'value' }] }),
];

const ids = (messages: Array<{ id: string }>) => messages.map(message => message.id);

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

// Stored order is timestamp order. An append-only commit writes its marker after everything
// that existed, the rows it preserved included, so on a reload the marker comes last.
it('puts an append-only marker back in front of the rows it preserved, as the live history had it', () => {
  const stored = [
    row('a', 'user'), row('b', 'assistant'), row('c', 'user'), row('t1', 'assistant'), row('t2', 'user'),
    marker('handoff', ['a', 'b', 'c'], { preservedMessageIds: ['t1', 't2'], survivorMessageIds: [] }),
    row('later', 'assistant'),
  ];
  expect(ids(projectInferenceHistory(stored))).toEqual(['handoff', 't1', 't2', 'later']);
  expect(ids(projectInferenceHistory(toCachedSessionMessages(stored)))).toEqual(['handoff', 't1', 't2', 'later']);
});

// Pinned plain text and a latest user instruction that the span crossed stay verbatim after
// the marker at commit time, ahead of the retained results; the marker names them.
it('keeps named survivors directly after the marker and ahead of the preserved tail', () => {
  const instruction = row('instruction', 'user');
  const stored = [
    instruction, row('a1', 'assistant'), row('t1', 'tool'), row('a2', 'assistant'), row('t2', 'tool'),
    row('a3', 'assistant'), row('t3', 'tool'),
    marker('handoff', ['instruction', 'a1', 't1', 'a2', 't2'], {
      preservedMessageIds: ['a3', 't3'], survivorMessageIds: ['instruction'],
    }),
  ];
  const live = [instruction, row('a3', 'assistant'), row('t3', 'tool')];
  expect(ids(projectInferenceHistory(stored))).toEqual(['handoff', 'instruction', 'a3', 't3']);
  expect(projectInferenceHistory(stored).slice(1)).toEqual(live);
});

// A manual commit rewrites storage: survivors keep their old timestamps and load ahead of the marker.
it('reads a rewritten transcript back with its named survivors and tail behind the marker', () => {
  const rewritten = [
    row('b', 'user'), row('tail', 'assistant'),
    marker('manual', ['a', 'b', 'c'], { source: 'manual_current', preservedMessageIds: ['tail'], survivorMessageIds: ['b'] }),
    row('later', 'user'),
  ];
  expect(ids(projectInferenceHistory(rewritten))).toEqual(['manual', 'b', 'tail', 'later']);
});

// An older manual marker does not name them, but a rewrite removed all it compacted except them.
it('reads the survivors of an older manual marker from the rows it named that are still stored', () => {
  const legacy = [
    row('a', 'user'), row('b', 'user'), row('tail', 'assistant'),
    marker('manual', ['a', 'b', 'c'], { source: 'manual_from_message', preservedMessageIds: ['tail'] }),
  ];
  expect(ids(projectInferenceHistory(legacy))).toEqual(['manual', 'a', 'b', 'tail']);
});

it('does not guess the survivors of an older automatic marker', () => {
  const legacy = [
    row('a', 'user'), row('b', 'user'), row('tail', 'assistant'),
    marker('handoff', ['a', 'b'], { preservedMessageIds: ['tail'] }),
  ];
  expect(ids(projectInferenceHistory(legacy))).toEqual(['handoff', 'tail']);
});

it('lets a later boundary decide again about rows an earlier one kept', () => {
  const first = marker('first', ['a', 'b'], { preservedMessageIds: ['x', 'y'], survivorMessageIds: ['b'] });
  const tail = row('tail', 'user');
  const consumed = [
    row('a', 'user'), row('b', 'user'), row('x', 'user'), row('y', 'assistant'), first,
    marker('second', ['first', 'b', 'x'], { preservedMessageIds: ['y'] }), tail,
  ];
  expect(ids(projectInferenceHistory(consumed))).toEqual(['second', 'y', 'tail']);
  const stillKept = [
    ...consumed.slice(0, 5),
    marker('second', ['first', 'b', 'x'], { preservedMessageIds: ['y'], survivorMessageIds: ['b'] }), tail,
  ];
  expect(ids(projectInferenceHistory(stillKept))).toEqual(['second', 'b', 'y', 'tail']);
});
