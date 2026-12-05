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
