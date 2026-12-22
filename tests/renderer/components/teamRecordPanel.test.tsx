// @vitest-environment jsdom
import React from 'react';
import Database from 'better-sqlite3';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyDurableRunMigrationDraft } from '../../../src/host/services/core/database/migrations/durableRun';
import { TeamRecordRepository } from '../../../src/host/services/core/repositories/TeamRecordRepository';
import { createScopedSwarmAgentId, createScopedSwarmMessageId, createSwarmTraceStorageId, getSwarmRunScopeKey } from '../../../src/shared/contract/swarm';
import type { TeamRecordQuery, TeamPost } from '../../../src/shared/contract/teamRecord';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { SessionMemberBar } from '../../../src/renderer/components/features/expert/SessionMemberBar';
import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTeamReadingStore } from '../../../src/renderer/stores/teamReadingStore';
import { useMemberViewNavigation } from '../../../src/renderer/hooks/useMemberViewNavigation';

vi.unmock('better-sqlite3');
const scope = (sessionId: string) => ({ sessionId, treeId: 'shared', runId: 'team_' + (sessionId === 'a' ? 'a' : 'b').repeat(32) });
const roles = ['plan', 'explore', 'tester', 'documenter', 'distill', 'reviewer'];
const id = (index: number, session = 'a') => createScopedSwarmAgentId(scope(session), 'agent_' + roles[index] + '_' + index);
const ref = (seq: number, session = 'a') => createScopedSwarmMessageId(scope(session), 'public-' + seq);
let db: Database.Database;
let host: TeamRecordRepository;
let broken = false;
let plain = false;
let members = true;
let gate: Promise<void> | null = null;
let otherRun = '';
let report = '';
let reads: number[];
function append(seq: number, patch: Partial<TeamPost> = {}, session = 'a') {
  const target = scope(session);
  const key = getSwarmRunScopeKey(target);
  const owner = id((seq - 1) % 4 + 1, session);
  const post: TeamPost = { seq, postId: ref(seq, session), kind: 'assign', memberId: undefined, taskId: owner,
    workstreamId: target.runId, goalId: 'goal', audience: [owner], originalPostIds: [], recordedAt: seq, ...patch };
  db.prepare('INSERT INTO team_handoffs VALUES(?,?,?,?)').run(target.runId, key, seq, String(seq));
  db.prepare('INSERT INTO team_posts VALUES(?,?,?,?)').run(key, seq, post.postId, JSON.stringify(post));
  db.prepare('UPDATE team_records SET last_seq=? WHERE scope=?').run(seq, key);
}
function seed() {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), audience: [id(2)], version: 'v1', originalPostIds: [ref(1)] });
  append(6, { kind: 'return', memberId: id(2), taskId: id(1), audience: [id(1)], version: 'v1', originalPostIds: [ref(5)] });
}
/** The host checkpoint of one run. Seeded assign posts 1–4 become the dispatch receipts of members 1–4. */
function checkpoint(session: string, model: { provider: string; model: string }, dispatched: number[], seq = 1, receipts = dispatched) {
  const target = scope(session);
  const taskGraph = roles.map((role, i) => ({ id: id(i, session), role, task: 'brief', dependsOn: [], model, tools: [],
    permissionProfile: 'readonly', sideEffect: false, status: dispatched.includes(i) ? 'dispatched' : 'prepared',
    operationId: 'node:' + i, artifactRefs: [] }));
  const state = { schemaVersion: 1, kind: 'agent_team', teamId: target.runId, treeId: target.treeId, scope: target,
    parentRunId: 'goal', taskGraph, mailbox: { nextSeq: 1, committedCursor: 0, pending: [], consumedMessageIds: [] } };
  db.prepare("INSERT INTO durable_run_checkpoints VALUES(?,?,1,?,'running','{}',?,'x',1)").run(target.runId, seq, seq, JSON.stringify(state));
  for (const i of receipts) db.prepare('UPDATE team_handoffs SET event_key=? WHERE scope=? AND seq=?')
    .run(JSON.stringify(['assign', id(i, session)]), getSwarmRunScopeKey(target), i);
}
const api = async (channel: string, query: TeamRecordQuery) => {
  if (!query?.sessionId) return null;
  const session = query.sessionId;
  const storage = createSwarmTraceStorageId(otherRun ? { ...scope(session), runId: otherRun } : scope(session));
  const run = { id: storage, sessionId: session, status: 'running', startedAt: Date.now(), totalTokensIn: 0, totalTokensOut: 0 };
  if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return plain ? [] : [run];
  if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return { run, events: [], agents: (!members ? [] : otherRun.startsWith('single_') ? roles.slice(0, 1) : roles).map((role, i) => ({
    agentId: id(i, session), runId: storage, name: role, role, status: i === 5 ? 'pending' : 'running',
    toolCalls: 0, tokensIn: 0, tokensOut: 0, filesChanged: [], ...(i === 1 && report ? { finalOutput: report } : {}),
  })) };
  if (channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD) {
    reads.push(query.after ?? 0);
    await gate;
    if (broken) throw new Error('private-note');
    return host.read({ ...query, limit: 2 });
  }
  return null;
};
beforeEach(() => {
  db = new Database(':memory:');
  applyDurableRunMigrationDraft(db);
  host = new TeamRecordRepository(db);
  for (const session of ['a', 'b']) {
    const target = scope(session);
    db.prepare("INSERT INTO durable_runs(run_id,session_id,engine_kind,status,attempt,envelope_json,created_at,updated_at) VALUES(?,?,'agent_team','running',1,'{}',1,1)").run(target.runId, session);
    db.prepare('INSERT INTO team_records VALUES(?,?,0,0)').run(getSwarmRunScopeKey(target), target.runId);
  }
  reads = [];
  broken = plain = false;
  members = true;
  gate = null;
  otherRun = report = '';
  vi.stubGlobal('codeAgentAPI', { invoke: api, on: () => () => {} });
  useTeamReadingStore.setState({ positions: {} });
  useAppStore.setState({ language: 'en', pendingPermissionRequest: null, queuedPermissionRequests: {} });
  useSwarmStore.setState({ activeSessionId: undefined, activeRunId: undefined, activeTreeId: undefined, eventLog: [], agents: [] });
  useSessionStore.setState({ currentSessionId: 'a', sessions: ['a', 'b'].map(session => ({
    id: session, title: 'Brief', modelConfig: useAppStore.getState().modelConfig,
    createdAt: 1, updatedAt: 1, messageCount: 0, turnCount: 0,
    metadata: { teamLead: { roleId: 'plan', recipeId: 'brief', setAt: 1 } },
  })) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); db.close(); });
const history = () => screen.getByRole('region', { name: 'Public history' });
const sequences = () => Array.from(history().querySelectorAll('li'), li => Number(li.dataset.seq));
const sync = () => fireEvent(window, new Event('online'));
const select = (label: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });

