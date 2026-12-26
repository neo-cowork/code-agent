import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roleMaterialHandlers } from '../../../../src/host/ipc/roleMaterials.ipc';
import { getRoleDir } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '../../../../src/host/services/roleAssets/roleMaterials';
import { evaluateToolSlotDataDirAccess } from '../../../../src/host/security/slotDataDirGuard';
import { memoryReadModule } from '../../../../src/host/tools/modules/lightMemory/memoryRead';
import type { ToolContext } from '../../../../src/host/protocol/tools';

let root: string;
const signal = new AbortController().signal;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'role-materials-'));
  vi.stubEnv('CODE_AGENT_HOME', root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

async function readAs(roleId: string | undefined, filename: string) {
  const handler = await memoryReadModule.createHandler();
  return handler.execute(
    { scope: 'materials', filename, roleId: 'role-a' },
    { abortSignal: signal, subagent: roleId ? { agentRole: roleId } : undefined } as ToolContext,
    async () => ({ allow: true }),
  );
}

describe('role materials IPC and on-demand tools', () => {
  it('adds all three kinds through IPC and reads them only for the active role', async () => {
    const roleId = 'role-a';
    const materials = [
      { kind: 'link', title: 'Source', content: 'https://example.com/source' },
      { kind: 'text', title: 'Brief', content: 'Keep the original briefing.' },
      { kind: 'file', title: 'fixture.md', content: 'The copied fixture.' },
    ] as const;
    const items = await Promise.all(materials.map(({ kind, title, content }) =>
      roleMaterialHandlers.addMaterial(undefined, {
        roleId,
        material: kind === 'file' ? { kind, title, base64: Buffer.from(content).toString('base64') } : { kind, title, content },
      })));
    expect(items.every((item) => item.success)).toBe(true);
    expect((await roleMaterialHandlers.listMaterials(undefined, { roleId })).data).toHaveLength(3);
    const index = await readAs(roleId, 'index');
    expect(index.ok && JSON.parse(index.output)).toEqual(expect.arrayContaining(items.map((item) => item.data)));
    expect(index.ok && index.output).not.toContain(materials[1].content);
    expect(await readAs('role-b', 'index')).toMatchObject({ ok: true, output: '[]' });
    expect(await readAs(undefined, 'index')).toMatchObject({ ok: false });
    for (const [position, { data }] of items.entries()) {
      expect(await readAs(roleId, data.id)).toMatchObject({ ok: true, output: expect.stringContaining(materials[position].content) });
      expect(await readAs('role-b', data.id)).toMatchObject({ ok: false });
    }
    const materialRoot = path.join(getRoleDir(roleId), 'materials');
    const noteIndex = JSON.parse(await fs.readFile(path.join(materialRoot, items[1].data.id, 'index.json'), 'utf8'));
    expect(noteIndex).toMatchObject({ type: 'reference', scope: 'role' });
    expect(noteIndex).not.toHaveProperty('content');
    const file = items[2].data;
    const stored = path.join(getRoleDir(roleId), 'materials', file.id, 'file.md');
    expect(await fs.readFile(stored, 'utf8')).toBe(materials[2].content);
    expect(evaluateToolSlotDataDirAccess('Read', { file_path: stored }, root)).toMatchObject({ allowed: false });
    expect(await roleMaterialHandlers.deleteMaterial(undefined, { roleId: 'role-b', id: file.id })).toMatchObject({ data: false });
    expect(await roleMaterialHandlers.deleteMaterial(undefined, { roleId, id: file.id })).toMatchObject({ data: true });
    await expect(fs.stat(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readAs(roleId, file.id)).toMatchObject({ ok: false });
    expect(await listRoleMaterials(roleId)).toHaveLength(2);
    expect((await fs.readdir(materialRoot)).sort()).toEqual([items[0].data.id, items[1].data.id].sort());
  });

  it('rejects traversal through role IDs, material IDs, filenames, and role directory symlinks', async () => {
    await expect(listRoleMaterials('../role-a')).rejects.toThrow('ROLE_MATERIAL_INVALID_ROLE');
    await expect(deleteRoleMaterial('role-a', '../role-b')).rejects.toThrow('ROLE_MATERIAL_INVALID_ID');
    await expect(addRoleMaterial('role-a', { kind: 'file', title: '../foo.md', base64: 'YQ==' }))
      .rejects.toThrow('ROLE_MATERIAL_INVALID_FILE');
    const item = await addRoleMaterial('role-a', { kind: 'text', title: 'Brief', content: 'Private' });
    await fs.symlink(getRoleDir('role-a'), getRoleDir('role-b'), 'dir');
    await expect(listRoleMaterials('role-b')).rejects.toThrow('ROLE_MATERIAL_UNSAFE_DIRECTORY');
    expect(await readAs('role-b', item.id)).toMatchObject({ ok: false });
  });
});
