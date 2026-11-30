// Hosted Jev judge 日用量（N-JEV-NEO-KEY-FU2）—— 读 jev_judge_daily_usage 视图。
// 可见性由底表的 admin SELECT 策略决定；迁移没落地 / RLS 拒绝时 error 必须带出来，
// 不能退化成空 rows（空 rows 显示成「0 次 $0」会把权限缺口伪装成没人用）。
import type { SupabaseClient } from '@supabase/supabase-js';

export const JEV_JUDGE_WINDOW_DAYS = 14;

export type JevJudgeDailyRow = {
  day: string;
  total_calls: number | string;
  total_est_cost_usd: number | string;
  active_users: number | string;
};

type JevJudgeUsageFetch = { rows: JevJudgeDailyRow[]; error: string | null };

/** 视图的 day 是 UTC 日（与 vercel-api 的 utcDayKey 一致）。 */
function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export async function fetchJevJudgeUsage(
  supabase: SupabaseClient,
  now: Date = new Date(),
): Promise<JevJudgeUsageFetch> {
  const since = utcDayKey(new Date(now.getTime() - (JEV_JUDGE_WINDOW_DAYS - 1) * 86_400_000));
  const result = await supabase
    .from('jev_judge_daily_usage')
    .select('day, total_calls, total_est_cost_usd, active_users')
    .gte('day', since)
    .order('day', { ascending: false })
    .limit(JEV_JUDGE_WINDOW_DAYS)
    .returns<JevJudgeDailyRow[]>();
  if (result.error) return { rows: [], error: result.error.message };
  return { rows: result.data ?? [], error: null };
}

/** 今天（UTC）的小计；今天还没有行 = 今天 0 次（读成功的前提下）。 */
export function todaySubtotal(
  rows: JevJudgeDailyRow[],
  now: Date = new Date(),
): { calls: number; costUsd: number } {
  const today = utcDayKey(now);
  const row = rows.find((r) => r.day.slice(0, 10) === today);
  return row
    ? { calls: Number(row.total_calls), costUsd: Number(row.total_est_cost_usd) }
    : { calls: 0, costUsd: 0 };
}

export function formatCostUsd(value: number | string): string {
  return `$${Number(value).toFixed(4)}`;
}

export function formatCalls(value: number | string): string {
  return Number(value).toLocaleString('en-US');
}
