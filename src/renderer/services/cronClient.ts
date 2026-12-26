import type { ArtifactAction } from '@shared/contract/deliverable';
import type { StandingRefreshCadence } from '@shared/artifactStandingRefresh';
import type { CronPreapprovalPreview } from '@shared/cronPreapproval';
import { IPC_DOMAINS } from '@shared/ipc';
import type { ScheduleDraftAck, ScheduleDraftRef, ScheduleDraftRequest } from '@shared/ipc/schemas/cron';
import type {
  CronEventActionMode,
  CronEventDecision,
  CronEventStats,
  CronGroupListenCheck,
  CronMailSourcesResult,
  DeniedApprovalReplayOutcome,
} from '@shared/contract/cron';
import type {
  CronJobDefinition,
  CronJobExecution,
  CronServiceStats,
  CreateCronJobDefinition,
} from '@shared/contract';

export type CronJobFilter = {
  enabled?: boolean;
  tags?: string[];
};

export type CreateCronJobInput = CreateCronJobDefinition;
export type UpdateCronJobInput = Partial<Omit<CronJobDefinition, 'id' | 'createdAt'>>;

async function invokeCron<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.CRON, action, payload);
  if (!response?.success) {
    throw new CronHookError(response?.error?.message || `cron:${action} failed`, response?.error?.code);
  }
  return response.data as T;
}

/** 一次性展示的 webhook 链接；调用方展示后即丢弃，不得持久化。 */
export interface CronWebhookHookSecret {
  url: string;
  token: string;
}

/** Cron 操作失败：保留主机错误码，供调用方本地化。 */
export class CronHookError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'CronHookError';
  }
}

async function invokeHookAction(action: 'registerWebhookHook' | 'rotateWebhookHook', jobId: string): Promise<CronWebhookHookSecret> {
  const response = await window.domainAPI?.invoke<CronWebhookHookSecret>(IPC_DOMAINS.CRON, action, { jobId });
  if (!response?.success || !response.data) {
    throw new CronHookError(response?.error?.message || `cron:${action} failed`, response?.error?.code);
  }
  return response.data;
}

