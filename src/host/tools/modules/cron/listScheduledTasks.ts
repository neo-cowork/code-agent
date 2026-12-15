import { isMaintenanceTag } from '../../../../shared/cronMaintenance';
import { cronJobBoundRoleId, getRoleWakeJobLabel } from '../../../../shared/cronRoleBinding';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { listAllAgents } from '../../../agent/agentRegistry';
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
        const requested = typeof args.role === 'string' ? args.role.trim().toLowerCase() : undefined;
        const matches = requested ? roles.filter(role =>
          [role.displayName, role.name, role.id].some(value => value?.trim().toLowerCase() === requested)) : [];
        if (requested && matches.length !== 1) {
          return {
            ok: false,
            code: matches.length ? 'AMBIGUOUS_ROLE' : 'UNKNOWN_ROLE',
            error: matches.length
              ? 'Multiple roles match. Ask which one. Do not retry without the role.'
              : 'No matching role. Ask for the saved role name. Do not retry without the role.',
          };
        }
        const labels = new Map(roles.map(role => [role.id, role.displayName?.trim() || role.name.trim() || role.id]));
        const roleId = matches[0]?.id;
        source = 'schedules';
        const language = getHostUiLocale();
        const tasks = getCronService().listJobs()
          .filter(job => !job.tags?.some(isMaintenanceTag))
          .filter(job => !roleId || cronJobBoundRoleId(job) === roleId)
          .map(job => {
            const id = cronJobBoundRoleId(job);
            return {
              name: getRoleWakeJobLabel(job.name, language, true, id) ?? job.name,
              role: id ? labels.get(id) ?? id : null,
              enabled: job.enabled,
              nextRunAt: job.nextRunAt ?? null,
              nextRunLocal: job.nextRunAt == null ? null : new Date(job.nextRunAt).toString(),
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
