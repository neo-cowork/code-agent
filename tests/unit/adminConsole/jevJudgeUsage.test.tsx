// Hosted judge 日用量卡片（N-JEV-NEO-KEY-FU2）：纯函数 + 三态渲染 + 读取失败不变 0。
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  fetchJevJudgeUsage,
  formatCostUsd,
  todaySubtotal,
  type JevJudgeDailyRow,
} from '../../../admin-console/lib/jevJudgeUsage';
import { JevJudgeUsageBlock } from '../../../admin-console/app/JevJudgeUsageBlock';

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

describe('JevJudgeUsageBlock render states', () => {
  it('rows: today totals + 14-day table + fuse note', () => {
    const html = renderToStaticMarkup(<JevJudgeUsageBlock rows={ROWS} error={null} now={NOW} />);
    expect(html).toContain('Hosted judge usage');
    expect(html).toContain('>42<');
    expect(html).toContain('$0.1235');
    expect(html).toContain('2026-11-02');
    expect(html).toContain('1,200');
    expect(html).toContain('fuse is set by the server environment (default $1/day)');
    expect(html).not.toContain('read failed');
  });

  it('empty: says no calls, not a bare 0', () => {
    const html = renderToStaticMarkup(<JevJudgeUsageBlock rows={[]} error={null} now={NOW} />);
    expect(html).toContain('no judge calls in the last 14 days');
    expect(html).not.toContain('$0.0000');
  });

  it('error: error text reaches the markup, no zero totals', async () => {
    const out = await fetchJevJudgeUsage(
      fakeClient({ data: null, error: { message: 'permission denied' } }),
      NOW,
    );
    const html = renderToStaticMarkup(<JevJudgeUsageBlock rows={out.rows} error={out.error} now={NOW} />);
    expect(html).toContain('read failed: permission denied');
    expect(html).not.toContain('$0.0000');
    expect(html).not.toContain('no judge calls');
  });
});
