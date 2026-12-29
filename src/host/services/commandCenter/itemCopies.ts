import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ITEM_COPY_MAX_BYTES, ITEM_VERSION_DIRECTORY } from '../../../shared/constants/itemVersions';
import type { ItemVersion } from '../../../shared/contract/sessionItem';
import { htmlAssetRefs } from '../../../shared/utils/htmlAssetRefs';
import { getUserConfigDir } from '../../config/configPaths';
import type { WorkspaceScope } from '../../../shared/contract/project';
import { isPathWithinRoot, resolveWorkspacePath } from '../../runtime/workspaceScope';
import { isSensitiveCredentialPath } from '../../sandbox/sensitivePaths';
import { createLogger } from '../infra/logger';
import type { FileOrigin } from './fileOrigins';

const logger = createLogger('ItemCopies');

// Log the step and error code only. File names and folders stay private.
export function noteUnavailable(step: 'preview' | 'artifact' | 'capture' | 'asset' | 'hold', error: unknown): void {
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

const hashOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Read one plain file. Links are refused, and a file above the size cap gives its digest only. */
function readPlain(file: string, real: string) {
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
    return { digest: hash.digest('hex'), bytes };
  } finally {
    closeSync(fd);
  }
}

function inspect(root: string, name: string, scope?: WorkspaceScope) {
  const file = path.resolve(root, name);
  const real = realpathSync(file);
  const content = allowed(root, real, scope) && readPlain(file, real);
  return content ? { path: file, real, ...content } : undefined;
}