export const cronClient = {
  registerWebhookHook(jobId: string) {
    return invokeHookAction('registerWebhookHook', jobId);
  },

  rotateWebhookHook(jobId: string) {
    return invokeHookAction('rotateWebhookHook', jobId);
  },

  /** 云端地址/令牌保存后调用：不重启即启动事件流（幂等）。 */
  ensureCloudStream() {
    return invokeCron<void>('ensureCloudStream');
  },

  getGroupListenCheck(jobId: string) {
    return invokeCron<CronGroupListenCheck | null>('getGroupListenCheck', { jobId });
  },

  startGroupListenCheck(jobId: string) {
    return invokeCron<CronGroupListenCheck | null>('startGroupListenCheck', { jobId });
  },
  listJobs(filter?: CronJobFilter) {
    return invokeCron<CronJobDefinition[]>('listJobs', { filter });
  },

  getSchedulePreapproval(prompt: string, roleId?: string, jobId?: string) {
    return invokeCron<CronPreapprovalPreview | null>('getSchedulePreapproval', { prompt, roleId, jobId })
      .then((preview) => {
        if (preview !== null && !Array.isArray(preview?.rules)) throw new Error('Invalid scheduled task preapproval review');
        return preview;
      });
  },

  createJob(input: CreateCronJobInput, scheduleDraftRequest?: ScheduleDraftRef, preapprovalConfirmation?: string) {
    return invokeCron<CronJobDefinition>('createJob', {
      ...input,
      ...(scheduleDraftRequest && { scheduleDraftRequest }),
      ...(preapprovalConfirmation !== undefined && { preapprovalConfirmation }),
    });
  },

  updateJob(jobId: string, updates: UpdateCronJobInput, preapprovalConfirmation?: string) {
    return invokeCron<CronJobDefinition | null>('updateJob', {
      jobId,
      updates,
      ...(preapprovalConfirmation !== undefined && { preapprovalConfirmation }),
    });
  },

  deleteJob(jobId: string) {
    return invokeCron<boolean>('deleteJob', { jobId });
  },

  grantLoginPassThrough(jobId: string, siteOrigin: string) {
    return invokeCron<CronJobDefinition | null>('grantLoginPassThrough', { jobId, siteOrigin });
  },

  resumeJob(jobId: string) {
    return invokeCron<CronJobDefinition | null>('resumeJob', { jobId });
  },

  /** 写授权（任务详情面板一键同意）：host 解析工作文件夹并写入 metadata.writeGrantRoot。 */
  grantWriteScope(jobId: string) {
    return invokeCron<CronJobDefinition | null>('grantWriteScope', { jobId });
  },

  grantWriteFolderFromParkedApproval(requestId: string) {
    return invokeCron<{ grant: { status: string }; released: boolean }>('grantWriteFolderFromParkedApproval', { requestId });
  },

  revokeWriteScope(jobId: string) {
    return invokeCron<CronJobDefinition | null>('revokeWriteScope', { jobId });
  },

  replayDeniedApproval(executionId: string, approvalId: string) {
    return invokeCron<DeniedApprovalReplayOutcome>('replayDeniedApproval', { executionId, approvalId });
  },

  saveArtifactRefresh(input: {
    filePath: string; jobId?: string; groupingSourceSessionId?: string; instruction: string; cadence?: StandingRefreshCadence; language: 'zh' | 'en';
  }) {
    return invokeCron<CronJobDefinition>('saveArtifactRefresh', input);
  },

  triggerJob(jobId: string, artifactConfirmation?: Omit<ArtifactAction, 'jobId' | 'name'> & { filePath: string }) {
    return invokeCron<CronJobExecution | null>('triggerJob', { jobId, ...(artifactConfirmation && { artifactConfirmation }) });
  },

  getExecutions(jobId: string, limit = 20) {
    return invokeCron<CronJobExecution[]>('getExecutions', { jobId, limit });
  },

  getExecutionForSession(jobId: string, sessionId: string) {
    return invokeCron<Pick<CronJobExecution, 'id' | 'jobId' | 'sessionId' | 'status' | 'pushNote'> | null>(
      'getExecutionForSession', { jobId, sessionId },
    );
  },

  /** 侧栏逐行终态：按会话 id 批量取各自那一次运行的执行记录；没有记录的会话不在返回里。 */
  getExecutionsForSessions(sessionIds: string[]) {
    return invokeCron<Record<string, CronJobExecution>>('getExecutionsForSessions', { sessionIds });
  },

  /** 事件自动化累计计数（预筛调用 / 跳过 / 被每小时上限推迟）。 */
  getEventStats(jobId: string) {
    return invokeCron<CronEventStats>('getEventStats', { jobId });
  },

  /** 事件自动化最近的逐事件决策（新的在前；N-TRIGGER-OBSERVE-MODE）。 */
  getEventDecisions(jobId: string, limit = 50) {
    return invokeCron<CronEventDecision[]>('getEventDecisions', { jobId, limit });
  },

  /** 最近一次执行档切换（详情页的变更记录行；返修⑥）。 */
  getEventActionModeChange(jobId: string) {
    return invokeCron<{ from: 'observe' | 'auto'; to: 'observe' | 'auto'; at: number } | null>(
      'getEventActionModeChange', { jobId },
    );
  },

  /** 切换事件自动化执行档：唯一能切到 auto 的入口（UI 侧必须先过确认弹窗）。 */
  setEventActionMode(jobId: string, mode: CronEventActionMode) {
    return invokeCron<CronJobDefinition | null>('setEventActionMode', { jobId, mode });
  },

  /** 跨任务执行流（运行记录 tab）：全部任务的执行按时间倒序 */
  getRecentExecutions(limit = 50) {
    return invokeCron<CronJobExecution[]>('getRecentExecutions', { limit });
  },

  getStats() {
    return invokeCron<CronServiceStats>('getStats');
  },

  /** 「新邮件」触发源的账号/邮箱目录（含可用性 reason 分类；编辑器与 /schedule 确认卡共用）。 */
  listMailSources() {
    return invokeCron<CronMailSourcesResult>('listMailSources');
  },

  getScheduleDraftRequest(sessionId: string) {
    return invokeCron<ScheduleDraftRequest | null>('getScheduleDraftRequest', { sessionId });
  },

  ackScheduleDraft(ack: ScheduleDraftAck) {
    return invokeCron<boolean>('ackScheduleDraft', ack);
  },

  generateFromPrompt(prompt: string, language?: 'zh' | 'en') {
    return invokeCron<Record<string, unknown>>('generateFromPrompt', { prompt, ...(language ? { language } : {}) });
  },
};

export default cronClient;
