import { isRoleSkillMemoryFilename } from '../../shared/contract/roleSkillHistory';
import type { RolesDomainRequest } from '../../shared/ipc/schemas/roles';
import { buildScopedMemoryEntryId, withScopedMemoryLock } from '../memory/scopedManualGuard';
import {
  isSafeSkillHistoryRoleId,
  readRoleSkillDiff,
} from '../services/roleAssets/roleSkillHistory';
import { restoreRoleSkill } from '../services/roleAssets/roleSkillRestore';
import type { RawDomainRouteHandlers } from '../../shared/ipc/domainRoutes';

type HistoryAction = 'hasSkillHistory' | 'readSkillDiff' | 'restoreSkillVersion';

function historyHandler(action: HistoryAction): RawDomainRouteHandlers<RolesDomainRequest, void>[HistoryAction] {
  return async (_ctx, payload) => {
    const { roleId, filename } = (payload ?? {}) as { roleId?: unknown; filename?: unknown };
    if (!isSafeSkillHistoryRoleId(roleId) || !isRoleSkillMemoryFilename(filename)) {
      return { success: false, error: { code: 'INVALID_ARGS', message: 'A safe role skill target is required.' } };
    }
    const entryId = buildScopedMemoryEntryId({ scope: 'role', roleId }, filename);
    return withScopedMemoryLock(entryId, async () => {
      if (action === 'restoreSkillVersion') {
        const restored = await restoreRoleSkill(roleId, filename, entryId);
        if (restored) return { success: true, data: { restored: true } };
        return { success: false, error: { code: 'NOT_FOUND', message: 'No previous skill version.' } };
      }
      const diff = await readRoleSkillDiff(roleId, filename);
      return { success: true, data: action === 'hasSkillHistory' ? diff !== null : diff };
    });
  };
}

export const roleSkillHistoryHandlers = {
  hasSkillHistory: historyHandler('hasSkillHistory'),
  readSkillDiff: historyHandler('readSkillDiff'),
  restoreSkillVersion: historyHandler('restoreSkillVersion'),
};
