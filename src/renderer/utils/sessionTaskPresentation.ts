import type { Translations } from '../i18n';
import { getBackgroundTaskToolLabel } from './toolHumanLabel';

type SessionTaskOutcome = 'accepted' | 'queued' | 'reused' | 'status';
type SessionTaskStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';

interface SessionTaskItem {
  shortName: string;
  status: SessionTaskStatus;
  desktopVerification?: 'unverified';
  commandTimedOut?: true;
  awaitingApproval?: true;
  delivered?: true;
  partial?: true;
  detail?: string;
}

const OUTCOMES = new Set<SessionTaskOutcome>(['accepted', 'queued', 'reused', 'status']);
const STATUSES = new Set<SessionTaskStatus>(['queued', 'running', 'cancelling', 'completed', 'failed', 'cancelled']);

export function readSessionTask(metadata: Record<string, unknown> | undefined): {
  outcome: SessionTaskOutcome;
  tasks: SessionTaskItem[];
} | null {
  const value = metadata?.sessionTask;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as { outcome?: unknown; tasks?: unknown };
  if (typeof candidate.outcome !== 'string' || !OUTCOMES.has(candidate.outcome as SessionTaskOutcome)) return null;
  if (!Array.isArray(candidate.tasks) || candidate.tasks.length === 0) return null;

  const tasks: SessionTaskItem[] = [];
  for (const item of candidate.tasks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const task = item as Partial<Record<keyof SessionTaskItem, unknown>>;
    if (
      typeof task.shortName !== 'string'
      || !task.shortName.trim()
      || typeof task.status !== 'string'
      || !STATUSES.has(task.status as SessionTaskStatus)
      || (task.detail !== undefined && typeof task.detail !== 'string')
    ) return null;
    tasks.push({
      shortName: task.shortName,
      status: task.status as SessionTaskStatus,
      ...(task.awaitingApproval === true ? { awaitingApproval: true as const } : {}),
      ...(task.delivered === true ? { delivered: true as const } : {}),
      ...(task.partial === true ? { partial: true as const } : {}),
      ...(task.commandTimedOut === true ? { commandTimedOut: true as const } : {}),
      ...(task.desktopVerification === 'unverified' ? { desktopVerification: 'unverified' as const } : {}),
      ...(task.detail ? { detail: task.detail } : {}),
    });
  }
  return { outcome: candidate.outcome as SessionTaskOutcome, tasks };
}

function fill(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replace(`{${key}}`, value),
    template,
  );
}

// task_status 的子代理行带「（Agent ID: x）」供模型调用 collect_agent 等；用户卡片不展示。
const AGENT_ID_SUFFIX = /\s*[（(]Agent ID:[^）)]*[）)]/g;

export function formatSessionTaskOutput(
  metadata: Record<string, unknown> | undefined,
  rawOutput: string,
  t: Translations,
): string {
  return formatStructuredSessionTaskOutput(metadata, rawOutput.replace(AGENT_ID_SUFFIX, ''), t).replace(AGENT_ID_SUFFIX, '');
}

function formatStructuredSessionTaskOutput(
  metadata: Record<string, unknown> | undefined,
  rawOutput: string,
  t: Translations,
): string {
  const sessionTask = readSessionTask(metadata);
  if (!sessionTask) return rawOutput;
  const copy = t.sessionTaskPresentation;
  const replacement = metadata?.sessionTaskReplacement as { shortName?: unknown; stopped?: unknown } | undefined;
  const prefix = replacement && typeof replacement.shortName === 'string' && typeof replacement.stopped === 'boolean'
    ? fill(replacement.stopped ? copy.replaced : copy.stopping, { name: replacement.shortName })
    : '';
  const first = sessionTask.tasks[0];
  const status = (task: SessionTaskItem): string => {
    const result = task.awaitingApproval ? copy.awaitingApproval : task.partial ? copy.partial
      : task.delivered || task.status === 'failed' || task.status === 'cancelled' ? copy.status[task.status]
        : task.status === 'completed' ? copy.helperFinished
          : sessionTask.outcome === 'reused' && task.status === 'running' ? copy.helperFinishing : '';
    const label = task.commandTimedOut ? [result, copy.commandTimedOut].filter(Boolean).join(' · ') : copy.status[task.status];
    if (!task.desktopVerification) return label;
    // A failure elsewhere stays visible next to the unconfirmed desktop change.
    return task.status === 'completed' ? copy.unverified : `${label} · ${copy.unverified}`;
  };
  const detailText = (detail: string): string => {
    let text = detail;
    const roots = metadata?.sessionTaskWorkspaceRoots;
    if (Array.isArray(roots)) {
      for (const root of roots) {
        if (typeof root !== 'string' || !root.trim()) continue;
        const base = root.replace(/[\\/]+$/, '');
        for (const prefix of [`${base}/`, `${base}\\`]) text = text.split(prefix).join('');
      }
    }
    return text.replace(/\b(Read|Write|Edit|Glob|Grep)\b/g, (toolName) => getBackgroundTaskToolLabel({
      toolName, labels: t.receiptPresentation.humanToolLabels,
    }));
  };

  if (sessionTask.outcome === 'accepted' || sessionTask.outcome === 'queued') {
    return prefix + fill(copy[sessionTask.outcome], { name: first.shortName });
  }
  if (sessionTask.outcome === 'reused') {
    return prefix + fill(copy.reused, { name: first.shortName, status: status(first) });
  }
  return sessionTask.tasks.map((task) => fill(copy.statusLine, {
    name: task.shortName,
    status: status(task),
    detail: !task.commandTimedOut && task.detail ? fill(copy.detail, { detail: detailText(task.detail) }) : '',
  })).join('\n');
}
