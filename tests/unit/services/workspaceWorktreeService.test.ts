import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { ProjectRepository } from '../../../src/host/services/core/repositories/ProjectRepository';
import { WorktreeRepository } from '../../../src/host/services/core/repositories/WorktreeRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import {
  WorkspaceWorktreeService,
  WorktreeServiceError,
} from '../../../src/host/services/worktree/workspaceWorktreeService';
import { resolveSessionWorkspaceScope } from '../../../src/host/services/sessionFork/workspace/resolveSessionWorkspaceScope';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';

const silentLogger = createLogger('WorkspaceWorktreeServiceTest');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function initGitRepo(dir: string, withInitialCommit = true): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  if (withInitialCommit) {
    fs.writeFileSync(path.join(dir, 'README.md'), 'line 1\nline 2\nline 3\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'app.txt'), 'alpha\nbeta\ngamma\n', 'utf8');
    git(dir, ['add', '.']);
    git(dir, ['commit', '-m', 'Initial commit']);
  }
  return fs.realpathSync(dir);
}

describe('WorkspaceWorktreeService (real temporary git repos)', () => {
  let tmpRoot: string;
  let wtBaseDir: string;
  let repoDir: string;
  let plainDir: string;
  let db: Database.Database;
  let projectRepo: ProjectRepository;
  let worktreeRepo: WorktreeRepository;
  let trustedDirs: Set<string>;
  let service: WorkspaceWorktreeService;

  beforeEach(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wt-svc-')));
    wtBaseDir = path.join(tmpRoot, 'worktrees');
    repoDir = initGitRepo(path.join(tmpRoot, 'repo-main'));
    plainDir = path.join(tmpRoot, 'plain-folder');
    fs.mkdirSync(plainDir, { recursive: true });

    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applySchema(db, silentLogger);
    projectRepo = new ProjectRepository(db);
    worktreeRepo = new WorktreeRepository(db);
    trustedDirs = new Set<string>();

    projectRepo.upsertProject({
      id: 'proj_plain',
      name: 'Plain Space',
      workspacePath: plainDir,
      workspaceKey: 'plain-space',
      status: 'active',
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      spacePromotedAt: 1000,
      cloudProjectId: null,
      sourceRevision: 0,
    });
    projectRepo.upsertProject({
      id: 'proj_git',
      name: 'Git Space',
      workspacePath: repoDir,
      workspaceKey: 'git-space',
      status: 'active',
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      spacePromotedAt: 1000,
      cloudProjectId: null,
      sourceRevision: 0,
    });

    service = new WorkspaceWorktreeService({
      getWorktreeRepo: () => worktreeRepo,
      getProjectRepo: () => projectRepo,
      worktreeBaseDir: wtBaseDir,
      isTrusted: async (dir) => trustedDirs.has(fs.realpathSync(dir)),
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('detects git repos vs unborn repos vs plain folders', async () => {
    const unbornDir = initGitRepo(path.join(tmpRoot, 'repo-unborn'), false);

    const gitDetected = await service.detectProjectGitRepos('proj_git');
    expect(gitDetected).toHaveLength(1);
    expect(gitDetected[0]).toMatchObject({
      repoRoot: repoDir,
      isGitRepo: true,
      hasCommits: true,
      currentBranch: 'main',
      isDirty: false,
    });

    const plainDetected = await service.detectProjectGitRepos('proj_plain');
    expect(plainDetected).toHaveLength(1);
    expect(plainDetected[0]).toMatchObject({
      repoRoot: null,
      isGitRepo: false,
      hasCommits: false,
      currentBranch: null,
    });

    const unbornDetected = await service.detectProjectGitRepos(undefined, unbornDir);
    expect(unbornDetected[0]).toMatchObject({
      repoRoot: unbornDir,
      isGitRepo: true,
      hasCommits: false,
    });
  });

  it('enforces the 2-level parent nesting cap (root -> child ok, grandchild rejected)', async () => {
    const root = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'root-task',
    });
    expect(root.parentWorktreeId).toBeNull();
    expect(fs.existsSync(root.worktreePath)).toBe(true);

    const child = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      parentWorktreeId: root.id,
      kind: 'session',
      name: 'child-task',
    });
    expect(child.parentWorktreeId).toBe(root.id);
    expect(child.baseBranch).toBe(root.branchName);
    expect(fs.existsSync(child.worktreePath)).toBe(true);

    let thrown: unknown;
    try {
      await service.createWorktree({
        projectId: 'proj_git',
        repoRoot: repoDir,
        parentWorktreeId: child.id,
        kind: 'session',
        name: 'grandchild-task',
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(WorktreeServiceError);
    expect((thrown as WorktreeServiceError).code).toBe('WORKTREE_MAX_DEPTH_EXCEEDED');
  });

  it('gates .neo/worktree-setup.sh strictly behind isProjectConfigTrusted', async () => {
    const neoDir = path.join(repoDir, '.neo');
    fs.mkdirSync(neoDir, { recursive: true });
    const hookFile = path.join(neoDir, 'worktree-setup.sh');
    fs.writeFileSync(hookFile, '#!/bin/sh\necho "ran-hook" > "$NEO_WORKTREE_PATH/.hook-ran"\n', 'utf8');
    fs.chmodSync(hookFile, 0o755);

    // Untrusted repo: hook MUST NOT run
    const untrustedWt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'untrusted-copy',
    });
    expect(fs.existsSync(path.join(untrustedWt.worktreePath, '.hook-ran'))).toBe(false);

    // Trusted repo: hook MUST run inside the new worktree
    trustedDirs.add(repoDir);
    const trustedWt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'trusted-copy',
    });
    expect(fs.existsSync(path.join(trustedWt.worktreePath, '.hook-ran'))).toBe(true);
    expect(fs.readFileSync(path.join(trustedWt.worktreePath, '.hook-ran'), 'utf8').trim()).toBe('ran-hook');
  });

  it('attaches a git repo worktree to a plain non-git folder space (Orca pattern)', async () => {
    const attached = await service.attachRepoWorktreeToSpace({
      projectId: 'proj_plain',
      repoPath: repoDir,
      name: 'attached-api',
      note: 'Working on API spec',
    });

    expect(attached.projectId).toBe('proj_plain');
    expect(attached.kind).toBe('attached');
    expect(attached.repoRoot).toBe(repoDir);
    expect(attached.note).toBe('Working on API spec');
    expect(fs.existsSync(attached.worktreePath)).toBe(true);

    const listed = service.listWorktrees({ projectId: 'proj_plain' });
    expect(listed.map((item) => item.id)).toEqual([attached.id]);
  });

  it('computes file diffs (tracked + untracked) and previews base-branch conflicts', async () => {
    const wt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'diff-check',
    });

    fs.writeFileSync(path.join(wt.worktreePath, 'README.md'), 'line 1\nline 2 modified\nline 3\n', 'utf8');
    fs.writeFileSync(path.join(wt.worktreePath, 'new-file.txt'), 'hello\nworld\n', 'utf8');

    const diff = await service.getWorktreeDiff(wt.id);
    expect(diff.files.map((f) => f.path).sort()).toEqual(['README.md', 'new-file.txt']);
    expect(diff.totalAdditions).toBeGreaterThanOrEqual(3);
    expect(diff.totalDeletions).toBe(1);
    expect(diff.hasBaseConflicts).toBe(false);

    const readmeDiff = diff.files.find((f) => f.path === 'README.md');
    expect(readmeDiff?.oldText).toContain('line 2\n');
    expect(readmeDiff?.newText).toContain('line 2 modified\n');

    // Diverge main on README.md -> conflict preview flags README.md
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'line 1\nline 2 main conflict\nline 3\n', 'utf8');
    git(repoDir, ['add', 'README.md']);
    git(repoDir, ['commit', '-m', 'Conflicting change on main']);

    const conflictDiff = await service.getWorktreeDiff(wt.id);
    expect(conflictDiff.hasBaseConflicts).toBe(true);
    expect(conflictDiff.conflictPreviewPaths).toContain('README.md');
  });

  it('merges back cleanly via merge strategy and cleans up worktree & branch', async () => {
    const wt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'merge-ok',
    });

    fs.writeFileSync(path.join(wt.worktreePath, 'app.txt'), 'alpha\nbeta-updated\ngamma\n', 'utf8');
    fs.writeFileSync(path.join(wt.worktreePath, 'added.txt'), 'brand new\n', 'utf8');

    const res = await service.mergeWorktree(wt.id, 'merge', 5555);
    expect(res.success).toBe(true);
    expect(res.status).toBe('merged');
    expect(res.mergedCommit).toBeTruthy();

    // Changes are now in main repo and worktree directory is removed
    expect(fs.readFileSync(path.join(repoDir, 'app.txt'), 'utf8')).toContain('beta-updated');
    expect(fs.readFileSync(path.join(repoDir, 'added.txt'), 'utf8')).toBe('brand new\n');
    expect(fs.existsSync(wt.worktreePath)).toBe(false);
    expect(service.getWorktree(wt.id)?.status).toBe('merged');
    expect(service.getWorktree(wt.id)?.updatedAt).toBe(5555);
  });

  it('aborts cleanly on merge conflict, leaves main repo clean, and marks status conflict', async () => {
    const wt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'merge-conflict',
    });

    fs.writeFileSync(path.join(wt.worktreePath, 'README.md'), 'line 1\nfrom worktree\nline 3\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'line 1\nfrom main\nline 3\n', 'utf8');
    git(repoDir, ['add', 'README.md']);
    git(repoDir, ['commit', '-m', 'Main edit']);

    const res = await service.mergeWorktree(wt.id, 'merge', 6666);
    expect(res.success).toBe(false);
    expect(res.status).toBe('conflict');
    expect(res.errorCode).toBe('WORKTREE_MERGE_CONFLICT');
    expect(res.conflictPaths).toContain('README.md');

    // Main repo must be completely clean (merge aborted, no conflict markers!)
    expect(git(repoDir, ['status', '--porcelain'])).toBe('');
    expect(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8')).toContain('from main');
    expect(service.getWorktree(wt.id)?.status).toBe('conflict');
    expect(service.getWorktree(wt.id)?.updatedAt).toBe(6666);
  });

  it('applies changes locally via apply_local and refuses cleanly on conflict without touching main repo', async () => {
    const wtClean = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'apply-ok',
    });
    fs.writeFileSync(path.join(wtClean.worktreePath, 'app.txt'), 'alpha\nbeta-local\ngamma\n', 'utf8');
    fs.writeFileSync(path.join(wtClean.worktreePath, 'extra.txt'), 'untracked content\n', 'utf8');

    const applyRes = await service.mergeWorktree(wtClean.id, 'apply_local', 7777);
    expect(applyRes.success).toBe(true);
    expect(applyRes.status).toBe('merged');
    expect(fs.readFileSync(path.join(repoDir, 'app.txt'), 'utf8')).toContain('beta-local');
    expect(fs.readFileSync(path.join(repoDir, 'extra.txt'), 'utf8')).toBe('untracked content\n');
    expect(fs.existsSync(wtClean.worktreePath)).toBe(false);

    // Reset main repo for conflict test
    git(repoDir, ['checkout', '--', 'app.txt']);
    fs.unlinkSync(path.join(repoDir, 'extra.txt'));

    const wtConflict = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'apply-conflict',
    });
    fs.writeFileSync(path.join(wtConflict.worktreePath, 'README.md'), 'line 1\nwt edit\nline 3\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'line 1\nlocal edit\nline 3\n', 'utf8');

    const failRes = await service.mergeWorktree(wtConflict.id, 'apply_local', 8888);
    expect(failRes.success).toBe(false);
    expect(failRes.status).toBe('conflict');
    expect(failRes.errorCode).toBe('WORKTREE_MERGE_CONFLICT');
    // Original folder edit must remain untouched
    expect(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8')).toContain('local edit');
  });

  it('discards worktree and updates status/note with optional updatedAt', async () => {
    const wt = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'discard-me',
    });

    const reviewed = service.updateWorktreeStatus(wt.id, { status: 'in_review', note: 'Please review' }, 9000);
    expect(reviewed.status).toBe('in_review');
    expect(reviewed.note).toBe('Please review');
    expect(reviewed.updatedAt).toBe(9000);

    const discarded = await service.discardWorktree(wt.id, 9500);
    expect(discarded.status).toBe('discarded');
    expect(discarded.updatedAt).toBe(9500);
    expect(fs.existsSync(wt.worktreePath)).toBe(false);
    expect(service.listWorktrees({ projectId: 'proj_git' })).toEqual([]);
  });

  it('idempotently registers parallel member worktree linked to parent session worktree', async () => {
    db.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES ('sess_team', 'Team Session', 'anthropic', 'claude', 1000, 1000)
    `).run();

    const parent = await service.createWorktree({
      sessionId: 'sess_team',
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'parent-session',
      now: 1000,
    });
    const memberDir = path.join(wtBaseDir, 'member-coder-1');
    fs.mkdirSync(memberDir, { recursive: true });

    const first = await service.registerExistingMemberWorktree({
      sessionId: 'sess_team',
      ownerMemberId: 'coder-1',
      worktreePath: memberDir,
      branchName: 'agent/coder-1',
      parentWorktreePath: parent.worktreePath,
      now: 2000,
    });
    expect(first).not.toBeNull();
    expect(first?.kind).toBe('member');
    expect(first?.parentWorktreeId).toBe(parent.id);
    expect(first?.projectId).toBe('proj_git');
    expect(first?.ownerMemberId).toBe('coder-1');
    expect(first?.status).toBe('in_review');

    const second = await service.registerExistingMemberWorktree({
      sessionId: 'sess_team',
      ownerMemberId: 'coder-1',
      worktreePath: memberDir,
      branchName: 'agent/coder-1',
      parentWorktreePath: parent.worktreePath,
      now: 3000,
    });
    expect(second?.id).toBe(first?.id);
    expect(service.listWorktrees({ sessionId: 'sess_team' })).toHaveLength(2);
  });

  it('merges and applies child worktree back into active parent worktree instead of repoRoot', async () => {
    const parent = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'parent-wt',
      now: 1000,
    });
    const childMerge = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      parentWorktreeId: parent.id,
      kind: 'member',
      name: 'child-merge',
      now: 2000,
    });
    fs.writeFileSync(path.join(childMerge.worktreePath, 'child-merge.txt'), 'from child merge\n', 'utf8');

    const mergeRes = await service.mergeWorktree(childMerge.id, 'merge', 3000);
    expect(mergeRes.success).toBe(true);
    expect(mergeRes.status).toBe('merged');
    // Merged into parent worktree branch, NOT repoRoot main branch
    expect(fs.readFileSync(path.join(parent.worktreePath, 'child-merge.txt'), 'utf8')).toBe('from child merge\n');
    expect(fs.existsSync(path.join(repoDir, 'child-merge.txt'))).toBe(false);

    const childApply = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      parentWorktreeId: parent.id,
      kind: 'member',
      name: 'child-apply',
      now: 4000,
    });
    fs.writeFileSync(path.join(childApply.worktreePath, 'child-apply.txt'), 'from child apply\n', 'utf8');

    const applyRes = await service.mergeWorktree(childApply.id, 'apply_local', 5000);
    expect(applyRes.success).toBe(true);
    expect(applyRes.status).toBe('merged');
    // Applied into parent worktree directory, NOT original repoRoot
    expect(fs.readFileSync(path.join(parent.worktreePath, 'child-apply.txt'), 'utf8')).toBe('from child apply\n');
    expect(fs.existsSync(path.join(repoDir, 'child-apply.txt'))).toBe(false);

    // Dirty parent worktree (uncommitted child-apply.txt) must block child merge without touching parent edits
    const childBlocked = await service.createWorktree({
      projectId: 'proj_git',
      repoRoot: repoDir,
      parentWorktreeId: parent.id,
      kind: 'member',
      name: 'child-blocked',
      now: 6000,
    });
    fs.writeFileSync(path.join(childBlocked.worktreePath, 'other.txt'), 'should wait\n', 'utf8');
    const dirtyParentRes = await service.mergeWorktree(childBlocked.id, 'merge', 7000);
    expect(dirtyParentRes.success).toBe(false);
    expect(dirtyParentRes.errorCode).toBe('WORKTREE_DIRTY_TARGET');
    expect(fs.readFileSync(path.join(parent.worktreePath, 'child-apply.txt'), 'utf8')).toBe('from child apply\n');
  });

  it('resolves worktree-mode session WorkspaceScope to isolated worktree primaryRoot and fails closed when missing', async () => {
    db.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES ('sess_wt', 'WT Session', 'anthropic', 'claude', 1000, 1000)
    `).run();
    const wt = await service.createWorktree({
      sessionId: 'sess_wt',
      projectId: 'proj_git',
      repoRoot: repoDir,
      kind: 'session',
      name: 'iso-scope',
    });

    const sourceProjectScope = createWorkspaceScope('proj_git', [
      { sourceId: 'src_primary', path: repoDir, role: 'primary', access: 'read_write' },
      { sourceId: 'src_aux', path: plainDir, role: 'additional', access: 'read_write' },
    ]);

    const resolved = resolveSessionWorkspaceScope(
      {
        id: 'sess_wt',
        projectId: 'proj_git',
        executionMode: 'worktree',
        workingDirectory: wt.worktreePath,
      },
      null,
      { getWorktreeRepo: () => worktreeRepo },
      { getWorkspaceScope: () => sourceProjectScope },
    );

    expect(resolved).toBeDefined();
    expect(resolved?.primaryRoot).toBe(fs.realpathSync(wt.worktreePath));
    expect(resolved?.version.startsWith('isolated-v1:')).toBe(true);
    // Original git repo root must NOT remain writable or present; auxiliary non-repo root stays read_only
    expect(resolved?.roots.some((r) => r.path === fs.realpathSync(repoDir))).toBe(false);
    const aux = resolved?.roots.find((r) => r.path === fs.realpathSync(plainDir));
    expect(aux?.access).toBe('read_only');

    // Fail-closed if worktree record is missing for an explicit worktree-mode session
    expect(() => resolveSessionWorkspaceScope(
      {
        id: 'sess_missing',
        projectId: 'proj_git',
        executionMode: 'worktree',
        workingDirectory: repoDir,
      },
      null,
      { getWorktreeRepo: () => worktreeRepo },
      { getWorkspaceScope: () => sourceProjectScope },
    )).toThrow('Worktree-mode session has no active isolated worktree on disk');
  });
});
