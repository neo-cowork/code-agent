import { linkSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureRunStartFileEvidence, captureWorkspaceSnapshot } from '../../../src/host/agent/workspaceSnapshot';
import { bindRequestedOutputs, checkBackgroundWrites } from '../../../src/host/task/requestedOutputSlots';

describe('bound file receipts', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'slots-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('drops malformed items without relaxing a bad name or edit into a wildcard', () => {
    expect(bindRequestedOutputs({ inputs: [' x.csv ', null, 'x.csv'], outputs: [
      null, {}, { format: 'csv', edit: 'true' }, { format: 'csv', file: 2 }, { format: '.*' },
      { format: ' .CSV ', file: ' x.csv ', edit: true },
    ] })).toEqual({ inputs: ['x.csv'], outputs: [{ format: 'csv', file: 'x.csv', edit: true }] });
    expect(bindRequestedOutputs({ outputs: [false, 'csv'] })).toBeUndefined();
  });

  function start(names: string[], success = true) {
    const since = 2_000; // fixed epoch boundary, after the stale fixture at 1 second
    const runBaseline = captureWorkspaceSnapshot(root);
    const runStartEvidence = captureRunStartFileEvidence(root, names.join(' '));
    return (outputs: unknown[], inputs: string[] = []) => checkBackgroundWrites({
      workingDirectory: root, runBaseline, runStartEvidence,
      messages: [
        { id: 'u', role: 'user', content: 'Export', timestamp: since },
        { id: 'a', role: 'assistant', content: '', timestamp: since, toolCalls: [{ id: 'w', name: 'Write', arguments: {} }] },
        { id: 'r', role: 'tool', content: '', timestamp: since,
          toolResults: [{ toolCallId: 'w', success, metadata: { changedFiles: names } }] },
      ],
    }, bindRequestedOutputs({ outputs, inputs }), since);
  }

  const csv = { format: 'csv' };
  it('reserves a named target before a wildcard and returns declaration order', () => {
    const check = start(['a.csv', 'b.csv']);
    for (const name of ['a.csv', 'b.csv']) writeFileSync(join(root, name), 'x');
    expect(check([csv, { ...csv, file: 'a.csv' }])?.files.map(file => file.path))
      .toEqual([join(root, 'b.csv'), join(root, 'a.csv')]);
    expect(check([csv, csv, csv])).toBeUndefined();
    expect(check([{ ...csv, edit: true }], ['a.csv'])).toBeUndefined();
  });

  it('does not count aliases twice or allow a source alias as an independent output', () => {
    const check = start(['a.csv', 'b.csv']);
    writeFileSync(join(root, 'a.csv'), 'x');
    linkSync(join(root, 'a.csv'), join(root, 'b.csv'));
    expect(check([csv, csv])).toBeUndefined();
    expect(check([csv], ['a.csv'])).toBeUndefined();
  });

  it('rejects an old mtime, empty file, failed receipt, missing receipt and unlisted edit', () => {
    const file = join(root, 'a.csv');
    writeFileSync(file, 'old');
    const check = start(['a.csv']);
    const failed = start(['a.csv'], false);
    const missing = start([]);
    utimesSync(file, 1, 1);
    expect(check([csv])).toBeUndefined();
    writeFileSync(file, '');
    expect(check([csv])).toBeUndefined();
    writeFileSync(file, 'new');
    expect(failed([csv])).toBeUndefined();
    expect(missing([csv])).toBeUndefined();
    expect(check([{ ...csv, edit: true }])).toBeUndefined();
    expect(check([{ ...csv, edit: true }], ['a.csv'])?.files).toHaveLength(1);
  });
});
