import { linkSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureRunStartFileEvidence, captureWorkspaceSnapshot } from '../../../src/host/agent/workspaceSnapshot';
import {
  bindRequestedOutputs,
  checkBackgroundWrites,
  resolveStructuredDeliverableContract,
} from '../../../src/host/task/requestedOutputSlots';
import { formatMatchesFileExtension } from '../../../src/host/agent/runtime/requestedOutputs';
const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', async original => ({ ...await original<object>(), createLogger: () => log }));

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

  it('takes the format from a valid file name when only the format text is malformed', () => {
    // The model described the wanted document in `format` but still named the file it writes.
    const described = { edit: false, file: join('v2', 'brief.md'), format: 'markdown one-page manager brief' };
    expect(bindRequestedOutputs({ outputs: [described] })).toEqual({ inputs: [], outputs: [{ format: 'md', file: join('v2', 'brief.md') }] });
    expect(bindRequestedOutputs({ outputs: [{ file: ' Report.PDF ' }] })).toEqual({ inputs: [], outputs: [{ format: 'pdf', file: 'Report.PDF' }] });
    // A usable declaration still wins over the file name.
    expect(bindRequestedOutputs({ outputs: [{ file: 'brief.md', format: '.DOCX' }] }))
      .toEqual({ inputs: [], outputs: [{ format: 'docx', file: 'brief.md' }] });
    // The repaired slot is an ordinary slot for the close-out file check.
    const check = start(['v2/brief.md']);
    mkdirSync(join(root, 'v2'));
    writeFileSync(join(root, 'v2', 'brief.md'), '# brief');
    expect(check([described])?.files).toEqual([{ path: join(root, 'v2', 'brief.md'), sizeBytes: 7 }]);
    // No usable name or extension still drops the slot; nothing widens into a format wildcard.
    for (const outputs of [[{ file: 'Makefile', format: 'build script' }], [{ format: 'one page brief' }],
      [{ file: 2, format: 'markdown brief' }], [{ file: 'brief.md', edit: 'false' }]]) {
      expect(bindRequestedOutputs({ outputs })).toBeUndefined();
    }
    // Every repaired or dropped slot is reported by position and reason, without the model's text or a file name.
    log.warn.mockClear();
    bindRequestedOutputs({ outputs: [described, { format: 'one page brief' }, null] });
    expect(log.warn.mock.calls.map(([, fields]) => [fields.event, fields.slot, fields.reason])).toEqual([
      ['deliverable_slot_format_repaired', 0, undefined],
      ['deliverable_slot_dropped', 1, 'format'],
      ['deliverable_slot_dropped', 2, 'shape'],
    ]);
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/manager brief|brief\.md/);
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

  it('binds explicit read_only contracts and derives preserved inputs without dropping edit targets', () => {
    expect(bindRequestedOutputs({ read_only: true, inputs: [' firefly.html ', 'firefly.html'] }))
      .toEqual({ outputs: [], inputs: ['firefly.html'], readOnly: true });
    expect(bindRequestedOutputs({ read_only: true })).toEqual({ outputs: [], inputs: [], readOnly: true });
    expect(bindRequestedOutputs({ read_only: false, inputs: ['firefly.html'] })).toBeUndefined();
    // Contradictory outputs + read_only=true keeps outputs authoritative instead of skipping verification
    expect(bindRequestedOutputs({
      read_only: true,
      outputs: [{ format: 'html', file: 'game.html' }],
      inputs: ['moon.mp4'],
    })).toEqual({
      outputs: [{ format: 'html', file: 'game.html' }],
      inputs: ['moon.mp4'],
    });

    expect(resolveStructuredDeliverableContract({
      outputs: [
        { format: 'html', file: './game.html' },
        { format: 'csv', file: 'data.csv', edit: true },
      ],
      inputs: ['data.csv', 'moon.mp4'],
    })).toEqual({
      expectedOutputs: ['game.html', 'data.csv'],
      expectedFormats: ['html', 'csv'],
      editTargets: ['data.csv'],
      preservedInputs: ['moon.mp4'],
      readOnly: false,
      hasUnnamedFormatSlot: false,
    });

    // Unnamed edit slot keeps matching input out of preservedInputs
    expect(resolveStructuredDeliverableContract({
      outputs: [{ format: 'csv', edit: true }],
      inputs: ['a.csv', 'ref.pdf'],
    }).preservedInputs).toEqual(['ref.pdf']);

    // Read-only binding returns undefined directly in checkBackgroundWrites (no none_produced fallback)
    const since = 2_000;
    expect(checkBackgroundWrites({
      workingDirectory: root,
      messages: [{ id: 'u', role: 'user', content: '生成 report.pdf', timestamp: since }],
    }, { outputs: [], inputs: ['firefly.html'], readOnly: true }, since)).toBeUndefined();
  });

  it('matches format aliases across close-out checks and unnamed edit inputs', () => {
    const pairs = [
      ['markdown', 'brief.md'],
      ['image', 'cover.png'],
      ['html', 'page.htm'],
      ['jpg', 'photo.jpeg'],
      ['ppt', 'deck.pptx'],
      ['powerpoint', 'deck2.ppt'],
      ['word', 'memo.docx'],
      ['word', 'legacy.doc'],
      ['excel', 'sheet.xlsx'],
      ['excel', 'legacy.xls'],
      ['.MARKDOWN', 'UPPER.MD'],
    ] as const;
    for (const [format, fileName] of pairs) {
      const check = start([fileName]);
      writeFileSync(join(root, fileName), 'content');
      expect(check([{ format }])?.files.map(file => file.path), `${format} -> ${fileName}`).toEqual([join(root, fileName)]);
    }
    const mismatch = start(['notes.md']);
    writeFileSync(join(root, 'notes.md'), 'wrong');
    expect(mismatch([{ format: 'pdf' }])).toBeUndefined();

    expect(resolveStructuredDeliverableContract({
      outputs: [{ format: 'markdown', edit: true }],
      inputs: ['brief.md', 'ref.pdf'],
    }).preservedInputs).toEqual(['ref.pdf']);
  });

  it('matches word, excel, powerpoint, markdown and case/dot variants in the shared matcher', () => {
    const positive: Array<[string, string]> = [
      ['markdown', 'brief.md'],
      ['md', 'brief.markdown'],
      ['.MARKDOWN', 'BRIEF.MD'],
      ['word', 'memo.doc'],
      ['word', 'memo.docx'],
      ['.WORD', 'MEMO.DOCX'],
      ['excel', 'sheet.xls'],
      ['excel', 'sheet.xlsx'],
      ['.Excel', 'SHEET.XLS'],
      ['powerpoint', 'deck.ppt'],
      ['powerpoint', 'deck.pptx'],
      ['.PowerPoint', 'DECK.PPTX'],
      ['image', 'cover.png'],
      ['html', 'page.htm'],
      ['jpg', 'photo.jpeg'],
      ['ppt', 'deck.pptx'],
    ];
    for (const [format, fileName] of positive) {
      expect(formatMatchesFileExtension(format, fileName), `${format} -> ${fileName}`).toBe(true);
    }
    const negative: Array<[string, string]> = [
      ['pdf', 'notes.md'],
      ['word', 'brief.md'],
      ['excel', 'notes.csv'],
      ['powerpoint', 'deck.pdf'],
      ['markdown', 'README'],
    ];
    for (const [format, fileName] of negative) {
      expect(formatMatchesFileExtension(format, fileName), `${format} !-> ${fileName}`).toBe(false);
    }
  });
});
