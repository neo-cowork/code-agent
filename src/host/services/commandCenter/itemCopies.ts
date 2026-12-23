import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ITEM_COPY_MAX_BYTES, ITEM_VERSION_DIRECTORY } from '../../../shared/constants/itemVersions';
import type { ItemVersion } from '../../../shared/contract/sessionItem';
import { getUserConfigDir } from '../../config/configPaths';
import type { WorkspaceScope } from '../../../shared/contract/project';
import { isPathWithinRoot, resolveWorkspacePath } from '../../runtime/workspaceScope';
import { isSensitiveCredentialPath } from '../../sandbox/sensitivePaths';
import { createLogger } from '../infra/logger';

const logger = createLogger('ItemCopies');

// Log the step and error code only. File names and folders stay private.
export function noteUnavailable(step: 'preview' | 'artifact' | 'capture', error: unknown): void {
  const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
  if (code === 'ENOENT') logger.debug('Item file does not exist', { step, code });
  else logger.warn('Item file unavailable', { step, code });
}

export function itemRoot(): string {
  return path.resolve(getUserConfigDir(), ITEM_VERSION_DIRECTORY);
}

function allowed(root: string, real: string, scope?: WorkspaceScope) {
  if (isSensitiveCredentialPath(real) || isPathWithinRoot(real, itemRoot())) return false;
  return scope ? Boolean(resolveWorkspacePath(scope, real, 'read_write')) : isPathWithinRoot(real, root);
}

// Artifact history includes intermediate files renamed or removed before settlement.
// Only declared outputs are mandatory. Recheck every selected file during capture.
export function currentArtifact(root: string, name: string, scope?: WorkspaceScope) {
  try {
    const real = realpathSync(path.resolve(root, name));
    if (!allowed(root, real, scope)) return;
    const stat = statSync(real);
    if (stat.isFile() && stat.nlink === 1) return real;
  } catch (error) {
    // A stale artifact cannot fulfill a required output.
    noteUnavailable('artifact', error);
  }
  return undefined;
}

function inspect(root: string, name: string, scope?: WorkspaceScope) {
  const file = path.resolve(root, name);
  const real = realpathSync(file);
  if (!allowed(root, real, scope)) return;
  const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== real) return;
    const bytes = stat.size <= ITEM_COPY_MAX_BYTES ? Buffer.alloc(stat.size) : undefined;
    const chunk = bytes ?? Buffer.alloc(65536);
    const hash = createHash('sha256');
    for (let offset = 0; offset < stat.size;) {
      const start = bytes ? offset : 0;
      const count = readSync(fd, chunk, start, Math.min(chunk.length, stat.size - offset), offset);
      if (!count) return;
      hash.update(chunk.subarray(start, start + count));
      offset += count;
    }
    return { path: file, digest: hash.digest('hex'), bytes };
  } finally {
    closeSync(fd);
  }
}

// Keep folder relations inside a version, so a saved page still finds the styles and scripts saved with it.
function copyTarget(folder: string, file: string, index: number, roots: string[]): string {
  const relatives = roots.map(root => path.relative(root, file));
  const source = relatives.findIndex(name => name && !path.isAbsolute(name) && name.split(path.sep)[0] !== '..');
  const target = source < 0 ? undefined : path.join(folder, String(source), relatives[source]);
  // Names differing only by case or Unicode form can meet on one path. Neither copy may be lost.
  return target && !existsSync(target) ? target : path.join(folder, `file-${index}`, path.basename(file));
}

export function captureFiles(root: string, itemId: string, names: string[], previous?: ItemVersion, scope?: WorkspaceScope) {
  const inspected = [];
  for (const name of names) {
    try {
      const file = inspect(root, name, scope);
      if (file) {
        inspected.push(file);
        continue;
      }
    } catch (error) {
      // A removed or unreadable output cannot count as a delivery.
      noteUnavailable('capture', error);
    }
    return { missing: path.basename(name) };
  }
  if (previous && inspected.every((file, i) => file.digest === previous.files[i]?.digest)) return;
  const id = randomUUID();
  const folder = path.join(itemRoot(), itemId, id);
  const files = inspected.map(({ path: file, digest, bytes }, i) => {
    if (!bytes) return { path: file, digest };
    const copy = copyTarget(folder, file, i, [root, ...scope?.roots.map(source => source.path) ?? []]);
    mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
    if (realpathSync(path.dirname(copy)) !== path.join(realpathSync(getUserConfigDir()), path.relative(getUserConfigDir(), path.dirname(copy)))) {
      throw new Error('item_copy_unavailable');
    }
    writeFileSync(copy, bytes, { flag: 'wx', mode: 0o400 });
    return { path: file, digest, copy };
  });
  return { id, files };
}
