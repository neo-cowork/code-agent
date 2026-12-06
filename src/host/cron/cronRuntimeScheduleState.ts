import type { Cron } from 'croner';
import type { CronJobDefinition } from '../../shared/contract/cron';
import type { CronEventTrigger } from './cronEventTrigger';
import { scheduleBoundToDate } from './cronExecutionPolicy';

export interface ActiveJob {
  definition: CronJobDefinition;
  cronInstance?: Cron;
  nextRun?: Date;
  cloudJobId?: string;
}

/**
 * 云端一次性（at）任务没有本地 timer（registerJob 对 runsOn==='cloud' 不建 croner 实例），
 * 下次运行只能从计划本身推。只算还没跑的：启用且 datetime 晚于 now。
 * 到点后云端跑完会自动清除、本地不停用，所以过点即视为已跑，不再报一个过去的时间
 * （判据同 cronCloudRuntime 的 isSpentOneShot）。
 */
function cloudOneShotNextRun(definition: CronJobDefinition, now: number): Date | undefined {
  const schedule = definition.schedule;
  if (definition.runsOn !== 'cloud' || !definition.enabled || schedule.type !== 'at') return undefined;
  const at = scheduleBoundToDate(schedule.datetime);
  return Number.isFinite(at.getTime()) && at.getTime() > now ? at : undefined;
}

export function buildCronRuntimeScheduleState(
  job: ActiveJob,
  eventTrigger?: Pick<CronEventTrigger, 'getMailSourceIssue'>,
  now: number = Date.now(),
): CronJobDefinition {
  const nextRun = job.cronInstance?.nextRun() ?? job.nextRun ?? cloudOneShotNextRun(job.definition, now);
  return {
    ...job.definition,
    nextRunAt: nextRun instanceof Date ? nextRun.getTime() : undefined,
    mailSourceIssue: eventTrigger?.getMailSourceIssue(job.definition.id),
  };
}
