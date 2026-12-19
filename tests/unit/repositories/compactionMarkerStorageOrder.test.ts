// Storage orders rows by timestamp. A compaction marker is written at commit time, so both
// storage styles file it behind what it kept: an append-only commit appends it after the rows
// it preserved, and a manual rewrite stamps it newest while its survivors keep their old
// timestamps. These tests load real rows back and project them the way a reload does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

import type { CompactionBlock, Message } from '../../../src/shared/contract';
import { commitCompactedMessagesKeepingPinned } from '../../../src/host/context/compactionIntervention';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { createLogger } from '../../../src/host/services/infra/logger';

const logger = createLogger('compactionMarkerStorageOrder.test');
for (const level of ['debug', 'info', 'warn', 'error'] as const) {
  vi.spyOn(logger, level).mockImplementation(() => undefined);
}

function row(id: string, role: Message['role'], timestamp: number): Message {
  return { id, role, content: id, timestamp };
}

function handoff(timestamp: number, fields: Partial<CompactionBlock>): Message {
  return {
    id: 'handoff', role: 'system', content: '[Context Handoff]', timestamp,
    compaction: {
      type: 'compaction', content: '[Context Handoff]', timestamp,
      compactedMessageCount: fields.compactedMessageIds?.length ?? 0, compactedTokenCount: 600, ...fields,
    },
  };
}

const ids = (messages: Message[]) => messages.map(message => message.id);

describe('stored order around a compaction marker', () => {
  let db: InstanceType<typeof Database>;
  let sessions: SessionRepository;

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    sessions = new SessionRepository(db);
    sessions.createSession({
      id: 'session', userId: 'user-1', projectId: 'project-1', title: 'Session',
      modelConfig: { provider: 'openai', model: 'gpt-5' }, createdAt: 1, updatedAt: 1,
    } as never);
  });

  afterEach(() => db.close());

  it('loads an append-only marker behind the rows it preserved, and a reload puts it back in front', () => {
    for (const message of [row('u1', 'user', 10), row('a1', 'assistant', 20), row('u2', 'user', 30), row('a2', 'assistant', 40)]) {
      sessions.addMessage('session', message);
    }
    sessions.addMessage('session', handoff(50, {
      source: 'auto_threshold', compactedMessageIds: ['u1', 'a1'], preservedMessageIds: ['u2', 'a2'], survivorMessageIds: [],
    }));
    sessions.addMessage('session', row('u3', 'user', 60));

    const loaded = sessions.getMessages('session');
    expect(ids(loaded)).toEqual(['u1', 'a1', 'u2', 'a2', 'handoff', 'u3']);
    expect(ids(projectInferenceHistory(loaded))).toEqual(['handoff', 'u2', 'a2', 'u3']);
  });

  it('loads a rewritten transcript with its survivors and tail ahead of the marker, by their old timestamps', () => {
    const originals = [
      row('u1', 'user', 10), row('a1', 'assistant', 20), row('u2', 'user', 30),
      row('a2', 'assistant', 40), row('a3', 'assistant', 50),
    ];
    for (const message of originals) sessions.addMessage('session', message);
    sessions.replaceMessages('session', [
      handoff(60, {
        source: 'manual_current', compactedMessageIds: ['u1', 'a1', 'u2', 'a2'],
        preservedMessageIds: ['a3'], survivorMessageIds: ['u2'],
      }),
      originals[2], originals[4],
    ], 60);

    const loaded = sessions.getMessages('session');
    expect(ids(loaded)).toEqual(['u2', 'a3', 'handoff']);
    expect(ids(projectInferenceHistory(loaded))).toEqual(['handoff', 'u2', 'a3']);
  });

  it('reads the survivors of an older manual marker, written before it named them, from the rows still stored', () => {
    const originals = [
      row('u1', 'user', 10), row('a1', 'assistant', 20), row('u2', 'user', 30),
      row('a2', 'assistant', 40), row('a3', 'assistant', 50),
    ];
    for (const message of originals) sessions.addMessage('session', message);
    sessions.replaceMessages('session', [
      handoff(60, { source: 'manual_from_message', compactedMessageIds: ['u1', 'a1', 'u2', 'a2'], preservedMessageIds: ['a3'] }),
      originals[2], originals[4],
    ], 60);

    const loaded = sessions.getMessages('session');
    expect(ids(loaded)).toEqual(['u2', 'a3', 'handoff']);
    expect(ids(projectInferenceHistory(loaded))).toEqual(['handoff', 'u2', 'a3']);
  });

  it('reloads what a manual commit itself wrote in the order it kept', () => {
    const originals = [
      row('u1', 'user', 10), row('a1', 'assistant', 20), row('u2', 'user', 30),
      row('a2', 'assistant', 40), row('a3', 'assistant', 50),
    ];
    for (const message of originals) sessions.addMessage('session', message);
    const committed = commitCompactedMessagesKeepingPinned(originals, [
      handoff(60, { source: 'manual_current', compactedMessageIds: ['u1', 'a1', 'u2', 'a2'], preservedMessageIds: ['a3'] }),
      originals[4],
    ], 4, { pinned: ['u2'], excluded: [], retained: [] });
    sessions.replaceMessages('session', committed, 60);

    const loaded = sessions.getMessages('session');
    expect(loaded.find(message => message.compaction)?.compaction).toMatchObject({ survivorMessageIds: ['u2'] });
    expect(ids(loaded)).toEqual(['u2', 'a3', 'handoff']);
    expect(ids(projectInferenceHistory(loaded))).toEqual(['handoff', 'u2', 'a3']);
  });
});
