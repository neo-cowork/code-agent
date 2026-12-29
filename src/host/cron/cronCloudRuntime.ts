import { v4 as uuidv4 } from 'uuid';
import { CloudNotConfiguredError } from './cronCloudErrors';
import { CronApprovalBridge } from './cronApprovalBridge';
import { readCronSourceSessionId } from './cronAutomationBridge';
import type { CronJobDefinition, CronJobExecution } from '../../shared/contract/cron';
import {
  buildCronApiAddParams,
  buildCronApiUpdateParams,
  cloudDeclarationKey,
  cloudRunToExecution,
  CronApiClient,
  type CronApiConfig,
  type CronApiHookEvent,
  type CronApiRun,
} from './cronApiClient';

interface CloudJobState {
  definition: CronJobDefinition;
  cloudJobId?: string;
}

/**
 * 云端任务清单的对账周期。ADR-033 决策 5 的「保底 fallback」在当前形态下的真身：
 * 云端 job 一旦在服务端消失（Pod 重建 / 手工清理 / 幂等键被重建），本地这条会永远
 * 停在 enabled 却再也不触发，且无人值守场景零信号。启动时对一次不够——app 一开就是几天。
 */
const RECONCILE_INTERVAL_MS = 60_000;

interface CronCloudRuntimeDeps {
  getJobs: () => Iterable<CloudJobState>;
  persistJob: (definition: CronJobDefinition, cloudJobId: string) => Promise<void>;
  persistExecution: (execution: CronJobExecution, cloudManualRunId?: string) => Promise<void>;
  loadManualExecutionId?: (jobId: string, runId: string) => string | undefined;
  loadExecutionStatus: (executionId: string) => CronJobExecution['status'] | undefined;
  onCompleted: (
    definition: CronJobDefinition,
    execution: CronJobExecution,
    manualCloudRun: boolean,
    summary?: string,
  ) => Promise<void>;
  /**
   * 云端侧操作失败钩子（N-CRON-FAIL-PLAIN-CLOUD-DOWN-FU1）：recordFailure 落库后带上
   * 刚持久化的执行回调一次；不接则只落库（单测/不关心通知的装配方）。
   */
  onFailureRecorded?: (
    definition: CronJobDefinition,
    execution: CronJobExecution,
  ) => Promise<void> | void;
  unavailableMessage: () => string;
}

/** 已经过了触发时刻的一次性任务：云端跑完会自动清除，重新注册等于让它再跑一遍。 */
function isSpentOneShot(definition: CronJobDefinition, now: number): boolean {
  const schedule = definition.schedule;
  if (schedule.type !== 'at') return false;
  const ts = typeof schedule.datetime === 'number'
    ? schedule.datetime
    : Date.parse(String(schedule.datetime));
  return !Number.isFinite(ts) || ts <= now;
}

interface PendingManualRun {
  localExecutionId: string;
  runId: string;
}

const MAX_SETTLED_MANUAL_RUN_IDS = 500;

export class CronCloudRuntime {
  private readonly client: CronApiClient;
  private readonly approvals = new CronApprovalBridge();
  private reconcileTimer?: ReturnType<typeof setInterval>;
  private readonly pendingManualRuns = new Map<string, PendingManualRun>();
  private readonly settledManualRunIds = new Map<string, string>();
  private reconcileInFlight?: Promise<void>;
  private readonly pushedDefinitionJobIds = new Set<string>();

  constructor(
    getConfig: () => CronApiConfig | undefined,
    private readonly deps: CronCloudRuntimeDeps,
    fetchImpl?: typeof fetch,
  ) {
    this.client = new CronApiClient(getConfig, fetchImpl);
  }

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  /** 同一条事件流上的 webhook 中继帧入口（N-CRON-WEBHOOK-CLOUD-HOOK）。 */
  get apiClient(): CronApiClient {
    return this.client;
  }

