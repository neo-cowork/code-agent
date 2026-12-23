// ============================================================================
// WorkspaceWorktreeService - Managed git worktree lifecycle for Spaces & Sessions
// ============================================================================

import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  ProjectGitRepoInfo,
  WorkspaceWorktreeKind,
  WorkspaceWorktreeRecord,
  WorktreeDiffFile,
  WorktreeDiffFileStatus,
  WorktreeDiffSummary,
  WorktreeErrorCode,
  WorktreeMergeResult,
  WorktreeMergeStrategy,
} from '../../../shared/contract/worktree';
import { WORKTREE_BASE_DIR } from '../../agent/agentWorktreePath';
import { parseGitignoreTopLevelDirs } from '../../agent/agentWorktree';
import { isProjectConfigTrusted } from '../../security/folderTrustService';
import { getDatabase } from '../core/databaseService';
import type { ProjectRepository } from '../core/repositories/ProjectRepository';
import type {
  ListWorktreesFilter,
  UpdateWorktreeStatusPatch,
  WorktreeRepository,
} from '../core/repositories/WorktreeRepository';
import { createLogger } from '../infra/logger';

const execFileAsync = promisify(execFile);
const logger = createLogger('WorkspaceWorktreeService');

const GIT_TIMEOUT_MS = 30_000;
const SETUP_HOOK_TIMEOUT_MS = 30_000;
const MAX_NESTING_DEPTH = 2;
const MAX_DIFF_FILES = 100;
const MAX_FILE_TEXT_BYTES = 200 * 1024;
const MAX_UNIFIED_DIFF_CHARS = 50_000;

export class WorktreeServiceError extends Error {
  constructor(
    public readonly code: WorktreeErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WorktreeServiceError';
  }
}

interface CreateWorkspaceWorktreeInput {
  sessionId?: string;
  projectId?: string;
  repoRoot: string;
  baseBranch?: string;
  parentWorktreeId?: string;
  kind: WorkspaceWorktreeKind;
  ownerMemberId?: string;
  name?: string;
  note?: string;
  now?: number;
}

interface AttachRepoWorktreeInput {
  projectId: string;
  repoPath: string;
  sessionId?: string;
  name?: string;
  note?: string;
  now?: number;
}

interface WorkspaceWorktreeServiceDeps {
  getWorktreeRepo?: () => WorktreeRepository;
  getProjectRepo?: () => ProjectRepository;
  worktreeBaseDir?: string;
  isTrusted?: (dir: string) => Promise<boolean>;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

async function runGit(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string };
    return {
      ok: false,
      stdout: typeof e.stdout === 'string' ? e.stdout : '',
      stderr: typeof e.stderr === 'string' ? e.stderr : '',
      exitCode: typeof e.code === 'number' ? e.code : null,
    };
  }
}

function runGitWithStdin(cwd: string, args: string[], input: string, timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn('git', ['-C', cwd, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        resolve({ ok: false, stdout, stderr: `${stderr}\nCommand timed out`, exitCode: null });
      }
    }, timeout);

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, stdout, stderr: err.message, exitCode: null });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, stdout, stderr, exitCode: code });
      }
    });

    child.stdin.write(input, 'utf8');
    child.stdin.end();
  });
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function sanitizeSlug(raw?: string): string {
  const cleaned = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || 'copy';
}

function mapDiffStatus(code: string): WorktreeDiffFileStatus {
  const lead = code.charAt(0).toUpperCase();
  if (lead === 'A') return 'added';
  if (lead === 'D') return 'deleted';
  if (lead === 'R') return 'renamed';
  return 'modified';
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function synthesizeUntrackedUnifiedDiff(filePath: string, content: string): string {
  const lines = content.split('\n');
  const body = lines.map((line) => `+${line}`).join('\n');
  return [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body,
  ].join('\n');
}

function parseConflictPathsFromMergeTree(stdout: string): string[] {
  const paths = new Set<string>();
  for (const line of stdout.split('\n')) {
    const conflictMatch = line.match(/^CONFLICT \([^)]+\): .* in (.+)$/);
    if (conflictMatch?.[1]) {
      paths.add(conflictMatch[1].trim());
      continue;
    }
    const autoMergeMatch = line.match(/^Auto-merging (.+)$/);
    if (autoMergeMatch?.[1] && stdout.includes('CONFLICT')) {
      // Only collected if explicitly flagged below; ignore benign auto-merges
      continue;
    }
    // git merge-tree --write-tree --name-only outputs:
    // <tree-oid>\n<file1>\n<file2>\n\nCONFLICT ...
  }
  if (paths.size === 0) {
    const sections = stdout.split('\n\n');
    const headerLines = (sections[0] ?? '').split('\n').slice(1);
    for (const candidate of headerLines) {
      const trimmed = candidate.trim();
      if (trimmed && !trimmed.startsWith('CONFLICT')) {
        paths.add(trimmed);
      }
    }
  }
  return [...paths].sort();
}