it.each(['zh', 'en'] as const)('shows local post time and preserves its exact instant in %s', async language => {
  const time = new Date(2026, 0, 5, 9, 7, 42);
  append(1, { recordedAt: time.getTime() });
  useAppStore.setState({ language });
  render(<SessionAgentsPanel />);
  const label = await screen.findByText('2026/01/05 09:07', { selector: 'time' });
  expect(label.getAttribute('datetime')).toBe(time.toISOString());
});

it.each(['zh', 'en'] as const)('uses the same localized task label across progress, returns and filters in %s', async language => {
  seed();
  const taskId = 'ad1101be-8437-4890-8abc-f207c4ecfb63';
  append(7, { taskId, audience: [id(1)] });
  append(8, { taskId, kind: 'submit', memberId: id(1), audience: [id(2)], version: 'v1' });
  append(9, { taskId, kind: 'return', memberId: id(2), audience: [id(1)], version: 'v1', originalPostIds: [ref(8)] });
  useAppStore.setState({ language });
  render(<SessionAgentsPanel />);
  const title = language === 'zh' ? '任务 5' : 'Task 5';
  const returned = language === 'zh' ? '退回修改' : 'Returned for revision';
  expect(await screen.findByRole('button', { name: returned + ' · ' + title + ' · 9' })).toBeTruthy();
  expect(screen.getByRole('option', { name: title }).getAttribute('value')).toBe(taskId);
  const summary = screen.getByText(/^(交付进度|Deliverables) · 0\/6$/);
  expect(summary).toBeTruthy();
  fireEvent.click(summary);
  expect(summary?.parentElement?.textContent).toContain(title + ' · ');
  expect(document.body.textContent).not.toContain(taskId);
});

