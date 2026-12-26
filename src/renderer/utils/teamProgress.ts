import { teamWakeCopy } from '@shared/i18n/teamWake';
import type { TeamPost, TeamRecordPage } from '@shared/contract/teamRecord';
import type { Language, Translations } from '../i18n';
import type { AgentRow } from './agentRows';
import { agentRoleLabel } from './agentRoleLabel';
import { languages } from '../i18n';

interface Deliverable {
  id: string;
  owner?: string;
  stream?: string;
  submission?: TeamPost;
  latest?: TeamPost;
  returns: TeamPost[];
  /** Recipients that accepted the current version or completed their own task without returning it. */
  cleared: string[];
  done: boolean;
}

/** The scope a member was last named to take over, or undefined while the original task still stands. */
export function currentAssignment(posts: TeamPost[] | undefined, memberId: string): string | undefined {
  return posts?.findLast(post => post.kind === 'assign' && post.assignment && post.audience.includes(memberId))?.assignment;
}

/** Told about a new scope but not working on anything yet. False once the team is over. */
export function hasUnstartedRevision(members: TeamRecordPage['members'], memberId: string, status?: string): boolean {
  return (status === 'pending' || status === 'ready') && Boolean(members?.some(member => member.memberId === memberId && member.status === 'prepared' && member.revision > 0));
}

export interface WaitingMember {
  id: string;
  name: string;
  explicitName?: string;
}

/** Everyone who works, labelled and numbered as in the stall hint. Observers have no number. */
export function rosterNames(roster: TeamRecordPage['members'], language: Language): Map<string, string> {
  return new Map((roster ?? []).filter(member => member.status !== 'observing')
    .map((member, index) => [member.memberId, teamWakeCopy[language].member(member.role ?? '', index + 1, member.explicitName)]));
}

/** Members the host still holds for the user to name. */
export function waitingMembers(roster: TeamRecordPage['members'], language: Language): WaitingMember[] {
  const names = rosterNames(roster, language);
  return (roster ?? []).flatMap(({ memberId, explicitName, assignable }) => {
    const name = names.get(memberId);
    return assignable && name ? [{ id: memberId, explicitName, name }] : [];
  });
}

/** Waiting members come first. The live list has lost them after a reload. */
export function withWaitingMembers<T extends { id: string; name: string }>(live: T[], waiting: WaitingMember[]): Array<T | WaitingMember> {
  return waiting.length ? [...waiting, ...live.filter(agent => !waiting.some(member => member.id === agent.id))] : live;
}

