// ============================================================================
// cronJobLoader - 从数据库加载与对账定时任务（自 cronService.ts 拆出）
// ============================================================================

import { CRON_GUARDRAILS } from '../../shared/constants';
import type { CronJobDefinition, CronJobExecution, CronMissedReason } from '../../shared/contract/cron';
import { isCronJobRunnable } from '../../shared/utils/cronLoginWallPause';
import { getDatabase } from '../services/core/databaseService';
import { decideOneTimeJobStartup } from './cronExecutionPolicy';
import { normalizeCronJobRow } from './cronNormalizers';
import { loadCronLastRunAt } from './cronPersistence';
import type { ActiveJob } from './cronRuntimeScheduleState';

function cronDefinitionFingerprint(definition: CronJobDefinition): string {
  const { runCount: _runCount, updatedAt: _updatedAt, ...persisted } = definition;
  return JSON.stringify(persisted);
}

/** DB 行的远端指针：normalizeCronJobRow 不回传 cloud_job_id，读行处统一走这里。 */
function rowCloudJobId(row: unknown): string | undefined {
  const value = (row as Record<string, unknown>).cloud_job_id;
  return typeof value === 'string' ? value : undefined;
}

export interface LoadCronJobsDeps {
  jobs: Map<string, ActiveJob>;
  setJobsLoaded: (loaded: boolean) => void;
  persistJob: (job: CronJobDefinition, cloudJobId?: string) => Promise<void>;
  registerJob: (definition: CronJobDefinition) => void;
  runScheduledJob: (jobId: string) => Promise<void>;
  recordMissedJob: (
    definition: CronJobDefinition,
    scheduledAt: number,
    nextRunAt?: number,
    missedReason?: CronMissedReason,
  ) => Promise<void>;
}

export interface ReconcileCronJobsDeps {
  isInitialized: () => boolean;
  isReconcileInFlight: () => boolean;
  setReconcileInFlight: (inFlight: boolean) => void;
  setJobsLoaded: (loaded: boolean) => void;
  jobs: Map<string, ActiveJob>;
  executions: Map<string, CronJobExecution[]>;
  registerJob: (definition: CronJobDefinition) => void;
  forgetGroupListenCheck: (jobId: string) => void;
  notifyJobsChanged: () => void;
}