it('drives the conversation and panel with six members, waiting distinct from active, and scoped totals', async () => {
  seed();
  useAppStore.setState({ language: 'zh' });
  render(<><SessionMemberBar sessionId="a" /><SessionAgentsPanel /></>);
  const summary = '0/5 · 4 人执行 · 1 人待命 · 6 条记录';
  expect(await screen.findByText('全局 ' + summary)).toBeTruthy();
  expect(screen.getByTestId('session-member-bar-collapsed').textContent).toContain(summary);
  expect(screen.getByTestId('agents-panel-status-' + id(5)).textContent).toContain('待命');
  select('成员', id(5));
  expect(screen.getByText(/审阅员 6 · 0\/1/)).toBeTruthy();
  expect(screen.getByText('全局 ' + summary)).toBeTruthy();
  fireEvent.click(screen.getByText('清空筛选'));
  expect(screen.queryByText(/审阅员 6 · 0\/1/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm-agent|team_|private-note|submit|running/);
});
it('filters all four fields, restores the original position, reconciles dropped and reordered pushes and restart', async () => {
  seed();
  const view = render(<SessionAgentsPanel />);
  await screen.findByText(/6 posts/);
  expect(reads).toEqual(expect.arrayContaining([0, 2, 4]));
  select('Sender', id(2));
  select('Recipient', id(1));
  select('Task', id(1));
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'revision' } });
  expect(sequences()).toEqual([6]);
  fireEvent.click(screen.getByText('Original post 5'));
  expect(document.activeElement?.getAttribute('data-seq')).toBe('5');
  fireEvent.click(screen.getByText('Back to reading position'));
  expect(sequences()).toEqual([6]);
  fireEvent.click(screen.getByText('Clear filters'));
  const list = within(history()).getByRole('list');
  Object.defineProperties(list, { scrollHeight: { value: 400 }, clientHeight: { value: 80 } });
  fireEvent.scroll(list, { target: { scrollTop: 25 } });
  for (let i = 7; i <= 55; i++) append(i);
  sync();
  await screen.findByText(/55 posts/);
  for (const lastEventAt of [90, 70]) act(() => useSwarmStore.setState({ activeSessionId: 'a', lastEventAt }));
  expect(list.scrollTop).toBe(25);
  expect(screen.getByText('First unread').closest('li')?.dataset.seq).toBe('7');
  const expected = host.read(scope('a'));
  expect(sequences().slice(0, 50)).toEqual(expected.posts.map(p => p.seq));
  view.unmount();
  render(<SessionAgentsPanel />);
  await screen.findByText(/55 posts/);
  expect(sequences()).toEqual(host.read({ ...scope('a'), limit: 100 }).posts.map(p => p.seq));
  expect(within(history()).getByRole('list').scrollTop).toBe(25);
});
it('cross-session return rejects a foreign post even at the expected sequence', async () => {
  seed();
  append(1, { postId: ref(1) }, 'b');
  render(<SessionAgentsPanel />);
  await screen.findByText(/6 posts/);
  select('Recipient', id(1));
  act(() => useSessionStore.setState({ currentSessionId: 'b' }));
  await screen.findByRole('region', { name: 'Public history' });
  await waitFor(() => expect(screen.queryByText(/6 posts/)).toBeNull());
  expect(sequences()).toEqual([]);
  expect(screen.getByText('Some records are missing')).toBeTruthy();
  act(() => useSessionStore.setState({ currentSessionId: 'a' }));
  await screen.findByText(/6 posts/);
  expect(sequences()).toEqual([1, 6]);
});
it('recomputes by revision, keeps separate tasks per owner, pins a return and an approval', async () => {
  seed();
  append(7, { taskId: 'second', audience: [id(1)] });
  const request = { id: 'request', agentId: id(3), sessionId: 'a', tool: 'Read', type: 'file_read', details: { path: 'metrics.md' }, timestamp: 2 } as const;
  useAppStore.setState({ pendingPermissionSessionId: 'a',
    pendingPermissionRequest: { ...request, id: 'other', agentId: 'other', timestamp: 1 },
    queuedPermissionRequests: { a: [request] } });
  render(<><SessionAgentsPanel /><DecisionSlot /></>);
  await screen.findByText(/0\/6 · 3 executing/);
  const slot = screen.getByTestId('decision-slot');
  expect(slot.dataset.permissionRequestId).toBe('other');
  fireEvent.click(within(history()).getByRole('button', { name: /Needs your approval/ }));
  expect(slot.dataset.permissionRequestId).toBe('request');
  expect(document.activeElement?.closest('[data-permission-request-id]')).toBe(slot);
  expect(document.activeElement?.tagName).toBe('BUTTON');
  expect(within(history()).getByRole('button', { name: /Returned for revision/ })).toBeTruthy();
  select('Member', id(1));
  expect(screen.getByText(/Researcher 2 · 0\/2/)).toBeTruthy();
  append(8, { kind: 'submit', taskId: id(1), memberId: id(1), audience: [id(2)], version: 'v2' });
  append(9, { kind: 'accept', taskId: id(1), memberId: id(2), version: 'v2', originalPostIds: [ref(8)] });
  sync();
  await screen.findByText(/Researcher 2 · 1\/2/);
  append(10, { kind: 'submit', taskId: id(1), memberId: id(1), audience: [id(2)], version: 'v3' });
  append(11, { kind: 'accept', taskId: id(1), memberId: id(2), version: 'v2', originalPostIds: [ref(8)] });
  sync();
  await screen.findByText(/Researcher 2 · 0\/2/);
  expect(screen.queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm-agent|private-note|v3|team_|复核/);
});
it('distinguishes empty, interrupted and missing history without exposing errors', async () => {
  render(<SessionAgentsPanel />);
  await screen.findByText('No public posts yet');
  broken = true;
  sync();
  await screen.findByText('History interrupted');
  expect(document.body.textContent).not.toContain('private-note');
  broken = false;
  append(2);
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText('Some records are missing');
  expect(sequences()).toEqual([2]);
});
it('does not create a history for plain chat', async () => {
  plain = true;
  await act(async () => { render(<SessionAgentsPanel />); });
  expect(screen.queryByRole('region', { name: 'Public history' })).toBeNull();
  expect(reads).toEqual([]);
});