export function teamProgress(rows: AgentRow[], storageId: string, posts: TeamPost[], t: Translations, roster?: TeamRecordPage['members']) {
  const label = teamWakeCopy[t.agentRoleLabels === languages.en.agentRoleLabels ? 'en' : 'zh'].member;
  const visible = roster?.filter(member => member.status !== 'observing');
  const rosterById = new Map(roster?.map(member => [member.memberId, member]));
  const fullNames = new Map<string, string>();
  visible?.forEach(({ memberId, role, explicitName, divisionDuty }, index) => {
    const row = rows.find(candidate => candidate.key === memberId);
    fullNames.set(memberId, divisionDuty === 'lead' ? t.expert.teamRecord.lead : label(role ?? row?.roleId ?? '', index + 1, explicitName));
  });
  const copy = t.expert.teamRecord;
  // In a one-off division everyone has a task, whichever recipe led the conversation before.
  const members = rows.filter(row => row.member?.record?.runId === storageId)
    .map(row => rosterById.get(row.key)?.divisionDuty ? { ...row, isLead: false } : row);
  const names = new Map<string, string>();
  const displayNames = new Map<string, string>();
  const roleLabels = new Map<string, string>();
  const activity = new Map<string, string>();
  const last = new Map<string, TeamPost>();
  const tasks = new Map<string, Deliverable>();
  // Every recipient of the current version must accept it or finish without returning it,
  // and any valid return for that version undoes completion until a revision.
  const settle = (task: Deliverable) => {
    task.done = task.returns.length === 0 && Boolean(task.submission?.audience.every(id => task.cleared.includes(id)));
  };
  const clear = (task: Deliverable, recipient: string) => {
    if (!task.cleared.includes(recipient)) task.cleared.push(recipient);
    settle(task);
  };
  let executing = 0;
  let waiting = 0;
  let cancelled = 0;
  let failed = 0;
  members.forEach((row, index) => {
    const status = row.member?.record?.status;
    const role = row.roleId ?? '';
    const position = visible?.findIndex(member => member.memberId === row.key) ?? -1;
    const number = (position >= 0 ? position : index) + 1;
    const duty = visible?.[position]?.divisionDuty;
    const lead = duty === 'lead' || row.isLead;
    const fallbackName = lead ? copy.lead : label(role, number);
    names.set(row.key, fallbackName);
    const explicit = rosterById.get(row.key)?.explicitName?.trim() || row.node?.explicitName?.trim() || '';
    displayNames.set(row.key, lead ? copy.lead : (explicit || fallbackName));
    // A one-off lead is named by duty, so its underlying role is not a second name.
    if (role && duty !== 'lead') {
      roleLabels.set(row.key, agentRoleLabel(role, t.agentRoleLabels));
    }
    activity.set(row.key, row.hold ? copy.approval : status ? copy.states[status] : copy.none);
    if (!row.isLead) {
      if (status === 'running' && !row.hold) executing++;
      if (status === 'pending' || status === 'ready') waiting++;
      if (status === 'cancelled') cancelled++;
      if (status === 'failed') failed++;
    }
  });
  // Also index any roster member not yet in rows so logs/flow can resolve business names.
  roster?.forEach((member, index) => {
    if (!displayNames.has(member.memberId)) {
      const explicit = member.explicitName?.trim();
      displayNames.set(member.memberId, member.divisionDuty === 'lead' ? copy.lead : explicit || label(member.role ?? '', index + 1));
    }
    if (member.role && member.divisionDuty !== 'lead' && !roleLabels.has(member.memberId)) {
      roleLabels.set(member.memberId, agentRoleLabel(member.role, t.agentRoleLabels));
    }
  });
  // In the landed graph a node is also its member. Explicit assignment targets
  // take precedence, including multiple tasks delivered to the same owner.
  for (const post of posts) {
    if (post.memberId) last.set(post.memberId, post);
    // Hearing about a new scope assigns nothing and leaves submitted work as it was.
    if (post.kind === 'revise') continue;
    const task: Deliverable = tasks.get(post.taskId) ?? { id: post.taskId, returns: [], cleared: [], done: false };
    task.stream = post.workstreamId;
    if (post.kind === 'assign') task.owner = post.audience.length === 1 ? post.audience[0] : undefined;
    if (post.kind === 'submit') {
      task.owner = post.memberId;
      task.submission = post;
      task.returns = [];
      task.cleared = [];
      task.done = post.audience.length === 0;
    } else if (post.kind === 'accept' || post.kind === 'return') {
      if (!task.submission || !post.version || post.version !== task.submission.version
        || !post.originalPostIds.includes(task.submission.postId)) continue;
      // One reviewer cannot clear another reviewer's outstanding return.
      if (post.kind === 'return') task.returns.push(post);
      if (post.kind === 'accept' && post.memberId) clear(task, post.memberId);
      else settle(task);
    } else {
      task.submission = undefined;
      task.returns = [];
      task.cleared = [];
      task.done = false;
    }
    task.latest = task.returns.at(-1) ?? post;
    tasks.set(task.id, task);
    // A hand-off goes to the dependent tasks. Only a completed one settles its review;
    // a blocked or cancelled recipient never reviewed it.
    if (post.kind === 'submit') {
      for (const other of tasks.values()) {
        if (other !== task && other.submission?.audience.includes(post.taskId)) clear(other, post.taskId);
      }
    }
  }
  const owners = new Set([...tasks.values()].map(task => task.owner));
  for (const row of members) {
    if (row.isLead) continue;
    const own = tasks.get(row.key);
    // A host-only block or cancel names no owner. The member's own node is still theirs.
    if (own) own.owner ??= row.key;
    else if (!owners.has(row.key)) tasks.set(row.key, { id: row.key, owner: row.key, returns: [], cleared: [], done: false });
  }
  const all = Array.from(tasks.values(), (task, i) => ({ ...task, title: copy.task + ' ' + (i + 1) }));
  const titles = new Map(all.map(task => [task.id, task.title]));
  const ratio = (list: Deliverable[]) => list.filter(task => task.done).length + '/' + list.length;
  const memberStatusById = new Map(members.map(row => [row.key, row.member?.record?.status]));
  let taskDone = 0;
  let taskCancelled = 0;
  let taskBlocked = 0;
  let taskActive = 0;
  for (const task of all) {
    const ownerStatus = task.owner ? memberStatusById.get(task.owner) : undefined;
    if (task.done) taskDone++;
    else if (task.latest?.kind === 'cancel' || ownerStatus === 'cancelled') taskCancelled++;
    else if (task.latest?.kind === 'block' || ownerStatus === 'failed') taskBlocked++;
    else taskActive++;
  }
  const counts = {
    delivered: taskDone,
    total: all.length,
    executing,
    waiting,
    cancelled,
    failed,
    posts: posts.length,
  };
  const taskCounts = {
    done: taskDone,
    cancelled: taskCancelled,
    blocked: taskBlocked,
    active: taskActive,
    total: all.length,
  };
  const summary = [ratio(all), executing + ' ' + copy.executing, waiting + ' ' + copy.waiting, posts.length + ' ' + copy.posts].join(' · ');
  return {
    all,
    names,
    fullNames,
    displayNames,
    roleLabels,
    titles,
    summary,
    counts,
    taskCounts,
    ratio,
    last,
    activity,
    members,
  };
}
