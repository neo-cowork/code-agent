import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  ADMIN_TELEMETRY_PAGE_SIZE,
  type AdminErrorsData,
  type AdminFeedbackData,
  type AdminSessionDetailData,
  type AdminSessionsData,
} from '../../../shared/ipc/schemas/adminTelemetry';
import { buildSentrySearchLink } from './sentrySearchLink';

type Session = AdminSessionsData['rows'][number];
type Detail = NonNullable<AdminSessionDetailData['detail']>;
type Feedback = AdminFeedbackData['rows'][number];
type StoredFeedback = Omit<Feedback, 'excerpt'> & { full_content: unknown };
type Turn = Omit<Detail['turns'][number], 'modelCalls' | 'toolCalls'> & { payload: unknown };

const SESSION_COLUMNS = 'id,user_id,status,model_name,total_tokens,estimated_cost,total_errors,uploaded_at';
const HEADER_COLUMNS = `${SESSION_COLUMNS},app_version,start_time,duration_ms,turn_count,total_input_tokens,total_output_tokens,total_tool_calls,tool_success_rate`;
const FEEDBACK_COLUMNS = 'id,session_id,turn_id,user_id,rating,comment,uploaded_at,full_content';
const TURN_COLUMNS = 'id,turn_number,outcome_status,duration_ms,total_input_tokens,total_output_tokens,tool_call_count,error_count,payload';
const SCORE_COLUMNS = 'turn_id,sampled_by,reason_redacted,redacted,cost_usd,dim_goal,dim_orchestration,dim_tools,dim_permission,dim_safety,dim_artifact';
const TURN_SCORE_LIMIT = 500;
const TREND_DAYS = 14;
const TREND_READ_LIMIT = 5000;

function pageStart(page: number): number {
  return (page - 1) * ADMIN_TELEMETRY_PAGE_SIZE;
}

async function sessionPage(client: SupabaseClient, page: number, errorsOnly: boolean): Promise<AdminSessionsData> {
  const start = pageStart(page);
  const query = client.from('telemetry_sessions').select(SESSION_COLUMNS, { count: 'exact' });
  if (errorsOnly) query.eq('status', 'error');
  const { data, count, error } = await query
    .order('uploaded_at', { ascending: false }).order('id', { ascending: false })
    .range(start, start + ADMIN_TELEMETRY_PAGE_SIZE - 1).returns<Session[]>();
  if (error || count === null) throw new Error('ADMIN_SETTINGS_SESSIONS_FAILED');
  return { rows: data, total: count };
}

export function listSettingsSessions(client: SupabaseClient, page: number) {
  return sessionPage(client, page, false);
}

async function errorRollup(client: SupabaseClient): Promise<AdminErrorsData['rollup']> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const days = new Map<string, AdminErrorsData['rollup']['days'][number]>();
  for (let offset = TREND_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - offset);
    const day = date.toISOString().slice(0, 10);
    days.set(day, { day, sessions: 0, errorSessions: 0, errors: 0 });
  }
  const since = new Date(today);
  since.setUTCDate(since.getUTCDate() - (TREND_DAYS - 1));
  const { data, count, error } = await client.from('telemetry_sessions')
    .select('uploaded_at,status,total_errors', { count: 'exact' })
    .gte('uploaded_at', since.toISOString())
    .order('uploaded_at', { ascending: false }).order('id', { ascending: false })
    .limit(TREND_READ_LIMIT).returns<Pick<Session, 'uploaded_at' | 'status' | 'total_errors'>[]>();
  if (error || count === null) throw new Error('ADMIN_SETTINGS_ERROR_ROLLUP_FAILED');
  for (const row of data) {
    const day = days.get(new Date(row.uploaded_at).toISOString().slice(0, 10));
    if (!day) continue;
    day.sessions += 1;
    if (row.status === 'error') {
      day.errorSessions += 1;
      day.errors += Math.max(row.total_errors ?? 1, 1);
    }
  }
  return { days: [...days.values()], partial: count > data.length };
}