it.each(['single_helper', 'recipe'])('keeps %s on the ordinary member path', async run => {
  otherRun = run;
  render(<SessionAgentsPanel />);
  await screen.findByTestId('agents-panel-open-' + id(0));
  expect(screen.queryByRole('region', { name: 'Public history' })).toBeNull();
  expect(reads).toEqual([]);
});

it('returns to post six after following, jumping and receiving another page without reading it', async () => {
  seed();
  render(<SessionAgentsPanel />);
  await screen.findByText(/6 posts/);
  const list = within(history()).getByRole('list');
  Object.defineProperties(list, { scrollHeight: { value: 600, configurable: true }, clientHeight: { value: 200 } });
  list.scrollTop = 400;
  fireEvent.click(screen.getByRole('button', { name: 'Original post 5' }));
  for (let seq = 7; seq <= 60; seq++) append(seq);
  Object.defineProperty(list, 'scrollHeight', { value: 6000 });
  sync();
  await screen.findByText(/60 posts/);
  fireEvent.click(screen.getByText('Back to reading position'));
  expect(list.scrollTop).toBe(400);
  expect(screen.getByText('First unread').closest('li')?.dataset.seq).toBe('7');
  expect(screen.getByRole('button', { name: 'Following paused' })).toBeTruthy();
});

