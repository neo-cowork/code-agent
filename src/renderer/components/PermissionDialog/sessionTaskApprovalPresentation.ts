import { redactCredentialText } from '@shared/security/secretPatterns';
import type { Language } from '../../i18n';
import { sessionTaskApproval } from '../../i18n/sessionTaskApproval';
import type { PermissionRequest } from './types';

const tools = new Map([
  ['task_create', 'create'], ['task_get', 'get'], ['task_list', 'list'], ['task_update', 'update'],
]);

export function describeSessionTaskApproval({ tool, details }: PermissionRequest, language: Language) {
  const copy = sessionTaskApproval[language];
  const action = tool === 'TaskManager' ? details.action : tools.get(tool);
  if (!action || !Object.hasOwn(copy.actions, action)) return;
  const verb = action === 'update' && details.status === 'deleted' ? 'delete' : action;
  const items = (action === 'patch' || action === 'replace') && Array.isArray(details.tasks)
    ? details.tasks : [details];
  const changes = items.map((value: unknown) => {
    if (!value || typeof value !== 'object') return '';
    const item = value as Record<string, unknown>;
    const name = item.subject || item.title || (value !== details && item.content);
    const state = item.status;
    return [
      typeof name === 'string' && name.trim() ? copy.quote(redactCredentialText(name.trim())) : '',
      verb !== 'delete' && typeof state === 'string' && Object.hasOwn(copy.states, state)
        ? copy.states[state as keyof typeof copy.states] : '',
    ].filter(Boolean).join(' → ');
  }).filter(Boolean);
  const title = [copy.actions[verb as keyof typeof copy.actions], ...changes].join(' · ');
  return { title, question: copy.question(title) };
}
