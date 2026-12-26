// 后台交接（session-work）和规划任务卡（session_tasks）的共用口。
// 派活时把对得上的任务卡绑到这一份后台活上；这份活进入终态时收口任务卡。
// 同一会话里同一份产物还在做（跑着或排着）时，不再另开一份。
import { lstatSync } from 'node:fs';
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
  pendingDraftPath?: string;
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

/** ppt/pptx 几乎总是要交出去的文件。docx/pdf/html/md 既可能是源也可能是产物，只有紧挨着「写成 / 做成 / 写」才算产物。 */
function countsAsOutputFile(text: string, index: number, extension: string): boolean {
  if (extension === 'pptx' || extension === 'ppt') return true;
  const before = text.slice(Math.max(0, index - 16), index);
  if (/(?:来自|根据|读取|数据源|源文件|资料\/)\s*$/.test(before)) return false;
  return /(?:写成|存成|保存为|存为|输出文件|输出为|做成|另做|写到|写入|生成|写)\s*$/.test(before);
}

function fingerprint(title: string, body: string): DeliverableFingerprint {
  const outputBasenames = new Set<string>();
  const text = `${title}\n${body}`;
  for (const match of text.matchAll(new RegExp(FILE_PATTERN_SOURCE, 'gi'))) {
    const basename = match[1].toLocaleLowerCase();
    const extension = basename.slice(basename.lastIndexOf('.') + 1);
    if (!OUTPUT_EXTENSIONS.has(extension)) continue;
    const at = match.index ?? 0;
    if (!countsAsOutputFile(text, at, extension)) continue;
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

/** 同一份要交出去的东西：标题完全相同，或要写出的文件名相同。同一份源文件（含 docx/pdf/md）、同一种产物、标题里的片段不算同一份。 */
function sameDeliverable(left: DeliverableFingerprint, right: DeliverableFingerprint): boolean {
  if (titlesMatch(left.title, right.title)) return true;
  return setsShare(left.outputBasenames, right.outputBasenames);
}

function handoffFingerprint(handoff: Pick<SessionWorkHandoff, 'title' | 'prompt'>): DeliverableFingerprint {
  return fingerprint(handoff.title, delegatedPlanText(handoff.prompt));
}

export function findRunningSameDeliverable<T extends SessionWorkHandoff>(
  tasks: readonly T[],
  input: Pick<SessionWorkHandoff, 'title' | 'prompt' | 'submissionKey' | 'pendingDraftPath'>,
): T | undefined {
  const wanted = handoffFingerprint(input);
  for (const task of tasks) {
    if (!OPEN_HANDOFF_STATUSES.has(task.status)) continue;
    if (task.submissionKey === input.submissionKey) continue;
    // Two drafts can share a display name. Only reuse the same host objective.
    if (input.pendingDraftPath || task.pendingDraftPath) {
      if (input.pendingDraftPath === task.pendingDraftPath) return task;
      continue;
    }
    if (sameDeliverable(wanted, handoffFingerprint(task))) return task;
  }
  return undefined;
}

/** A pending objective can veto completion but never supplies an approved deletion receipt. */
export function pendingDraftLeftovers(task: SessionWorkHandoff, leftovers: string[], check: boolean): string[] {
  const target = task.pendingDraftPath;
  if (!check || !target || leftovers.includes(target)) return leftovers;
  try {
    lstatSync(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return leftovers;
  }
  return [target, ...leftovers];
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
  // Host deletion titles are display-only. Even a full basename can belong to another folder.
  if (handoff.pendingDraftPath) return false;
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
