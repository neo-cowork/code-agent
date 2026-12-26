import type { RequestedOutputs } from './requestedOutputSlots';
import type { AgentRunOptions } from '../research/types';

export type BackgroundRunOptions = AgentRunOptions & {
  confirmBeforeRun?: boolean;
  requestedOutputs?: RequestedOutputs;
  pptSample?: import('../services/commandCenter/pptSample').PptSampleJob;
};

// Admission records the lane policy only. The lane may never request permission.
export function approvalReceipt(options: BackgroundRunOptions | undefined, locale: 'zh' | 'en'): string {
  if (!options?.confirmBeforeRun) return '';
  return locale === 'en'
    ? ' Before each action requiring permission, the task will wait for your approval. This receipt does not confirm an approval card exists.'
    : '每次需要权限的操作前，任务都会暂停，等你批准后再执行。交接回执不代表审批卡已生成。';
}
