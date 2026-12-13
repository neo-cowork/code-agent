import type { AgentRunOptions } from '../research/types';

export type BackgroundRunOptions = AgentRunOptions & { confirmBeforeRun?: boolean };

// Only the admitted lane owns this request. A retry can reuse an older task.
export function approvalReceipt(options: BackgroundRunOptions | undefined, locale: 'zh' | 'en'): string {
  if (!options?.confirmBeforeRun) return '';
  return locale === 'en'
    ? ' Before each action requiring permission, the task will pause and show an approval card for you to decide.'
    : '每次需要权限的操作前，任务都会暂停并显示审批卡，等你批准后再执行。';
}
