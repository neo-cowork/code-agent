// 首页「Hosted judge usage」块：rows / 空 / 读取失败 三态。
import {
  JEV_JUDGE_WINDOW_DAYS,
  formatCalls,
  formatCostUsd,
  todaySubtotal,
  type JevJudgeDailyRow,
} from '../lib/jevJudgeUsage';

export function JevJudgeUsageBlock({
  rows,
  error,
  now,
}: {
  rows: JevJudgeDailyRow[];
  error: string | null;
  now?: Date;
}) {
  const today = todaySubtotal(rows, now);
  return (
    <section className="mb-8">
      <div className="flex items-baseline justify-between gap-3 mb-3">
        <h2 className="text-xs uppercase tracking-wide text-zinc-500">Hosted judge usage</h2>
        <span className="text-xs text-zinc-600">
          fuse is set by the server environment (default $1/day)
        </span>
      </div>
      {error ? (
        // 读取失败绝不能显示成 0——那可能只是迁移没应用或 RLS 拒绝。
        <p className="px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          read failed: {error}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-zinc-500 text-sm py-4">
          no judge calls in the last {JEV_JUDGE_WINDOW_DAYS} days
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <div className="text-xs text-zinc-500 uppercase tracking-wide">Today calls (UTC)</div>
              <div className="text-2xl font-semibold mt-1">{formatCalls(today.calls)}</div>
            </div>
            <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <div className="text-xs text-zinc-500 uppercase tracking-wide">Today est. cost</div>
              <div className="text-2xl font-semibold mt-1">{formatCostUsd(today.costUsd)}</div>
            </div>
          </div>
          <div className="rounded-lg border border-zinc-800 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900/60 text-zinc-500 text-xs">
                <tr>
                  <th className="text-left px-3 py-2 font-normal">date</th>
                  <th className="text-right px-3 py-2 font-normal">calls</th>
                  <th className="text-right px-3 py-2 font-normal">est. cost</th>
                  <th className="text-right px-3 py-2 font-normal">active users</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.day} className="border-t border-zinc-900">
                    <td className="px-3 py-2 text-zinc-400 text-xs">{row.day.slice(0, 10)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCalls(row.total_calls)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCostUsd(row.total_est_cost_usd)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCalls(row.active_users)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
