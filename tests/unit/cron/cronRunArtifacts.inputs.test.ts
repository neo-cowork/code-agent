// What a cron run reports as its files (N-CONNECTOR-AGENTMAIL-FORWARD-TASK rework r2): a forwarded
// mail's attachments saved before the run, and documents the run only read, are input — the
// file the expert writes is the run's output.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { filterReadOnlyCronArtifacts } from '../../../src/host/cron/cronRunArtifacts';
import { parseCronRunDigest } from '../../../src/shared/cronRunDigest';

const folder = path.join(path.sep, 'tmp', 'neo-work', 'Task_1202_Q4 budget');
const reply = '<cron_summary>Budget reviewed.\nartifact: budget.pdf\nartifact: notes.docx\nartifact: budget-check.xlsx</cron_summary>';

describe('cron run artifacts of a forwarded mail', () => {
  it('drops the saved attachments and documents only read, keeps the spreadsheet the expert wrote', () => {
    const digest = filterReadOnlyCronArtifacts(parseCronRunDigest(reply), {
      workingDirectory: folder,
      inputFiles: [path.join(folder, 'budget.pdf')],
      messages: [
        {
          role: 'assistant',
          toolCalls: [
            { id: 'read-1', name: 'ReadDocument', arguments: { file_path: path.join(folder, 'notes.docx') } },
            { id: 'write-1', name: 'Write', arguments: { file_path: path.join(folder, 'budget-check.xlsx'), content: 'x' } },
          ],
        },
        {
          role: 'tool',
          toolResults: [
            { toolCallId: 'read-1', success: true, output: 'notes' },
            { toolCallId: 'write-1', success: true, output: 'written' },
          ],
        },
      ],
    });
    expect(digest.artifacts).toEqual(['budget-check.xlsx']);
  });

  it('keeps an attachment the expert rewrote during the run', () => {
    const digest = filterReadOnlyCronArtifacts(parseCronRunDigest('<cron_summary>Done.\nartifact: budget.pdf</cron_summary>'), {
      workingDirectory: folder,
      inputFiles: [path.join(folder, 'budget.pdf')],
      messages: [
        { role: 'assistant', toolCalls: [{ id: 'edit-1', name: 'Write', arguments: { file_path: 'budget.pdf', content: 'v2' } }] },
        { role: 'tool', toolResults: [{ toolCallId: 'edit-1', success: true, output: 'written' }] },
      ],
    });
    expect(digest.artifacts).toEqual(['budget.pdf']);
  });
});

// Found live: the summary went into a shared folder next to the task's own. The reply named it
// `share-a/weekly-digest.md`, and the link opened a file in the task folder that was never there.
describe('cron run files written outside the task folder', () => {
  const work = path.join(path.sep, 'tmp', 'neo-work');
  const workspace = path.join(work, 'workspace');
  const run = (named: string, written: string[], extraTool?: { name: string; arguments: Record<string, unknown> }) => {
    const calls = [
      ...written.map((file, index) => ({ id: `write-${index}`, name: 'Write', arguments: { file_path: file, content: 'x' } })),
      ...(extraTool ? [{ id: 'extra', ...extraTool }] : []),
    ];
    return filterReadOnlyCronArtifacts(parseCronRunDigest(`<cron_summary>Done.\nartifact: ${named}</cron_summary>`), {
      workingDirectory: workspace,
      messages: [
        { role: 'assistant', toolCalls: calls },
        { role: 'tool', toolResults: calls.map((call) => ({ toolCallId: call.id, success: true, output: 'ok' })) },
      ],
    }).artifacts;
  };
  const digest = path.join(work, 'share-a', 'weekly-digest.md');

  it.each([
    ['its folder and name', 'share-a/weekly-digest.md'],
    ['a leading ./', './share-a/weekly-digest.md'],
    ['only its name', 'weekly-digest.md'],
    ['quotes', '`share-a/weekly-digest.md`'],
    ['an explanation behind it', 'share-a/weekly-digest.md (new)'],
  ])('stores the real place of a file named with %s', (_case, named) => {
    expect(run(named, [digest])).toEqual([digest]);
    expect(run(named, [digest], { name: 'Bash', arguments: { command: 'ls' } })).toEqual([digest]);
  });

  it.each([
    ['a file inside the task folder', 'pass-count.txt', ['pass-count.txt']],
    ['the task folder copy when both were written', 'share-a/weekly-digest.md', [digest, path.join(workspace, 'share-a/weekly-digest.md')]],
    ['a file of another folder', 'share-b/weekly-digest.md', [digest]],
    ['a name that only ends alike', 'digest.md', [digest]],
    ['a full path', digest, [digest]],
    ['a web address', 'https://example.com/share-a/weekly-digest.md', [digest]],
  ])('keeps %s as written', (_case, named, written) => {
    expect(run(named, written)).toEqual([named]);
  });

  it('keeps the outside file although one of the same name was read in the task folder', () => {
    expect(run('share-a/weekly-digest.md', [digest], { name: 'Read', arguments: { file_path: 'share-a/weekly-digest.md' } })).toEqual([digest]);
  });
});