  start(onHook?: (event: CronApiHookEvent) => Promise<void> | void): void {
    this.client.start((run) => this.projectRun(run), onHook, (frame, submit) => {
      if (!this.reconcileTimer) return;
      const remoteJobId = frame.jobId;
      const findJob = () => [...this.deps.getJobs()].find((job) =>
        job.cloudJobId === remoteJobId && job.definition.runsOn === 'cloud' && job.definition.enabled);
      const job = findJob();
      if (!job) return;
      const { id } = job.definition;
      const source = readCronSourceSessionId(job.definition);
      this.approvals.park(frame, job.definition, source, submit, () => {
        const current = findJob()?.definition;
        return current?.id === id && readCronSourceSessionId(current) === source;
      });
    });
    this.reconcileTimer ??= setInterval(() => { void this.reconcile(); }, RECONCILE_INTERVAL_MS);
    this.reconcileTimer.unref?.();
  }

  stop(): void {
    this.client.stop();
    this.approvals.stop();
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = undefined;
  }

  /**
   * 拿云端现存清单和本地云端任务对账：缺了就重新注册，幂等键还在但 id 变了就把本地指针对回去。
   * 已匹配的定义在本进程首次成功同步时重推，补上旧任务的工具限制。
   * 判据是「云端现在有没有这条」，与 removeJob 同一口径——不认报错文案。
   */
  reconcile(): Promise<void> {
    this.reconcileInFlight ??= this.reconcileCloudJobs().finally(() => {
      this.reconcileInFlight = undefined;
    });
    return this.reconcileInFlight;
  }