it.each([true, false])('keeps a multicast return outstanding until revision, return first %s', async first => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  const submission = { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2), id(3)], version: 'v1' } as const;
  append(5, { ...submission, audience: [...submission.audience] });
  for (const seq of [6, 7]) {
    const returned = (seq === 6) === first;
    append(seq, { kind: returned ? 'return' : 'accept', memberId: id(returned ? 2 : 3), taskId: id(1),
      version: 'v1', audience: [id(1)], originalPostIds: [ref(5)] });
  }
  render(<SessionAgentsPanel />);
  await screen.findByText(/7 posts/);
  expect(within(history()).getByRole('status').textContent).toContain('0/5');
  const pin = within(history()).getByRole('button', { name: /Returned for revision/ });
  fireEvent.click(pin);
  expect(document.activeElement?.getAttribute('data-seq')).toBe(first ? '6' : '7');
  append(8, { ...submission, version: 'v2', audience: [...submission.audience] });
  sync();
  await screen.findByText(/8 posts/);
  expect(within(history()).queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(within(history()).getByRole('status').textContent).toContain('0/5');
});

it('keeps a multicast submission awaiting review until every addressed reviewer accepts it', async () => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2), id(3)], version: 'v1' });
  const accept = (seq: number, reviewer: number) => append(seq, { kind: 'accept', memberId: id(reviewer), taskId: id(1),
    version: 'v1', audience: [id(1)], originalPostIds: [ref(5)] });
  accept(6, 2);
  render(<SessionAgentsPanel />);
  await screen.findByText(/6 posts/);
  expect(within(history()).getByRole('status').textContent).toContain('0/5');
  const summary = screen.getByText('Deliverables · 0/5');
  expect(summary.parentElement?.textContent).toContain('Task 1 · Researcher 2 · Awaiting review');
  accept(7, 3);
  sync();
  await screen.findByText(/7 posts/);
  expect(within(history()).getByRole('status').textContent).toContain('1/5');
  expect(screen.getByText('Deliverables · 1/5').parentElement?.textContent).toContain('Task 1 · Researcher 2 · Accepted');
});

