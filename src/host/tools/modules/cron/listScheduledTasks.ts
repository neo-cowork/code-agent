import { isMaintenanceTag } from '../../../../shared/cronMaintenance';
import { cronJobBoundRoleId, getRoleWakeJobLabel } from '../../../../shared/cronRoleBinding';
import { getCronLoginWallPause } from '../../../../shared/utils/cronLoginWallPause';
import { localizeBuiltinRole } from '../../../../shared/localizeBuiltinRole';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { listAllAgents } from '../../../agent/agentRegistry';
import { formatCronScheduleLabel } from '../../../cron/cronAutomationBridge';
import { getCronService } from '../../../cron/cronService';
import type { ToolModule } from '../../../protocol/tools';
import { listScheduledTasksSchema } from './listScheduledTasks.schema';

export const listScheduledTasksModule: ToolModule<Record<string, unknown>, string> = {
  schema: listScheduledTasksSchema,
  createHandler: () => ({
    schema: listScheduledTasksSchema,
    async execute(args, ctx) {
      if (Object.keys(args).some(key => key !== 'role')
        || ('role' in args && (typeof args.role !== 'string' || !args.role.trim()))) {
        return { ok: false, code: 'INVALID_ARGS', error: 'This inventory only accepts a role name and cannot change tasks.' };
      }
      let source = 'roles';
      try {
        const roles = listAllAgents();
        const language = getHostUiLocale();
        const savedName = (role: typeof roles[number]) => role.displayName?.trim() || role.name.trim() || role.id;
        // Built-in experts show an English name in the English UI; accept it as an exact alias.
        const englishName = (role: typeof roles[number]) => localizeBuiltinRole(role.id, { name: savedName(role) }, 'en').name;
        const requested = typeof args.role === 'string' ? args.role.trim().toLowerCase() : undefined;
        const matches = requested ? roles.filter(role =>
          [role.displayName, role.name, role.id, englishName(role)].some(value => value?.trim().toLowerCase() === requested)) : [];
        if (requested && matches.length !== 1) {
          return {
            ok: false,
            code: matches.length ? 'AMBIGUOUS_ROLE' : 'UNKNOWN_ROLE',
            error: matches.length
              ? 'Multiple roles match. Ask which one. Do not retry without the role.'
              : 'No matching role. Ask for the saved role name. Do not retry without the role.',
          };
        }
        const labels = new Map(roles.map(role => [role.id, localizeBuiltinRole(role.id, { name: savedName(role) }, language).name]));
        const roleId = matches[0]?.id;
        source = 'schedules';
        const service = getCronService();
        if (!service.isInventoryAvailable) throw new Error('INVENTORY_UNAVAILABLE');
        const tasks = service.listJobs()
          .filter(job => !job.tags?.some(isMaintenanceTag))
          .filter(job => !roleId || cronJobBoundRoleId(job) === roleId)
          .map(job => {
            const id = cronJobBoundRoleId(job);
            // Same run states as the center row: a sign-in pause keeps enabled=true but
            // will not run, and lost mail access replaces the plain enabled badge.
            const loginWall = getCronLoginWallPause(job);
            const nextRunAt = loginWall ? null : job.nextRunAt ?? null;
            return {
              name: getRoleWakeJobLabel(job.name, language, true, id) ?? job.name,
              role: id ? labels.get(id) ?? id : null,
              enabled: job.enabled && !loginWall,
              ...(loginWall ? { pausedUntilSignIn: loginWall.siteOrigin } : {}),
              ...(job.enabled && !loginWall && job.mailSourceIssue === 'not-authorized' ? { mailAccessLost: true } : {}),
              ...(job.enabled && !loginWall && job.mailSourceIssue === 'authorization-pending' ? { mailAccessPending: true } : {}),
              schedule: formatCronScheduleLabel(job.schedule, language),
              nextRunAt,
              nextRunLocal: nextRunAt == null ? null : new Date(nextRunAt).toString(),
            };
          });
        return { ok: true, output: JSON.stringify(tasks) };
      } catch {
        ctx.logger.warn('Scheduled task inventory unavailable', { source });
        return { ok: false, code: 'INVENTORY_UNAVAILABLE', error: 'The scheduled task list is unavailable. Tell the user you could not check it. Do not infer that it is empty.' };
      }
    },
  }),
};
