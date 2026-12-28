import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { ROLE_ASSETS } from '../../../shared/constants/memory';
import type { Message } from '../../../shared/contract';
import { getRoleDir, getRolesRootDir, isSafeRoleId } from './roleAssetPaths';

export const materialIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function materialReferenceId(filename: string): string | undefined {
  const id = /^material-(.+)\.md$/i.exec(filename)?.[1]?.toLowerCase();
  return id && materialIdPattern.test(id) ? id : undefined;
}

export function isRoleMaterialRead(call: { name?: string; arguments?: Record<string, unknown> }): boolean {
  if (!['memoryread', 'memory_read'].includes(call.name?.toLowerCase() ?? '')) return false;
  const args = call.arguments;
  return args?.scope === 'materials' || (args?.scope === 'role' && typeof args.filename === 'string'
    && Boolean(materialReferenceId(args.filename)));
}

export function hasMaterialReads(messages: ReadonlyArray<Pick<Message, 'toolCalls'>>): boolean {
  return messages.some((message) => message.toolCalls?.some(isRoleMaterialRead));
}

export function validMaterialRole(roleId: string): boolean {
  return typeof roleId === 'string' && isSafeRoleId(roleId) && roleId === roleId.trim()
    && /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,127}$/u.test(roleId)
    && !/\.$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(roleId);
}

// The synchronous tool resolver needs a presence check, never the material bodies.
export function hasRoleMaterials(roleId: string): boolean {
  if (!validMaterialRole(roleId)) return false;
  const role = getRoleDir(roleId);
  const directory = path.join(role, ROLE_ASSETS.MATERIALS_SUBDIR);
  try {
    for (const parent of [getRolesRootDir(), role, directory]) {
      if (!lstatSync(parent).isDirectory() || path.basename(realpathSync.native(parent)) !== path.basename(parent)) return false;
    }
    return readdirSync(directory, { withFileTypes: true }).some(entry => entry.isDirectory()
      && materialIdPattern.test(entry.name) && lstatSync(path.join(directory, entry.name, 'index.json'), { throwIfNoEntry: false })?.isFile());
  } catch {
    return false;
  }
}
