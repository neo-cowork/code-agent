import path from 'node:path';
import { getMemoryDir } from '../lightMemory/indexLoader';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { getDatabase } from '../services/core/databaseService';
import { resolveInputPath } from './utils/resolveInputPath';
import { isBashToolName } from './toolNames';
import { resolveToolWriteTargets, type ResolveToolWriteTargetsInput } from './writeTargets';

function contains(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Check both the path the writer opens (including links pointing out of memory)
// and its destination (including missing children below a workspace symlink).
export function guardTaskMemoryWrite(sessionId: string | undefined, input: ResolveToolWriteTargetsInput) {
  const { definition, params, workingDirectory } = input;
  if (!sessionId || definition.permissionLevel !== 'write' || isBashToolName(definition.name)) return;
  const root = getMemoryDir();
  const canonicalRoot = resolveCanonicalRunPath(root);
  const { targets } = resolveToolWriteTargets(input);
  const inMemory = targets.some(target => contains(canonicalRoot, target))
    || definition.pathAuthority?.some(descriptor => {
      if (descriptor.kind !== 'path') return false;
      const value = params[descriptor.pathParameter];
      return typeof value === 'string' && contains(root, resolveInputPath(value, workingDirectory));
    });
  if (!inMemory) return;

  // Stateless executors can have a correlation ID without a session database.
  // Their normal directive confirmation and sandbox checks still apply.
  const db = getDatabase();
  if (!db.isReady || db.getSession(sessionId, { includeDeleted: true })?.memoryMode !== 'off') return;
  return {
    success: false,
    error: 'Memory is off for this task. Do not save memory.',
    metadata: { code: 'TASK_MEMORY_OFF' },
  };
}
