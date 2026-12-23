import { Cron } from 'croner';
import { basename } from 'node:path';
import type { RoutinePreview } from '../../shared/contract/demoRun';
import type { DemonstrationAction } from '../../shared/contract/cron';
import { demoActionSchema, demoWriter, sameRoutine } from '../cron/demoBinding';
import { bindings, lostAccess } from '../cron/demoAuthority';
import { getCronService } from '../cron/cronService';
import { getSessionManager } from '../services/infra/sessionManager';
import { digest, installedDemos } from '../services/surfaceExecution/demoJournal';
import { lastWeek } from '../services/surfaceExecution/demoTrial';

type Request = {
  op: 'preview' | 'save' | 'revoke' | 'status';
  jobId?: string;
  conversationId?: string;
  expression: string;
  roleId: string;
  skillId: string;
  answers: DemonstrationAction['answers'];
  revision: string;
};

export async function routineRequest(payload: unknown, getUrl: (id: string) => string | undefined) {
  const input = payload as Request;
  const service = getCronService();
  const job = input.jobId ? service.getJob(input.jobId) : undefined;
  const old = job?.action.type === 'demonstration' ? job.action : undefined;
  if (input.jobId && !old) throw new Error('DEMO_REQUIRED');
  if (input.op === 'revoke' && job && old) {
    return service.updateJob(job.id, { enabled: false, action: { ...old, stop: 'revoked' } }, undefined, demoWriter);
  }
  if (input.op === 'status' && job) {
    const result = service.getJobExecutions(job.id, 1)[0]?.result as { digest?: { summary?: string } } | undefined;
    return { job, last: result?.digest?.summary };
  }
  const id = input.conversationId;
  const startUrl = old?.startUrl ?? (id && getUrl(id));
  const folder = old?.folder ?? (id && (await getSessionManager().getSession(id, 1))?.workingDirectory);
  if (!startUrl || !folder || !demoActionSchema.shape.startUrl.safeParse(startUrl).success ||
      !demoActionSchema.shape.folder.safeParse(folder).success) throw new Error('DEMO_UNAVAILABLE');
  const site = new URL(startUrl).origin;
  const skills = (await installedDemos(site, folder)).map(item => item.skill)
    .filter(skill => skill.draft?.steps.some(step => step.kind === 'download'));
  const { expression, roleId } = input;
  if (typeof expression !== 'string' || !/^([0-5]?\d) ([01]?\d|2[0-3]) \* \* (\*|1-5|[0-6])$/.test(expression)) {
    throw new Error('DEMO_VALUES');
  }
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const next = new Cron(expression, { timezone }).nextRun();
  if (!next) throw new Error('DEMO_VALUES');
  const existing = service.listJobs().find(j => j.action.type === 'demonstration' &&
    j.action.roleId === roleId && new URL(j.action.startUrl).origin === site);
  const target = job ?? existing;
  const revision = digest(JSON.stringify([startUrl, folder, expression, roleId, target?.id, target?.updatedAt,
    skills.map(s => [s.id, s.hash])]));
  if (input.op === 'preview') return {
    skills, site, folder: basename(folder), next: next.getTime(), timezone, week: lastWeek(next),
    revision, replace: existing?.name, job: job ?? undefined,
  } satisfies RoutinePreview;
  if (input.op !== 'save' || revision !== input.revision || (job && existing && job.id !== existing.id)) {
    throw new Error('DEMO_CHANGED');
  }
  const skill = skills.find(s => s.id === input.skillId);
  if (!skill?.draft) throw new Error('DEMO_CHANGED');
  const action = demoActionSchema.parse({
    type: 'demonstration', skillId: skill.id, roleId, startUrl, folder, hash: skill.hash, answers: input.answers,
  });
  bindings(skill.draft, action.answers, next);
  if (await lostAccess(action)) throw new Error('DEMO_UNAVAILABLE');
  const definition = {
    name: skill.summary, action, runsOn: 'local' as const, maxRetries: 0, enabled: true,
    scheduleType: 'cron' as const, schedule: { type: 'cron' as const, expression, timezone },
  };
  if (target && !sameRoutine(service.getJob(target.id), target)) throw new Error('DEMO_CHANGED');
  return target ? service.updateJob(target.id, definition, undefined, demoWriter)
    : service.createJob(definition, undefined, demoWriter);
}
