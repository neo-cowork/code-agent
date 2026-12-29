// ============================================================================
// WorkflowInlineMonitor 词条 —— zh/en 同文件相邻维护。
// ============================================================================

import type { Language } from './index';

interface WorkflowInlineMonitorCopy {
  cancelTooltip: string;
  expand: string;
  collapse: string;
  starting: string;
  cachedTooltip: string;
}

export const workflowInlineMonitorCopy: Record<Language, WorkflowInlineMonitorCopy> = {
  zh: {
    cancelTooltip: '取消 workflow',
    expand: '展开',
    collapse: '折叠',
    starting: '正在启动…',
    cachedTooltip: 'resumable 重放命中缓存：结果来自上一次运行，未重新调用模型（0 token）',
  },
  en: {
    cancelTooltip: 'Cancel workflow',
    expand: 'Expand',
    collapse: 'Collapse',
    starting: 'Starting…',
    cachedTooltip: 'Cached replay: reused the result from the previous run without calling the model again (0 tokens)',
  },
};