export async function loadCronJobsFromDatabase(deps: LoadCronJobsDeps): Promise<void> {
  deps.setJobsLoaded(false);
  try {
    const db = getDatabase().getDb();
    if (!db) {
      console.error('[CronService] Database not available, starting with empty jobs');
      return;
    }
    const rows = db.prepare('SELECT * FROM cron_jobs').all() as unknown[];
    let loadedCount = 0;
    const now = Date.now();
    for (const row of rows) {
      const job = normalizeCronJobRow(row);
      if (!job) {
        console.error('[CronService] Skipping invalid cron job row');
        continue;
      }

      // 过期的一次性任务停用而不是静默挂起（maka 护栏自查 A5-⑥）：
      // datetime 已过（app 关闭期间错过触发窗）时 croner 永远不会再触发，
      // 旧行为是任务留在 enabled 状态装作还会跑。停用并落库，让状态与事实一致。
      // misfire 宽限窗（N-CRON-RESILIENCE）：刚错过不久（≤MISFIRE_GRACE_MS）且没跑过的照跑，
      // 覆盖重启/升级/短暂崩溃的空档；该趟已开始过（跑一半崩溃）不整趟重跑（R3 不变量 B，
      // 判据见 decideOneTimeJobStartup）；超窗才判离线错过停用。
      if (job.runsOn === 'local' && job.enabled && job.schedule.type === 'at') {
        const decision = decideOneTimeJobStartup(job, now, loadCronLastRunAt(job.id));
        if (decision.kind !== 'register') {
          if (decision.kind === 'catch-up') {
            deps.jobs.set(job.id, { definition: job });
            console.error(
              `[CronService] One-time job ${job.id} due ${new Date(decision.dueAt).toISOString()} `
              + 'within misfire grace window; running it now',
            );
            void deps.runScheduledJob(job.id).catch((err) => {
              console.error(`[CronService] Grace-window catch-up failed for job ${job.id}:`, err);
            });
          } else {
            const disabled = { ...job, enabled: false, updatedAt: now };
            deps.jobs.set(disabled.id, { definition: disabled });
            await deps.persistJob(disabled);
            if (decision.dueAt != null) {
              await deps.recordMissedJob(disabled, decision.dueAt, undefined, decision.missedReason);
            }
            console.error(`[CronService] One-time job ${job.id} ${decision.alreadyStarted ? 'already started before restart (interrupted mid-run); disabled without re-running' : 'missed its schedule while app was offline; disabled'}`);
          }
          loadedCount += 1;
          continue;
        }
      }

      if (isCronJobRunnable(job)) {
        deps.jobs.set(job.id, { definition: job, cloudJobId: rowCloudJobId(row) });
        deps.registerJob(job);
        const activeJob = deps.jobs.get(job.id);
        const previousScheduledAt = activeJob?.cronInstance
          ?.previousRuns(1, new Date(now))[0]
          ?.getTime();
        if (previousScheduledAt != null && previousScheduledAt < now) {
          const lastRunAt = loadCronLastRunAt(job.id) ?? job.createdAt;
          if (lastRunAt < previousScheduledAt) {
            // misfire 宽限窗（N-CRON-RESILIENCE）：窗内照跑（补这一趟），
            // 超窗判离线错过、标 skipped 不补跑（保留既有 recordMissedJob 语义）。
            if (now - previousScheduledAt <= CRON_GUARDRAILS.MISFIRE_GRACE_MS) {
              console.error(
                `[CronService] Job ${job.id} missed tick ${new Date(previousScheduledAt).toISOString()} `
                + 'within grace window; running catch-up',
              );
              void deps.runScheduledJob(job.id).catch((err) => {
                console.error(`[CronService] Grace-window catch-up failed for job ${job.id}:`, err);
              });
            } else {
              await deps.recordMissedJob(job, previousScheduledAt, activeJob?.cronInstance?.nextRun()?.getTime());
            }
          }
        }
      } else {
        deps.jobs.set(job.id, { definition: job, cloudJobId: rowCloudJobId(row) });
      }
      loadedCount += 1;
    }
    deps.setJobsLoaded(true);
    console.error(`[CronService] Loaded ${loadedCount} jobs from database`);
  } catch (error) {
    console.error('[CronService] Failed to load jobs from database:', error);
  }
}

/** 另一 webServer 进程写 DB 后，驻留执行器按同一内存任务表重建 timer。 */
export async function reconcileCronJobsFromDatabase(deps: ReconcileCronJobsDeps): Promise<void> {
  if (!deps.isInitialized() || deps.isReconcileInFlight()) return;
  deps.setReconcileInFlight(true);
  deps.setJobsLoaded(false);
  let changed = false;
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    const rows = db.prepare('SELECT * FROM cron_jobs').all() as unknown[];
    const seen = new Set<string>();
    for (const row of rows) {
      const definition = normalizeCronJobRow(row);
      if (!definition) continue;
      seen.add(definition.id);
      const current = deps.jobs.get(definition.id);
      if (current && definition.updatedAt < current.definition.updatedAt) continue;
      if (current && cronDefinitionFingerprint(current.definition) === cronDefinitionFingerprint(definition)) continue;
      current?.cronInstance?.stop();
      deps.jobs.set(definition.id, { definition, cloudJobId: current?.cloudJobId ?? rowCloudJobId(row) });
      if (isCronJobRunnable(definition)) deps.registerJob(definition);
      deps.forgetGroupListenCheck(definition.id);
      changed = true;
      console.error(`[CronService] Reconciled job from database: ${definition.name} (${definition.id})`);
    }
    for (const [jobId, current] of deps.jobs) {
      if (seen.has(jobId)) continue;
      current.cronInstance?.stop();
      deps.jobs.delete(jobId);
      deps.forgetGroupListenCheck(jobId);
      deps.executions.delete(jobId);
      changed = true;
      console.error(`[CronService] Removed job deleted from database: ${jobId}`);
    }
    deps.setJobsLoaded(true);
  } catch (error) {
    console.error('[CronService] Failed to reconcile jobs from database:', error);
  } finally {
    deps.setReconcileInFlight(false);
  }
  if (changed) deps.notifyJobsChanged();
}
