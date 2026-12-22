import type { TodoItem } from '@shared/contract';
import type { Translations } from '../../hooks/useI18n';
import type { PermissionRequest } from './types';

const SESSION_TASK_TOOLS = new Set([
  'task_create',
  'task_update',
  'task_delete',
  'taskmanager',
  'task_manager',
  'todowrite',
  'todo_write',
]);

export function isSessionTaskApproval(request: PermissionRequest): boolean {
  return SESSION_TASK_TOOLS.has(request.tool.trim().toLowerCase());
}

interface ParsedTaskApprovalFields {
  action: 'create' | 'update' | 'other';
  taskId?: string;
  subject?: string;
  description?: string;
  status?: string;
}

function normalizeStatusKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase();
  if (key === 'in_progress' || key === 'in-progress' || key === 'running') return 'in_progress';
  if (key === 'pending' || key === 'todo' || key === 'queued') return 'pending';
  if (key === 'completed' || key === 'done') return 'completed';
  if (key === 'cancelled' || key === 'canceled') return 'cancelled';
  if (key === 'blocked') return 'blocked';
  return undefined;
}

function parseTaskFields(request: PermissionRequest): ParsedTaskApprovalFields {
  const lowerTool = request.tool.trim().toLowerCase();
  const rawDetails = request.details as Record<string, unknown>;
  const rawArgs = request.rawArgs ?? {};
  const actionStr = String(rawArgs.action ?? rawDetails.action ?? '').trim().toLowerCase();

  let action: 'create' | 'update' | 'other' = 'other';
  if (lowerTool === 'task_create' || actionStr === 'create') action = 'create';
  else if (lowerTool === 'task_update' || actionStr === 'update') action = 'update';

  let taskId = typeof rawArgs.taskId === 'string' || typeof rawArgs.taskId === 'number'
    ? String(rawArgs.taskId).trim()
    : typeof rawDetails.taskId === 'string' || typeof rawDetails.taskId === 'number'
      ? String(rawDetails.taskId).trim()
      : undefined;
  let subject = typeof rawArgs.subject === 'string'
    ? rawArgs.subject.trim()
    : typeof rawDetails.subject === 'string'
      ? rawDetails.subject.trim()
      : typeof rawArgs.title === 'string'
        ? rawArgs.title.trim()
        : typeof rawDetails.title === 'string'
          ? rawDetails.title.trim()
          : undefined;
  let description = typeof rawArgs.description === 'string'
    ? rawArgs.description.trim()
    : typeof rawDetails.description === 'string'
      ? rawDetails.description.trim()
      : undefined;
  let status = typeof rawArgs.status === 'string'
    ? rawArgs.status.trim()
    : typeof rawDetails.status === 'string'
      ? rawDetails.status.trim()
      : undefined;

  // 兼容仅下发通用 preview.diff 的旧形状（如 "详情: in_progress\n详情: 2" 或 "status: in_progress\ntaskId: 2"）
  const diff = request.details.preview?.diff;
  if (diff) {
    for (const rawLine of diff.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (!line) continue;
      const sep = line.indexOf(':') >= 0 ? line.indexOf(':') : line.indexOf('：');
      if (sep < 0) continue;
      const key = line.slice(0, sep).trim().toLowerCase();
      const val = line.slice(sep + 1).trim();
      if (!val) continue;
      if (!status && (key === 'status' || key === '状态' || normalizeStatusKey(val))) {
        if (normalizeStatusKey(val)) {
          status = val;
          continue;
        }
      }
      if (!taskId && (key === 'taskid' || key === 'task_id' || key === 'id' || ((key === '详情' || key === 'detail') && /^\d+$/u.test(val)))) {
        taskId = val;
        continue;
      }
      if (!subject && (key === 'subject' || key === 'title' || key === '标题' || key === '事项')) {
        subject = val;
        continue;
      }
      if (!description && (key === 'description' || key === '说明' || key === '内容')) {
        description = val;
      }
    }
  }

  return { action, taskId, subject, description, status };
}

