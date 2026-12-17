import type { CronJobExecution } from '../../shared/contract/cron';
import { parseCronLoginWallStop } from '../../shared/utils/browserLoginWall';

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
