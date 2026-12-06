// Hosted judge 日用量（N-JEV-NEO-KEY-FU2）：纯函数 + 读取失败不变 0。
import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  fetchJevJudgeUsage,
  todaySubtotal,
  type JevJudgeDailyRow,
} from '../../../../src/host/services/admin/jevJudgeUsage';
import { formatCostUsd } from '../../../../src/renderer/components/features/settings/admin/jevJudgeFormat';

const NOW = new Date('2026-11-03T10:00:00Z');
const ROWS: JevJudgeDailyRow[] = [
  { day: '2026-11-03', total_calls: 42, total_est_cost_usd: '0.12345678', active_users: 3 },
  { day: '2026-11-02', total_calls: '1200', total_est_cost_usd: 0.5, active_users: 7 },
];

function fakeClient(result: { data: JevJudgeDailyRow[] | null; error: { message: string } | null }) {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'gte', 'order', 'limit']) chain[m] = () => chain;
  chain.returns = () => Promise.resolve(result);
  return { from: () => chain } as unknown as SupabaseClient;
}

describe('jevJudgeUsage helpers', () => {
  it('formats cost to 4 decimals', () => {
    expect(formatCostUsd('0.12345678')).toBe('$0.1235');
    expect(formatCostUsd(0)).toBe('$0.0000');
  });

  it('subtotals today (UTC) and tolerates string numerics', () => {
    expect(todaySubtotal(ROWS, NOW)).toEqual({ calls: 42, costUsd: 0.12345678 });
    expect(todaySubtotal([ROWS[1]], NOW)).toEqual({ calls: 0, costUsd: 0 });
  });

  it('never turns a read error into zero rows without the error text', async () => {
    const out = await fetchJevJudgeUsage(
      fakeClient({ data: null, error: { message: 'relation "jev_judge_daily_usage" does not exist' } }),
      NOW,
    );
    expect(out.error).toBe('relation "jev_judge_daily_usage" does not exist');
    expect(out.rows).toEqual([]);
  });

  it('returns rows with error null on success', async () => {
    expect(await fetchJevJudgeUsage(fakeClient({ data: ROWS, error: null }), NOW)).toEqual({
      rows: ROWS,
      error: null,
    });
  });
});
