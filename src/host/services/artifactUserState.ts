import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ARTIFACT_USER_STATE_LIMITS, parseArtifactUserState, type ArtifactUserState } from '../../shared/artifactUserState';
import { isPathWithinRoot } from '../runtime/workspaceScope';

const suffix = '.user-state.json';

function reject(): never {
  throw new Error('INVALID_ARTIFACT_USER_STATE');
}

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

export function resolveUserStateArtifact(filePath: string, roots: readonly (string | undefined)[]): string {
  if (!path.isAbsolute(filePath) || filePath.split(/[/\\]/).includes('..') ||
    filePath.includes('\0') || !/\.html?$/i.test(filePath)) reject();
  const target = realpathSync.native(filePath);
  if (!/\.html?$/i.test(target) || !lstatSync(target).isFile() || !roots.some((root) => {
    if (!root || !path.isAbsolute(root) || !isPathWithinRoot(target, root)) return false;
    return [root, realpathSync.native(root)].some((base) => {
      const relative = path.relative(base, filePath);
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    });
  })) reject();
  return target;
}

function sidecarPath(target: string): string {
  // Reject a replaced artifact or parent directory when settling a refresh.
  if (realpathSync.native(target) !== target || !lstatSync(target).isFile()) reject();
  const sidecar = target + suffix;
  try {
    const info = lstatSync(sidecar);
    if (!info.isFile() || info.nlink !== 1) reject();
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return sidecar;
}

export function readArtifactUserState(target: string): ArtifactUserState | undefined {
  const sidecar = sidecarPath(target);
  let fd: number;
  try {
    fd = openSync(sidecar, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    const limit = ARTIFACT_USER_STATE_LIMITS.bytes;
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) reject();
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length > limit) reject();
    return parseArtifactUserState(JSON.parse(bytes.toString('utf8', 0, length))) ?? reject();
  } finally {
    closeSync(fd);
  }
}

export function mergeArtifactUserState(
  target: string, edits: unknown, precedence: 'edits' | 'existing' = 'edits',
): void {
  const patch = parseArtifactUserState(edits) ?? reject();
  const existing = readArtifactUserState(target);
  const merged = precedence === 'edits' ? { ...existing, ...patch } : { ...patch, ...existing };
  const state = parseArtifactUserState(merged) ?? reject();
  const json = JSON.stringify(state);
  if (json === JSON.stringify(existing) || Object.keys(state).length === 0) return;

  const sidecar = sidecarPath(target);
  const temporary = path.join(path.dirname(sidecar), `.neo-user-state-${randomUUID()}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, json);
    } finally {
      closeSync(fd);
    }
    sidecarPath(target);
    renameSync(temporary, sidecar);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* Preserve the original error. */ }
    throw error;
  }
}
