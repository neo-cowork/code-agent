// ============================================================================
// worktreeGitHelpers - Git process & diff parsing helpers for WorkspaceWorktreeService
// ============================================================================

import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import type { WorktreeDiffFileStatus } from '../../../shared/contract/worktree';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export async function runGit(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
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

export function runGitWithStdin(cwd: string, args: string[], input: string, timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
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

export function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export function sanitizeSlug(raw?: string): string {
  const cleaned = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || 'copy';
}

export function mapDiffStatus(code: string): WorktreeDiffFileStatus {
  const lead = code.charAt(0).toUpperCase();
  if (lead === 'A') return 'added';
  if (lead === 'D') return 'deleted';
  if (lead === 'R') return 'renamed';
  return 'modified';
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function synthesizeUntrackedUnifiedDiff(filePath: string, content: string): string {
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

export function parseConflictPathsFromMergeTree(stdout: string): string[] {
  const paths = new Set<string>();
  for (const line of stdout.split('\n')) {
    const conflictMatch = line.match(/^CONFLICT \([^)]+\): .* in (.+)$/);
    if (conflictMatch?.[1]) {
      paths.add(conflictMatch[1].trim());
      continue;
    }
    const autoMergeMatch = line.match(/^Auto-merging (.+)$/);
    if (autoMergeMatch?.[1] && stdout.includes('CONFLICT')) {
      continue;
    }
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
