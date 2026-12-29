// 侧栏第四块的定时任务。读完整任务表 allJobs：jobs 会跟着自动化中心的筛选变，
// 用户在那边选了「已停用」，还启用着的任务不能从侧栏消失。
import { useEffect, useMemo } from 'react';
import { CRON_HISTORY_TIMEOUTS } from '@shared/constants';
import type { CronJobDefinition, CronJobExecution } from '@shared/contract';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../../services/ipcService';
import { useCronStore } from '../../stores/cronStore';
import { isBuiltinMaintenanceJob } from '../features/cron/builtinJobDisplay';

export function useSidePanelScheduledJobs(): {
  scheduledJobs: CronJobDefinition[];
  latestExecutions: Record<string, CronJobExecution | null>;
} {
  const allJobs = useCronStore((s) => s.allJobs);
  const latestExecutions = useCronStore((s) => s.latestExecutions);
  const refresh = useCronStore((s) => s.refresh);
  const syncRunningExecutions = useCronStore((s) => s.syncRunningExecutions);
  // 重新加载会换掉编辑器正在改的那条任务，编辑器开着时先不动，关上再补。
  const isEditorOpen = useCronStore((s) => s.isEditorOpen);

  const scheduledJobs = useMemo(
    () => allJobs.filter((job) => job.enabled && !isBuiltinMaintenanceJob(job)),
    [allJobs],
  );
  const hasRunningJob = scheduledJobs.some((job) => latestExecutions[job.id]?.status === 'running');

  useEffect(() => {
    if (isEditorOpen || typeof ipcService.on !== 'function') return;
    const onCatalogChanged = () => { void refresh(); };
    const stops = [
      ipcService.on(IPC_CHANNELS.CRON_JOBS_CHANGED, onCatalogChanged),
      ipcService.on(IPC_CHANNELS.CRON_EXECUTION_STARTED, onCatalogChanged),
      ipcService.on(IPC_CHANNELS.CRON_EXECUTION_SETTLED, onCatalogChanged),
    ];
    return () => stops.forEach((stop) => stop?.());
  }, [isEditorOpen, refresh]);

  // 打开时、每次有任务开始或全部跑完时各读一次，下次运行时间才跟得上。
  // 不带会话的运行结束时没有通知，所以运行期间自己核对。
  useEffect(() => {
    if (isEditorOpen) return;
    void refresh();
    if (!hasRunningJob) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void syncRunningExecutions();
    }, CRON_HISTORY_TIMEOUTS.ACTIVE);
    return () => window.clearInterval(timer);
  }, [hasRunningJob, isEditorOpen, refresh, syncRunningExecutions]);

  return { scheduledJobs, latestExecutions };
}