  private async reconcileCloudJobs(): Promise<void> {
    if (!this.client.isConfigured()) return;
    const jobs = [...this.deps.getJobs()]
      .filter((job) => job.definition.runsOn === 'cloud' && job.definition.enabled);
    if (jobs.length === 0) return;

    let remoteJobs: Array<{ id: string; declarationKey?: string }>;
    try {
      remoteJobs = await this.client.listJobs();
    } catch (error) {
      // 拉不到清单＝网络/服务瞬时不可用，下一轮再对。
      // 🚫 不在这里给每条任务记一次失败：断网时会刷屏，把真正的「云端丢了这条」淹掉。
      console.warn(
        '[CronService] Cloud cron reconcile skipped:',
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const now = Date.now();
    for (const job of jobs) {
      if (![...this.deps.getJobs()].includes(job) || !job.definition.enabled) continue;
      const jobId = job.definition.id;
      const declarationKey = cloudDeclarationKey(jobId);
      const match = remoteJobs.find(
        (remote) => (job.cloudJobId != null && remote.id === job.cloudJobId)
          || remote.declarationKey === declarationKey,
      );
      if (match) {
        if (match.id !== job.cloudJobId) {
          job.cloudJobId = match.id;
          await this.deps.persistJob(job.definition, match.id);
          if (![...this.deps.getJobs()].includes(job) || !job.definition.enabled) continue;
        }
        if (isSpentOneShot(job.definition, now)) continue;
        if (!this.pushedDefinitionJobIds.has(jobId)) {
          console.warn(
            `[CronService] Re-pushing cloud job ${jobId} definition once per process during reconcile.`,
          );
          try {
            await this.updateJob(job.definition, false);
          } catch (error) {
            // 对账重推失败只记日志、下轮再试：远端任务仍在跑，不走 recordFailure 避免每分钟刷假失败与通知。
            console.warn(
              `[CronService] Cloud job ${jobId} reconcile re-push skipped:`,
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        continue;
      }
      if (isSpentOneShot(job.definition, now)) continue;
      console.warn(`[CronService] Cloud job ${job.definition.id} is gone on the server; re-registering.`);
      await this.addJob(job.definition);
    }
  }

  async addJob(
    definition: CronJobDefinition,
    recordFailure = true,
  ): Promise<string | undefined> {
    try {
      const remoteJobId = await this.client.addJob(buildCronApiAddParams(definition));
      this.pushedDefinitionJobIds.add(definition.id);
      const active = [...this.deps.getJobs()].find((job) => job.definition.id === definition.id);
      if (active) active.cloudJobId = remoteJobId;
      await this.deps.persistJob(definition, remoteJobId);
      return remoteJobId;
    } catch (error) {
      if (!recordFailure) throw error;
      await this.recordFailure(definition, error);
      return undefined;
    }
  }

  async updateJob(
    definition: CronJobDefinition,
    recordFailure = true,
  ): Promise<void> {
    const remoteJobId = [...this.deps.getJobs()]
      .find((job) => job.definition.id === definition.id)?.cloudJobId;
    if (!remoteJobId) {
      await this.addJob(definition, recordFailure);
      return;
    }
    try {
      await this.client.updateJob(buildCronApiUpdateParams(definition, remoteJobId));
      this.pushedDefinitionJobIds.add(definition.id);
    } catch (error) {
      if (!recordFailure) throw error;
      await this.recordFailure(definition, error);
    }
  }

  async removeJob(definition: CronJobDefinition, knownRemoteJobId?: string): Promise<boolean> {
    try {
      // 判据是「云端现在还有没有这条」，不是「删除请求报了什么错」——一次性任务跑完会被
      // 云端自动清掉，此时 remove 报 not found 是正常状态而非失败。当成失败会让本地那条
      // 永远删不掉（deleteJob 只有云端删成功才往下走），用户点删除毫无反应。
      const declarationKey = cloudDeclarationKey(definition.id);
      const remoteJobId = (await this.client.listJobs())
        .find((job) => job.id === knownRemoteJobId || job.declarationKey === declarationKey)?.id;
      if (!remoteJobId) {
        this.pushedDefinitionJobIds.delete(definition.id);
        return true;
      }
      await this.client.removeJob(remoteJobId);
      this.pushedDefinitionJobIds.delete(definition.id);
      return true;
    } catch (error) {
      await this.recordFailure(definition, error);
      return false;
    }
  }

  async runJob(definition: CronJobDefinition): Promise<unknown> {
    try {
      if (!this.isConfigured()) throw new CloudNotConfiguredError('Cloud cron API is not configured.');
      const remoteJobId = [...this.deps.getJobs()]
        .find((job) => job.definition.id === definition.id)?.cloudJobId
        ?? await this.addJob(definition, false);
      if (!remoteJobId) throw new Error('Cloud cron job could not be synchronized.');
      return await this.client.runJob(remoteJobId);
    } catch (error) {
      // 底因（英文原始报文）不进 execution.error——会跟界面语言混排（FB-547）；但排查
      // 线索不能丢，与 recordFailure 同款格式先落一行日志再抛固定句。
      console.warn(
        `[CronService] Cloud job operation failed for ${definition.id}:`,
        error instanceof Error ? error.message : String(error),
      );
      // Keep the localized exception message for callers. Persistence uses the typed code.
      if (error instanceof CloudNotConfiguredError) {
        throw new CloudNotConfiguredError(this.deps.unavailableMessage());
      }
      throw new Error(this.deps.unavailableMessage(), { cause: error });
    }
  }

  private async recordFailure(definition: CronJobDefinition, cause: unknown): Promise<void> {
    const now = Date.now();
    const execution: CronJobExecution = {
      id: uuidv4(),
      jobId: definition.id,
      runsOn: 'cloud',
      status: 'failed',
      scheduledAt: now,
      startedAt: now,
      completedAt: now,
      duration: 0,
      error: this.deps.unavailableMessage(),
      retryAttempt: 0,
    };
    await this.deps.persistExecution(execution);
    console.warn(
      `[CronService] Cloud job operation failed for ${definition.id}:`,
      cause instanceof Error ? cause.message : String(cause),
    );
    // 落库成功才通知：云端调度器不可用时这是用户唯一的系统信号面；发不发、发什么
    // 由 notifyCronAgentExecution 的门（动作类型/分类/冷却）决定，这里只负责接出来。
    await this.deps.onFailureRecorded?.(definition, execution);
  }

  trackManualRun(localJobId: string, localExecutionId: string, receipt: unknown): boolean {
    const remoteJobId = [...this.deps.getJobs()]
      .find((job) => job.definition.id === localJobId)?.cloudJobId;
    const runId = receipt && typeof receipt === 'object' && 'runId' in receipt
      && typeof (receipt as { runId?: unknown }).runId === 'string'
      ? (receipt as { runId: string }).runId.trim()
      : '';
    if (!remoteJobId || !runId) {
      console.warn(
        `[CronService] Cloud manual run receipt for ${localJobId} missing runId; falling back to default run projection.`,
      );
      return false;
    }
    this.pendingManualRuns.set(remoteJobId, { localExecutionId, runId });
    return true;
  }

  private rememberSettledManualRun(runId: string, localExecutionId: string): void {
    this.settledManualRunIds.set(runId, localExecutionId);
    if (this.settledManualRunIds.size > MAX_SETTLED_MANUAL_RUN_IDS) {
      const oldestKey = this.settledManualRunIds.keys().next().value;
      if (oldestKey !== undefined) this.settledManualRunIds.delete(oldestKey);
    }
  }

  private async projectRun(run: CronApiRun): Promise<void> {
    const active = [...this.deps.getJobs()].find((job) => job.cloudJobId === run.jobId);
    if (!active) return;

    const pending = this.pendingManualRuns.get(run.jobId);
    const matchesPending = pending != null && (
      (run.runId != null && run.runId === pending.runId)
      || (run.action === 'started' && !run.runId)
    );
    let executionIdOverride = matchesPending
      ? pending.localExecutionId
      : (run.runId
        ? this.settledManualRunIds.get(run.runId) ?? this.deps.loadManualExecutionId?.(active.definition.id, run.runId)
        : undefined);
    const manualRunLinked = executionIdOverride !== undefined;
    // 无 runId 的 started 帧落 `cloud:<jobId>:<runAtMs>`；带 runId 的帧对回同一行（join key 是
    // jobId + runAtMs，runId 内部的时间戳不能用）——不回落则一次云端运行写两行，started 行永远停在 running。
    let joinedStartedRow = false;
    if (executionIdOverride === undefined && run.runId) {
      const startedFrameId = `cloud:${run.jobId}:${run.runAtMs ?? run.ts}`;
      if (this.deps.loadExecutionStatus(startedFrameId) !== undefined) {
        executionIdOverride = startedFrameId;
        joinedStartedRow = true;
      }
    }
    const targetId = executionIdOverride ?? `cloud:${run.runId ?? `${run.jobId}:${run.runAtMs ?? run.ts}`}`;
    const status = this.deps.loadExecutionStatus(targetId);
    // 进程在两帧之间重启时 started 行已被翻成 interrupted：finished 帧仍要落终态，不能按终态去重丢弃。
    const finishAfterInterrupt = joinedStartedRow && run.action === 'finished' && status === 'interrupted';
    if (status && status !== 'running' && status !== 'pending' && !finishAfterInterrupt) {
      if (matchesPending && run.action === 'finished') {
        this.pendingManualRuns.delete(run.jobId);
        if (run.runId) this.rememberSettledManualRun(run.runId, pending.localExecutionId);
      }
      return;
    }

    const execution = cloudRunToExecution(run, active.definition.id, executionIdOverride);
    if (run.action === 'finished' && execution.status === 'completed' && run.sessionId) {
      const permissionDenied = await this.approvals.readDeniedMarker(run.sessionId);
      if (permissionDenied) {
        const baseResult = typeof execution.result === 'object' && execution.result !== null && !Array.isArray(execution.result)
          ? execution.result as Record<string, unknown>
          : {};
        execution.result = { ...baseResult, permissionDenied };
      }
    }
    if (matchesPending && run.action === 'finished') {
      this.pendingManualRuns.delete(run.jobId);
      if (run.runId) this.rememberSettledManualRun(run.runId, pending.localExecutionId);
    }
    if (executionIdOverride && run.runId) await this.deps.persistExecution(execution, run.runId);
    else await this.deps.persistExecution(execution);
    if (run.action === 'finished') {
      await this.deps.onCompleted(active.definition, execution, manualRunLinked, run.summary);
    }
  }
}
