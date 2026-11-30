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
const OUTPUT_EXTENSIONS = new Set(['pptx', 'ppt', 'docx', 'pdf', 'html', 'htm', 'md']);

interface DeliverableFingerprint {
  title: string;
  outputBasenames: Set<string>;
}

function normalizedTitle(title: string): string {
  return title.replace(/\s+/g, '').toLocaleLowerCase();
}

function titlesMatch(left: string, right: string): boolean {
  const a = normalizedTitle(left);
  const b = normalizedTitle(right);
  if (a.length < 4 || b.length < 4) return false;
  return a === b;
}

function fingerprint(title: string, body: string): DeliverableFingerprint {
  const outputBasenames = new Set<string>();
  const text = `${title}\n${body}`;
  for (const match of text.matchAll(new RegExp(FILE_PATTERN_SOURCE, 'gi'))) {
    const basename = match[1].toLocaleLowerCase();
    const extension = basename.slice(basename.lastIndexOf('.') + 1);
    if (!OUTPUT_EXTENSIONS.has(extension)) continue;
    outputBasenames.add(basename);
  }
  return { title, outputBasenames };
}

function setsShare<T>(left: Set<T>, right: Set<T>): boolean {
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

/** 同一份要交出去的东西：标题完全相同，或输出文件名相同。同一份源文件、同一种产物、标题里的片段不算同一份。 */
function sameDeliverable(left: DeliverableFingerprint, right: DeliverableFingerprint): boolean {
  if (titlesMatch(left.title, right.title)) return true;
  return setsShare(left.outputBasenames, right.outputBasenames);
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
