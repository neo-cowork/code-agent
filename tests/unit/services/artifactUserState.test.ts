import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleArtifactUserState } from '../../../src/host/ipc/workspaceArtifactUserState';

describe('artifact user-state workspace handler', () => {
  let directory: string;
  let workspace: string;
  let filePath: string;
  let sidecar: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'artifact-user-state-'));
    workspace = join(directory, 'workspace');
    filePath = join(workspace, 'checklist.html');
    sidecar = filePath + '.user-state.json';
    await mkdir(workspace);
    await writeFile(filePath, '<textarea id="note"></textarea>');
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reads and atomically merges edits, including false and cleared notes', async () => {
    expect(await handleArtifactUserState({ filePath }, workspace)).toEqual({});
    expect(await readdir(workspace)).toEqual(['checklist.html']);
    await handleArtifactUserState({ filePath, edits: { first: true, second: true, note: 'hello' } }, workspace);
    await handleArtifactUserState({ filePath, edits: { first: false, note: '' } }, workspace);
    const expected = { first: false, second: true, note: '' };
    expect(await handleArtifactUserState({ filePath }, workspace)).toEqual(expected);
    expect(await readFile(sidecar, 'utf8')).toBe(JSON.stringify(expected));
    expect(await readFile(filePath, 'utf8')).toBe('<textarea id="note"></textarea>');
    expect((await readdir(workspace)).sort()).toEqual(['checklist.html', 'checklist.html.user-state.json']);
  });

  it('rejects traversal even when it resolves within the workspace, and cannot write outside', async () => {
    const outside = join(directory, 'outside.html');
    await writeFile(outside, '<p>Outside</p>');
    const paths = [outside, `${workspace}${sep}..${sep}outside.html`,
      `${workspace}${sep}..${sep}workspace${sep}checklist.html`, 'checklist.html'];
    for (const target of paths) {
      await expect(handleArtifactUserState({ filePath: target, edits: { checked: true } }, workspace)).rejects.toThrow();
    }
    expect((await readdir(directory)).sort()).toEqual(['outside.html', 'workspace']);
    expect(await readdir(workspace)).toEqual(['checklist.html']);
  });

  it('rejects an escaping artifact link and symlink or hardlink sidecars without reading or modifying them', async () => {
    const outside = join(directory, 'outside.html');
    await writeFile(outside, '{"private":"unchanged"}');
    const alias = join(workspace, 'alias.html');
    await symlink(outside, alias);
    const outsideAlias = join(directory, 'alias.html');
    await symlink(filePath, outsideAlias);
    await expect(handleArtifactUserState({ filePath: outsideAlias, edits: { note: 'new' } }, workspace)).rejects.toThrow();
    await expect(handleArtifactUserState({ filePath: alias, edits: { note: 'new' } }, workspace)).rejects.toThrow();
    for (const createLink of [symlink, link]) {
      await createLink(outside, sidecar);
      await expect(handleArtifactUserState({ filePath }, workspace)).rejects.toThrow();
      await expect(handleArtifactUserState({ filePath, edits: { note: 'new' } }, workspace)).rejects.toThrow();
      expect(await readFile(outside, 'utf8')).toBe('{"private":"unchanged"}');
      await rm(sidecar);
    }
    expect((await readdir(workspace)).sort()).toEqual(['alias.html', 'checklist.html']);
  });

  it('rejects invalid values, oversized individual notes and aggregate UTF-8 payloads', async () => {
    const large = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [index, '界'.repeat(4096)]));
    for (const edits of [{ note: ['no'] }, { note: 'x'.repeat(4097) }, large]) {
      await expect(handleArtifactUserState({ filePath, edits }, workspace)).rejects.toThrow();
    }
    expect(await readdir(workspace)).toEqual(['checklist.html']);
  });
});
