// ============================================================================
// Cron Domain Schemas - cron 域 action 集合真源（RQ-183 续作·CRON 刀）
// ============================================================================
//
// 最小表形态（方案 2.1/2.5）：action 用 z.enum 钉死合法字面量，payload 保持
// z.unknown。集合与 shellCapabilities 的 cron 域、handler 表（src/host/ipc/cron.ipc.ts）三面由
// tests/scripts/domainRouteParity.test.ts 做结构枚举对账——新 action 三处一起改。
import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema } from './core';

const CronDomainRequestSchema = z.object({
  action: z.enum([
    'ackScheduleDraft',
    'createJob',
    'deleteJob',
    'grantLoginPassThrough',
    'grantWriteScope',
    'grantWriteFolderFromParkedApproval',
    'generateFromPrompt',
    'getEventActionModeChange',
    'getEventDecisions',
    'getEventStats',
    'getExecutions',
    'getExecutionForSession',
    'getExecutionsForSessions',
    'getRecentExecutions',
    'getScheduleDraftRequest',
    'getSchedulePreapproval',
    'getStats',
    'getGroupListenCheck',
    'startGroupListenCheck',
    'listMailSources',
    'listJobs',
    'replayDeniedApproval',
    'resumeJob',
    'revokeWriteScope',
    'registerWebhookHook',
    'rotateWebhookHook',
    'ensureCloudStream',
    'saveArtifactRefresh',
    'setEventActionMode',
    'triggerJob',
    'updateJob',
  ]),
  payload: z.unknown().optional(),
  requestId: z.string().optional(),
});

export type CronDomainRequest = z.infer<typeof CronDomainRequestSchema>;

export const CronSchemas = {
  REQUEST: channelSchema({ channel: IPC_DOMAINS.CRON, payload: CronDomainRequestSchema }),
  /** action 字面量集合：shellCapabilities 派生用（shared 层零 host 依赖） */
  ACTIONS: CronDomainRequestSchema.shape.action.options,
} as const;

export const SchedulePreapprovalInputSchema = z.object({
  prompt: z.string(),
  roleId: z.string().optional(),
  jobId: z.string().optional(),
});

export const ScheduleDraftRefSchema = z.object({
  sessionId: z.string().min(1),
  requestId: z.string().min(1),
});

export const ScheduleDraftAckSchema = z.discriminatedUnion('status', [
  ScheduleDraftRefSchema.extend({ status: z.literal('prepared'), draft: z.record(z.string(), z.unknown()) }),
  ScheduleDraftRefSchema.extend({ status: z.literal('shown') }),
  ScheduleDraftRefSchema.extend({ status: z.literal('generation_failed') }),
  ScheduleDraftRefSchema.extend({ status: z.literal('discarded') }),
]);

export type ScheduleDraftRef = z.infer<typeof ScheduleDraftRefSchema>;
export type ScheduleDraftAck = z.infer<typeof ScheduleDraftAckSchema>;
export type ScheduleDraftRequest = ScheduleDraftRef & { description: string; trackChanges?: boolean; targetArtifactPath?: string } & (
  | { state: 'requested' }
  | { state: 'prepared' | 'shown'; draft: Record<string, unknown> }
);
