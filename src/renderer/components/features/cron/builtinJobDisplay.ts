import { getRoleWakeJobLabel } from '@shared/cronRoleBinding';
import { isMaintenanceTag as isBuiltinTag } from '@shared/cronMaintenance';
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
} from '@shared/localizeBuiltinRole';
import { ROLE_PROACTIVITY } from '@shared/constants/memory';
import type { Language } from '../../../i18n';
import {
  getCronScheduleCopy,
  type BuiltinMaintenanceJobCopy,
  type BuiltinMaintenanceJobTag,
} from '../../../i18n/cronScheduleCopy';

export type BuiltinJobDisplay = BuiltinMaintenanceJobCopy;

function findBuiltinTag(tags?: string[]): BuiltinMaintenanceJobTag | null {
  return (tags?.find(isBuiltinTag) as BuiltinMaintenanceJobTag | undefined) ?? null;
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
  language: Language,
): BuiltinJobDisplay | null {
  // The host-managed mail-forward automation: its stored name/prompt were written in whatever
  // language the UI had when it was switched on; what the user reads follows the current one.
  if (isMailboxForwardJob(job)) {
    const copy = mailboxForwardCopy[language === 'en' ? 'en' : 'zh'];
    return { name: copy.jobName, description: copy.description, actionLabel: copy.actionLabel };
  }
  const tag = findBuiltinTag(job.tags);
  if (!tag) return null;

  return getCronScheduleCopy(language).builtinJobs[tag];
}

/** Names are display projections; keep the original identity in storage and edit forms. */
export function getJobDisplayName(
  job: Pick<CronJobDefinition, 'name' | 'description' | 'tags'> & Partial<Pick<CronJobDefinition, 'metadata' | 'action'>>,
  language: Language,
): string {
  const roleId = job.action?.type === 'role-wake' ? job.action.roleId : undefined;
  const roleWake = getRoleWakeJobLabel(job.name, language, true, roleId);
  if (roleWake) return roleWake;
  return humanizeInternalText(getBuiltinJobDisplay(job, language)?.name ?? job.name, language, { omitIds: true }).text;
}

/** 专家定时醒来任务的动作文案（存储的 action.type 是 role-wake，不外露）。 */
export function roleWakeActionLabel(language: Language): string {
  return getCronScheduleCopy(language).roleWakeActionLabel;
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
