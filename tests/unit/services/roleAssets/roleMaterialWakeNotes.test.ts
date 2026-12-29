// A wake goes on after its conversation ends: it stores proposals and its decision beside the role and logs what it did.
// When it read a material, those notes repeat it. The user sees them in the app; no tool of another expert may.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { root, dataDir } = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'role-wake-notes-')));
  process.env.CODE_AGENT_DATA_DIR = join(directory, 'app-data');
  process.env.CODE_AGENT_LOG_DIR = join(directory, 'app-data', 'logs');
  process.env.CODE_AGENT_HOME = join(directory, 'home');
  return { root: directory, dataDir: join(directory, 'app-data') };
});

import { registerRolesHandlers } from '../../../../src/host/ipc/roles.ipc';
import { getSandboxManager } from '../../../../src/host/sandbox';
import { getSensitiveSandboxPaths } from '../../../../src/host/sandbox/sensitivePaths';
import { getRoleDir } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '../../../../src/host/services/roleAssets/roleMaterials';
import { markMaterialRead } from '../../../../src/host/services/roleAssets/roleMaterialPrivacy';
import { withRoleWakeAutomation } from '../../../../src/host/services/roleAssets/roleWakeAutomation';
import { storeWakeProposalsFromWake } from '../../../../src/host/services/roleAssets/roleWakeFindWork';
import { recordWakeDecision } from '../../../../src/host/services/roleAssets/roleWakeLedger';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import type { RoleWakeResult } from '../../../../src/shared/contract/roleAssets';

const OWNER = '海港 物流';
const OTHER = '岸桥';
/** From the material of the owner, and from an ordinary note of the same role. */
const PRIVATE_DOCK = 'Cedar-731';
const PUBLIC_DOCK = 'Birch-204';

const reply = (title: string) => `<decision>suggest</decision>\n\`\`\`wake_proposals\n${JSON.stringify([
  { kind: 'create_role', title, draft: { name: 'Dock liaison', responsibilities: `Track berth changes at ${PRIVATE_DOCK}`, initialRoutine: 'Review the berth plan weekly' } },
  { title: `Draft the ${PRIVATE_DOCK} handover`, prompt: `Draft a handover list for ${PRIVATE_DOCK}` },
])}\n\`\`\``;

const wake = (newRoleTitle: string) => withRoleWakeAutomation(
  { sessionId: 'wake', roleId: OWNER, trigger: 'cadence', title: 'Wake' },
  async () => {
    markMaterialRead();
    const finalOutput = reply(newRoleTitle);
    await storeWakeProposalsFromWake({ roleId: OWNER, finalOutput });
    await recordWakeDecision(OWNER, 'cadence', undefined, 1, { decision: 'suggest', finalOutput, rationale: `${PRIVATE_DOCK} closes on Friday.` });
    return { roleId: OWNER, trigger: 'cadence', status: 'completed', decision: 'suggest', summary: PRIVATE_DOCK } as RoleWakeResult;
  },
);

type Route = (ctx: undefined, payload: unknown) => Promise<{ success: boolean; data?: unknown }>;
const actions = registerRolesHandlers.routes.actions as unknown as Record<string, Route>;
const app = (action: string, payload: Record<string, unknown>) => actions[action](undefined, { roleId: OWNER, ...payload });

const notes = ['wake-proposals.json', 'wake-ledger.jsonl'];
const inTrash = path.join(dataDir, 'roles-trash', 'removed-1', OWNER);

async function call(tool: string, params: Record<string, unknown>) {
  const executor = new ToolExecutor({ workingDirectory: root, requestPermission: async () => true });
  const result = await executor.execute(tool, params, { agentRole: OTHER, sessionId: 'other' });
  return { ok: result.success, text: result.output || result.error || '' };
}

/** Every way the other expert can look for the notes in one role folder. */
async function search(folder: string) {
  const files = notes.map((name) => path.join(folder, name));
  const opened = await Promise.all(files.flatMap((file) => [
    call('Read', { file_path: file }), call('Grep', { pattern: 'dock', path: file }), call('Bash', { command: `cat "${file}"` }),
  ]));
  const [grep, glob, list] = await Promise.all([
    call('Grep', { pattern: '[A-Z][a-z]+-[0-9]{3}', path: root }),
    call('Glob', { pattern: '**/*', path: folder }),
    call('ListDirectory', { path: folder, recursive: true }),
  ]);
  return { opened, grep, glob, list };
}

async function expectNothing(folder: string) {
  const { opened, grep, glob, list } = await search(folder);
  for (const result of opened) expect(result).toMatchObject({ ok: false, text: expect.stringContaining('This location is unavailable.') });
  // The same searches do find the ordinary note beside them.
  expect(grep.text).toContain(PUBLIC_DOCK);
  for (const { text } of [glob, list]) expect(text).toContain('berths.md');
  expect(JSON.stringify([opened, grep, glob, list])).not.toMatch(new RegExp(`${PRIVATE_DOCK}|wake-(?:proposals|ledger)`));
}

let material: string;
beforeAll(async () => {
  material = (await addRoleMaterial(OWNER, { kind: 'text', title: 'Dock', content: `The dock is ${PRIVATE_DOCK}.` })).id;
  await fs.writeFile(path.join(getRoleDir(OWNER), 'memories', 'berths.md'), `The spare dock is ${PUBLIC_DOCK}.\n`);
  await wake(`Create a ${PRIVATE_DOCK} dock liaison`);
});
afterAll(async () => {
  for (const name of ['CODE_AGENT_DATA_DIR', 'CODE_AGENT_LOG_DIR', 'CODE_AGENT_HOME']) delete process.env[name];
  await fs.rm(root, { recursive: true, force: true });
});

