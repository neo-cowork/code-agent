import { BUILTIN_MAINTENANCE_JOB_TAGS, MEMORY_CONSOLIDATION } from '@shared/constants/memory';
import type { Language } from './index';

const DREAM_CRON_JOB_TAG = BUILTIN_MAINTENANCE_JOB_TAGS.DREAM_MEMORY;
const DISTILL_CRON_JOB_TAG = BUILTIN_MAINTENANCE_JOB_TAGS.DISTILL_WORKFLOW;

export type BuiltinMaintenanceJobTag =
  | typeof MEMORY_CONSOLIDATION.JOB_TAG
  | typeof DREAM_CRON_JOB_TAG
  | typeof DISTILL_CRON_JOB_TAG;

export interface BuiltinMaintenanceJobCopy {
  name: string;
  description: string;
  actionLabel: string;
}

interface CronScheduleCopy {
  durationUnits: readonly [string, string, string, string];
  scheduleSummary: {
    oneTime: (date: string) => string;
    unsupportedWeeks: (interval: number) => string;
    webhookDelivery: string;
    mailMessage: string;
    channelMessage: string;
    anyChat: string;
  };
  formatResetDateTime: (year: number, month: number, day: number, time: string) => string;
  builtinJobs: Record<BuiltinMaintenanceJobTag, BuiltinMaintenanceJobCopy>;
  roleWakeActionLabel: string;
}

const pad = (value: number): string => String(value).padStart(2, '0');

const ZH_COPY: CronScheduleCopy = {
  durationUnits: ['天', '小时', '分', '秒'],
  scheduleSummary: {
    oneTime: (date) => `一次性 · ${date}`,
    unsupportedWeeks: (interval) => `不支持的周间隔 · ${interval} weeks`,
    webhookDelivery: 'Webhook 投递',
    mailMessage: '邮件消息',
    channelMessage: '通道消息',
    anyChat: '任意会话',
  },
  formatResetDateTime: (_year, month, day, time) => `${month} 月 ${day} 日 ${time}`,
  builtinJobs: {
    [MEMORY_CONSOLIDATION.JOB_TAG]: {
      name: '记忆整理',
      description: '定期整理你的记忆文件，合并重复内容，不会丢失信息。',
      actionLabel: '整理记忆',
    },
    [DREAM_CRON_JOB_TAG]: {
      name: '回顾沉淀',
      description: '定期回顾最近的对话，把经过核对的长期信息写进记忆。',
      actionLabel: '回顾对话',
    },
    [DISTILL_CRON_JOB_TAG]: {
      name: '流程提炼',
      description: '定期回顾最近的对话，把反复出现的做法整理成可复用的命令或技能草稿。',
      actionLabel: '提炼流程',
    },
  },
  roleWakeActionLabel: '专家定时醒来',
};

const EN_COPY: CronScheduleCopy = {
  durationUnits: ['d', 'h', 'm', 's'],
  scheduleSummary: {
    oneTime: (date) => `One-time · ${date}`,
    unsupportedWeeks: (interval) => `Unsupported weekly interval · ${interval} weeks`,
    webhookDelivery: 'Webhook delivery',
    mailMessage: 'Mail message',
    channelMessage: 'Channel message',
    anyChat: 'any chat',
  },
  formatResetDateTime: (year, month, day, time) => `${year}-${pad(month)}-${pad(day)} ${time}`,
  builtinJobs: {
    [MEMORY_CONSOLIDATION.JOB_TAG]: {
      name: 'Memory cleanup',
      description: 'Regularly tidies your memory files and merges duplicates without losing information.',
      actionLabel: 'Memory consolidation',
    },
    [DREAM_CRON_JOB_TAG]: {
      name: 'Conversation review',
      description: 'Regularly reviews recent conversations and saves verified long-term information to memory.',
      actionLabel: 'Review conversations',
    },
    [DISTILL_CRON_JOB_TAG]: {
      name: 'Workflow refinement',
      description: 'Regularly reviews recent conversations and turns repeated approaches into reusable command or skill drafts.',
      actionLabel: 'Distill workflows',
    },
  },
  roleWakeActionLabel: 'Expert check-in',
};

export function getCronScheduleCopy(language: Language): CronScheduleCopy {
  return language === 'en' ? EN_COPY : ZH_COPY;
}
