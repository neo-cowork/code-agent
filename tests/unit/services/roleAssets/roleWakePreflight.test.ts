import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { restoreWakeCheckpoint } from '../../../../src/host/services/roleAssets/roleWakePreflight';

vi.mock('../../../../src/host/services/roleAssets/roleAssetPaths', () => ({
  getRoleDir: (directory: string) => directory,
  getProjectKey: () => 'test',
}));

it.each([
  ['Not read: Mail', false],
  ['NOT READ: Calendar', false],
  ['未读取：Mail', false],
  ['Checked the schedule.', true],
] as const)('checkpoint commit for %s', async (body, committed) => {
  const directory = await mkdtemp(join(tmpdir(), 'wake-checkpoint-'));
  try {
    const file = join(directory, 'wake-inputs-test.json');
    const initial = { pending: 'run' };
    const next = { at: 1, hash: 'snapshot', seenKeys: ['mail:1'] };
    await writeFile(file, JSON.stringify(initial));
    const wake = restoreWakeCheckpoint(directory, directory, { ...initial, ...next, sources: [] });
    await wake.commit!(body + '<decision>report</decision>', []);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(committed ? next : initial);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
