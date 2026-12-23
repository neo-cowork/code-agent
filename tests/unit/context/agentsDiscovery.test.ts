import { isProjectConfigTrusted } from '../../../src/host/security/folderTrustService';
import fs, { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/security/folderTrustService', () => ({
  isProjectConfigTrusted: vi.fn(async () => true),
}));

import {
  clearAgentsDiscoveryCache,
  discoverAgentFiles,
  discoverAgentFilesCached,
} from '../../../src/host/context/agentsDiscovery';

describe('agentsDiscovery', () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'agents-discovery-'));
    clearAgentsDiscoveryCache();
    vi.mocked(isProjectConfigTrusted).mockResolvedValue(true);
  });

  afterEach(async () => {
    clearAgentsDiscoveryCache();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('collects trusted ancestors root to leaf, stops at .git, and honors includeParents cache key', async () => {
    await writeFile(join(rootDir, '.git'), 'gitdir: worktree');
    await writeFile(join(rootDir, 'AGENTS.md'), '# Ancestor');
    const leaf = join(rootDir, 'one', 'two');
    await mkdir(leaf, { recursive: true });
    await writeFile(join(rootDir, 'one', 'AGENTS.md'), '# Middle');
    await writeFile(join(leaf, 'AGENTS.md'), '# Leaf');
    const result = await discoverAgentFilesCached(leaf);
    expect(result.files.map(f => f.content)).toEqual(['# Ancestor', '# Middle', '# Leaf']);
    const noParents = await discoverAgentFilesCached(leaf, { includeParents: false });
    expect(noParents.files.map(f => f.content)).toEqual(['# Leaf']);
  });

  it('reads trusted ancestor instructions without listing workspace siblings', async () => {
    await writeFile(join(rootDir, '.git'), 'gitdir: worktree');
    await writeFile(join(rootDir, 'AGENTS.md'), '# Ancestor');
    await Promise.all(Array.from({ length: 100 }, (_, i) => mkdir(join(rootDir, `sibling-${i}`))));
    const workspace = join(rootDir, 'workspace');
    await mkdir(join(workspace, 'child'), { recursive: true });
    await writeFile(join(workspace, 'AGENTS.md'), '# Workspace');
    await writeFile(join(workspace, 'child', 'AGENTS.md'), '# Child');

    const readdir = vi.spyOn(fs, 'readdir');
    try {
      const result = await discoverAgentFiles(workspace, { includeParents: true });
      const listed = readdir.mock.calls.map(([dir]) => dir);
      expect(listed).not.toContain(rootDir);
      expect(listed).toContain(workspace);
      expect(result.files.map(file => file.content)).toEqual(['# Ancestor', '# Workspace', '# Child']);
    } finally {
      readdir.mockRestore();
    }
  });

  it('still inherits a trusted ancestor when the leaf itself has no trust record', async () => {
    await writeFile(join(rootDir, '.git'), 'gitdir: worktree');
    await writeFile(join(rootDir, 'AGENTS.md'), '# Root rules');
    const leaf = join(rootDir, 'child');
    await mkdir(leaf, { recursive: true });
    await writeFile(join(leaf, 'AGENTS.md'), '# Untrusted leaf must not load');
    // 只有根目录有信任记录；叶目录没有（祖先链仍在首个不信任的父目录处停止，见上一例）
    vi.mocked(isProjectConfigTrusted).mockImplementation(async dir => dir === rootDir);
    const result = await discoverAgentFilesCached(leaf);
    expect(result.files.map(f => f.content)).toEqual(['# Root rules']);
    const noParents = await discoverAgentFilesCached(leaf, { includeParents: false });
    expect(noParents.files).toEqual([]);
  });

  it('does not collect instructions beyond a denied ancestor', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Must not enter');
    const leaf = join(rootDir, 'child');
    await mkdir(leaf);
    await writeFile(join(leaf, 'AGENTS.md'), '# Leaf');
    vi.mocked(isProjectConfigTrusted).mockImplementation(async dir => dir !== rootDir);
    const result = await discoverAgentFilesCached(leaf);
    expect(result.files.map(f => f.content)).toEqual(['# Leaf']);
  });

  it('applies maxDepth before traversing nested instruction files', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Root');
    await mkdir(join(rootDir, 'one', 'two'), { recursive: true });
    await writeFile(join(rootDir, 'one', 'AGENTS.md'), '# One');
    await writeFile(join(rootDir, 'one', 'two', 'AGENTS.md'), '# Two');

    const result = await discoverAgentFilesCached(rootDir, {
      maxDepth: 1,
      maxFiles: 10,
    });

    expect(result.files.map((file) => file.relativePath)).toEqual([
      'AGENTS.md',
      join('one', 'AGENTS.md'),
    ]);
  });

  it('also loads CLAUDE.md when AGENTS.md is sparse (< 500 chars, roadmap 1.10)', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Thin\nSee CLAUDE.md');
    await writeFile(join(rootDir, 'CLAUDE.md'), '# Full project guidance\n' + 'rule\n'.repeat(50));

    const result = await discoverAgentFilesCached(rootDir, { maxDepth: 1, maxFiles: 10 });

    expect(result.files.map((file) => file.relativePath)).toEqual([
      'AGENTS.md',
      'CLAUDE.md',
    ]);
    expect(result.combinedInstructions).toContain('Full project guidance');
  });

  it('does not load CLAUDE.md when AGENTS.md is substantial', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Rich\n' + 'a detailed project rule line\n'.repeat(30));
    await writeFile(join(rootDir, 'CLAUDE.md'), '# Legacy guidance');

    const result = await discoverAgentFilesCached(rootDir, { maxDepth: 1, maxFiles: 10 });

    expect(result.files.map((file) => file.relativePath)).toEqual(['AGENTS.md']);
  });

  it('keeps single-file behavior when sparse AGENTS.md has no CLAUDE.md sibling', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Thin');

    const result = await discoverAgentFilesCached(rootDir, { maxDepth: 1, maxFiles: 10 });

    expect(result.files.map((file) => file.relativePath)).toEqual(['AGENTS.md']);
  });

  it('stops at maxFiles and reports truncation', async () => {
    await writeFile(join(rootDir, 'AGENTS.md'), '# Root');
    await mkdir(join(rootDir, 'one'), { recursive: true });
    await writeFile(join(rootDir, 'one', 'AGENTS.md'), '# One');

    const result = await discoverAgentFilesCached(rootDir, {
      maxDepth: 2,
      maxFiles: 1,
    });

    expect(result.files).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it('scans trusted additionalRoots in multi-source workspaces, skips untrusted ones, and deduplicates', async () => {
    const primary = join(rootDir, 'primary');
    const docs = join(rootDir, 'docs');
    const untrusted = join(rootDir, 'untrusted');
    await mkdir(join(primary, 'sub'), { recursive: true });
    await mkdir(docs, { recursive: true });
    await mkdir(untrusted, { recursive: true });
    await writeFile(join(primary, 'AGENTS.md'), '# Primary rules\n' + 'x'.repeat(520));
    await writeFile(join(docs, 'CLAUDE.md'), '# Docs rules');
    await writeFile(join(untrusted, 'AGENTS.md'), '# Must never load');

    vi.mocked(isProjectConfigTrusted).mockImplementation(async (dir) => dir !== untrusted);

    const result = await discoverAgentFilesCached(primary, {
      includeParents: false,
      additionalRoots: [docs, docs, primary, untrusted],
    });

    expect(result.files.map((file) => file.relativePath)).toEqual([
      'AGENTS.md',
      join('docs', 'CLAUDE.md'),
    ]);
    expect(result.combinedInstructions).toContain('# Primary rules');
    expect(result.combinedInstructions).toContain('# Docs rules');
    expect(result.combinedInstructions).not.toContain('# Must never load');
  });

  it('disambiguates additionalRoots that share the same basename', async () => {
    const primary = join(rootDir, 'main');
    const docsA = join(rootDir, 'team-a', 'docs');
    const docsB = join(rootDir, 'team-b', 'docs');
    await mkdir(primary, { recursive: true });
    await mkdir(docsA, { recursive: true });
    await mkdir(docsB, { recursive: true });
    await writeFile(join(docsA, 'AGENTS.md'), '# Team A');
    await writeFile(join(docsB, 'AGENTS.md'), '# Team B');

    const result = await discoverAgentFiles(primary, {
      includeParents: false,
      additionalRoots: [docsA, docsB],
    });

    expect(result.files.map((file) => file.relativePath)).toEqual([
      join('team-a', 'docs', 'AGENTS.md'),
      join('team-b', 'docs', 'AGENTS.md'),
    ]);
  });
});