export class WorkspaceWorktreeService {
  private readonly getWorktreeRepo: () => WorktreeRepository;
  private readonly getProjectRepo: () => ProjectRepository;
  private readonly worktreeBaseDir: string;
  private readonly isTrusted: (dir: string) => Promise<boolean>;

  constructor(deps?: WorkspaceWorktreeServiceDeps) {
    this.getWorktreeRepo = deps?.getWorktreeRepo ?? (() => getDatabase().getWorktreeRepo());
    this.getProjectRepo = deps?.getProjectRepo ?? (() => getDatabase().getProjectRepo());
    this.worktreeBaseDir = deps?.worktreeBaseDir ?? path.join(WORKTREE_BASE_DIR, 'spaces');
    this.isTrusted = deps?.isTrusted ?? ((dir: string) => isProjectConfigTrusted(dir));
  }

  async detectProjectGitRepos(projectId?: string, fallbackCwd?: string): Promise<ProjectGitRepoInfo[]> {
    const candidatePaths: string[] = [];

    if (projectId) {
      const projectRepo = this.getProjectRepo();
      const sources = projectRepo.listSources(projectId);
      for (const source of sources) {
        if (source.path) candidatePaths.push(source.path);
      }
      if (candidatePaths.length === 0) {
        const project = projectRepo.getProject(projectId);
        if (project?.workspacePath) {
          candidatePaths.push(project.workspacePath);
        }
      }
    }

    if (fallbackCwd?.trim()) {
      candidatePaths.push(fallbackCwd.trim());
    }

    const seenCanonical = new Set<string>();
    const results: ProjectGitRepoInfo[] = [];

    for (const rawPath of candidatePaths) {
      const canonical = safeRealpath(rawPath);
      if (seenCanonical.has(canonical)) continue;
      seenCanonical.add(canonical);
      results.push(await this.probeGitDirectory(rawPath));
    }

    return results;
  }

  async probeGitDirectory(dirPath: string): Promise<ProjectGitRepoInfo> {
    const name = path.basename(dirPath) || dirPath;
    if (!fs.existsSync(dirPath)) {
      return {
        sourcePath: dirPath,
        repoRoot: null,
        isGitRepo: false,
        hasCommits: false,
        currentBranch: null,
        isDirty: false,
        name,
      };
    }

    const topLevel = await runGit(dirPath, ['rev-parse', '--show-toplevel']);
    if (!topLevel.ok || !topLevel.stdout.trim()) {
      return {
        sourcePath: dirPath,
        repoRoot: null,
        isGitRepo: false,
        hasCommits: false,
        currentBranch: null,
        isDirty: false,
        name,
      };
    }

    const repoRoot = safeRealpath(topLevel.stdout.trim());
    const [headCheck, branchCheck, statusCheck] = await Promise.all([
      runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
      runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runGit(repoRoot, ['status', '--porcelain']),
    ]);

    return {
      sourcePath: dirPath,
      repoRoot,
      isGitRepo: true,
      hasCommits: headCheck.ok,
      currentBranch: branchCheck.ok && branchCheck.stdout.trim() ? branchCheck.stdout.trim() : null,
      isDirty: statusCheck.ok && statusCheck.stdout.trim().length > 0,
      name: path.basename(repoRoot) || name,
    };
  }

