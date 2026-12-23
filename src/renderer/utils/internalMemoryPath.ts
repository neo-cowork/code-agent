import { ROLE_ASSETS } from '@shared/constants/memory';
import { neoDataDirRelativePath } from './resolveFileUrl';

export function isInternalMemoryPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const relative = neoDataDirRelativePath(path.trim().replace(/\\/g, '/'));
  if (!relative) return false;
  const parts = relative.split('/');
  if (parts.includes('..')) return false;
  const [root, key, asset] = parts;
  if (root === 'memory') return Boolean(key);
  if (!key) return false;
  if (root === ROLE_ASSETS.PROJECTS_DIR) return asset === 'memory' && parts.length > 3;
  if (root !== ROLE_ASSETS.ROLES_DIR) return false;
  return parts.length === 3
    ? asset === ROLE_ASSETS.INDEX_FILENAME
    : asset === ROLE_ASSETS.MEMORIES_SUBDIR || asset === ROLE_ASSETS.CANDIDATES_SUBDIR;
}
