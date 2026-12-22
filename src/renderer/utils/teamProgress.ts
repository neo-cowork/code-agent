import { teamWakeCopy } from '@shared/i18n/teamWake';
import type { TeamPost, TeamRecordPage } from '@shared/contract/teamRecord';
import type { Translations } from '../i18n';
import type { AgentRow } from './agentRows';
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

export function teamProgress(rows: AgentRow[], storageId: string, posts: TeamPost[], t: Translations, roster?: TeamRecordPage['members']) {
  const label = teamWakeCopy[t.agentRoleLabels === languages.en.agentRoleLabels ? 'en' : 'zh'].member;
  const visible = roster?.filter(member => member.status !== 'observing');
  const fullNames = new Map<string, string>();
  visible?.forEach(({ memberId, role, explicitName, divisionDuty }, index) => {
    const row = rows.find(candidate => candidate.key === memberId);
    fullNames.set(memberId, divisionDuty === 'lead' ? t.expert.teamRecord.lead : label(role ?? row?.roleId ?? '', index + 1, explicitName));
  });
  const copy = t.expert.teamRecord;
  const members = rows.filter(row => row.member?.record?.runId === storageId);
  const names = new Map<string, string>();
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
  members.forEach((row, index) => {
    const status = row.member?.record?.status;
    const role = row.roleId ?? '';
    const position = visible?.findIndex(member => member.memberId === row.key) ?? -1;
    const number = (position >= 0 ? position : index) + 1;
    const duty = visible?.[position]?.divisionDuty;
    const lead = duty ? duty === 'lead' : row.isLead;
    names.set(row.key, lead ? copy.lead : label(role, number));
    activity.set(row.key, row.hold ? copy.approval : status ? copy.states[status] : copy.none);
    if (duty || !lead) {
      if (status === 'running' && !row.hold) executing++;
      if (status === 'pending' || status === 'ready') waiting++;
    }
  });
  // In the landed graph a node is also its member. Explicit assignment targets
  // take precedence, including multiple tasks delivered to the same owner.
  for (const post of posts) {
    if (post.memberId) last.set(post.memberId, post);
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
    if (row.isLead && !visible?.some(m => m.memberId === row.key && m.divisionDuty)) continue;
    const own = tasks.get(row.key);
    // A host-only block or cancel names no owner. The member's own node is still theirs.
    if (own) own.owner ??= row.key;
    else if (!owners.has(row.key)) tasks.set(row.key, { id: row.key, owner: row.key, returns: [], cleared: [], done: false });
  }
  const all = Array.from(tasks.values(), (task, i) => ({ ...task, title: copy.task + ' ' + (i + 1) }));
  const titles = new Map(all.map(task => [task.id, task.title]));
  const ratio = (list: Deliverable[]) => list.filter(task => task.done).length + '/' + list.length;
  const summary = [ratio(all), executing + ' ' + copy.executing, waiting + ' ' + copy.waiting, posts.length + ' ' + copy.posts].join(' · ');
  return { all, names, fullNames, titles, summary, ratio, last, activity, members };
}