  async createWorktree(input: CreateWorkspaceWorktreeInput): Promise<WorkspaceWorktreeRecord> {
    const repo = this.getWorktreeRepo();
    const now = input.now ?? Date.now();

    let resolvedProjectId = input.projectId ?? null;
    let resolvedRepoInput = input.repoRoot;
    let resolvedBaseBranch = input.baseBranch?.trim() || undefined;
    let parentWorktreeId: string | null = null;

    if (input.parentWorktreeId) {
      const parent = repo.getById(input.parentWorktreeId);
      if (!parent) {
        throw new WorktreeServiceError(
          'WORKTREE_PARENT_NOT_FOUND',
          `Parent worktree not found: ${input.parentWorktreeId}`,
        );
      }
      const parentDepth = repo.getNestingDepth(parent.id);
      if (parentDepth >= MAX_NESTING_DEPTH) {
        throw new WorktreeServiceError(
          'WORKTREE_MAX_DEPTH_EXCEEDED',
          `Maximum isolated copy nesting depth (${MAX_NESTING_DEPTH}) exceeded.`,
          { parentWorktreeId: parent.id, parentDepth, maxDepth: MAX_NESTING_DEPTH },
        );
      }
      parentWorktreeId = parent.id;
      resolvedProjectId = resolvedProjectId ?? parent.projectId;
      resolvedRepoInput = resolvedRepoInput || parent.repoRoot;
      resolvedBaseBranch = resolvedBaseBranch ?? parent.branchName;
    }

    if (!resolvedRepoInput || !fs.existsSync(resolvedRepoInput)) {
      throw new WorktreeServiceError(
        'WORKTREE_INVALID_PATH',
        `Repository path does not exist: ${resolvedRepoInput}`,
      );
    }

    const probe = await this.probeGitDirectory(resolvedRepoInput);
    if (!probe.isGitRepo || !probe.repoRoot) {
      throw new WorktreeServiceError(
        'WORKTREE_NOT_GIT_REPO',
        `Path is not a git repository: ${resolvedRepoInput}`,
      );
    }
    if (!probe.hasCommits) {
      throw new WorktreeServiceError(
        'WORKTREE_UNBORN_REPO',
        `Git repository has no commits yet: ${probe.repoRoot}`,
      );
    }

    const repoRoot = probe.repoRoot;
    const baseBranch = resolvedBaseBranch || probe.currentBranch || 'HEAD';

    // Verify base ref exists
    const baseVerify = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${baseBranch}^{commit}`]);
    if (!baseVerify.ok) {
      throw new WorktreeServiceError(
        'WORKTREE_OPERATION_FAILED',
        `Base ref cannot be resolved: ${baseBranch}`,
      );
    }

    const id = `wt_${now}_${crypto.randomBytes(4).toString('hex')}`;
    const shortSuffix = crypto.randomBytes(3).toString('hex');
    const slug = sanitizeSlug(input.name || path.basename(repoRoot));
    const branchName = `neo/${slug}-${shortSuffix}`;

    fs.mkdirSync(this.worktreeBaseDir, { recursive: true });
    const worktreePath = path.join(this.worktreeBaseDir, `${slug}-${shortSuffix}`);

    const addResult = await runGit(repoRoot, [
      'worktree',
      'add',
      '-b',
      branchName,
      worktreePath,
      baseBranch,
    ]);
    if (!addResult.ok) {
      throw new WorktreeServiceError(
        'WORKTREE_OPERATION_FAILED',
        `Failed to create git worktree: ${addResult.stderr.trim() || 'unknown git error'}`,
      );
    }

    const resolvedWorktreePath = safeRealpath(worktreePath);
    await this.shareGitignoredDirs(repoRoot, resolvedWorktreePath);

    try {
      await this.maybeRunSetupHook(repoRoot, resolvedWorktreePath, branchName);
    } catch (err) {
      // Fail-closed cleanup so broken setup does not leak a worktree
      await this.forceRemoveWorktreeFiles(repoRoot, resolvedWorktreePath, branchName);
      throw err;
    }

    const record: WorkspaceWorktreeRecord = {
      id,
      sessionId: input.sessionId ?? null,
      projectId: resolvedProjectId,
      repoRoot,
      worktreePath: resolvedWorktreePath,
      branchName,
      baseBranch,
      parentWorktreeId,
      ownerMemberId: input.ownerMemberId ?? null,
      kind: input.kind,
      status: 'active',
      note: input.note?.trim() || null,
      createdAt: now,
      updatedAt: now,
    };

    try {
      return repo.create(record);
    } catch (err) {
      await this.forceRemoveWorktreeFiles(repoRoot, resolvedWorktreePath, branchName);
      throw err;
    }
  }

  async attachRepoWorktreeToSpace(input: AttachRepoWorktreeInput): Promise<WorkspaceWorktreeRecord> {
    if (!input.projectId?.trim()) {
      throw new WorktreeServiceError('WORKTREE_INVALID_PATH', 'projectId is required.');
    }
    const repoPath = input.repoPath?.trim();
    if (!repoPath || !fs.existsSync(repoPath)) {
      throw new WorktreeServiceError('WORKTREE_INVALID_PATH', `Repository path does not exist: ${repoPath}`);
    }

    const probe = await this.probeGitDirectory(repoPath);
    if (!probe.isGitRepo || !probe.repoRoot) {
      throw new WorktreeServiceError('WORKTREE_NOT_GIT_REPO', `Path is not a git repository: ${repoPath}`);
    }
    if (!probe.hasCommits) {
      throw new WorktreeServiceError('WORKTREE_UNBORN_REPO', `Git repository has no commits yet: ${probe.repoRoot}`);
    }

    return this.createWorktree({
      projectId: input.projectId.trim(),
      sessionId: input.sessionId,
      repoRoot: probe.repoRoot,
      kind: 'attached',
      name: input.name || probe.name,
      note: input.note,
      now: input.now,
    });
  }

  listWorktrees(filter?: ListWorktreesFilter): WorkspaceWorktreeRecord[] {
    return this.getWorktreeRepo().list(filter);
  }

  getWorktree(worktreeId: string): WorkspaceWorktreeRecord | null {
    return this.getWorktreeRepo().getById(worktreeId);
  }

  async getWorktreeDiff(worktreeId: string): Promise<WorktreeDiffSummary> {
    const record = this.getWorktreeRepo().getById(worktreeId);
    if (!record) {
      throw new WorktreeServiceError('WORKTREE_NOT_FOUND', `Worktree not found: ${worktreeId}`);
    }
    if (!fs.existsSync(record.worktreePath)) {
      return {
        worktreeId: record.id,
        repoRoot: record.repoRoot,
        branchName: record.branchName,
        baseBranch: record.baseBranch,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
        truncated: false,
        hasBaseConflicts: false,
        conflictPreviewPaths: [],
      };
    }

    const mergeBaseRes = await runGit(record.worktreePath, ['merge-base', record.baseBranch, 'HEAD']);
    const mergeBase = mergeBaseRes.ok && mergeBaseRes.stdout.trim()
      ? mergeBaseRes.stdout.trim()
      : record.baseBranch;

    const [nameStatusRes, numstatRes, untrackedRes] = await Promise.all([
      runGit(record.worktreePath, ['diff', '--name-status', '-M', mergeBase]),
      runGit(record.worktreePath, ['diff', '--numstat', '-M', mergeBase]),
      runGit(record.worktreePath, ['ls-files', '--others', '--exclude-standard']),
    ]);

    const numstatByPath = new Map<string, { additions: number; deletions: number; isBinary: boolean }>();
    if (numstatRes.ok) {
      for (const line of numstatRes.stdout.split('\n')) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const addRaw = parts[0];
        const delRaw = parts[1];
        const filePath = parts[parts.length - 1];
        const isBinary = addRaw === '-' && delRaw === '-';
        numstatByPath.set(filePath, {
          additions: isBinary ? 0 : Number.parseInt(addRaw, 10) || 0,
          deletions: isBinary ? 0 : Number.parseInt(delRaw, 10) || 0,
          isBinary,
        });
      }
    }

    const entries: Array<{ path: string; oldPath?: string; status: WorktreeDiffFileStatus }> = [];
    if (nameStatusRes.ok) {
      for (const line of nameStatusRes.stdout.split('\n')) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        const code = parts[0] ?? 'M';
        const status = mapDiffStatus(code);
        if (status === 'renamed' && parts.length >= 3) {
          entries.push({ oldPath: parts[1], path: parts[2], status });
        } else if (parts[1]) {
          entries.push({ path: parts[1], status });
        }
      }
    }

    if (untrackedRes.ok) {
      const seenPaths = new Set(entries.map((entry) => entry.path));
      for (const line of untrackedRes.stdout.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !seenPaths.has(trimmed)) {
          entries.push({ path: trimmed, status: 'untracked' });
          seenPaths.add(trimmed);
        }
      }
    }

    const truncatedByCount = entries.length > MAX_DIFF_FILES;
    const cappedEntries = entries.slice(0, MAX_DIFF_FILES);
    const files: WorktreeDiffFile[] = [];
    let totalAdditions = 0;
    let totalDeletions = 0;
    let truncatedBySize = false;

    for (const entry of cappedEntries) {
      const stats = numstatByPath.get(entry.path);
      let oldText = '';
      let newText = '';
      let unifiedDiff = '';
      let additions = stats?.additions ?? 0;
      const deletions = stats?.deletions ?? 0;
      let isBinary = stats?.isBinary ?? false;

      if (entry.status !== 'added' && entry.status !== 'untracked') {
        const oldRefPath = entry.oldPath ?? entry.path;
        const showRes = await runGit(record.worktreePath, ['show', `${mergeBase}:${oldRefPath}`]);
        if (showRes.ok) {
          if (showRes.stdout.length > MAX_FILE_TEXT_BYTES) {
            oldText = showRes.stdout.slice(0, MAX_FILE_TEXT_BYTES);
            truncatedBySize = true;
          } else {
            oldText = showRes.stdout;
          }
        }
      }

      if (entry.status !== 'deleted') {
        const absPath = path.join(record.worktreePath, entry.path);
        try {
          const buf = fs.readFileSync(absPath);
          if (isBinaryBuffer(buf)) {
            isBinary = true;
          } else {
            const text = buf.toString('utf8');
            if (text.length > MAX_FILE_TEXT_BYTES) {
              newText = text.slice(0, MAX_FILE_TEXT_BYTES);
              truncatedBySize = true;
            } else {
              newText = text;
            }
          }
        } catch {
          // Ignore unreadable transient paths
        }
      }

      if (entry.status === 'untracked') {
        if (!isBinary) {
          const lineCount = newText.length === 0 ? 0 : newText.split('\n').length;
          additions = lineCount;
          unifiedDiff = synthesizeUntrackedUnifiedDiff(entry.path, newText);
        }
      } else {
        const diffRes = await runGit(record.worktreePath, ['diff', mergeBase, '--', entry.path]);
        if (diffRes.ok) {
          unifiedDiff = diffRes.stdout;
        }
      }

      if (unifiedDiff.length > MAX_UNIFIED_DIFF_CHARS) {
        unifiedDiff = unifiedDiff.slice(0, MAX_UNIFIED_DIFF_CHARS);
        truncatedBySize = true;
      }

      totalAdditions += additions;
      totalDeletions += deletions;

      files.push({
        path: entry.path,
        ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
        status: entry.status,
        additions,
        deletions,
        oldText: isBinary ? '' : oldText,
        newText: isBinary ? '' : newText,
        unifiedDiff,
        ...(isBinary ? { isBinary: true } : {}),
      });
    }

    const conflictPreviewPaths = await this.previewBaseBranchConflicts(record, mergeBase, files);

    return {
      worktreeId: record.id,
      repoRoot: record.repoRoot,
      branchName: record.branchName,
      baseBranch: record.baseBranch,
      files,
      totalAdditions,
      totalDeletions,
      truncated: truncatedByCount || truncatedBySize,
      hasBaseConflicts: conflictPreviewPaths.length > 0,
      conflictPreviewPaths,
    };
  }

  async mergeWorktree(
    worktreeId: string,
    strategy: WorktreeMergeStrategy,
    now?: number,
  ): Promise<WorktreeMergeResult> {
    const repo = this.getWorktreeRepo();
    const record = repo.getById(worktreeId);
    if (!record) {
      throw new WorktreeServiceError('WORKTREE_NOT_FOUND', `Worktree not found: ${worktreeId}`);
    }
    if (record.status === 'merged' || record.status === 'discarded') {
      throw new WorktreeServiceError(
        'WORKTREE_ALREADY_FINALIZED',
        `Worktree is already ${record.status}: ${worktreeId}`,
      );
    }

    const ts = now ?? Date.now();
    if (strategy === 'apply_local') {
      return this.applyWorktreeToLocal(record, ts);
    }
    return this.mergeWorktreeBranch(record, ts);
  }

  async discardWorktree(worktreeId: string, now?: number): Promise<WorkspaceWorktreeRecord> {
    const repo = this.getWorktreeRepo();
    const record = repo.getById(worktreeId);
    if (!record) {
      throw new WorktreeServiceError('WORKTREE_NOT_FOUND', `Worktree not found: ${worktreeId}`);
    }

    await this.forceRemoveWorktreeFiles(record.repoRoot, record.worktreePath, record.branchName);
    const updated = repo.updateStatus(worktreeId, { status: 'discarded' }, now ?? Date.now());
    if (!updated) {
      throw new WorktreeServiceError('WORKTREE_NOT_FOUND', `Worktree not found: ${worktreeId}`);
    }
    return updated;
  }

  updateWorktreeStatus(
    worktreeId: string,
    patch: UpdateWorktreeStatusPatch,
    updatedAt?: number,
  ): WorkspaceWorktreeRecord {
    const updated = this.getWorktreeRepo().updateStatus(worktreeId, patch, updatedAt);
    if (!updated) {
      throw new WorktreeServiceError('WORKTREE_NOT_FOUND', `Worktree not found: ${worktreeId}`);
    }
    return updated;
  }

  bindWorktreeSession(
    worktreeId: string,
    sessionId: string | null,
    updatedAt?: number,
  ): WorkspaceWorktreeRecord | null {
    return this.getWorktreeRepo().bindSession(worktreeId, sessionId, updatedAt);
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  private async previewBaseBranchConflicts(
    record: WorkspaceWorktreeRecord,
    mergeBase: string,
    worktreeFiles: WorktreeDiffFile[],
  ): Promise<string[]> {
    const baseTipRes = await runGit(record.repoRoot, ['rev-parse', record.baseBranch]);
    const baseTip = baseTipRes.ok ? baseTipRes.stdout.trim() : '';
    if (!baseTip || baseTip === mergeBase) {
      return [];
    }

    const conflicts = new Set<string>();

    // 1. Check committed branch merge via git merge-tree --write-tree (git >= 2.38)
    const mergeTreeRes = await runGit(record.repoRoot, [
      'merge-tree',
      '--write-tree',
      '--name-only',
      record.baseBranch,
      record.branchName,
    ]);
    if (!mergeTreeRes.ok && mergeTreeRes.exitCode === 1) {
      for (const conflictPath of parseConflictPathsFromMergeTree(mergeTreeRes.stdout)) {
        conflicts.add(conflictPath);
      }
    }

    // 2. Also detect overlapping paths between baseBranch commits since mergeBase
    // and uncommitted working-tree changes in the worktree.
    const [baseChangedRes, wtStatusRes] = await Promise.all([
      runGit(record.repoRoot, ['diff', '--name-only', mergeBase, record.baseBranch]),
      runGit(record.worktreePath, ['status', '--porcelain']),
    ]);
    if (baseChangedRes.ok && wtStatusRes.ok && wtStatusRes.stdout.trim()) {
      const baseChanged = new Set(
        baseChangedRes.stdout.split('\n').map((line) => line.trim()).filter(Boolean),
      );
      const wtDirtyPaths = new Set(
        wtStatusRes.stdout
          .split('\n')
          .map((line) => line.trimEnd())
          .filter(Boolean)
          .map((line) => line.slice(3).trim().replace(/^"|"$/g, '')),
      );
      for (const file of worktreeFiles) {
        if (baseChanged.has(file.path) && wtDirtyPaths.has(file.path)) {
          conflicts.add(file.path);
        }
      }
    }

    return [...conflicts].sort();
  }

  private async mergeWorktreeBranch(
    record: WorkspaceWorktreeRecord,
    ts: number,
  ): Promise<WorktreeMergeResult> {
    const repo = this.getWorktreeRepo();

    // Refuse to merge into a dirty target repo (never clobber uncommitted local edits)
    const targetStatus = await runGit(record.repoRoot, ['status', '--porcelain']);
    if (targetStatus.ok && targetStatus.stdout.trim().length > 0) {
      return {
        success: false,
        worktreeId: record.id,
        strategy: 'merge',
        status: record.status,
        errorCode: 'WORKTREE_DIRTY_TARGET',
        message: 'Target repository has uncommitted local changes.',
      };
    }

    // Snapshot any uncommitted edits inside the worktree onto its branch
    const wtStatus = await runGit(record.worktreePath, ['status', '--porcelain']);
    if (wtStatus.ok && wtStatus.stdout.trim().length > 0) {
      const addRes = await runGit(record.worktreePath, ['add', '-A']);
      if (!addRes.ok) {
        throw new WorktreeServiceError(
          'WORKTREE_OPERATION_FAILED',
          `Failed to stage worktree changes: ${addRes.stderr.trim()}`,
        );
      }
      const commitRes = await runGit(record.worktreePath, [
        '-c',
        'user.name=Agent Neo',
        '-c',
        'user.email=neo@local',
        'commit',
        '-m',
        'Snapshot isolated copy changes',
      ]);
      if (!commitRes.ok) {
        throw new WorktreeServiceError(
          'WORKTREE_OPERATION_FAILED',
          `Failed to commit worktree snapshot: ${commitRes.stderr.trim()}`,
        );
      }
    }

    const currentBranchRes = await runGit(record.repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const currentBranch = currentBranchRes.ok ? currentBranchRes.stdout.trim() : '';
    if (currentBranch && currentBranch !== record.baseBranch) {
      const checkoutRes = await runGit(record.repoRoot, ['checkout', record.baseBranch]);
      if (!checkoutRes.ok) {
        throw new WorktreeServiceError(
          'WORKTREE_OPERATION_FAILED',
          `Failed to checkout base branch ${record.baseBranch}: ${checkoutRes.stderr.trim()}`,
        );
      }
    }

    const mergeRes = await runGit(record.repoRoot, [
      '-c',
      'user.name=Agent Neo',
      '-c',
      'user.email=neo@local',
      'merge',
      '--no-ff',
      '--no-edit',
      record.branchName,
    ]);

    if (!mergeRes.ok) {
      const unmergedRes = await runGit(record.repoRoot, ['diff', '--name-only', '--diff-filter=U']);
      const conflictPaths = unmergedRes.ok
        ? unmergedRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
        : [];
      await runGit(record.repoRoot, ['merge', '--abort']);
      repo.updateStatus(record.id, { status: 'conflict' }, ts);
      return {
        success: false,
        worktreeId: record.id,
        strategy: 'merge',
        status: 'conflict',
        conflictPaths,
        errorCode: 'WORKTREE_MERGE_CONFLICT',
        message: 'Merge aborted due to conflicting changes.',
      };
    }

    const headRes = await runGit(record.repoRoot, ['rev-parse', 'HEAD']);
    const mergedCommit = headRes.ok ? headRes.stdout.trim() : undefined;

    await this.forceRemoveWorktreeFiles(record.repoRoot, record.worktreePath, record.branchName);
    repo.updateStatus(record.id, { status: 'merged' }, ts);

    return {
      success: true,
      worktreeId: record.id,
      strategy: 'merge',
      status: 'merged',
      mergedCommit,
    };
  }

  private async applyWorktreeToLocal(
    record: WorkspaceWorktreeRecord,
    ts: number,
  ): Promise<WorktreeMergeResult> {
    const repo = this.getWorktreeRepo();
    const mergeBaseRes = await runGit(record.worktreePath, ['merge-base', record.baseBranch, 'HEAD']);
    const mergeBase = mergeBaseRes.ok && mergeBaseRes.stdout.trim()
      ? mergeBaseRes.stdout.trim()
      : record.baseBranch;

    // Include untracked files in git diff via intent-to-add, then clean index afterward
    const untrackedRes = await runGit(record.worktreePath, ['ls-files', '--others', '--exclude-standard']);
    const untrackedPaths = untrackedRes.ok
      ? untrackedRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
      : [];

    if (untrackedPaths.length > 0) {
      await runGit(record.worktreePath, ['add', '-N', '--', ...untrackedPaths]);
    }

    let patchText: string;
    try {
      const diffRes = await runGit(record.worktreePath, ['diff', '--binary', mergeBase]);
      if (!diffRes.ok) {
        throw new WorktreeServiceError(
          'WORKTREE_OPERATION_FAILED',
          `Failed to build patch: ${diffRes.stderr.trim()}`,
        );
      }
      patchText = diffRes.stdout;
    } finally {
      if (untrackedPaths.length > 0) {
        await runGit(record.worktreePath, ['reset', '--', ...untrackedPaths]);
      }
    }

    if (!patchText.trim()) {
      await this.forceRemoveWorktreeFiles(record.repoRoot, record.worktreePath, record.branchName);
      repo.updateStatus(record.id, { status: 'merged' }, ts);
      return {
        success: true,
        worktreeId: record.id,
        strategy: 'apply_local',
        status: 'merged',
      };
    }

    // Dry-run check first so original folder is NEVER modified on conflict
    const checkRes = await runGitWithStdin(record.repoRoot, ['apply', '--check', '-'], patchText);
    if (!checkRes.ok) {
      const conflictPaths = this.parseApplyConflictPaths(checkRes.stderr);
      repo.updateStatus(record.id, { status: 'conflict' }, ts);
      return {
        success: false,
        worktreeId: record.id,
        strategy: 'apply_local',
        status: 'conflict',
        conflictPaths,
        errorCode: 'WORKTREE_MERGE_CONFLICT',
        message: 'Patch cannot be applied cleanly without conflicts.',
      };
    }

    const applyRes = await runGitWithStdin(record.repoRoot, ['apply', '-'], patchText);
    if (!applyRes.ok) {
      const conflictPaths = this.parseApplyConflictPaths(applyRes.stderr);
      repo.updateStatus(record.id, { status: 'conflict' }, ts);
      return {
        success: false,
        worktreeId: record.id,
        strategy: 'apply_local',
        status: 'conflict',
        conflictPaths,
        errorCode: 'WORKTREE_MERGE_CONFLICT',
        message: 'Patch application failed.',
      };
    }

    await this.forceRemoveWorktreeFiles(record.repoRoot, record.worktreePath, record.branchName);
    repo.updateStatus(record.id, { status: 'merged' }, ts);

    return {
      success: true,
      worktreeId: record.id,
      strategy: 'apply_local',
      status: 'merged',
    };
  }

  private parseApplyConflictPaths(stderr: string): string[] {
    const paths = new Set<string>();
    for (const line of stderr.split('\n')) {
      const failedMatch = line.match(/^error:\s+patch failed:\s+([^:]+):/);
      if (failedMatch?.[1]) {
        paths.add(failedMatch[1].trim());
        continue;
      }
      const genericMatch = line.match(/^error:\s+([^:]+):\s+(?:patch does not apply|already exists in working directory|No such file or directory)/);
      if (genericMatch?.[1]) {
        paths.add(genericMatch[1].trim());
      }
    }
    return [...paths].sort();
  }

  private async shareGitignoredDirs(repoRoot: string, worktreePath: string): Promise<void> {
    try {
      const gitignorePath = path.join(repoRoot, '.gitignore');
      if (!fs.existsSync(gitignorePath)) return;
      const content = fs.readFileSync(gitignorePath, 'utf8');
      for (const entry of parseGitignoreTopLevelDirs(content)) {
        const source = path.join(repoRoot, entry);
        const target = path.join(worktreePath, entry);
        try {
          if (!fs.statSync(source).isDirectory()) continue;
          if (fs.existsSync(target)) continue;
          fs.symlinkSync(source, target, 'dir');
        } catch {
          // Best-effort symlink sharing
        }
      }
    } catch {
      // Never block worktree creation
    }
  }

  private async maybeRunSetupHook(
    repoRoot: string,
    worktreePath: string,
    branchName: string,
  ): Promise<void> {
    const repoHookPath = path.join(repoRoot, '.neo', 'worktree-setup.sh');
    const wtHookPath = path.join(worktreePath, '.neo', 'worktree-setup.sh');
    const setupScript = fs.existsSync(repoHookPath)
      ? repoHookPath
      : fs.existsSync(wtHookPath)
        ? wtHookPath
        : null;
    if (!setupScript) return;

    // Security gate: NEVER run setup hook unless repoRoot is explicitly trusted
    const trusted = await this.isTrusted(repoRoot);
    if (!trusted) {
      logger.info('Skipping .neo/worktree-setup.sh because repository is not trusted', { repoRoot });
      return;
    }

    try {
      await execFileAsync('/bin/sh', [setupScript], {
        cwd: worktreePath,
        timeout: SETUP_HOOK_TIMEOUT_MS,
        env: {
          ...process.env,
          NEO_WORKTREE_PATH: worktreePath,
          NEO_REPO_ROOT: repoRoot,
          NEO_WORKTREE_BRANCH: branchName,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new WorktreeServiceError(
        'WORKTREE_SETUP_HOOK_FAILED',
        `Worktree setup hook failed: ${msg}`,
      );
    }
  }

  private async forceRemoveWorktreeFiles(
    repoRoot: string,
    worktreePath: string,
    branchName: string,
  ): Promise<void> {
    if (fs.existsSync(repoRoot)) {
      await runGit(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
      if (fs.existsSync(worktreePath)) {
        try {
          fs.rmSync(worktreePath, { recursive: true, force: true });
        } catch {
          // Best-effort removal
        }
      }
      await runGit(repoRoot, ['worktree', 'prune']);
      await runGit(repoRoot, ['branch', '-D', branchName]);
    } else if (fs.existsSync(worktreePath)) {
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      } catch {
        // Best-effort removal
      }
    }
  }

  /**
   * Idempotently register a member git worktree created by ParallelAgentCoordinator
   * so it appears in the space/session worktree tree and can be reviewed/merged via UI.
   */
  async registerExistingMemberWorktree(input: {
    sessionId?: string;
    projectId?: string;
    ownerMemberId: string;
    worktreePath: string;
    branchName: string;
    parentWorktreePath: string;
    status?: WorkspaceWorktreeRecord['status'];
    now?: number;
  }): Promise<WorkspaceWorktreeRecord | null> {
    const repo = this.getWorktreeRepo();
    const existing = repo.getByPath(input.worktreePath);
    if (existing) {
      if (input.status && existing.status !== input.status) {
        return repo.updateStatus(existing.id, { status: input.status }, input.now ?? Date.now());
      }
      return existing;
    }

    const parentRecord = repo.getByPath(input.parentWorktreePath);
    let repoRoot = parentRecord?.repoRoot ?? null;
    if (!repoRoot && fs.existsSync(input.parentWorktreePath)) {
      const res = await runGit(input.parentWorktreePath, ['rev-parse', '--show-toplevel']);
      if (res.ok && res.stdout.trim()) repoRoot = res.stdout.trim();
    }
    repoRoot = repoRoot ?? input.parentWorktreePath;

    let baseBranch = parentRecord?.branchName ?? null;
    if (!baseBranch && fs.existsSync(repoRoot)) {
      const res = await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
      const branch = res.ok ? res.stdout.trim() : '';
      if (branch && branch !== 'HEAD') baseBranch = branch;
    }
    baseBranch = baseBranch ?? 'main';

    const parentWorktreeId = parentRecord && repo.getNestingDepth(parentRecord.id) < MAX_NESTING_DEPTH
      ? parentRecord.id
      : null;

    const now = input.now ?? Date.now();
    const record: WorkspaceWorktreeRecord = {
      id: `wt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      sessionId: input.sessionId ?? parentRecord?.sessionId ?? null,
      projectId: input.projectId ?? parentRecord?.projectId ?? null,
      repoRoot,
      worktreePath: input.worktreePath,
      branchName: input.branchName,
      baseBranch,
      parentWorktreeId,
      ownerMemberId: input.ownerMemberId,
      kind: 'member',
      status: input.status ?? 'in_review',
      note: null,
      createdAt: now,
      updatedAt: now,
    };
    return repo.create(record);
  }
}

let singletonService: WorkspaceWorktreeService | null = null;

export function getWorkspaceWorktreeService(): WorkspaceWorktreeService {
  if (!singletonService) {
    singletonService = new WorkspaceWorktreeService();
  }
  return singletonService;
}
