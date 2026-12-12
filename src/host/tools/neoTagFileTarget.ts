import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { NeoTagRunContext } from '../../shared/contract/tag';
import { isWorkCardFilePath } from '../../shared/neoTag/fileOutput';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { resolveCanonicalRunPath } from '../runtime/runContext';

/** Only an existing directory and an exact regular-file name can be authorized. */
export function resolveNeoTagFileTarget(root: string, relativePath: string): string | undefined {
  if (!isWorkCardFilePath(relativePath)) return undefined;
  const target = path.join(root, relativePath);
  try {
    if (!isPathWithinRoot(target, root) || realpathSync.native(path.dirname(target)) !== path.dirname(target)) {
      return undefined;
    }
    if (resolveCanonicalRunPath(target) !== target) return undefined;
    const file = lstatSync(target, { throwIfNoEntry: false });
    return !file || (file.isFile() && file.nlink === 1) ? target : undefined;
  } catch {
    return undefined;
  }
}

const currentAuthorizations = new WeakMap<NeoTagRunContext, () => boolean>();

export function bindNeoTagFileAuthorization(context: NeoTagRunContext, isCurrent: () => boolean): void {
  currentAuthorizations.set(context, isCurrent);
}

export function isNeoTagFileWriteAllowed(context: NeoTagRunContext, target: string): boolean {
  const output = context.fileOutput;
  if (!output?.grant || !currentAuthorizations.get(context)?.()) return false;
  const { grant } = output;
  try {
    return resolveCanonicalRunPath(target) === grant.absolutePath
      && resolveNeoTagFileTarget(grant.projectRoot, output.path) === grant.absolutePath;
  } catch {
    return false;
  }
}