export async function listSettingsErrors(client: SupabaseClient, page: number): Promise<AdminErrorsData> {
  const [result, rollup] = await Promise.all([sessionPage(client, page, true), errorRollup(client)]);
  return { ...result, rollup };
}

const feedbackContent = z.object({
  assistantResponse: z.unknown().optional(),
  completion: z.unknown().optional(),
  output: z.unknown().optional(),
  response: z.unknown().optional(),
});

function feedbackRow({ full_content: fullContent, ...row }: StoredFeedback, maxLength: number): Feedback {
  const parsed = feedbackContent.safeParse(fullContent);
  const excerpt = parsed.success
    ? Object.values(parsed.data).find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim()
    : undefined;
  const preview = excerpt && excerpt.length > maxLength ? `${excerpt.slice(0, maxLength)}…` : excerpt;
  return { ...row, excerpt: preview ?? null };
}

export async function listSettingsFeedback(client: SupabaseClient, page: number): Promise<AdminFeedbackData> {
  const start = pageStart(page);
  const { data, count, error } = await client.from('telemetry_feedback')
    .select(FEEDBACK_COLUMNS, { count: 'exact' }).eq('rating', -1)
    .order('uploaded_at', { ascending: false }).order('id', { ascending: false })
    .range(start, start + ADMIN_TELEMETRY_PAGE_SIZE - 1).returns<StoredFeedback[]>();
  if (error || count === null) throw new Error('ADMIN_SETTINGS_FEEDBACK_FAILED');
  return { rows: data.map((row) => feedbackRow(row, 220)), total: count };
}

const turnPayload = z.object({
  modelCalls: z.array(z.object({
    model: z.string().optional(),
    latencyMs: z.number().optional(),
    error: z.string().optional(),
  })).catch([]),
  toolCalls: z.array(z.object({
    name: z.string().optional(),
    durationMs: z.number().optional(),
    success: z.boolean().optional(),
  })).catch([]),
});

function turnRow({ payload, ...row }: Turn): Detail['turns'][number] {
  const parsed = turnPayload.safeParse(payload);
  return {
    ...row,
    modelCalls: parsed.success ? parsed.data.modelCalls.map(({ error, ...call }) => ({ ...call, failed: Boolean(error) })) : [],
    toolCalls: parsed.success ? parsed.data.toolCalls : [],
  };
}

export async function getSettingsSessionDetail(client: SupabaseClient, id: string): Promise<AdminSessionDetailData> {
  const session = await client.from('telemetry_sessions').select(HEADER_COLUMNS)
    .eq('id', id).maybeSingle<Detail['session']>();
  if (session.error) throw new Error('ADMIN_SETTINGS_SESSION_DETAIL_FAILED');
  if (!session.data) return { detail: null };

  const [turns, feedback, scores] = await Promise.all([
    client.from('telemetry_turns').select(TURN_COLUMNS, { count: 'exact' }).eq('session_id', id)
      .order('turn_number', { ascending: true }).order('id').returns<Turn[]>(),
    client.from('telemetry_feedback').select(FEEDBACK_COLUMNS, { count: 'exact' }).eq('session_id', id)
      .order('uploaded_at', { ascending: false }).order('id', { ascending: false }).returns<StoredFeedback[]>(),
    client.from('telemetry_turn_scores').select(SCORE_COLUMNS, { count: 'exact' }).eq('session_id', id)
      .order('turn_started_at', { ascending: true }).order('turn_id').limit(TURN_SCORE_LIMIT).returns<Detail['scores']>(),
  ]);
  if (turns.error || feedback.error || scores.error ||
      turns.count === null || feedback.count === null || scores.count === null) {
    throw new Error('ADMIN_SETTINGS_SESSION_DETAIL_FAILED');
  }
  return { detail: {
    session: session.data,
    sentrySearchUrl: buildSentrySearchLink(process.env, session.data),
    turns: turns.data.map(turnRow),
    feedback: feedback.data.map((row) => feedbackRow(row, 320)),
    scores: scores.data,
    scoresPartial: scores.count > scores.data.length,
    turnsPartial: turns.count > turns.data.length,
    feedbackPartial: feedback.count > feedback.data.length,
  } };
}
