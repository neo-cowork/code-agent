import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { NETWORK_TOOL_TIMEOUTS, ROLE_ASSETS } from '../../../shared/constants';
import { ROLE_MATERIAL_FILE_LIMIT, ROLE_MATERIAL_TEXT_LIMIT } from '../../../shared/contract/roleMaterials';
import type { RoleMaterial, RoleMaterialInput } from '../../../shared/contract/roleMaterials';
import { getRoleDir, getRolesRootDir, getRoleHistoryPath, getRoleMemoriesDir, getRoleMemoryIndexPath } from './roleAssetPaths';
import { materialIdPattern as idPattern, validMaterialRole } from './roleMaterialPaths';
import { deleteScopedMemory, writeScopedMemory } from './roleAssetService';
import { takeBackMaterialSuggestions } from './roleMaterialSuggestions';
import { withScopedMemoryLock } from '../../memory/scopedManualGuard';
import { createLogger } from '../infra/logger';

const logger = createLogger('RoleMaterials');

const titleSchema = z.string().trim().min(1).max(255).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const metadataSchema = z.object({
  kind: z.enum(['link', 'text', 'file']),
  title: titleSchema,
});
const fileExtensions = new Set(['.pdf', '.txt', '.md', '.markdown', '.csv', '.json']);

async function checkDirectory(directory: string, create: boolean): Promise<boolean> {
  if (create) await fs.mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const stat = await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory()) throw new Error('ROLE_MATERIAL_UNSAFE_DIRECTORY');
  return true;
}

async function materialDirectory(roleId: string, create = false): Promise<string | undefined> {
  if (!validMaterialRole(roleId)) throw new Error('ROLE_MATERIAL_INVALID_ROLE');
  const rolesRoot = getRolesRootDir();
  if (create) await fs.mkdir(path.dirname(rolesRoot), { recursive: true });
  const roleDir = getRoleDir(roleId);
  const directory = path.join(roleDir, ROLE_ASSETS.MATERIALS_SUBDIR);
  for (const parent of [rolesRoot, roleDir, directory]) {
    if (!await checkDirectory(parent, create)) return undefined;
    // Reject aliases on case-insensitive filesystems as well.
    if (path.basename(await fs.realpath(parent)) !== path.basename(parent)) {
      throw new Error('ROLE_MATERIAL_UNSAFE_DIRECTORY');
    }
  }
  return directory;
}

function itemPath(directory: string, id: string): string {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('ROLE_MATERIAL_INVALID_ID');
  return path.join(directory, id);
}

async function readRegularFile(filename: string, maxBytes: number): Promise<Buffer> {
  const original = await fs.lstat(filename);
  if (!original.isFile()) throw new Error('ROLE_MATERIAL_INVALID_FILE');
  const file = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes ||
        stat.ino !== original.ino || stat.dev !== original.dev) {
      throw new Error('ROLE_MATERIAL_INVALID_FILE');
    }
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read({ buffer });
    if (bytesRead !== stat.size) throw new Error('ROLE_MATERIAL_INVALID_FILE');
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function readMetadata(directory: string, id: string): Promise<RoleMaterial> {
  const item = itemPath(directory, id);
  if (!await checkDirectory(item, false)) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const metadata = await readRegularFile(path.join(item, 'index.json'), 4096);
  return { id, ...metadataSchema.parse(JSON.parse(metadata.toString('utf8'))) };
}

export async function listRoleMaterials(roleId: string): Promise<RoleMaterial[]> {
  const directory = await materialDirectory(roleId);
  if (!directory) return [];
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const materials = await Promise.all(entries
    .filter((entry) => entry.isDirectory() && idPattern.test(entry.name))
    .map(async (entry) => {
      try {
        return await readMetadata(directory, entry.name);
      } catch (error) {
        if (['ENOENT', 'ROLE_MATERIAL_NOT_FOUND'].includes((error as NodeJS.ErrnoException).code ?? (error as Error).message)) return null;
        throw error;
      }
    }));
  return materials.filter((material) => material !== null)
    .sort((left, right) => left.title.localeCompare(right.title));
}

function referenceName(id: string): string {
  return `material-${id}.md`;
}

// Never follow a pre-existing alias into another role when the memory layer
// creates its skeleton or updates the shared role index.
async function checkMemoryPaths(roleId: string, create = false): Promise<void> {
  const memories = getRoleMemoriesDir(roleId);
  if (await checkDirectory(memories, create) && path.basename(await fs.realpath(memories)) !== path.basename(memories)) {
    throw new Error('ROLE_MATERIAL_UNSAFE_DIRECTORY');
  }
  for (const file of [getRoleMemoryIndexPath(roleId), getRoleHistoryPath(roleId)]) {
    const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('ROLE_MATERIAL_INVALID_FILE');
  }
}