/** The content a run has just written, within what it may still keep. The workspace rules apply when it is saved. */
export function holdContent(file: string, room: number): Buffer | undefined {
  try {
    const real = realpathSync(file);
    if (isSensitiveCredentialPath(real) || statSync(real).size > Math.min(room, ITEM_COPY_MAX_BYTES)) return undefined;
    return readPlain(file, real)?.bytes;
  } catch (error) {
    noteUnavailable('hold', error);
    return undefined;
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

/** `borrowed`: taken from an earlier delivery, because somebody else has written over the file. */
type Content = { path: string; digest: string; bytes?: Buffer; borrowed?: boolean };
type Asset = Partial<Content> & { path: string };
/** Whose content each file holds, and the versions to fall back on, nearest first. */
export type Sources = { origin: FileOrigin; delivered: readonly ItemVersion[] };

/**
 * The content a version may keep for a file: what its writer put there. Where somebody else has written over
 * the file since, that is what the writer had left, or else what was last delivered. Never the other's draft.
 * The author comes first: content equal to the last delivery can be somebody else undoing what the writer did.
 */
function contentOf(root: string, name: string, { origin, delivered }: Sources, scope?: WorkspaceScope): Content | 'foreign' | undefined {
  const file = inspect(root, name, scope);
  if (!file) return undefined;
  const from = origin(file.real, file.digest);
  if (!from) return file;
  if (from !== 'other') return { path: file.path, digest: hashOf(from), bytes: from };
  const saved = delivered.flatMap(version => version.files.flatMap(entry => [entry, ...entry.assets ?? []]))
    .find(entry => entry.path === file.path && entry.digest);
  if (!saved?.digest) return 'foreign';
  if (saved.digest === file.digest) return { ...file, borrowed: true };
  return { path: file.path, digest: saved.digest, bytes: saved.copy ? readFileSync(saved.copy) : undefined, borrowed: true };
}

/** Whether the run gave a file it left no receipt for new content since it began. What somebody else wrote does not count. */
export function changedSince(root: string, name: string, since: number, saved: string | undefined, sources: Sources, scope?: WorkspaceScope): boolean {
  try {
    if (statSync(path.resolve(root, name)).mtimeMs <= since) return false;
    const file = contentOf(root, name, sources, scope);
    return Boolean(file && file !== 'foreign' && !file.borrowed && file.digest !== saved);
  } catch (error) {
    noteUnavailable('artifact', error);
    return false;
  }
}

function pageRefs({ path: page, bytes }: Content) {
  if (!bytes || !/\.html?$/i.test(page)) return [];
  return [...new Set(htmlAssetRefs(bytes.toString('utf8')).map(({ ref }) => path.resolve(path.dirname(page), ref)))];
}

/** Paths these results load, including one that is still missing and may be written later. */
export function pageAssetPaths(root: string, names: string[], sources: Sources, scope?: WorkspaceScope): string[] {
  return names.flatMap(name => {
    try {
      const page = contentOf(root, name, sources, scope);
      return page && page !== 'foreign' ? pageRefs(page) : [];
    } catch (error) {
      noteUnavailable('asset', error);
      return [];
    }
  });
}

// What the preview loads for this page, read under the same workspace rules as the page itself.
// One that exists but cannot be kept stays listed without a copy, so the card can say so.
function pageAssets(root: string, page: Content, sources: Sources, scope?: WorkspaceScope): Asset[] {
  return pageRefs(page).flatMap((name): Asset[] => {
    try {
      const asset = contentOf(root, name, sources, scope);
      return [!asset || asset === 'foreign' ? { path: name } : asset];
    } catch (error) {
      noteUnavailable('asset', error);
      // The page has no such file in the workspace either, so its copy loses nothing.
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : [{ path: name }];
    }
  });
}

function writeCopy(copy: string, bytes: Buffer) {
  const folder = path.dirname(copy);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (realpathSync(folder) !== path.join(realpathSync(getUserConfigDir()), path.relative(getUserConfigDir(), folder))) {
    throw new Error('item_copy_unavailable');
  }
  writeFileSync(copy, bytes, { flag: 'wx', mode: 0o400 });
}

// The page finds an asset by relative path only, so its copy goes exactly there or nowhere.
function keepAsset(folder: string, page: { path: string; copy: string }, { path: file, digest, bytes }: Asset) {
  const copy = path.resolve(path.dirname(page.copy), path.relative(path.dirname(page.path), file));
  if (!bytes || !isPathWithinRoot(copy, folder)) return { path: file, digest };
  if (!existsSync(copy)) writeCopy(copy, bytes);
  else if (hashOf(readFileSync(copy)) !== digest) return { path: file, digest };
  return { path: file, digest, copy };
}

const fingerprint = ({ digest, assets = [] }: { digest?: string; assets?: Asset[] }) => JSON.stringify([digest, ...assets.map(a => [a.path, a.digest])]);

/**
 * Copy the files of one version. `previous` is a version this one must differ from.
 * Returns nothing when the writer changed nothing, and `foreign` when a file never delivered is somebody else's.
 */
export function captureFiles(root: string, itemId: string, names: string[], sources: Sources, previous?: ItemVersion, scope?: WorkspaceScope) {
  const inspected: (Content & { assets: Asset[] })[] = [];
  for (const name of names) {
    let foreign = false;
    try {
      const file = contentOf(root, name, sources, scope);
      if (file && file !== 'foreign') {
        inspected.push({ ...file, assets: pageAssets(root, file, sources, scope) });
        continue;
      }
      foreign = file === 'foreign';
    } catch (error) {
      // A removed or unreadable output cannot count as a delivery.
      noteUnavailable('capture', error);
    }
    return { missing: path.basename(name), foreign };
  }
  const last = previous ?? (inspected.some(file => file.borrowed || file.assets.some(asset => asset.borrowed))
    ? sources.delivered.find(version => version.files.length) : undefined);
  if (last && inspected.every(file => last.files.some(saved => saved.path === file.path && fingerprint(saved) === fingerprint(file)))) return;
  const id = randomUUID();
  const folder = path.join(itemRoot(), itemId, id);
  const saved = inspected.map(({ path: file, digest, bytes }, i) => {
    if (!bytes) return { path: file, digest };
    const copy = copyTarget(folder, file, i, [root, ...scope?.roots.map(source => source.path) ?? []]);
    writeCopy(copy, bytes);
    return { path: file, digest, copy };
  });
  // Results take their places first. An asset that is also a result shares its copy.
  const files = saved.map((file, i) => {
    const { copy } = file;
    const { assets } = inspected[i];
    return copy && assets.length ? { ...file, assets: assets.map(asset => keepAsset(folder, { path: file.path, copy }, asset)) } : file;
  });
  return { id, files };
}
