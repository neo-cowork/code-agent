import type { CronService } from './cronService';
import type { CronJobDefinition, DemonstrationAction } from '../../shared/contract/cron';
import { routineCopy } from '../../shared/i18n/demoRoutine';
import { DEMO_OBSERVATION } from '../../shared/constants/timeouts';
import { buildCronLoginWallStopCode } from '../../shared/utils/browserLoginWall';
import { isCronJobRunnable } from '../../shared/utils/cronLoginWallPause';
import { createLogger } from '../services/infra/logger';
import { getHostUiLocale } from '../config/hostUiLocale';
import { getSessionManager } from '../services/infra/sessionManager';
import { isExternalSendingBlockedForRole } from '../services/roleAssets/rolePersonalization';
import { takeUnattendedApprovalDenials, takeUnattendedApprovalTimeout } from '../agent/unattendedApprovalTerminal';
import { applySessionOriginPermissionMarks } from '../permissions/sessionOriginMarks';
import { CRON_NOT_DONE } from '../task/cronTerminalVerdict';
import { demoRuns } from '../services/surfaceExecution/demoRuns';
import { demoInputs, replayDemo } from '../services/surfaceExecution/demoTrial';
import type { RoutineGuard } from '../services/surfaceExecution/demoOutbound';
import { withPersonalBrowser } from './demoBrowser';
import { bindings, lostAccess, watchRoutine } from './demoAuthority';
import { demoWriter } from './demoBinding';
import { createCronAgentSession } from './cronAgentSession';
import { appendCronAgentExpertThreadReceipt } from './cronAgentExpertThreadReceipt';

const logger = createLogger('CronDemo');

export async function executeDemo(host: CronService, job: CronJobDefinition, action: DemonstrationAction,
  executionId: string, record: (id: string) => Promise<void>, tick?: number) {
  const startedAt = Date.now();
  const date = new Date(tick ?? startedAt);
  const occurrence = tick ? job.id + '/' + tick : undefined;
  const session = await createCronAgentSession(job, action, executionId);
  await record(session.id);
  await applySessionOriginPermissionMarks(session);
  const c = routineCopy[getHostUiLocale()];
  const origin = new URL(action.startUrl).origin;
  let stopped = false;
  let reason: DemonstrationAction['stop'];
  const cancel = () => { stopped = true; demoRuns.stop(session.id); };
  const current = () => {
    const live = host.getJob(job.id);
    return !stopped && live?.action === action && isCronJobRunnable(live);
  };
  async function check() {
    if (!current()) return false;
    const lost = await lostAccess(action).catch(() => 'disabled' as const);
    if (lost && current()) {
      reason = lost;
      cancel();
    }
    return current();
  }
  const guard: RoutineGuard = {
    date, check, files: [], suffix: '',
    blocked: () => isExternalSendingBlockedForRole(action.roleId),
  };
  let summary = '';
  let done = false;
  let release: (() => void) | undefined;
  try {
    release = watchRoutine(job.id, cancel);
    if (await check()) {
      logger.info('job=' + job.id + ' occurrence=' + (occurrence ?? 'manual') + ' hash=' + action.hash);
      const state = await demoRuns.scheduled(session.id, action.skillId, origin, action.folder, action.hash,
        occurrence, guard, async (gate, draft) => {
          const values = bindings(draft, action.answers, date);
          const period = draft.steps.findIndex(r => r.value?.type === 'period');
          guard.suffix = period < 0 ? date.toLocaleDateString('sv-SE') : demoInputs(draft, values, date)[period].join('_');
          return withPersonalBrowser(action.startUrl, async (source, allowed) => {
            let polling = false;
            const timer = setInterval(async () => {
              if (polling || !gate.waiting) return;
              polling = true;
              try {
                if (!await check() || guard.blocked()) gate.cancel();
              } finally { polling = false; }
            }, DEMO_OBSERVATION.refreshMs);
            try {
              return await replayDemo(source, draft, action.folder, values, () => gate.active && current(),
                step => { gate.journal.entry.step = step; }, allowed, gate);
            } finally { clearInterval(timer); }
          });
        });
      done = state.status === 'completed' && guard.files.some(f => f.count > 0);
      summary = state.delivery === 'unknown' ? c.unknown : state.delivery === 'sent' ? c.sent :
        state.status === 'denied' || state.delivery === 'rejected' ? c.refused : state.status === 'failed' ? c.failed : '';
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    summary = code === 'DEMO_DUPLICATE' ? c.duplicate : code === 'DEMO_BUSY' ? c.busy : c.failed;
    if (code === 'DEMO_CHANGED') await check();
  } finally {
    release?.();
    takeUnattendedApprovalDenials(session.id);
    takeUnattendedApprovalTimeout(session.id);
  }
  if (reason && host.getJob(job.id)?.action === action) {
    await host.updateJob(job.id, { enabled: false, action: { ...action, stop: reason } }, undefined, demoWriter);
  }
  const live = host.getJob(job.id);
  if (!current()) {
    done = false;
    const stop = reason ?? (live?.action.type === 'demonstration' ? live.action.stop : undefined);
    summary = stop ? c[stop] : c.stopped;
  } else if (guard.login) summary = c.login;
  summary = [...guard.files.map(f => c.ready(f.name, f.count)), summary].filter(Boolean).join(' ') || c.missing;
  await getSessionManager().addMessageToSession(session.id, {
    id: crypto.randomUUID(), role: 'assistant', source: 'automation', content: summary, timestamp: Date.now(),
  });
  if (reason !== 'expert') await appendCronAgentExpertThreadReceipt({
    definition: job, roleId: action.roleId, cronSessionId: session.id, executionId, startedAt,
    succeeded: true, notDone: !done, finalAssistantText: summary, automationType: 'cron', workingDirectory: action.folder,
  }).catch(() => logger.warn('Receipt unavailable'));
  if (guard.login && current()) throw new Error(buildCronLoginWallStopCode(origin));
  logger.info('job=' + job.id + ' ' + summary);
  return { actionType: 'demonstration', sessionId: session.id, readFinding: summary, digest: {
    summary, artifacts: guard.files.map(f => f.name), ...(!done && { notDone: true }),
  }, ...(!done && { [CRON_NOT_DONE]: true }) };
}
