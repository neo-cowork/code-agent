import type { CronJobExecution } from '../../shared/contract/cron';
import { parseCronLoginWallStop } from '../../shared/utils/browserLoginWall';
import type { CronLoginWallStreakReset } from '../../shared/utils/cronLoginWallPause';

/**
 * 末尾连续失败次数（历史最新在最后；成功一条即断链——成功就重置计数）。
 * cancelled（排队等容量被中断）跳过不断链：它既不是任务的失败也不是成功，
 * 失败与排队交替的任务连败计数不该被排队清零，否则永远到不了自动停用线（R2 审查 Nit-2）。
 */
export function countTrailingCronFailures(history: readonly CronJobExecution[]): number {
  let count = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const status = history[i].status;
    if (status === 'cancelled') continue;
    if (status === 'failed' && parseCronLoginWallStop(history[i].error)) continue;
    if (status !== 'failed') break;
    count++;
  }
  return count;
}

/**
 * 末尾连续登录墙停止次数（历史最新在最后）。
 * - 成功（completed）或普通失败断链，计数归零。
 * - cancelled / interrupted / running / pending 不计入也不打断链。
 * - 若任务曾手动恢复（reset），到达 reset 之前的历史即停止统计，开启全新计数。
 */
export function countTrailingCronLoginWallStops(
  history: readonly CronJobExecution[],
  reset?: CronLoginWallStreakReset,
): number {
  const hasResetAnchor = Boolean(
    reset?.afterExecutionId && history.some((entry) => entry.id === reset.afterExecutionId),
  );
  let count = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (hasResetAnchor && entry.id === reset?.afterExecutionId) break;
    if (!hasResetAnchor && reset && (entry.completedAt ?? entry.scheduledAt) < reset.at) break;
    const status = entry.status;
    if (status === 'cancelled' || status === 'interrupted' || status === 'running' || status === 'pending') {
      continue;
    }
    if (status !== 'failed') break;
    if (!parseCronLoginWallStop(entry.error)) break;
    count++;
  }
  return count;
}
