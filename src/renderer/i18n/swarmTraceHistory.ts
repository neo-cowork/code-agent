// ============================================================================
// SwarmTraceHistory 面板词条 —— zh/en 同文件相邻维护。
// ============================================================================

import type { SwarmRunStatus } from '@shared/contract/swarmTrace';
import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface SwarmTraceHistoryCopy {
  statusLabels: Record<SwarmRunStatus, string>;
  title: string;
  refresh: string;
  loadFailed: string;
  empty: string;
  duration: string;
  backToList: string;
  loading: string;
  notFound: string;
  started: string;
  running: string;
  aggregationSummary: string;
  changedFiles: PluralTemplates;
  errorLabel: string;
}

export const swarmTraceHistoryCopy: Record<Language, SwarmTraceHistoryCopy> = {
  zh: {
    statusLabels: {
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      cancelled: '已取消',
    },
    title: '历史 Swarm 运行',
    refresh: '刷新',
    loadFailed: '加载失败: ',
    empty: '暂无历史 swarm 运行',
    duration: '耗时',
    backToList: '返回列表',
    loading: '加载中…',
    notFound: '未找到该 run',
    started: '开始',
    running: '运行中',
    aggregationSummary: '聚合摘要',
    changedFiles: {
      one: '变更文件 {count}',
      other: '变更文件 {count}',
    },
    errorLabel: '错误',
  },
  en: {
    statusLabels: {
      running: 'Running',
      completed: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled',
    },
    title: 'Swarm run history',
    refresh: 'Refresh',
    loadFailed: 'Failed to load: ',
    empty: 'No past swarm runs',
    duration: 'Duration',
    backToList: 'Back to list',
    loading: 'Loading…',
    notFound: 'Run not found',
    started: 'Started',
    running: 'Running',
    aggregationSummary: 'Summary',
    changedFiles: {
      one: '{count} changed file',
      other: '{count} changed files',
    },
    errorLabel: 'Error',
  },
};
