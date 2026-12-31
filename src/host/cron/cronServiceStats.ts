// ============================================================================
// Cron service stats — 自动化中心顶部计数与成功率的纯计算
// ----------------------------------------------------------------------------
// 执行窗口由 CronService.getStats 读好后传入，这里不读库、不碰内存映射。
// successRate 只看执行状态；outcomeSuccessRate 再扣掉自报未完成的本地运行。
// ============================================================================

import type { CronJobDefinition, CronJobExecution, CronServiceStats } from '../../shared/contract/cron';
import { isCronPermissionDeniedMarker } from '../../shared/cronPermissionDenied';
import { isIncompleteCronResult } from '../../shared/cronRunDigest';
import { isCronJobRunnable } from '../../shared/utils/cronLoginWallPause';

function isCloudPermissionDenied(execution: CronJobExecution): boolean {
  const result = execution.result;
  return execution.runsOn === 'cloud'
    && typeof result === 'object' && result !== null && !Array.isArray(result)
    && isCronPermissionDeniedMarker((result as { permissionDenied?: unknown }).permissionDenied);
}

export function buildCronServiceStats(
  definitions: CronJobDefinition[],
  executions: CronJobExecution[],
): CronServiceStats {
  const completedExecutions = executions.filter((e) => e.status === 'completed');
  const successfulOutcomes = completedExecutions.filter(
    (e) => (e.runsOn === 'cloud' ? !isCloudPermissionDenied(e) : !isIncompleteCronResult(e.result)),
  ).length;
  const incomplete = executions.filter((e) => e.status === 'incomplete').length;
  // The scheduler finished these runs, but they earned no outcome success.
  const successfulExecutions = completedExecutions.length + incomplete;
  const failedExecutions = executions.filter((e) => e.status === 'failed').length;

  return {
    totalJobs: definitions.length,
    activeJobs: definitions.filter((definition) => isCronJobRunnable(definition)).length,
    jobsByStatus: {
      pending: 0,
      running: executions.filter((e) => e.status === 'running').length,
      completed: completedExecutions.length,
      incomplete,
      failed: failedExecutions,
      cancelled: executions.filter((e) => e.status === 'cancelled').length,
      paused: definitions.filter((definition) => !isCronJobRunnable(definition)).length,
      interrupted: executions.filter((e) => e.status === 'interrupted').length,
    },
    totalExecutions: executions.length,
    successfulExecutions,
    failedExecutions,
    successRate: executions.length > 0 ? (successfulExecutions / executions.length) * 100 : 0,
    outcomeSuccessRate: executions.length > 0 ? (successfulOutcomes / executions.length) * 100 : 0,
    totalHeartbeats: 0, // Heartbeats are handled separately
    healthyHeartbeats: 0,
  };
}
