import { humanizeInternalText } from '@shared/humanizeInternalText';
// ============================================================================
// builtinJobDisplay —— 内置维护定时任务在 UI 层的本地化名称、描述与动作文案映射。
//
// 数据库中仍保留英文原值（不改存储、不跑迁移、不改 host 注册点字符串）；
// renderer 在展示面（列表行、详情、侧栏下次运行、时间能力面板）按 tag 映射为用户可读文案。
// ============================================================================

import type { CronJobDefinition } from '@shared/contract';
import { mailboxForwardCopy } from '@shared/i18n/mailboxForward';
import { isMailboxForwardJob } from '@shared/mailboxForwardJob';
import {
  formatRoleCadenceJobCopy,
  isFactoryRoleCadenceDescription,
  localizeStoredBuiltinRoleName,
} from '@shared/localizeBuiltinRole';
import { MEMORY_CONSOLIDATION, BUILTIN_MAINTENANCE_JOB_TAGS, ROLE_PROACTIVITY } from '@shared/constants/memory';
import type { Language } from '../../../i18n';

const DREAM_CRON_JOB_TAG = BUILTIN_MAINTENANCE_JOB_TAGS.DREAM_MEMORY;
const DISTILL_CRON_JOB_TAG = BUILTIN_MAINTENANCE_JOB_TAGS.DISTILL_WORKFLOW;

export interface BuiltinJobDisplay {
  name: string;
  description: string;
  actionLabel: string;
}

type BuiltinJobTag =
  | typeof MEMORY_CONSOLIDATION.JOB_TAG
  | typeof DREAM_CRON_JOB_TAG
  | typeof DISTILL_CRON_JOB_TAG;

const BUILTIN_ZH_COPY: Record<BuiltinJobTag, BuiltinJobDisplay> = {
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
};

const BUILTIN_EN_COPY: Record<BuiltinJobTag, BuiltinJobDisplay> = {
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
};

function isBuiltinTag(tag: string): tag is BuiltinJobTag {
  return tag === MEMORY_CONSOLIDATION.JOB_TAG
    || tag === DREAM_CRON_JOB_TAG
    || tag === DISTILL_CRON_JOB_TAG;
}

function findBuiltinTag(tags?: string[]): BuiltinJobTag | null {
  return tags?.find(isBuiltinTag) ?? null;
}

/** 内置维护任务（记忆整理/回顾沉淀/流程提炼）：host 启动时按 tag 自动补建，不是用户创建的。 */
export function isBuiltinMaintenanceJob(job: Pick<CronJobDefinition, 'tags'>): boolean {
  return findBuiltinTag(job.tags) !== null;
}

/** Internal classification tags stay in storage/search, never in display copy. */
export function getVisibleJobTags(job: Pick<CronJobDefinition, 'tags'>): string[] {
  return job.tags?.filter((tag) => !isBuiltinTag(tag) && tag !== ROLE_PROACTIVITY.CADENCE_JOB_TAG) ?? [];
}

export function getBuiltinJobDisplay(
  job: Pick<CronJobDefinition, 'name' | 'description' | 'tags'> & Partial<Pick<CronJobDefinition, 'metadata'>>,
  language: Language = 'zh',
): BuiltinJobDisplay | null {
  // The host-managed mail-forward automation: its stored name/prompt were written in whatever
  // language the UI had when it was switched on; what the user reads follows the current one.
  if (isMailboxForwardJob(job)) {
    const copy = mailboxForwardCopy[language === 'en' ? 'en' : 'zh'];
    return { name: copy.jobName, description: copy.description, actionLabel: copy.actionLabel };
  }
  const tag = findBuiltinTag(job.tags);
  if (!tag) return null;

  if (language === 'en') {
    return BUILTIN_EN_COPY[tag];
  }

  return BUILTIN_ZH_COPY[tag];
}

/** Names are display projections; keep the original identity in storage and edit forms. */
export function getJobDisplayName(
  job: Pick<CronJobDefinition, 'name' | 'description' | 'tags'> & Partial<Pick<CronJobDefinition, 'metadata' | 'action'>>,
  language: Language = 'zh',
): string {
  const roleId = job.action?.type === 'role-wake' ? job.action.roleId : undefined;
  const roleWake = getRoleWakeJobLabel(job.name, language, true, roleId);
  if (roleWake) return roleWake;
  return humanizeInternalText(getBuiltinJobDisplay(job, language)?.name ?? job.name, language, { omitIds: true }).text;
}

const ROLE_WAKE_NAME = /^\[Cadence\]\s+(.+)$/;

/**
 * 角色定时唤醒任务的存储名是 `[Cadence] <roleName>`（host 按当前语言写，展示层再投影到当前 UI 语言）。
 * 展示成「定时唤醒 · <角色>」；withRole=false 给角色自己的页面用（上下文里已经是这个角色）。
 */
export function getRoleWakeJobLabel(
  name: string,
  language: Language,
  withRole = true,
  roleId?: string,
): string | null {
  const match = ROLE_WAKE_NAME.exec(name);
  if (!match) return null;
  const label = language === 'en' ? 'Scheduled wake-up' : '定时唤醒';
  const roleName = localizeStoredBuiltinRoleName(match[1], language, roleId);
  return withRole ? `${label} · ${roleName}` : label;
}

/** 专家定时醒来任务的动作文案（存储的 action.type 是 role-wake，不外露）。 */
export function roleWakeActionLabel(language: Language): string {
  return language === 'en' ? 'Expert check-in' : '专家定时醒来';
}

/**
 * 专家定时醒来任务的描述展示：空描述、旧「角色主动性：…」描述和出厂中英文巡检文案
 * 按当前 UI 语言重建；用户自己改过的描述原样保留。
 */
export function getRoleWakeJobDescription(
  job: Pick<CronJobDefinition, 'description' | 'action'>,
  language: Language,
): string | null {
  if (job.action.type !== 'role-wake') return null;
  if (job.description && !isFactoryRoleCadenceDescription(job.description, job.action.roleId)) return job.description;
  return formatRoleCadenceJobCopy(job.action.roleId, language).description;
}
