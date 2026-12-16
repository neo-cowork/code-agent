import type { AppServiceRunOptions } from '../../shared/contract/appService';
import { resolveAgent } from '../agent/agentRegistry';
import { getConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';
import { isMorningBriefSaveDraftReply } from './sessionCommandCenterBrain';

const logger = createLogger('RoleMailPermissionContext');

const MAIL_CONNECTOR_ID = 'mail';
const ROLE_MAIL_PERMISSION_EVENT = 'role_mail_permission_context_injected';

const ROLE_MAIL_PERMISSION_CONTEXT = [
  '<role_mail_permission>',
  'Fact: The mailbox connector is connected, but this role does not have mail permission (its declared tools exclude mail and mail_draft).',
  'Answer in the user’s language. Never say the mailbox is not connected, unavailable, or missing a connection, and never tell the user to connect the mailbox in Settings or Connectors. This fact overrides any generic "mailbox not connected" or "go to Connectors / Settings" fallback for mail.',
  '- For mail reporting (such as Morning Triage):',
  '  - In Chinese, write: 未读取：邮件 — 这位角色没开邮件权限（邮箱本身已连接）。下一步：换一位开了邮件权限的角色来跑，或在这位专家的详情页「技能」→「技能与工具」（「能力」）里打开邮件权限。',
  '  - In English, write: Unread: mail — this role has no mail permission (the mailbox itself is connected). Next step: use a role with mail permission, or enable mail under this expert’s Skills → Skills and tools (Abilities).',
  '- For a save-draft turn (such as "存草稿 N" or "save draft N"), make zero tool calls and reply directly:',
  '  - In Chinese: 这位角色没有开邮件权限，草稿没有存进邮箱。',
  '  - In English: This role has no mail permission, the draft was not saved to the mailbox.',
  '</role_mail_permission>',
].join('\n');

type RoleMailPermissionSource = 'cron' | 'web-save-draft' | 'envelope-save-draft';

function readEnabledNativeConnectors(): readonly string[] {
  try {
    return getConfigService().getSettings().connectors?.enabledNative ?? [];
  } catch {
    return [];
  }
}

function shouldInjectRoleMailPermissionContext(
  roleTools: readonly string[] | undefined,
  enabledNative: readonly string[],
): boolean {
  if (!roleTools?.length) return false;
  if (roleTools.some((tool) => tool === 'mail' || tool === 'mail_draft')) return false;
  return enabledNative.includes(MAIL_CONNECTOR_ID);
}

/**
 * Returns a turn-system-context block when the mailbox connector is enabled
 * globally but the active role declares a tool list without mail / mail_draft.
 */
export function buildRoleMailPermissionContext(input: {
  roleId: string;
  roleTools: readonly string[] | undefined;
  source: RoleMailPermissionSource;
}): string | null {
  const enabledNative = readEnabledNativeConnectors();
  if (!shouldInjectRoleMailPermissionContext(input.roleTools, enabledNative)) {
    return null;
  }
  logger.info(ROLE_MAIL_PERMISSION_EVENT, {
    roleId: input.roleId,
    source: input.source,
    declaredToolCount: input.roleTools?.length ?? 0,
  });
  return ROLE_MAIL_PERMISSION_CONTEXT;
}

/**
 * Save-draft turn helper for routes that hold a prompt and roleId.
 */
export function buildSaveDraftRoleMailPermissionContext(
  prompt: string,
  roleId: string | undefined,
  source: Exclude<RoleMailPermissionSource, 'cron'>,
): string | null {
  if (!roleId || !isMorningBriefSaveDraftReply(prompt)) return null;
  const role = resolveAgent(roleId);
  if (!role) return null;
  return buildRoleMailPermissionContext({
    roleId,
    roleTools: role.tools,
    source,
  });
}

/**
 * Appends the role mail-permission context block to desktop envelope run options
 * on a save-draft turn when the role lacks mail permission while mail is connected.
 */
export function withSaveDraftRoleMailPermissionContext<
  T extends { turnSystemContext?: string[] } = AppServiceRunOptions,
>(
  options: T | undefined,
  prompt: string,
  roleId: string | undefined,
): T | undefined {
  const block = buildSaveDraftRoleMailPermissionContext(prompt, roleId, 'envelope-save-draft');
  if (!block) return options;
  return {
    ...(options ?? ({} as T)),
    turnSystemContext: [...(options?.turnSystemContext ?? []), block],
  };
}