it('clears a hand-off once the downstream task finishes without returning it', async () => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v1' });
  render(<SessionAgentsPanel />);
  await screen.findByText(/5 posts/);
  expect(screen.getByText('Deliverables · 0/5').parentElement?.textContent).toContain('Task 1 · Researcher 2 · Awaiting review');
  append(6, { kind: 'submit', memberId: id(2), taskId: id(2), audience: [], version: 'v1', originalPostIds: [ref(2)] });
  sync();
  await screen.findByText(/6 posts/);
  expect(within(history()).getByRole('status').textContent).toContain('2/5');
  expect(screen.getByText('Deliverables · 2/5').parentElement?.textContent).toContain('Task 1 · Researcher 2 · Submitted');
  const lateReturn = { kind: 'return', memberId: id(2), taskId: id(1), audience: [id(1)], version: 'v1', originalPostIds: [ref(5)] } as const;
  append(7, { ...lateReturn, audience: [id(1)], originalPostIds: [ref(5)] });
  sync();
  await screen.findByText(/7 posts/);
  expect(within(history()).getByRole('button', { name: 'Returned for revision · Task 1 · 7' })).toBeTruthy();
  expect(within(history()).getByRole('status').textContent).toContain('1/5');
  select('Member', id(1));
  expect(screen.getByText(/Researcher 2 · 0\/1/)).toBeTruthy();
  append(8, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v2', originalPostIds: [ref(7)] });
  append(9, { ...lateReturn, audience: [id(1)], originalPostIds: [ref(5)] });
  sync();
  await screen.findByText(/9 posts/);
  expect(within(history()).queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(within(history()).getByRole('status').textContent).toContain('1/5');
  expect(screen.getByText('Deliverables · 0/1').parentElement?.textContent).toContain('Task 1 · Researcher 2 · Awaiting review');
});

it.each(['block', 'cancel'] as const)('keeps a hand-off awaiting review when its only downstream task ends with %s', async kind => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v1' });
  append(6, { kind, taskId: id(2), audience: [id(2)], originalPostIds: [ref(2)] });
  render(<SessionAgentsPanel />);
  await screen.findByText(/6 posts/);
  expect(within(history()).getByRole('status').textContent).toContain('0/5');
  expect(screen.getByText('Deliverables · 0/5').parentElement?.textContent).toContain('Task 1 · Researcher 2 · Awaiting review');
});

it('keeps a cancelled waiting member on their own deliverable list', async () => {
  seed();
  append(7, { kind: 'cancel', taskId: id(5), audience: [id(5)] });
  render(<SessionAgentsPanel />);
  await screen.findByText(/7 posts/);
  select('Member', id(5));
  expect(screen.getByText(/Reviewer 6 · 0\/1/)).toBeTruthy();
  expect(screen.getByText('Deliverables · 0/1').parentElement?.textContent).toContain('Task 5 · Reviewer 6 · Cancelled');
});

it('keeps a delivered member report on the team path and drops only empty placeholders', async () => {
  seed();
  report = 'Median visits: 7, from metrics.md';
  useMemberViewStore.setState({ viewingMemberId: id(1) });
  render(<MemberConversationView sessionId="a" />);
  expect((await screen.findByTestId('member-final-output')).textContent).toContain(report);
  expect(screen.queryByTestId('member-dispatched-task')).toBeNull();
  act(() => useMemberViewStore.setState({ viewingMemberId: id(3) }));
  await screen.findByText(/Last public statement/);
  expect(screen.queryByTestId('member-final-output')).toBeNull();
  expect(screen.queryByTestId('member-dispatched-task')).toBeNull();
});

