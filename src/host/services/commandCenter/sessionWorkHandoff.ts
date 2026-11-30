// 后台交接（session-work）和规划任务卡（session_tasks）的共用口。
// 派活时把对得上的任务卡绑到这一份后台活上；这份活进入终态时收口任务卡。
// 同一会话里同一份产物还在做（跑着或排着）时，不再另开一份。
import { delegatedPlanText } from './delegationGuidance';
import { listTasks, updateTask } from '../planning/taskStore';
import { isClosedTaskStatus, type SessionTask } from '../../../shared/contract/planning';
import { makeEvidenceRef } from '../../../shared/contract/evidence';

export interface SessionWorkHandoff {
  id: string;
  sessionId: string;
  title: string;
  prompt: string;
  status: string;
  submissionKey: string;
  summary?: string;
  detail?: string;
}

const OPEN_HANDOFF_STATUSES = new Set(['running', 'queued']);
const FILE_PATTERN_SOURCE = String.raw`([^\s/\\"'「」]+?\.(?:pptx|ppt|docx|pdf|html|htm|md|csv|xlsx|xls|txt))`;
const OUTPUT_KIND_BY_EXT: Record<string, string> = {
  pptx: 'pptx',
  ppt: 'pptx',
  docx: 'docx',
  pdf: 'pdf',
  html: 'html',
  htm: 'html',
  md: 'md',
};

interface DeliverableFingerprint {
  title: string;
  outputBasenames: Set<string>;
  fileBasenames: Set<string>;
  outputKinds: Set<string>;
}

function normalizedTitle(title: string): string {
  return title.replace(/\s+/g, '').toLocaleLowerCase();
}

function titlesMatch(left: string, right: string): boolean {
  const a = normalizedTitle(left);
  const b = normalizedTitle(right);
  if (a.length < 4 || b.length < 4) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function titleFragments(title: string): string[] {
  return normalizedTitle(title).match(/[\p{Script=Han}]{4,}|[a-z0-9]{4,}/gu) ?? [];
}

function sharesTitleFragment(left: string, right: string): boolean {
  const rightParts = titleFragments(right);
  if (rightParts.length === 0) return false;
  return titleFragments(left).some((part) => rightParts.some((other) => (
    part === other || part.includes(other) || other.includes(part)
  )));
}

function fingerprint(title: string, body: string): DeliverableFingerprint {
  const outputBasenames = new Set<string>();
  const fileBasenames = new Set<string>();
  const outputKinds = new Set<string>();
  const text = `${title}\n${body}`;
  for (const match of text.matchAll(new RegExp(FILE_PATTERN_SOURCE, 'gi'))) {
    const basename = match[1].toLocaleLowerCase();
    fileBasenames.add(basename);
    const extension = basename.slice(basename.lastIndexOf('.') + 1);
    const kind = OUTPUT_KIND_BY_EXT[extension];
    if (!kind) continue;
    outputBasenames.add(basename);
    outputKinds.add(kind);
  }
  if (/(?:pptx|ppt|幻灯)/i.test(text)) outputKinds.add('pptx');
  return { title, outputBasenames, fileBasenames, outputKinds };
}

function setsShare<T>(left: Set<T>, right: Set<T>): boolean {
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

/** 同一份要交出去的东西：同名产物，或同一种产物且（同一份文件或标题对得上）。 */
function sameDeliverable(left: DeliverableFingerprint, right: DeliverableFingerprint): boolean {
  if (titlesMatch(left.title, right.title)) return true;
  if (setsShare(left.outputBasenames, right.outputBasenames)) return true;
  if (!setsShare(left.outputKinds, right.outputKinds)) return false;
  return setsShare(left.fileBasenames, right.fileBasenames)
    || sharesTitleFragment(left.title, right.title);
}

function handoffFingerprint(handoff: Pick<SessionWorkHandoff, 'title' | 'prompt'>): DeliverableFingerprint {
  return fingerprint(handoff.title, delegatedPlanText(handoff.prompt));
}

export function findRunningSameDeliverable<T extends SessionWorkHandoff>(
  tasks: readonly T[],
  input: Pick<SessionWorkHandoff, 'title' | 'prompt' | 'submissionKey'>,
): T | undefined {
  const wanted = handoffFingerprint(input);
  for (const task of tasks) {
    if (!OPEN_HANDOFF_STATUSES.has(task.status)) continue;
    if (task.submissionKey === input.submissionKey) continue;
    if (sameDeliverable(wanted, handoffFingerprint(task))) return task;
  }
  return undefined;
}

function isDesktopDerived(task: SessionTask): boolean {
  return task.metadata.source === 'desktop_activity'
    && task.metadata.sourceKind === 'activity_todo_candidate';
}

function planningTaskBelongsToHandoff(task: SessionTask, handoff: SessionWorkHandoff): boolean {
  if (isDesktopDerived(task) || isClosedTaskStatus(task.status)) return false;
  const bound = task.metadata.sessionWorkTaskId;
  if (typeof bound === 'string' && bound.length > 0 && bound !== handoff.id) return false;
  if (bound === handoff.id) return true;
  if (titlesMatch(task.subject, handoff.title)) return true;
  return sameDeliverable(
    fingerprint(task.subject, task.description),
    handoffFingerprint(handoff),
  );
}

export function linkPlanningTasksToHandoff(sessionId: string, handoff: SessionWorkHandoff): void {
  for (const task of listTasks(sessionId)) {
    if (!planningTaskBelongsToHandoff(task, handoff)) continue;
    if (task.metadata.sessionWorkTaskId === handoff.id) continue;
    updateTask(sessionId, task.id, {
      metadata: { sessionWorkTaskId: handoff.id },
    });
  }
}

function planningStatusForHandoff(status: string): 'completed' | 'failed' | 'cancelled' | undefined {
  if (status === 'completed' || status === 'failed' || status === 'cancelled') return status;
  return undefined;
}

export function closePlanningTasksForHandoff(handoff: SessionWorkHandoff): void {
  const nextStatus = planningStatusForHandoff(handoff.status);
  if (!nextStatus) return;
  for (const task of listTasks(handoff.sessionId)) {
    if (isDesktopDerived(task) || isClosedTaskStatus(task.status)) continue;
    if (task.metadata.sessionWorkTaskId !== handoff.id) continue;
    if (nextStatus === 'completed') {
      updateTask(handoff.sessionId, task.id, {
        status: 'completed',
        evidenceRefs: [makeEvidenceRef({
          kind: 'tool',
          source: 'handoff',
          ref: task.subject,
        })],
        metadata: { sessionWorkOutcome: 'completed' },
        statusSummary: handoff.summary,
      });
      continue;
    }
    updateTask(handoff.sessionId, task.id, {
      status: nextStatus,
      metadata: { sessionWorkOutcome: nextStatus },
      statusSummary: handoff.detail ?? handoff.summary,
    });
  }
}
