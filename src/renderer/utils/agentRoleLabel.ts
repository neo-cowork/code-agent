import type { Task } from '@shared/contract/backgroundTask';
import { isForeignBackgroundTaskTitle, resolveBackgroundTaskTitle } from '@shared/backgroundTaskTitle';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import type { AgentTreeNode } from '@shared/contract/agentTree';
import { languages, type Translations } from '../i18n';
import { useAppStore } from '../stores/appStore';
import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { parseScopedSwarmAgentId } from '@shared/contract/swarm';

/** Resolve at render time so persisted sessions keep their original role ids. */
export function agentRoleLabel(
  role: string,
  labels: Translations['agentRoleLabels'] = (languages[useAppStore.getState().language] ?? languages.zh).agentRoleLabels,
): string {
  const name = role.trim();
  if (Object.hasOwn(labels.roles, name)) return labels.roles[name as keyof typeof labels.roles];
  if (/\p{Script=Han}/u.test(name)) return localizeBuiltinRole(name, { name }, labels === languages.en.agentRoleLabels ? 'en' : 'zh').name;
  return labels.assistant;
}

/** A member nobody named is stored under its role id. Its public name, numbered as on the team panel. */
export function unnamedMemberLabel(memberId: string, stored: string, { roles }: Translations['agentRoleLabels']): string | undefined {
  const role = stored.replace(/-\d+$/, '');
  if (!Object.hasOwn(roles, role)) return undefined;
  const position = parseScopedSwarmAgentId(memberId)?.localAgentId.match(/_(\d+)$/)?.[1];
  return roles[role as keyof typeof roles] + (position ? ` ${Number(position) + 1}` : '');
}

export function spawnLabel(name: unknown, role: unknown, labels: Translations['agentRoleLabels']): string {
  const given = typeof name === 'string' ? name.trim() : '';
  if (given && !isForeignBackgroundTaskTitle(given, labels === languages.en.agentRoleLabels ? 'en' : 'zh')) return given;
  return typeof role === 'string' && role.trim() ? agentRoleLabel(role, labels) : '';
}

export function agentNodeLabel(
  node: Pick<AgentTreeNode, 'role' | 'displayName' | 'background' | 'explicitName'>,
  labels: Translations['agentRoleLabels'] = (languages[useAppStore.getState().language] ?? languages.zh).agentRoleLabels,
): string {
  // With no provenance, keep only the readable Han names the previous renderer
  // supported. Execution defaults like Explorer and generated role ids are not task names.
  const stored = node.displayName?.trim();
  const legacyName = stored && /\p{Script=Han}/u.test(stored) && !stored.startsWith(`${node.role}-`)
    ? stored : undefined;
  const name = node.explicitName === undefined ? legacyName : node.explicitName;
  return spawnLabel(name, node.role, labels) || labels.assistant;
}

function hasUserTitle(task: Partial<Pick<Task, 'source' | 'metadata'>>): boolean {
  return task.source === 'session_command_center' && task.metadata?.titleFromUser === true;
}

/** Model-generated background titles may be in the other language than the UI. */
export function backgroundTaskLabel(task: { source?: Task['source']; title: string; status?: string; command?: string; metadata?: Task['metadata'] }, t: Translations): string {
  const shell = task.source === 'shell' || task.source === 'pty';
  const fallback = shell
    ? t.agentRoleLabels.backgroundCommand
    : t.agentRoleLabels.roles.background;
  const locale = t === languages.en ? 'en' : 'zh';
  if (hasUserTitle(task)) return task.title;
  const label = humanizeInternalText(resolveBackgroundTaskTitle(task, locale, fallback), locale).text;
  if (task.status !== 'failed' || (!shell && task.source !== 'delegate_task' && task.source !== 'session_command_center')) return label;
  if (/^(?:AppleScript|osascript)$/i.test(label.trim())) return fallback;
  const scriptName = locale === 'zh' ? / *\b(?:AppleScript|osascript)\b */gi : /\b(?:AppleScript|osascript)\b/gi;
  return label.replace(scriptName, t.agentRoleLabels.backgroundScript);
}

/**
 * 同一会话里多个后台任务都折叠成同一个兜底名时编号（助手 1 / 助手 2）。
 * 序号按「该会话账本全集」的 createdAt、id 排序，不依赖调用方各自筛过的子集，
 * 这样任务栏、成员列表、回放摘要里同一个任务永远是同一个名字。
 */
export function backgroundTaskLabels(
  tasks: Array<Pick<Task, 'id' | 'sessionId' | 'source' | 'title' | 'createdAt' | 'command' | 'metadata'> & { status?: Task['status'] }>,
  t: Translations,
): Map<string, string> {
  const locale = t === languages.en ? 'en' : 'zh';
  const labels = new Map(tasks.map((task) => {
    const shell = task.source === 'shell' || task.source === 'pty';
    const shortName = typeof task.metadata?.shortName === 'string' ? task.metadata.shortName.trim() : '';
    const title = !shell && !hasUserTitle(task) && shortName && !isForeignBackgroundTaskTitle(shortName, locale) ? shortName : task.title;
    return [task.id, backgroundTaskLabel({ ...task, title }, t)] as const;
  }));
  const folded = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const label = labels.get(task.id);
    if (label !== t.agentRoleLabels.roles.background
      && (label !== t.agentRoleLabels.backgroundCommand || label === task.title)) continue;
    const key = JSON.stringify([task.sessionId ?? '', label]);
    const group = folded.get(key) ?? [];
    group.push(task);
    folded.set(key, group);
  }
  for (const group of folded.values()) {
    if (group.length < 2) continue;
    const fallback = labels.get(group[0].id);
    group.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .forEach((task, index) => labels.set(task.id, `${fallback} ${index + 1}`));
  }
  return labels;
}