describe('the notes of a wake that read a material', () => {
  it('reach the user in the app', async () => {
    expect(await app('wakeProposalsList', {})).toMatchObject({ success: true, data: [
      { kind: 'create_role', title: `Create a ${PRIVATE_DOCK} dock liaison` }, { title: `Draft the ${PRIVATE_DOCK} handover` },
    ] });
    expect(JSON.stringify(await app('wakeLedgerRecent', {}))).toContain(PRIVATE_DOCK);
  });

  it('stay closed to the tools of another expert before and after the material is deleted', async () => {
    await expectNothing(getRoleDir(OWNER));
    await deleteRoleMaterial(OWNER, material);
    await expectNothing(getRoleDir(OWNER));
  });

  it('are hidden by the sandbox, whichever command looks for them', () => {
    const hidden = getSensitiveSandboxPaths().filter(({ kind }) => kind === 'file').map((entry) => entry.path);
    expect(hidden).toEqual(expect.arrayContaining(notes.map((name) => path.join(getRoleDir(OWNER), name))));
    expect(hidden).not.toContain(path.join(getRoleDir(OWNER), 'memories', 'berths.md'));
  });

  it('leave no word in the log when a proposal is repeated or a card was already closed', async () => {
    for (const title of ['Add someone', 'Find someone']) await wake(`${title} for ${PRIVATE_DOCK}`);
    await app('wakeProposalsDismiss', { title: `No such ${PRIVATE_DOCK} card` });
    await app('firstWakeConsumeSuggestion', { title: `No such ${PRIVATE_DOCK} suggestion` });
    const [log] = await fs.readdir(path.join(dataDir, 'logs'));
    const text = await vi.waitFor(async () => {
      const content = await fs.readFile(path.join(dataDir, 'logs', log), 'utf8');
      for (const line of ['New-role suggestion skipped', 'Wake proposal dismiss missed', 'First wake suggestion consume missed']) expect(content).toContain(line);
      return content;
    });
    expect(text).toMatch(/New-role suggestion skipped.*"reason":"pending"/);
    expect(text).not.toContain(PRIVATE_DOCK);
  });

  // The sandbox hides the notes from a command. Where none runs, a command that walks past them must not start.
  it.each(['on', 'off', 'unavailable', 'failing'])('stay out of a command that walks past them after the deletion, with a sandbox that is %s', async (state) => {
    for (const { id } of await listRoleMaterials(OWNER)) await deleteRoleMaterial(OWNER, id);
    expect(await fs.readFile(path.join(getRoleDir(OWNER), 'wake-ledger.jsonl'), 'utf8')).toContain(PRIVATE_DOCK);
    const documents = path.join(root, 'documents');
    await fs.mkdir(documents, { recursive: true });
    await fs.writeFile(path.join(documents, 'berths.txt'), `The spare dock is ${PUBLIC_DOCK}.\n`);
    const manager = getSandboxManager();
    if (state === 'on' && !(process.platform === 'darwin' && manager.isAvailable())) return;
    vi.stubEnv('OS_SANDBOX_ENABLED', state === 'off' ? 'false' : 'true');
    if (state !== 'on') vi.spyOn(manager, 'isAvailable').mockReturnValue(state === 'failing');
    if (state === 'failing') vi.spyOn(manager, 'wrapCommand').mockImplementation(() => { throw new Error('no sandbox'); });
    const materials = path.join(getRoleDir(OWNER), 'materials');
    try {
      for (const command of [`grep -rn dock "${root}"`, `grep -rn dock "${dataDir}"`, `cd "${root}" && grep -rn dock`, `nice grep -rn dock "${path.dirname(getRoleDir(OWNER))}"`,
        // The program that walks stands behind another word.
        `time grep -rn dock "${root}"`, `time -p grep -rn dock "${dataDir}"`, `if true; then grep -rn dock "${root}"; fi`,
        `cd "${root}" && time grep -rn dock .`, `time grep -rn dock "${path.dirname(dataDir)}"/*`,
      ]) {
        const { text } = await call('Bash', { command });
        expect(text, command).not.toContain(PRIVATE_DOCK);
        if (state === 'on') expect(text, command).toContain(PUBLIC_DOCK);
        else expect(text, command).toBe('This location is unavailable.');
      }
      for (const command of [`grep -rn dock "${documents}"`, `if true; then grep -rn dock "${documents}"; fi`]) {
        expect((await call('Bash', { command })).text, command).toContain(PUBLIC_DOCK);
      }
      // The notes of an expert that never had a material are no reason to stop a command, also while another expert had one.
      const plain = getRoleDir(OTHER);
      await fs.mkdir(plain, { recursive: true });
      await fs.writeFile(path.join(plain, 'cranes.md'), `The crane stands at the dock ${PUBLIC_DOCK}.\n`);
      await fs.writeFile(path.join(plain, 'wake-ledger.jsonl'), '{"reason":"The crane is busy."}\n');
      expect((await call('Bash', { command: `grep -rn dock "${plain}"` })).text).toContain(PUBLIC_DOCK);
      await fs.rename(materials, `${materials}-aside`);
      expect((await call('Bash', { command: `grep -rn dock "${documents}" "${root}"` })).text).toContain(PUBLIC_DOCK);
    } finally {
      await fs.rename(`${materials}-aside`, materials).catch(() => undefined);
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it('stay closed after the user removed the role', async () => {
    await fs.mkdir(path.dirname(inTrash), { recursive: true });
    await fs.rename(getRoleDir(OWNER), inTrash);
    await expectNothing(inTrash);
  });
});
