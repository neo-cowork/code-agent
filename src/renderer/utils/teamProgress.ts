import type { TeamPost } from '@shared/contract/teamRecord';
import type { Translations } from '../i18n';
import type { AgentRow } from './agentRows';
import { agentRoleLabel } from './agentRoleLabel';

interface Deliverable {
  id: string;
  owner?: string;
  stream?: string;
  submission?: TeamPost;
  latest?: TeamPost;
  returns: TeamPost[];
  accepted: string[];
  done: boolean;
}

export function teamProgress(rows: AgentRow[], storageId: string, posts: TeamPost[], t: Translations) {
  const copy = t.expert.teamRecord;
  const members = rows.filter(row => row.member?.record?.runId === storageId);
  const names = new Map<string, string>();
  const activity = new Map<string, string>();
  const last = new Map<string, TeamPost>();
  const tasks = new Map<string, Deliverable>();
  let executing = 0;
  let waiting = 0;
  members.forEach((row, index) => {
    const status = row.member?.record?.status;
    const role = row.roleId ?? '';
    const label = Object.hasOwn(t.agentRoleLabels.roles, role) ? agentRoleLabel(role, t.agentRoleLabels) : copy.member;
    names.set(row.key, row.isLead ? copy.lead : label + ' ' + (index + 1));
    activity.set(row.key, row.hold ? copy.approval : status ? copy.states[status] : copy.none);
    if (!row.isLead) {
      if (status === 'running' && !row.hold) executing++;
      if (status === 'pending' || status === 'ready') waiting++;
    }
  });
  // In the landed graph a node is also its member. Explicit assignment targets
  // take precedence, including multiple tasks delivered to the same owner.
  for (const post of posts) {
    if (post.memberId) last.set(post.memberId, post);
    const task: Deliverable = tasks.get(post.taskId) ?? { id: post.taskId, returns: [], accepted: [], done: false };
    task.stream = post.workstreamId;
    if (post.kind === 'assign') task.owner = post.audience.length === 1 ? post.audience[0] : undefined;
    if (post.kind === 'submit') {
      task.owner = post.memberId;
      task.submission = post;
      task.returns = [];
      task.accepted = [];
      task.done = post.audience.length === 0;
    } else if (post.kind === 'accept' || post.kind === 'return') {
      if (!task.submission || !post.version || post.version !== task.submission.version
        || !post.originalPostIds.includes(task.submission.postId)) continue;
      // One reviewer cannot clear another reviewer's outstanding return, and
      // every addressed reviewer must accept the current version.
      if (post.kind === 'return') task.returns.push(post);
      else if (post.memberId) task.accepted.push(post.memberId);
      task.done = task.returns.length === 0 && task.submission.audience.every(id => task.accepted.includes(id));
    } else {
      task.submission = undefined;
      task.returns = [];
      task.accepted = [];
      task.done = false;
    }
    task.latest = task.returns.at(-1) ?? post;
    tasks.set(task.id, task);
  }
  const owners = new Set([...tasks.values()].map(task => task.owner));
  for (const row of members) {
    if (!row.isLead && !owners.has(row.key) && !tasks.has(row.key)) {
      tasks.set(row.key, { id: row.key, owner: row.key, returns: [], accepted: [], done: false });
    }
  }
  const all = Array.from(tasks.values(), (task, i) => ({ ...task, title: copy.task + ' ' + (i + 1) }));
  const titles = new Map(all.map(task => [task.id, task.title]));
  const ratio = (list: Deliverable[]) => list.filter(task => task.done).length + '/' + list.length;
  const summary = [ratio(all), executing + ' ' + copy.executing, waiting + ' ' + copy.waiting, posts.length + ' ' + copy.posts].join(' · ');
  return { all, names, titles, summary, ratio, last, activity, members };
}