it.each([
  ['zh', '实际模型 · 小米 MiMo / MiMo v2.6 Pro · 来源：本次运行记录', '实际模型 · DeepSeek / DeepSeek Chat · 来源：本次运行记录',
    '实际模型 · 尚未开始运行', '实际模型 · 未记录'],
  ['en', "Actual model · Xiaomi MiMo / MiMo v2.6 Pro · source: this run's record", "Actual model · DeepSeek / DeepSeek Chat · source: this run's record",
    'Actual model · Not started yet', 'Actual model · Not recorded'],
] as const)('shows each member the model its own run dispatched it on in %s', async (language, xiaomi, deepseek, waiting, unrecorded) => {
  seed();
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [1, 2, 3, 4]);
  append(1, {}, 'b');
  checkpoint('b', { provider: 'deepseek', model: 'deepseek-chat' }, [1]);
  useAppStore.setState({ language });
  let release = () => {};
  gate = new Promise(resolve => { release = resolve; });
  render(<SessionAgentsPanel />);
  const row = (i: number, session = 'a') => screen.getByTestId('agents-panel-row-' + id(i, session)).textContent;
  const modelLabel = xiaomi.split(' · ')[0];
  await screen.findByTestId('agents-panel-row-' + id(1));
  expect(reads).not.toEqual([]);
  expect(document.body.textContent).not.toContain(modelLabel);
  gate = null;
  release();
  await waitFor(() => expect(row(1)).toContain(xiaomi));
  for (const i of [2, 3, 4]) expect(row(i)).toContain(xiaomi);
  expect(row(5)).toContain(waiting);
  expect(row(0)).toContain(unrecorded);
  act(() => useSessionStore.setState({ currentSessionId: 'b' }));
  await waitFor(() => expect(row(1, 'b')).toContain(deepseek));
  expect(row(2, 'b')).toContain(unrecorded);
  expect(document.body.textContent).not.toMatch(/MiMo/);
  act(() => useSessionStore.setState({ currentSessionId: 'a' }));
  await waitFor(() => expect(row(1)).toContain(xiaomi));
  expect(document.body.textContent).not.toMatch(/DeepSeek|xiaomi|deepseek-chat|mimo-v2/);
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [1, 2, 3, 4, 5], 2, []);
  append(7, { taskId: id(5), audience: [id(5)] });
  db.prepare('UPDATE team_handoffs SET event_key=? WHERE seq=7').run(JSON.stringify(['assign', id(5)]));
  sync();
  await waitFor(() => expect(row(5)).toContain(xiaomi));
  useMemberViewStore.setState({ viewingMemberId: id(1) });
  cleanup();
  gate = new Promise(resolve => { release = resolve; });
  render(<MemberConversationView sessionId="a" />);
  await screen.findByText(new RegExp('^' + (language === 'zh' ? '职责' : 'Duties')));
  expect(document.body.textContent).not.toContain(modelLabel);
  gate = null;
  release();
  expect(await screen.findByText(xiaomi)).toBeTruthy();
});

it.each([
  ['team_' + 'a'.repeat(32), 'Needs your approval · Start team'],
  ['single_helper', null],
] as const)('reaches a launch of %s waiting for approval before any member exists', async (runId, label) => {
  members = false;
  useSwarmStore.setState({ activeSessionId: 'a', activeRunId: runId, activeTreeId: 'shared', launchRequests: [{
    id: 'launch', sessionId: 'a', runId, treeId: 'shared', status: 'pending', requestedAt: 1, summary: '',
    agentCount: 3, dependencyCount: 0, writeAgentCount: 1, tasks: [],
  }] });
  render(<><SessionMemberBar sessionId="a" /><SessionAgentsPanel /></>);
  if (!label) {
    await screen.findByTestId('agents-panel-empty');
    expect(screen.queryByTestId('session-member-bar-collapsed')).toBeNull();
    expect(screen.queryByRole('button', { name: /Needs your approval/ })).toBeNull();
    return;
  }
  const chip = await screen.findByTestId('session-member-bar-collapsed');
  expect(chip.textContent).toContain(label);
  useAppStore.setState({ activeWorkbenchTab: null });
  fireEvent.click(chip);
  expect(useAppStore.getState().activeWorkbenchTab).toBe('experts');
  expect(screen.queryByTestId('agents-panel-empty')).toBeNull();
  fireEvent.click(within(screen.getByTestId('session-agents-panel')).getByRole('button', { name: label }));
  expect(useMemberViewStore.getState().launchReveal).toMatchObject({ sessionId: 'a', launchId: 'launch' });
  act(() => useSwarmStore.setState({ launchRequests: [] }));
  await waitFor(() => expect(screen.queryByTestId('session-member-bar-collapsed')).toBeNull());
});

