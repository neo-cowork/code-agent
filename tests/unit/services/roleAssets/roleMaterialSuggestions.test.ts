// A wake that read a material suggests work in its words. After the user deletes the material, no card, no stale click
// and no later wake may bring those words back. Suggestions that have nothing to do with a material stay.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { root } = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'role-suggestions-')));
  process.env.CODE_AGENT_DATA_DIR = join(directory, 'app-data');
  return { root: directory };
});

const sessions = new Map<string, unknown>();
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async (id: string) => sessions.get(id) ?? null }),
}));

import { registerRolesHandlers } from '../../../../src/host/ipc/roles.ipc';
import { getSensitiveSandboxPaths } from '../../../../src/host/sandbox/sensitivePaths';
import { getRoleDir, getRoleFirstWakePath, getRoleWakeProposalsPath } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { markMaterialRead } from '../../../../src/host/services/roleAssets/roleMaterialPrivacy';
import { withRoleWakeAutomation } from '../../../../src/host/services/roleAssets/roleWakeAutomation';
import { buildFirstWeekFindWorkPrompt, resolveWakeExternalDelta, storeWakeProposalsFromWake } from '../../../../src/host/services/roleAssets/roleWakeFindWork';
import type { RoleWakeResult } from '../../../../src/shared/contract/roleAssets';

/** Each fact stands in one of the three materials. */
const FACTS = ['Cedar-731', '413 cartons', 'harbor.example/slots'];
const REVEALING = { title: 'Confirm Cedar-731 for Friday', prompt: 'Confirm the dock Cedar-731 for 413 cartons.' };
const GENERIC = { title: 'Prepare the handover', prompt: 'List 413 cartons at Cedar-731, see https://harbor.example/slots.' };
const UNRELATED = { title: 'Tidy the tide table', prompt: 'Tidy the tide table of this week.' };

let role = '';
beforeEach(() => { role = `harbor-${randomUUID().slice(0, 8)}`; });
afterAll(async () => {
  delete process.env.CODE_AGENT_DATA_DIR;
  await fs.rm(root, { recursive: true, force: true });
});

type Route = (ctx: undefined, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string } }>;
const actions = registerRolesHandlers.routes.actions as unknown as Record<string, Route>;
const app = (action: string, payload: Record<string, unknown> = {}) => actions[action](undefined, { roleId: role, ...payload });
const cards = async () => ((await app('wakeProposalsList')).data as Array<{ title: string }>).map(({ title }) => title);

async function addAll(): Promise<string[]> {
  const materials = [
    { kind: 'link', title: 'Slots', content: 'https://harbor.example/slots' },
    { kind: 'text', title: 'Dock', content: 'The dock is Cedar-731.' },
    { kind: 'file', title: 'cartons.txt', base64: Buffer.from('413 cartons').toString('base64') },
  ];
  const added = [];
  for (const material of materials) added.push(((await app('addMaterial', { material })).data as { id: string }).id);
  return added;
}

type Suggestion = { title: string; prompt: string };
const block = (suggestions: Suggestion[]) => `\`\`\`wake_proposals\n${JSON.stringify(suggestions)}\n\`\`\``;
/** Wakes are minutes apart. On a fast machine two of them, or a deletion and a wake, would share a millisecond here. */
const laterMoment = async () => { for (const now = Date.now(); Date.now() <= now;) await new Promise((resolve) => setTimeout(resolve, 1)); };
const wake = async (suggestions: Suggestion[], options: { reads?: boolean; startedAt?: number; resuming?: boolean; meanwhile?: () => Promise<unknown>; after?: () => Promise<unknown> } = {}) => {
  await laterMoment();
  return withRoleWakeAutomation({
    sessionId: 'wake', roleId: role, trigger: 'cadence', title: 'Wake', resuming: options.resuming,
    ...(options.startedAt ? { recovery: { startedAt: options.startedAt } } : {}),
  }, async () => {
    if (options.reads !== false) markMaterialRead();
    await options.meanwhile?.();
    await storeWakeProposalsFromWake({ roleId: role, finalOutput: block(suggestions) });
    await options.after?.();
    return { roleId: role, trigger: 'cadence', status: 'completed', decision: 'suggest', summary: '' } as RoleWakeResult;
  });
};

/** What the next wake is told, on an ordinary day and in the first week. */
const nextWake = async () => `${(await resolveWakeExternalDelta({ roleId: role, hasProducts: true, sourceNames: ['mail'] })).section}
${await buildFirstWeekFindWorkPrompt(role, { level: 'suggest' } as never)}`;

