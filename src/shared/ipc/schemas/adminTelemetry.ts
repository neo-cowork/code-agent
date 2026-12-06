import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema, IPCResponseSchema } from './core';

export const ADMIN_TELEMETRY_PAGE_SIZE = 50;
export const ADMIN_QUALITY_WINDOW_DAYS = 28;
export const ADMIN_QUALITY_DIMENSIONS = ['goal', 'orchestration', 'tools', 'permission', 'safety', 'artifact'] as const;
const pageInput = z.object({
  // PostgREST offsets are signed 32-bit integers.
  page: z.number().int().min(1).max(Math.floor(2_147_483_647 / ADMIN_TELEMETRY_PAGE_SIZE)),
});
const detailInput = z.object({ id: z.string().min(1).max(512) });
const request = <Action extends string, Payload extends z.ZodTypeAny>(action: Action, payload: Payload) =>
  z.object({ action: z.literal(action), payload, requestId: z.string().optional() });

const sessionsRequest = request('listSettingsSessions', pageInput);
const errorsRequest = request('listSettingsErrors', pageInput);
const feedbackRequest = request('listSettingsFeedback', pageInput);
const detailRequest = request('getSettingsSessionDetail', detailInput);
const qualityRequest = z.object({ action: z.literal('getSettingsPostLaunchQuality'), requestId: z.string().optional() });

const text = z.string().nullable();
const metric = z.number().nullable();
const sessionRow = z.object({
  id: z.string(),
  user_id: text,
  status: text,
  model_name: text,
  total_tokens: metric,
  estimated_cost: metric,
  total_errors: metric,
  uploaded_at: z.string(),
});
const sessionHeader = sessionRow.extend({
  app_version: text,
  start_time: metric,
  duration_ms: metric,
  turn_count: metric,
  total_input_tokens: metric,
  total_output_tokens: metric,
  total_tool_calls: metric,
  tool_success_rate: metric,
});
const feedbackRow = z.object({
  id: z.string(),
  session_id: text,
  turn_id: text,
  user_id: text,
  rating: z.number(),
  comment: text,
  excerpt: text,
  uploaded_at: z.string(),
});
const turnRow = z.object({
  id: z.string(),
  turn_number: metric,
  outcome_status: text,
  duration_ms: metric,
  total_input_tokens: metric,
  total_output_tokens: metric,
  tool_call_count: metric,
  error_count: metric,
  modelCalls: z.array(z.object({
    model: z.string().optional(),
    latencyMs: z.number().optional(),
    failed: z.boolean(),
  })),
  toolCalls: z.array(z.object({
    name: z.string().optional(),
    durationMs: z.number().optional(),
    success: z.boolean().optional(),
  })),
});
const scoreRow = z.object({
  turn_id: z.string(),
  sampled_by: z.string(),
  reason_redacted: text,
  redacted: z.boolean().nullable(),
  cost_usd: metric,
  dim_goal: metric,
  dim_orchestration: metric,
  dim_tools: metric,
  dim_permission: metric,
  dim_safety: metric,
  dim_artifact: metric,
});

const page = <Row extends z.ZodTypeAny>(row: Row) =>
  z.object({ rows: z.array(row), total: z.number().int().nonnegative() });
const sessionsData = page(sessionRow);
const errorsData = sessionsData.extend({
  rollup: z.object({
    days: z.array(z.object({
      day: z.string(),
      sessions: z.number(),
      errorSessions: z.number(),
      errors: z.number(),
    })),
    partial: z.boolean(),
  }),
});
const feedbackData = page(feedbackRow);
const detailData = z.object({
  detail: z.object({
    session: sessionHeader,
    sentrySearchUrl: z.string().nullable(),
    turns: z.array(turnRow),
    feedback: z.array(feedbackRow),
    scores: z.array(scoreRow),
    scoresPartial: z.boolean(),
    turnsPartial: z.boolean(),
    feedbackPartial: z.boolean(),
  }).nullable(),
});

const qualityData = z.object({
  buckets: z.array(z.object({
    key: z.string(),
    weekStart: z.string(),
    appVersion: text,
    promptVersion: text,
    judgeVersion: z.string(),
    rubricVersion: z.string(),
    sampledBy: z.enum(['signal', 'sample']),
    dims: z.record(z.enum(ADMIN_QUALITY_DIMENSIONS), z.object({
      judged: z.number().int().nonnegative(),
      passed: z.number().int().nonnegative(),
      rate: metric,
    })),
  })),
  partial: z.boolean(),
});

export const adminTelemetryRequests = [sessionsRequest, errorsRequest, feedbackRequest, detailRequest, qualityRequest] as const;
// The richer errors result must be tried before the sessions result. The generic
// response parser otherwise accepts the shared row shape and strips the rollup.
export const adminTelemetryResults = [errorsData, detailData, sessionsData, feedbackData, qualityData] as const;

export const AdminTelemetrySchemas = {
  SESSIONS: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: sessionsRequest, response: IPCResponseSchema(sessionsData) }),
  ERRORS: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: errorsRequest, response: IPCResponseSchema(errorsData) }),
  FEEDBACK: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: feedbackRequest, response: IPCResponseSchema(feedbackData) }),
  QUALITY: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: qualityRequest, response: IPCResponseSchema(qualityData) }),
  DETAIL: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: detailRequest, response: IPCResponseSchema(detailData) }),
} as const;

export type AdminPostLaunchQualityData = z.infer<typeof qualityData>;
export type AdminSessionsData = z.infer<typeof sessionsData>;
export type AdminErrorsData = z.infer<typeof errorsData>;
export type AdminFeedbackData = z.infer<typeof feedbackData>;
export type AdminSessionDetailData = z.infer<typeof detailData>;