function Layout({ narrow }: { narrow: boolean }) {
  useMemberViewNavigation(narrow);
  return null;
}
it.each([true, false])('hands the chat column back from the member panel only in the narrow layout (%s)', async narrow => {
  seed();
  const request = { id: 'request', agentId: id(3), sessionId: 'a', tool: 'Read', type: 'file_read', details: { path: 'metrics.md' }, timestamp: 2 } as const;
  useAppStore.setState({ pendingPermissionSessionId: 'a', pendingPermissionRequest: request, queuedPermissionRequests: {} });
  render(<><Layout narrow={narrow} /><SessionAgentsPanel /></>);
  await screen.findByText(/6 posts/);
  const collapsed = () => useAppStore.getState().workbenchCollapsed;
  const open = () => act(() => useAppStore.setState({ workbenchCollapsed: false }));
  open();
  fireEvent.click(screen.getByTestId('agents-panel-open-' + id(1)));
  expect(collapsed()).toBe(narrow);
  open();
  fireEvent.click(within(history()).getByRole('button', { name: /^Needs your approval · / }));
  expect(collapsed()).toBe(narrow);
  open();
  act(() => useSwarmStore.setState({ activeSessionId: 'a', activeRunId: scope('a').runId, activeTreeId: 'shared', launchRequests: [{
    id: 'launch', sessionId: 'a', runId: scope('a').runId, treeId: 'shared', status: 'pending', requestedAt: 1, summary: '',
    agentCount: 3, dependencyCount: 0, writeAgentCount: 1, tasks: [],
  }] }));
  fireEvent.click(await screen.findByRole('button', { name: 'Needs your approval · Start team' }));
  expect(useMemberViewStore.getState().launchReveal).toMatchObject({ launchId: 'launch' });
  expect(collapsed()).toBe(narrow);
});
it('keeps the open member and the chosen decision when the narrow chat column mounts again', async () => {
  seed();
  const first = { id: 'first', agentId: id(3), sessionId: 'a', tool: 'Read', type: 'file_read', details: { path: 'metrics.md' }, timestamp: 1 } as const;
  const second = { ...first, id: 'second', agentId: id(4), timestamp: 2 };
  useAppStore.setState({ pendingPermissionSessionId: 'a', pendingPermissionRequest: first, queuedPermissionRequests: { a: [second] } });
  render(<><Layout narrow /><SessionMemberBar sessionId="a" /><SessionAgentsPanel /></>);
  await within(screen.getByTestId('session-agents-panel')).findByText(/6 posts/, undefined, { timeout: 5000 });
  fireEvent.click(screen.getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  // Only now does the chat column mount again, with its own member bar.
  const column = render(<SessionMemberBar sessionId="a" />);
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
  column.unmount();
  const holds = within(history()).getAllByRole('button', { name: /^Needs your approval · / });
  expect(holds).toHaveLength(2);
  fireEvent.click(holds[1]);
  expect(useMemberViewStore.getState()).toMatchObject({ approvalReveal: id(4), viewingMemberId: null });
  render(<DecisionSlot />);
  expect(screen.getByTestId('decision-slot').dataset.permissionRequestId).toBe('second');
  expect(useMemberViewStore.getState().approvalReveal).toBeNull();
  act(() => useMemberViewStore.getState().setViewingMemberId(id(1)));
  act(() => useSessionStore.setState({ currentSessionId: 'b' }));
  expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
  // Switched while the workbench covered the chat column: the next member opened in b stays open.
  act(() => useMemberViewStore.getState().setViewingMemberId(id(2, 'b')));
  render(<SessionMemberBar sessionId="b" />);
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(2, 'b'));
});

it('opens the same member again from the panel after following its original post', async () => {
  seed();
  useAppStore.setState({ language: 'en', workbenchCollapsed: false });
  render(<><Layout narrow /><SessionAgentsPanel /><MemberConversationView sessionId="a" /></>);
  const panel = screen.getByTestId('session-agents-panel');
  await within(panel).findByText(/6 posts/, undefined, { timeout: 5000 });
  fireEvent.click(within(panel).getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  const view = await screen.findByTestId('member-conversation-view');
  fireEvent.click(within(view).getByRole('button', { name: 'Original post 5' }));
  expect(useAppStore.getState()).toMatchObject({ workbenchCollapsed: false, activeWorkbenchTab: 'experts' });
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
  fireEvent.click(within(panel).getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
});
