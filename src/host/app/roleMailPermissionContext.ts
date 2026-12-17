import type { AppServiceRunOptions } from '../../shared/contract/appService';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { resolveAgent } from '../agent/agentRegistry';
import type { ConnectorStatus } from '../connectors/base';
import { getConnectorRegistry } from '../connectors/registry';
import { getConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';
import { isMorningBriefSaveDraftReply } from './sessionCommandCenterBrain';

const logger = createLogger('RoleMailPermissionContext');

const MAIL_CONNECTOR_ID = 'mail';
const ROLE_MAIL_PERMISSION_EVENT = 'role_mail_permission_context_injected';

const SAVE_DENIED = {
  zh: '这位角色没有开邮件权限，草稿没有存进邮箱。',
  en: 'This role has no mail permission, the draft was not saved to the mailbox.',
};

const ROLE_MAIL_PERMISSION_CONTEXT = [
  '<role_mail_permission>',
  'Fact: The mailbox connector is connected, but this role does not have mail permission (its declared tools exclude mail and mail_draft).',
  'Answer in the user’s language. Never say the mailbox is not connected, unavailable, or missing a connection, and never tell the user to connect the mailbox in Settings or Connectors. This fact overrides any generic "mailbox not connected" or "go to Connectors / Settings" fallback for mail.',
  '- For mail reporting (such as Morning Triage):',
  '  - In Chinese, write: 未读取：邮件 — 这位角色没开邮件权限（邮箱本身已连接）。下一步：换一位开了邮件权限的角色来跑，或在这位专家的详情页「技能」→「技能与工具」（「能力」）里打开邮件权限。',
  '  - In English, write: Unread: mail — this role has no mail permission (the mailbox itself is connected). Next step: use a role with mail permission, or enable mail under this expert’s Skills → Skills and tools (Abilities).',
  '- For a save-draft turn (such as "存草稿 N" or "save draft N"), make zero tool calls and reply directly:',
  `  - In Chinese: ${SAVE_DENIED.zh}`,
  `  - In English: ${SAVE_DENIED.en}`,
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

async function resolveMailConnectorStatus(): Promise<ConnectorStatus | undefined> {
  try {
    const connector = getConnectorRegistry().get(MAIL_CONNECTOR_ID);
    if (!connector) return undefined;
    const cached = connector.getCachedStatus?.();
    if (cached && cached.readiness !== 'unchecked') return cached;
    // Cold-start unchecked state: run passive non-prompting status check so macOS Automation denial
    // or non-darwin unavailability is detected before we treat the connector as available.
    return await connector.getStatus();
  } catch {
    return undefined;
  }
}

function isMailConnectorReady(status: ConnectorStatus | undefined): boolean {
  if (!status) return false;
  // Matches workbenchTurnContext.ts:getConnectorTurnScopeStatus & nativeConnectorIntent.ts:
  // - connector must be registered and return a valid status (missing/errored fails closed)
  // - readiness === 'ready' requires connected === true
  // - readiness === 'unchecked' means enabled in settings and awaiting on-demand probe after restart
  //   (passive getStatus() already ran above and ruled out 'denied' -> 'failed' and non-darwin -> 'unavailable')
  // - failed, unavailable, or disconnected without readiness all return false
  return status.readiness
    ? status.readiness === 'unchecked' || (status.connected && status.readiness === 'ready')
    : status.connected;
}

function roleLacksMailAndConnectorEnabled(
  roleTools: readonly string[] | undefined,
  enabledNative: readonly string[],
): boolean {
  if (!roleTools?.length) return false;
  if (roleTools.some((tool) => tool === 'mail' || tool === 'mail_draft')) return false;
  return enabledNative.includes(MAIL_CONNECTOR_ID);
}

/**
 * Returns a turn-system-context block when the mailbox connector is enabled
 * globally and ready/available in ConnectorRegistry while the active role
 * declares a tool list without mail / mail_draft.
 */
export async function buildRoleMailPermissionContext(input: {
  roleId: string;
  roleTools: readonly string[] | undefined;
  source: RoleMailPermissionSource;
}): Promise<string | null> {
  const enabledNative = readEnabledNativeConnectors();
  if (!roleLacksMailAndConnectorEnabled(input.roleTools, enabledNative)) {
    return null;
  }
  const mailStatus = await resolveMailConnectorStatus();
  if (!isMailConnectorReady(mailStatus)) {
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
export async function buildSaveDraftRoleMailPermissionContext(
  prompt: string,
  roleId: string | undefined,
  source: Exclude<RoleMailPermissionSource, 'cron'>,
): Promise<string | null> {
  if (!roleId || !isMorningBriefSaveDraftReply(prompt)) return null;
  const role = resolveAgent(roleId);
  if (!role) return null;
  const block = await buildRoleMailPermissionContext({
    roleId,
    roleTools: role.tools,
    source,
  });
  if (!block) return null;
  return [
    block,
    '<morning_brief_save_draft>',
    'Mail permission is required even when the brief has zero drafts or the requested number is out of range.',
    'Do not inspect or count drafts, call tools, or add explanations. Reply verbatim with only this sentence:',
    SAVE_DENIED[detectMessageLanguage(prompt) ?? 'zh'],
    '</morning_brief_save_draft>',
  ].join('\n');
}

// The generic save rules ask for a draft count when N is out of range.
// Replace them on both model surfaces so they cannot compete with the denial.
export function applySaveDraftRoleMailPermission(rules: string[], denial: string | null): string[] {
  if (!denial) return rules;
  return [...rules.filter(rule => !rule.startsWith('<morning_brief_save_draft>')), denial];
}

/**
 * Appends the role mail-permission context block to desktop envelope run options
 * on a save-draft turn when the role lacks mail permission while mail is connected.
 */
export async function withSaveDraftRoleMailPermissionContext<
  T extends { turnSystemContext?: string[] } = AppServiceRunOptions,
>(
  options: T | undefined,
  prompt: string,
  roleId: string | undefined,
): Promise<T | undefined> {
  const block = await buildSaveDraftRoleMailPermissionContext(prompt, roleId, 'envelope-save-draft');
  if (!block) return options;
  return {
    ...(options ?? ({} as T)),
    turnSystemContext: applySaveDraftRoleMailPermission(options?.turnSystemContext ?? [], block),
  };
}