function resolveTaskTitleFromList(
  taskId: string | undefined,
  todos: readonly TodoItem[] | undefined,
  sessionTasks: readonly { id?: string; subject?: string; title?: string }[] | undefined,
): string | undefined {
  if (!taskId) return undefined;
  if (sessionTasks && sessionTasks.length > 0) {
    const byId = sessionTasks.find((item) => String(item.id ?? '') === taskId);
    const title = byId?.subject?.trim() || byId?.title?.trim();
    if (title) return title;
  }
  if (todos && todos.length > 0) {
    const num = Number(taskId);
    if (Number.isInteger(num) && num >= 1 && num <= todos.length) {
      const content = todos[num - 1]?.content?.trim();
      if (content) return content;
    }
  }
  return undefined;
}

export function localizeTaskStatusLabel(
  rawStatus: string | undefined,
  t: Translations,
): string | undefined {
  const key = normalizeStatusKey(rawStatus);
  if (!key) return rawStatus?.trim() || undefined;
  const copy = t.decisionCard.permission.sessionTask;
  switch (key) {
    case 'in_progress':
      return copy.statusInProgress;
    case 'pending':
      return copy.statusPending;
    case 'completed':
      return copy.statusCompleted;
    case 'cancelled':
      return copy.statusCancelled;
    case 'blocked':
      return copy.statusBlocked;
    default:
      return rawStatus?.trim() || undefined;
  }
}

export function describeSessionTaskApproval(
  request: PermissionRequest,
  t: Translations,
  context?: {
    todos?: readonly TodoItem[];
    sessionTasks?: readonly { id?: string; subject?: string; title?: string }[];
  },
): { title: string; question: string; consequence: string | undefined } {
  const copy = t.decisionCard.permission.sessionTask;
  const fields = parseTaskFields(request);
  const resolvedSubject = fields.subject || resolveTaskTitleFromList(fields.taskId, context?.todos, context?.sessionTasks);
  const statusLabel = localizeTaskStatusLabel(fields.status, t);

  if (fields.action === 'create') {
    const question = resolvedSubject
      ? copy.questionCreateNamed.replace('{subject}', resolvedSubject)
      : copy.questionCreate;
    return { title: copy.titleCreate, question, consequence: copy.consequence };
  }

  if (fields.action === 'update') {
    const targetLabel = resolvedSubject
      ? resolvedSubject
      : fields.taskId
        ? copy.taskNumberFallback.replace('{id}', fields.taskId)
        : undefined;
    const question = targetLabel && statusLabel
      ? copy.questionUpdateNamedWithStatus.replace('{target}', targetLabel).replace('{status}', statusLabel)
      : targetLabel
        ? copy.questionUpdateNamed.replace('{target}', targetLabel)
        : statusLabel
          ? copy.questionUpdateWithStatus.replace('{status}', statusLabel)
          : copy.questionUpdate;
    return { title: copy.titleUpdate, question, consequence: copy.consequence };
  }

  return { title: copy.titleGeneric, question: copy.questionGeneric, consequence: copy.consequence };
}

export function sessionTaskDetailRows(
  request: PermissionRequest,
  t: Translations,
  context?: {
    todos?: readonly TodoItem[];
    sessionTasks?: readonly { id?: string; subject?: string; title?: string }[];
  },
): Array<{ label: string; value: string }> {
  const copy = t.decisionCard.permission.sessionTask;
  const fields = parseTaskFields(request);
  const resolvedSubject = fields.subject || resolveTaskTitleFromList(fields.taskId, context?.todos, context?.sessionTasks);
  const statusLabel = localizeTaskStatusLabel(fields.status, t);
  const rows: Array<{ label: string; value: string }> = [];

  if (resolvedSubject) {
    const value = fields.taskId && !fields.subject
      ? `${copy.taskNumberFallback.replace('{id}', fields.taskId)} · ${resolvedSubject}`
      : resolvedSubject;
    rows.push({ label: copy.labelItem, value });
  } else if (fields.taskId) {
    rows.push({ label: copy.labelItem, value: copy.taskNumberFallback.replace('{id}', fields.taskId) });
  }

  if (statusLabel) {
    rows.push({ label: copy.labelStatus, value: statusLabel });
  }

  if (fields.description && fields.description !== resolvedSubject) {
    rows.push({ label: copy.labelDescription, value: fields.description });
  }

  return rows;
}
