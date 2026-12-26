import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { ROLE_ASSETS } from '../../../shared/constants';
import { ROLE_MATERIAL_FILE_LIMIT, ROLE_MATERIAL_TEXT_LIMIT } from '../../../shared/contract/roleMaterials';
import type { RoleMaterial, RoleMaterialInput } from '../../../shared/contract/roleMaterials';
import { extractSelectablePdfText } from '../../tools/modules/network/pdfTextExtract';
import { createLogger } from '../infra/logger';
import { getRoleDir, getRolesRootDir, isSafeRoleId } from './roleAssetPaths';

const logger = createLogger('roleMaterials');
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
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
  if (typeof roleId !== 'string' || !isSafeRoleId(roleId) ||
      !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,127}$/u.test(roleId) ||
      /\.$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(roleId)) {
    throw new Error('ROLE_MATERIAL_INVALID_ROLE');
  }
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

export async function addRoleMaterial(roleId: string, input: RoleMaterialInput): Promise<RoleMaterial> {
  const metadata = metadataSchema.parse(input);
  let bytes: Buffer;
  let filename: string;
  if (input.kind === 'file') {
    const extension = path.extname(metadata.title).toLowerCase();
    if (!fileExtensions.has(extension) || /[/\\]/.test(metadata.title) ||
        !input.base64 || input.base64.length > Math.ceil(ROLE_MATERIAL_FILE_LIMIT / 3) * 4) {
      throw new Error('ROLE_MATERIAL_INVALID_FILE');
    }
    bytes = Buffer.from(input.base64, 'base64');
    if (bytes.length > ROLE_MATERIAL_FILE_LIMIT || bytes.toString('base64') !== input.base64) {
      throw new Error('ROLE_MATERIAL_INVALID_FILE');
    }
    filename = `file${extension}`;
  } else {
    const content = z.string().trim().min(1).max(ROLE_MATERIAL_TEXT_LIMIT).parse(input.content);
    if (input.kind === 'link') {
      const url = new URL(content);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('ROLE_MATERIAL_INVALID_URL');
      }
    }
    bytes = Buffer.from(content, 'utf8');
    filename = 'reference.md';
  }

  const directory = await materialDirectory(roleId, true);
  if (!directory) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const id = randomUUID();
  const destination = itemPath(directory, id);
  const staging = await fs.mkdtemp(path.join(directory, '.add-'));
  try {
    await fs.writeFile(path.join(staging, filename), bytes, { mode: 0o600 });
    await fs.writeFile(path.join(staging, 'index.json'), JSON.stringify({
      ...metadata,
      ...(metadata.kind === 'file' ? {} : { type: 'reference', scope: 'role' }),
    }), { mode: 0o600 });
    await fs.rename(staging, destination);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  return { id, ...metadata };
}

export async function deleteRoleMaterial(roleId: string, id: string): Promise<boolean> {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('ROLE_MATERIAL_INVALID_ID');
  const directory = await materialDirectory(roleId);
  if (!directory) return false;
  const item = itemPath(directory, id);
  if (!await checkDirectory(item, false)) return false;
  const discarded = path.join(directory, `.delete-${randomUUID()}`);
  try {
    await fs.rename(item, discarded);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  await fs.rm(discarded, { recursive: true, force: true });
  return true;
}

export async function readRoleMaterial(roleId: string, id: string, signal: AbortSignal): Promise<string> {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('ROLE_MATERIAL_INVALID_ID');
  const directory = await materialDirectory(roleId);
  if (!directory) throw new Error('ROLE_MATERIAL_NOT_FOUND');
  const material = await readMetadata(directory, id);
  const extension = path.extname(material.title).toLowerCase();
  if (material.kind === 'file' && !fileExtensions.has(extension)) throw new Error('ROLE_MATERIAL_INVALID_FILE');
  const filename = path.join(itemPath(directory, id), material.kind === 'file' ? `file${extension}` : 'reference.md');
  const bytes = await readRegularFile(filename, ROLE_MATERIAL_FILE_LIMIT);
  let content = bytes.toString('utf8');
  if (material.kind === 'file' && extension === '.pdf') {
    // Give the extractor a private snapshot of the checked bytes, never the indexed path.
    const staging = await fs.mkdtemp(path.join(directory, '.pdf-'));
    try {
      const snapshot = path.join(staging, 'material.pdf');
      await fs.writeFile(snapshot, bytes, { mode: 0o600 });
      content = await extractSelectablePdfText(snapshot, signal, logger, false);
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  return `${material.title}\n\n${content.slice(0, ROLE_MATERIAL_TEXT_LIMIT)}`;
}
