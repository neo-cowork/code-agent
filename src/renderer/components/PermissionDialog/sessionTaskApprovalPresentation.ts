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
  const taskRows: Array<{ label: string; value: string }> = [];
  const lookup = (id: string) => redactCredentialText(details.taskTitles?.get(id)?.trim() || copy.unknown);
  const changes = items.map((value: unknown) => {
    if (!value || typeof value !== 'object') return '';
    const item = value as Record<string, unknown>;
    const name = item.subject || item.title || (value !== details && item.content);
    const id = item.taskId ?? item.id;
    const existing = typeof id === 'string' && id ? lookup(id) : '';
    const proposed = typeof name === 'string' ? redactCredentialText(name.trim()) : '';
    const subject = proposed || existing;
    for (const [key, field] of Object.entries(copy.fields)) {
      const raw = item[key];
      const label = items.length > 1 && subject ? subject + ' · ' + field : field;
      if (Array.isArray(raw)) {
        const values = raw.filter((entry): entry is string => typeof entry === 'string').map(lookup);
        if (values.length) taskRows.push({ label, value: values.join(', ') });
      } else if (typeof raw === 'string' && raw.trim()) {
        const text = key === 'parentTaskId' ? lookup(raw) : key === 'owner'
          ? details.memberNames?.get(raw) ?? (raw.startsWith('swarm-agent.') ? copy.unknownOwner : raw) : raw;
        taskRows.push({ label, value: redactCredentialText(text) });
      }
    }
    const state = item.status;
    return [
      existing && existing !== proposed && (!proposed || existing !== copy.unknown) ? copy.quote(existing) : '',
      proposed ? copy.quote(proposed) : '',
      verb !== 'delete' && typeof state === 'string' && Object.hasOwn(copy.states, state)
        ? copy.states[state as keyof typeof copy.states] : '',
    ].filter(Boolean).join(' → ');
  }).filter(Boolean);
  const title = [copy.actions[verb as keyof typeof copy.actions], ...changes].join(' · ');
  return { taskRows, title, question: copy.question(title) };
}
