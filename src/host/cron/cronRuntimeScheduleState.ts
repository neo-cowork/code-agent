import type { Cron } from 'croner';
import type { CronJobDefinition } from '../../shared/contract/cron';
import type { CronEventTrigger } from './cronEventTrigger';

export interface ActiveJob {
  definition: CronJobDefinition;
  cronInstance?: Cron;
  nextRun?: Date;
  cloudJobId?: string;
}

export function buildCronRuntimeScheduleState(
  job: ActiveJob,
  eventTrigger?: Pick<CronEventTrigger, 'getMailSourceIssue'>,
): CronJobDefinition {
  const nextRun = job.cronInstance?.nextRun() ?? job.nextRun;
  return {
    ...job.definition,
    nextRunAt: nextRun instanceof Date ? nextRun.getTime() : undefined,
    mailSourceIssue: eventTrigger?.getMailSourceIssue(job.definition.id),
  };
}
