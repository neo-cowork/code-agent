import type { CloudBudgetBlock } from '../contract/cloudBudget';

export function cloudBudgetReason(block: CloudBudgetBlock, language: 'zh' | 'en') {
  const en = language === 'en';
  if (block.code === 'CLOUD_USAGE_UNAVAILABLE' || block.limit === null || block.resetAt === null) {
    return en ? 'Cloud spending is temporarily unavailable. New cloud tasks are paused. Try again later.'
      : '暂时无法核对云端用量，已暂停启动新的云端任务。请稍后重试。';
  }
  const reset = new Date(block.resetAt).toLocaleString(en ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  return en ? `This account has reached its daily cloud limit of $${block.limit}. It resets on ${reset}.`
    : `此账户已达到每日云端上限 ${block.limit} 美元，将于 ${reset} 重置。`;
}