export async function addRoleMaterial(roleId: string, input: RoleMaterialInput): Promise<RoleMaterial> {
  const metadata = metadataSchema.parse(input);
  let file: { bytes: Buffer; filename: string } | undefined;
  let reference: string | undefined;
  if (input.kind === 'file') {
    const extension = path.extname(metadata.title).toLowerCase();
    if (!fileExtensions.has(extension) || /[/\\]/.test(metadata.title) ||
        !input.base64 || input.base64.length > Math.ceil(ROLE_MATERIAL_FILE_LIMIT / 3) * 4) {
      throw new Error('ROLE_MATERIAL_INVALID_FILE');
    }
    const bytes = Buffer.from(input.base64, 'base64');
    if (bytes.length > ROLE_MATERIAL_FILE_LIMIT || bytes.toString('base64') !== input.base64) {
      throw new Error('ROLE_MATERIAL_INVALID_FILE');
    }
    file = { bytes, filename: `file${extension}` };
  } else {
    const content = z.string().trim().min(1).max(ROLE_MATERIAL_TEXT_LIMIT).parse(input.content);
    if (input.kind === 'link') {
      const url = new URL(content);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('ROLE_MATERIAL_INVALID_URL');
      }
    }
    reference = content;
  }

  const directory = await materialDirectory(roleId, true);
  if (!directory) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const id = randomUUID();
  const destination = itemPath(directory, id);
  // The per-role lock covers the read/modify/write of MEMORY.md across distinct IDs.
  return withScopedMemoryLock(directory, async () => {
    const staging = await fs.mkdtemp(path.join(directory, '.add-'));
    const target = { scope: 'role', roleId } as const;
    let writingReference = false;
    try {
      if (file) await fs.writeFile(path.join(staging, file.filename), file.bytes, { mode: 0o600 });
      await fs.writeFile(path.join(staging, 'index.json'), JSON.stringify({
        ...metadata,
        ...(reference ? { type: 'reference', scope: 'role' } : {}),
      }), { mode: 0o600 });
      if (reference) {
        await checkMemoryPaths(roleId, true);
        writingReference = true;
        await writeScopedMemory(target, {
          filename: referenceName(id), name: metadata.title,
          description: metadata.title, content: reference,
        }, { type: 'reference' });
      }
      await fs.rename(staging, destination);
      return { id, ...metadata };
    } catch (error) {
      if (writingReference && (error as NodeJS.ErrnoException).code !== 'EEXIST') {
        await deleteScopedMemory(target, referenceName(id));
      }
      throw error;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  });
}

export async function deleteRoleMaterial(roleId: string, id: string): Promise<boolean> {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('ROLE_MATERIAL_INVALID_ID');
  const directory = await materialDirectory(roleId);
  if (!directory) return false;
  return withScopedMemoryLock(directory, async () => {
    const item = itemPath(directory, id);
    if (!await checkDirectory(item, false)) return false;
    const material = await readMetadata(directory, id);
    await takeBackMaterialSuggestions(roleId);
    if (material.kind !== 'file') {
      await checkMemoryPaths(roleId);
      await deleteScopedMemory({ scope: 'role', roleId }, referenceName(id));
    }
    const discarded = path.join(directory, `.delete-${randomUUID()}`);
    await fs.rename(item, discarded);
    await fs.rm(discarded, { recursive: true, force: true });
    return true;
  });
}

// Decode only the bytes from the checked descriptor. Never give a PDF parser
// a URL or a role path, and stop reading pages once the tool output is full.
async function materialPdfText(bytes: Buffer, signal: AbortSignal): Promise<string> {
  const active = AbortSignal.any([signal, AbortSignal.timeout(NETWORK_TOOL_TIMEOUTS.PDF_TEXT_EXTRACT)]);
  active.throwIfAborted();
  const { getDocument } = await import('unpdf/pdfjs');
  active.throwIfAborted();
  const task = getDocument({
    data: new Uint8Array(bytes), useWorkerFetch: false, disableFontFace: true,
    useWasm: false, verbosity: 0,
  });
  let cleanup: Promise<void> | undefined;
  const stop = () => { cleanup ??= task.destroy().catch((error: unknown) => {
    logger.warn('PDF parser cleanup failed', { errorName: error instanceof Error ? error.name : typeof error });
  }); };
  active.addEventListener('abort', stop, { once: true });
  try {
    const pdf = await task.promise;
    let text = '';
    for (let pageNumber = 1; pageNumber <= pdf.numPages && text.length < ROLE_MATERIAL_TEXT_LIMIT; pageNumber++) {
      active.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (!('str' in item)) continue;
        text += item.str + (item.hasEOL ? '\n' : '');
        if (text.length >= ROLE_MATERIAL_TEXT_LIMIT) break;
      }
      page.cleanup();
      text += '\n';
    }
    active.throwIfAborted();
    if (!text.trim()) throw new Error('ROLE_MATERIAL_PDF_NO_TEXT');
    return text.trim();
  } finally {
    active.removeEventListener('abort', stop);
    stop();
    await cleanup;
  }
}

export async function readRoleMaterial(roleId: string, id: string, signal: AbortSignal, referenceOnly = false): Promise<string> {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('ROLE_MATERIAL_INVALID_ID');
  const directory = await materialDirectory(roleId);
  if (!directory) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const material = await readMetadata(directory, id);
  if (material.kind !== 'file') {
    await checkMemoryPaths(roleId);
    const bytes = await readRegularFile(path.join(getRoleMemoriesDir(roleId), referenceName(id)), ROLE_MATERIAL_FILE_LIMIT);
    const memory = bytes.toString('utf8');
    return referenceOnly ? memory : `${material.title}\n\n${memory.replace(/^---\n[\s\S]*?\n---\n+/, '')}`;
  }
  if (referenceOnly) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const extension = path.extname(material.title).toLowerCase();
  if (!fileExtensions.has(extension)) throw new Error('ROLE_MATERIAL_INVALID_FILE');
  const filename = path.join(itemPath(directory, id), `file${extension}`);
  const bytes = await readRegularFile(filename, ROLE_MATERIAL_FILE_LIMIT);
  const content = extension === '.pdf' ? await materialPdfText(bytes, signal) : bytes.toString('utf8');
  return `${material.title}\n\n${content.slice(0, ROLE_MATERIAL_TEXT_LIMIT)}`;
}
