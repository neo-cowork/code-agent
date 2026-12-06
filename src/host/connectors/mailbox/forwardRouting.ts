// Which expert a forwarded mail goes to (N-CONNECTOR-AGENTMAIL-FORWARD-TASK).
// "@<name>" in the subject names an existing expert by id, display name or English
// name (case-insensitive). No @name, or one that names nobody, goes to the default
// expert; an unset or deleted default means plain Neo. Deterministic: no model call.

import { localizeBuiltinRole } from '../../../shared/localizeBuiltinRole';

export interface ForwardRole {
  roleId: string;
  /** Lower-case names the subject may use for this expert. */
  names: string[];
  /**
   * Whether a run as this expert can mail a result back: its declared tools (which cap a role run's
   * tool face) include mail_send or declare nothing, and its own "no external sending" boundary is off.
   */
  canSendMail: boolean;
}

export type ForwardRouteReason = 'mention' | 'default' | 'unknown-name';

interface ForwardRoute {
  roleId?: string;
  reason: ForwardRouteReason;
  /** The @name that matched no expert (reason unknown-name). */
  unknownName?: string;
  /** Subject without the @name; '' when nothing else is left. */
  title: string;
}

const MENTION_PATTERN = /(^|\s)@([^\s@]+)/g;
/** ASCII and full-width closing punctuation typed right after a name (`@Ada,` / `@Ada\uFF0C`). */
const TRAILING_PUNCTUATION = /[,.;:!?)\]"'\u3001\u3002\u3011\u201C\u201D\u2018\u2019\uFF01\uFF09\uFF0C\uFF1A\uFF1B\uFF1F]+$/u;
const MAX_NAME_CHARS = 40;
const MAIL_SEND_TOOL = 'mail_send';

/** Loaded on use: the mail poller should not pull the role stack into its module graph. */
export async function listForwardRoles(): Promise<ForwardRole[]> {
  const [{ listAllAgents }, { listPersistentRoles }, { getBuiltinRoleVisual }, { isExternalSendingBlockedForRole }] = await Promise.all([
    import('../../agent/agentRegistry'),
    import('../../services/roleAssets/roleAssetService'),
    import('../../services/roleAssets/builtinRoles'),
    import('../../services/roleAssets/rolePersonalization'),
  ]);
  const agents = new Map(listAllAgents().map((agent) => [agent.id, agent]));
  return (await listPersistentRoles()).map((roleId) => {
    const agent = agents.get(roleId);
    const displayName = agent?.displayName ?? getBuiltinRoleVisual(roleId)?.displayName;
    const english = localizeBuiltinRole(roleId, { name: displayName ?? roleId }, 'en').name;
    const names = [roleId, displayName, agent?.name, english]
      .map((name) => name?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name));
    const declared = agent?.tools ?? [];
    const canSendMail = (declared.length === 0 || declared.includes(MAIL_SEND_TOOL)) && !isExternalSendingBlockedForRole(roleId);
    return { roleId, names: [...new Set(names)], canSendMail };
  });
}

function subjectWithout(subject: string, start: number, length: number): string {
  return `${subject.slice(0, start)} ${subject.slice(start + length)}`.replace(/\s+/g, ' ').trim();
}

export function routeForwardedMail(
  subject: string,
  roles: readonly ForwardRole[],
  defaultRoleId: string | null,
): ForwardRoute {
  const fallback = defaultRoleId && roles.some((role) => role.roleId === defaultRoleId) ? defaultRoleId : undefined;
  let firstUnknown: { name: string; start: number; length: number } | undefined;
  for (const match of subject.matchAll(MENTION_PATTERN)) {
    const name = match[2].replace(TRAILING_PUNCTUATION, '');
    if (!name) continue;
    const start = (match.index ?? 0) + match[1].length;
    // The punctuation typed right after the name goes with it (`@Ada, review` → `review`).
    const length = 1 + match[2].length;
    const role = roles.find((candidate) => candidate.names.includes(name.toLowerCase()));
    if (role) return { roleId: role.roleId, reason: 'mention', title: subjectWithout(subject, start, length) };
    firstUnknown ??= { name: name.slice(0, MAX_NAME_CHARS), start, length };
  }
  if (firstUnknown) {
    return {
      ...(fallback ? { roleId: fallback } : {}),
      reason: 'unknown-name',
      unknownName: firstUnknown.name,
      title: subjectWithout(subject, firstUnknown.start, firstUnknown.length),
    };
  }
  return { ...(fallback ? { roleId: fallback } : {}), reason: 'default', title: subject.replace(/\s+/g, ' ').trim() };
}
