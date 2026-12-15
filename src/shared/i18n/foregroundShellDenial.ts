// ============================================================================
// 前台轮次拒绝调用时的用户可见终态文案（zh/en）
// ============================================================================

import { INABILITY_REPLY_CONTRACT } from '../inabilityReplyContract';

export function formatForegroundShellDenialFinalMessage(locale: 'zh' | 'en'): string {
  return INABILITY_REPLY_CONTRACT[locale].finalMessage;
}

export const foregroundDelegationDenialFinalMessage = {
  zh: '这件事没有交给后台去做，相关内容没有改动。',
  en: 'This was not handed to a background task, and nothing was changed.',
} as const;

export const foregroundActionDenialFinalMessage = {
  zh: '这个操作没有执行，相关内容没有改动。',
  en: 'This action did not run, and nothing was changed.',
} as const;

export const foregroundDeletionDenialFinalMessage = {
  zh: foregroundActionDenialFinalMessage.zh + '我可以先帮你查看要处理的内容，或交给后台任务，操作前会先问你。',
  en: foregroundActionDenialFinalMessage.en + ' I can inspect the affected items first or hand it to a background task, which will ask you before acting.',
} as const;