const kept = async () => {
  const files = (await fs.readdir(getRoleDir(role), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return (await Promise.all(files.map((entry) => fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')))).join('\n');
};

async function expectNoFact() {
  const seen = [JSON.stringify(await app('wakeProposalsList')), JSON.stringify(await app('firstWakeGet')), await nextWake()].join('\n');
  for (const text of [...FACTS, GENERIC.title]) expect(seen).not.toContain(text);
}

describe('the suggestions of a wake that read a material', () => {
  it('go with the first material that is deleted, and unrelated ones stay', async () => {
    const [link, note, file] = await addAll();
    await wake([UNRELATED], { reads: false });
    await wake([REVEALING]);
    expect(await cards()).toEqual([UNRELATED.title, REVEALING.title]);
    expect(await nextWake()).toContain(REVEALING.title);

    expect(await app('deleteMaterial', { id: link })).toEqual({ success: true, data: true });
    await expectNoFact();
    expect(await cards()).toEqual([UNRELATED.title]);
    expect(await nextWake()).toContain(UNRELATED.title);
    // The next wake knows only what is left, and its suggestions go the same way.
    await wake([{ title: 'Count the cartons', prompt: 'Count the 413 cartons.' }]);
    expect(await cards()).toEqual([UNRELATED.title, 'Count the cartons']);
    for (const id of [note, file]) await app('deleteMaterial', { id });
    await expectNoFact();
    expect(await kept()).not.toMatch(/Cedar-731|413 cartons|harbor\.example/);
    expect(await app('wakeProposalsAccept', { title: UNRELATED.title })).toMatchObject({ success: true, data: { prompt: UNRELATED.prompt } });
  });

  it('start nothing from a card that is still on a screen', async () => {
    const [link] = await addAll();
    await wake([REVEALING, GENERIC]);
    expect(await cards()).toEqual([REVEALING.title, GENERIC.title]);
    await app('deleteMaterial', { id: link });
    for (const { title } of [REVEALING, GENERIC]) {
      expect(await app('wakeProposalsAccept', { title })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    }
    await expectNoFact();
  });

  it('are forgotten too when the user had dismissed them, and other dismissals still count', async () => {
    const [link] = await addAll();
    await wake([UNRELATED], { reads: false });
    await wake([REVEALING]);
    for (const { title } of [UNRELATED, REVEALING]) await app('wakeProposalsDismiss', { title });
    expect(await nextWake()).toContain(REVEALING.title);
    await app('deleteMaterial', { id: link });
    await expectNoFact();
    expect(await nextWake()).toContain(UNRELATED.title);
  });

  it('do not appear when the material goes while the wake is running', async () => {
    const [link] = await addAll();
    await wake([REVEALING, GENERIC], { meanwhile: () => app('deleteMaterial', { id: link }) });
    expect(await cards()).toEqual([]);
    await expectNoFact();
  });

  it('go at once while that wake still works on its goal', async () => {
    const [link, note] = await addAll();
    await wake([UNRELATED], { reads: false });
    await wake([REVEALING], { after: async () => {
      await app('wakeProposalsDismiss', { title: REVEALING.title });
      await app('deleteMaterial', { id: link });
      await expectNoFact();
    } });
    await expectNoFact();
    // A running wake that has read nothing keeps its suggestion.
    await wake([GENERIC], { reads: false, after: () => app('deleteMaterial', { id: note }) });
    expect(await cards()).toEqual([UNRELATED.title, GENERIC.title]);
  });

  it('do not appear either when the application restarted before that wake went on', async () => {
    await addAll();
    const startedAt = Date.now();
    const materials = path.join(getRoleDir(role), 'materials');
    // The process that deleted the material is gone. The folder still tells.
    await fs.rm(path.join(materials, (await fs.readdir(materials))[0]!), { recursive: true });
    await fs.utimes(materials, new Date(startedAt + 1000), new Date(startedAt + 1000));
    await wake([REVEALING], { resuming: true, startedAt });
    expect(await cards()).toEqual([]);
    // Nothing went since this one began, so its card stays until something does.
    await wake([GENERIC], { resuming: true, startedAt: startedAt + 2000 });
    expect(await cards()).toEqual([GENERIC.title]);
    for (const id of (await fs.readdir(materials))) await app('deleteMaterial', { id });
    await expectNoFact();
  });

  it('do not come back through a change that was under way', async () => {
    const [link] = await addAll();
    await wake([UNRELATED], { reads: false });
    await wake([REVEALING]);
    // The click has read the whole file and is about to write it back when the material goes.
    const { mkdir } = fs;
    let proceed = () => {};
    const waits = new Promise<void>((resolve) => { proceed = resolve; });
    const reached = new Promise<void>((resolve) => {
      vi.spyOn(fs, 'mkdir').mockImplementation(async (...args: Parameters<typeof mkdir>) => { resolve(); await waits; return mkdir(...args); });
    });
    syncBuiltinESMExports();
    try {
      const click = app('wakeProposalsDismiss', { title: UNRELATED.title });
      await reached;
      const deletion = app('deleteMaterial', { id: link });
      setTimeout(proceed, 200);
      expect(await Promise.all([click, deletion])).toMatchObject([{ success: true }, { success: true }]);
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    }
    const state = JSON.parse(await fs.readFile(getRoleWakeProposalsPath(role), 'utf8')) as { proposals: unknown[]; dismissed: Array<{ title: string }> };
    expect(state.proposals).toEqual([]);
    expect(state.dismissed.map(({ title }) => title)).toEqual([UNRELATED.title]);
  });

  it('are listed in a file that no command may read', async () => {
    const [link] = await addAll();
    await wake([REVEALING]);
    const list = path.join(getRoleDir(role), 'material-suggestions.json');
    expect(await fs.readFile(list, 'utf8')).toContain(REVEALING.title);
    expect(getSensitiveSandboxPaths().map((entry) => entry.path)).toContain(list);
    await app('deleteMaterial', { id: link });
    await expect(fs.access(list)).rejects.toThrow();
  });
});

describe('the first suggestions of a new expert', () => {
  const read = [{ toolCalls: [{ name: 'MemoryRead', arguments: { scope: 'materials', filename: 'index' } }] }];
  it.each([['that read a material', read, []], ['that read none', [{ toolCalls: [] }], [GENERIC]]])('%s', async (_, messages, left) => {
    const [link] = await addAll();
    sessions.set('first', { messages });
    await fs.writeFile(getRoleFirstWakePath(role), JSON.stringify({
      state: 'completed', enqueuedAt: 1, sessionId: 'first', sourcesMode: 'connected', suggestions: [GENERIC],
    }));
    await app('deleteMaterial', { id: link });
    expect((await app('firstWakeGet')).data).toMatchObject({ state: left.length ? 'completed' : 'skipped', suggestions: left });
  });
});
