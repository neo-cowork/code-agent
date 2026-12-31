import { createHash } from 'node:crypto';
import * as fs from 'fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let root: string;
const name = 'weekly-brief-steps';
const folder = () => path.join(root, 'skills', name);
const target = () => path.join(folder(), 'SKILL.md');
const queue = () => import('../../../../src/host/services/skills/skillDraftQueue');
const config = () => ({
  getUserConfigDir: () => root,
  getSkillsDir: () => ({ user: { new: path.join(root, 'skills'), legacy: path.join(root, 'legacy') } }),
});
vi.mock('../../../../src/host/config', () => config());
vi.mock('../../../../src/host/config/configPaths', () => config());
vi.mock('../../../../src/host/services/skills/distillSignalStore', () => ({
  getDistillPositiveEvidenceCount: () => 3,
  getSkillPromotionEvidenceThreshold: () => 3,
  registerDistilledSkillPromotion: () => ({}),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../../src/host/services/skills/builtinSkills', () => ({ getBuiltinSkills: () => [] }));
vi.mock('../../../../src/host/services/cloud', () => ({ getCloudConfigService: () => ({ getSkills: () => [] }) }));
vi.mock('../../../../src/host/services/skills/skillRepositoryService', () => ({
  getSkillRepositoryService: () => ({ initialize: vi.fn(), isSkillEnabled: () => true }),
}));
vi.mock('../../../../src/host/services/toolSearch', () => ({
  getToolSearchService: () => ({ clearSkills: vi.fn(), registerSkills: vi.fn() }),
}));
vi.mock('../../../../src/host/skills/marketplace/installService', () => ({ getEnabledSkillDescriptors: () => [] }));
vi.mock('../../../../src/host/skills/marketplace/installedPluginRescan', () => ({
  rescanStaleInstalledPlugins: async () => ({ rescanned: 0, blocked: [] }),
}));
vi.mock('fs/promises', async importOriginal => {
  const disk = await importOriginal<typeof import('fs/promises')>();
  return { ...disk, link: vi.fn(disk.link), rm: vi.fn(disk.rm), writeFile: vi.fn(disk.writeFile) };
});

beforeEach(async () => {
  vi.resetModules();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-update-'));
});
afterEach(async () => {
  vi.resetAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function discover() {
  const { SkillDiscoveryService } = await import('../../../../src/host/services/skills/skillDiscoveryService');
  const service = new SkillDiscoveryService({ includeClaudeLegacySkills: false });
  await service.initialize(root);
  return service.getSkill(name);
}

async function seed(patternKey: string) {
  const { enqueueSkillDraft } = await queue();
  return (await enqueueSkillDraft({
    name, description: 'Weekly brief ' + patternKey, patternKey, sessionId: 'weekly',
    origin: 'llm-review', body: '[IF weekly brief]\n1. Summarize ' + patternKey,
  }))!;
}

async function interrupt(stop: 'link' | 'published' | 'ledger' | 'first' | 'backup') {
  const { confirmSkillDraft, getSkillDraftsDir, listSkillDrafts } = await queue();
  const ledger = path.join(getSkillDraftsDir(), 'accepted.json');
  if (stop !== 'first') {
    const old = await seed('old');
    expect((await confirmSkillDraft(old.id)).success).toBe(true);
    if (stop === 'backup') {
      await fs.writeFile(ledger, JSON.stringify([{ patternKey: 'old', skillName: name, acceptedAt: 1 }]));
      await fs.appendFile(target(), '\r\nPersonal edit\r\n');
    }
  }
  const before = stop === 'first' ? null : await fs.readFile(target());
  const draft = await seed('new');
  const approval = before && (stop === 'backup')
    ? { backupAndReplace: createHash('sha256').update(before).digest('hex') } : undefined;
  const disk = await vi.importActual<typeof fs>('fs/promises');
  const parked = Promise.withResolvers<void>();
  function stall() {
    parked.resolve();
    return new Promise<never>(() => {});
  }
  vi.mocked(fs.link).mockImplementation((src, dst) =>
    (stop === 'link') && dst === target() ? stall() : disk.link(src, dst));
  vi.mocked(fs.rm).mockImplementation((file, opts) => {
    if (stop === 'ledger' && file === path.join(getSkillDraftsDir(), draft.id)) return stall();
    if ((stop === 'published' || stop === 'backup') && String(file).endsWith('replacement.tmp')) return stall();
    return disk.rm(file, opts);
  });
  vi.mocked(fs.writeFile).mockImplementation((file, data, opts) =>
    stop === 'first' && file === ledger ? stall() : disk.writeFile(file, data, opts));
  await Promise.race([parked.promise, confirmSkillDraft(draft.id, undefined, approval).then(result => {
    throw new Error('Did not park: ' + JSON.stringify(result));
  })]);
  vi.resetAllMocks();
  const backup = (await fs.readdir(folder())).find(entry => entry.startsWith('backup-'));
  return { before, draft, ledger, backup: path.join(folder(), backup ?? 'none'), listSkillDrafts };
}

it.each(['discovery', 'list', 'edited'])('W1 restores original via %s', async mode => {
  const { before, draft, backup } = await interrupt('link');
  const original = path.join(backup, 'original.md');
  if (mode === 'edited') await fs.appendFile(original, '\r\nUnlisted edit\r\n');
  const expected = mode === 'edited' ? await fs.readFile(original) : before;
  vi.resetModules();
  const { listSkillDrafts, confirmSkillDraft } = await queue();
  if (mode === 'list') {
    await listSkillDrafts();
    expect(await fs.readFile(target())).toEqual(before);
  }
  expect(await discover()).toBeDefined();
  expect(await fs.readFile(target())).toEqual(expected);
  await expect(fs.stat(path.join(backup, 'replacement.tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
  const [card] = await listSkillDrafts();
  expect(card.id).toBe(draft.id);
  if (mode === 'edited') {
    expect(card.nameConflict).toBe(true);
    return;
  }
  expect(card.nameConflict).toBeFalsy();
  expect((await confirmSkillDraft(draft.id)).success).toBe(true);
});

it.each(['published', 'ledger', 'first', 'backup'] as const)('W2 reconciles %s', async stop => {
  const { before, ledger, backup, draft } = await interrupt(stop);
  vi.resetModules();
  const { listSkillDrafts, confirmSkillDraft, getSkillDraftsDir } = await queue();
  expect(await listSkillDrafts()).toEqual([]);
  await expect(fs.stat(path.join(getSkillDraftsDir(), draft.id))).rejects.toMatchObject({ code: 'ENOENT' });
  const entries = JSON.parse(await fs.readFile(ledger, 'utf8'));
  expect(entries.filter((entry: { patternKey: string }) => entry.patternKey === 'new')).toEqual([
    expect.objectContaining({ installedSha256: createHash('sha256').update(await fs.readFile(target())).digest('hex') }),
  ]);
  if (stop === 'backup') expect(await fs.readFile(path.join(backup, 'original.md'))).toEqual(before);
  const next = await seed('later');
  expect((await listSkillDrafts())[0].nameConflict).toBeFalsy();
  expect((await confirmSkillDraft(next.id)).success).toBe(true);
});

it('keeps a post-crash save, the original and the mismatched draft', async () => {
  const { before, backup } = await interrupt('link');
  await fs.writeFile(target(), 'New save');
  vi.resetModules();
  expect((await (await queue()).listSkillDrafts())[0].nameConflict).toBe(true);
  expect(await fs.readFile(target(), 'utf8')).toBe('New save');
  expect(await fs.readFile(path.join(backup, 'original.md'))).toEqual(before);
  await expect(fs.stat(path.join(backup, 'replacement.tmp'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('discovery and listing leave a live update alone', async () => {
  const { backup, listSkillDrafts } = await interrupt('link');
  await discover();
  expect(await listSkillDrafts()).toEqual([]);
  expect(await fs.readdir(backup)).toEqual(['original.md', 'replacement.tmp']);
  await expect(fs.stat(target())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('leaves a deleted skill with a finished backup alone', async () => {
  const backup = path.join(folder(), 'backup-done');
  await fs.mkdir(backup, { recursive: true });
  await fs.writeFile(path.join(backup, 'original.md'), 'Finished');
  await discover();
  await expect(fs.stat(target())).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(path.join(backup, 'original.md'), 'utf8')).toBe('Finished');
});

it('retains both files on restore failure and retries on the next read', async () => {
  const { before, backup, draft } = await interrupt('link');
  vi.resetModules();
  const { confirmSkillDraft, listSkillDrafts } = await queue();
  vi.mocked(fs.link).mockRejectedValueOnce(Object.assign(new Error('restore denied'), { code: 'EACCES' }));
  expect((await confirmSkillDraft(draft.id)).success).toBe(false);
  expect(await fs.readdir(backup)).toEqual(['original.md', 'replacement.tmp']);
  expect((await listSkillDrafts())[0].nameConflict).toBeFalsy();
  expect(await fs.readFile(target())).toEqual(before);
});

it('ignores a symlink posing as an interrupted backup', async () => {
  const other = path.join(root, 'other');
  await fs.mkdir(other);
  await fs.mkdir(folder(), { recursive: true });
  await fs.writeFile(path.join(other, 'original.md'), 'Outside');
  await fs.writeFile(path.join(other, 'replacement.tmp'), 'Pending');
  await fs.symlink(other, path.join(folder(), 'backup-link'), 'dir');
  await discover();
  await expect(fs.stat(target())).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readdir(other)).toEqual(['original.md', 'replacement.tmp']);
});

it('W2 discovery cleans the published backup before the queue records acceptance', async () => {
  const { backup, before, draft, ledger } = await interrupt('backup');
  const published = await fs.readFile(target());
  const marker = path.join(root, 'skill-drafts', draft.id, 'installing.json');
  const { acceptedAt } = JSON.parse(await fs.readFile(marker, 'utf8'));
  expect(acceptedAt).toBeGreaterThan(0);
  expect(await fs.readdir(backup)).toContain('replacement.tmp');

  vi.resetModules();
  expect(await discover()).toMatchObject({ description: 'Weekly brief new' });
  // Check cleanup before listing can recover the same folder.
  expect(await fs.readdir(backup)).toEqual(['original.md']);
  expect(await fs.readFile(path.join(backup, 'original.md'))).toEqual(before);
  expect(await fs.readFile(target())).toEqual(published);

  const { listSkillDrafts } = await queue();
  expect(await listSkillDrafts()).toEqual([]);
  expect(JSON.parse(await fs.readFile(ledger, 'utf8'))).toContainEqual({
    patternKey: 'new', skillName: name, acceptedAt,
    installedSha256: createHash('sha256').update(published).digest('hex'),
  });
});
