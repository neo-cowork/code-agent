// @vitest-environment jsdom
import React from 'react';
import Database from 'better-sqlite3';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyDurableRunMigrationDraft } from '../../../src/host/services/core/database/migrations/durableRun';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { SwarmTraceWriter } from '../../../src/host/agent/swarmTraceWriter';
import { SwarmTraceRepository } from '../../../src/host/services/core/repositories/SwarmTraceRepository';
import { TeamRecordRepository } from '../../../src/host/services/core/repositories/TeamRecordRepository';
import { getEventBus, shutdownEventBus } from '../../../src/host/services/eventing/bus';
import { createScopedSwarmAgentId, createScopedSwarmMessageId, createSwarmTraceStorageId, getSwarmRunScopeKey, type SwarmEvent, type SwarmRunScope } from '../../../src/shared/contract/swarm';
import type { TeamRecordQuery, TeamPost } from '../../../src/shared/contract/teamRecord';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { LaunchRequestCard } from '../../../src/renderer/components/features/swarm/LaunchRequestCard';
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
let statusOverrides: Record<number, 'running' | 'pending' | 'completed' | 'failed' | 'cancelled'> = {};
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
function checkpoint(
  session: string,
  model: { provider: string; model: string } | Record<number, { provider: string; model: string }>,
  dispatched: number[],
  seq = 1,
  receipts = dispatched,
  explicitNames: Record<number, string> = {},
  division = false,
) {
  const target = scope(session);
  const taskGraph = roles.map((role, i) => ({
    id: id(i, session),
    role,
    task: 'brief',
    dependsOn: [],
    model: 'provider' in model ? model : (model[i] ?? { provider: 'xiaomi', model: 'mimo-v2.6-pro' }),
    tools: [],
    permissionProfile: 'readonly',
    sideEffect: false,
    status: dispatched.includes(i) ? 'dispatched' : 'prepared',
    operationId: 'node:' + i,
    artifactRefs: [],
    ...(explicitNames[i] ? { definition: { explicitName: explicitNames[i] } } : {}),
    ...(division ? { definition: { division: 'library', check: { kind: i === 0 ? 'lead' : i === 5 ? 'review' : 'author' } } } : {}),
  }));
  const state = {
    schemaVersion: 1,
    kind: 'agent_team',
    teamId: target.runId,
    treeId: target.treeId,
    scope: target,
    parentRunId: 'goal',
    taskGraph,
    mailbox: { nextSeq: 1, committedCursor: 0, pending: [], consumedMessageIds: [] },
    ...(division || Object.keys(explicitNames).length > 0 ? { revisions: 1, pendingApprovalRefs: [], runningChildRefs: [] } : {}),
  };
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
    agentId: id(i, session), runId: storage, name: role, role, status: statusOverrides[i] ?? (i === 5 ? 'pending' : 'running'),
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
  statusOverrides = {};
  vi.stubGlobal('codeAgentAPI', { invoke: api, on: () => () => {} });
  useTeamReadingStore.setState({
    positions: {},
    activeTabs: {},
    selectedRunScopes: {},
    highlightedScopeKey: null,
    highlightedMemberId: null,
  });
  useAppStore.setState({ language: 'en', pendingPermissionRequest: null, queuedPermissionRequests: {} });
  useSwarmStore.setState({ activeSessionId: undefined, activeRunId: undefined, activeTreeId: undefined, eventLog: [], agents: [] });
  useSessionStore.setState({ currentSessionId: 'a', sessions: ['a', 'b'].map(session => ({
    id: session, title: 'Brief', modelConfig: useAppStore.getState().modelConfig,
    createdAt: 1, updatedAt: 1, messageCount: 0, turnCount: 0,
    metadata: { teamLead: { roleId: 'plan', recipeId: 'brief', setAt: 1 } },
  })) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); db.close(); });
const openTab = (tab: 'members' | 'flow' | 'logs') => fireEvent.click(screen.getByTestId('team-tab-' + tab));
const openAdvancedFilters = () => {
  if (!screen.queryByTestId('team-history-advanced-filters')) {
    fireEvent.click(screen.getByTestId('team-history-advanced-toggle'));
  }
};
const waitLogsCount = async (count: number) => {
  await waitFor(() => expect(screen.getByTestId('team-tab-logs').textContent).toContain(`(${count})`), { timeout: 5000 });
};
const history = () => screen.getByRole('region', { name: 'Public history' });
const sequences = () => Array.from(history().querySelectorAll('li'), li => Number(li.dataset.seq));
const sync = () => fireEvent(window, new Event('online'));
const select = (label: string, value: string) => {
  openAdvancedFilters();
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
};

it.each(['zh', 'en'] as const)('shows local post time and preserves its exact instant in %s', async language => {
  const time = new Date(2026, 0, 5, 9, 7, 42);
  append(1, { recordedAt: time.getTime() });
  useAppStore.setState({ language });
  render(<SessionAgentsPanel />);
  await waitLogsCount(1);
  openTab('logs');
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
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('0/6');
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + taskId).textContent).toContain(title);
  openTab('logs');
  openAdvancedFilters();
  expect(screen.getByRole('option', { name: title }).getAttribute('value')).toBe(taskId);
  expect(document.body.textContent).not.toContain(taskId);
});

it('drives the conversation and panel with six members, waiting distinct from active, and scoped totals', async () => {
  seed();
  useAppStore.setState({ language: 'zh' });
  render(<><SessionMemberBar sessionId="a" /><SessionAgentsPanel /></>);
  const summary = '0/5 已交付 · 4 人执行 · 1 人待命';
  await waitLogsCount(6);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain(summary);
  expect(screen.getByTestId('team-tab-logs').textContent).toContain('活动日志 (6)');
  expect(screen.getByTestId('session-member-bar-collapsed').textContent).toContain(summary);
  expect(screen.getByTestId('agents-panel-status-' + id(5)).textContent).toContain('待命');
  openTab('logs');
  select('成员', id(5));
  expect(screen.getByTestId('team-history-member-scope').textContent).toContain('审阅员 6 · 0/1');
  expect(screen.getByTestId('team-progress-summary').textContent).toContain(summary);
  fireEvent.click(screen.getByText('清空筛选'));
  expect(screen.queryByTestId('team-history-member-scope')).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm-agent|team_|private-note|submit|running/);
});
it('filters all four fields, restores the original position, reconciles dropped and reordered pushes and restart', async () => {
  seed();
  const view = render(<SessionAgentsPanel />);
  await waitLogsCount(6);
  expect(reads).toEqual(expect.arrayContaining([0, 2, 4]));
  openTab('logs');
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
  await waitLogsCount(55);
  for (const lastEventAt of [90, 70]) act(() => useSwarmStore.setState({ activeSessionId: 'a', lastEventAt }));
  expect(list.scrollTop).toBe(25);
  expect(screen.getByText('First unread').closest('li')?.dataset.seq).toBe('7');
  const expected = host.read(scope('a'));
  expect(sequences().slice(0, 50)).toEqual(expected.posts.map(p => p.seq));
  view.unmount();
  render(<SessionAgentsPanel />);
  await waitLogsCount(55);
  expect(sequences()).toEqual(host.read({ ...scope('a'), limit: 100 }).posts.map(p => p.seq));
  expect(within(history()).getByRole('list').scrollTop).toBe(25);
});
it('cross-session return rejects a foreign post even at the expected sequence', async () => {
  seed();
  append(1, { postId: ref(1) }, 'b');
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);
  openTab('logs');
  select('Recipient', id(1));
  act(() => useSessionStore.setState({ currentSessionId: 'b' }));
  await screen.findByText('Some records are missing');
  await waitFor(() => expect(screen.getByTestId('team-tab-logs').textContent).not.toContain('(6)'));
  openTab('logs');
  await screen.findByRole('region', { name: 'Public history' });
  expect(sequences()).toEqual([]);
  expect(screen.getByText('Some records are missing')).toBeTruthy();
  act(() => useSessionStore.setState({ currentSessionId: 'a' }));
  await waitLogsCount(6);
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
  await waitFor(() => expect(screen.getByTestId('team-progress-summary').textContent).toMatch(/0\/6 delivered · 3 executing/));
  const slot = screen.getByTestId('decision-slot');
  expect(slot.dataset.permissionRequestId).toBe('other');
  const urgent = screen.getByTestId('team-urgent-actions');
  fireEvent.click(within(urgent).getByRole('button', { name: /Needs your approval/ }));
  expect(slot.dataset.permissionRequestId).toBe('request');
  expect(document.activeElement?.closest('[data-permission-request-id]')).toBe(slot);
  expect(document.activeElement?.tagName).toBe('BUTTON');
  expect(within(urgent).getByRole('button', { name: /Returned for revision/ })).toBeTruthy();
  openTab('logs');
  select('Member', id(1));
  expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Researcher 2 · 0/2');
  append(8, { kind: 'submit', taskId: id(1), memberId: id(1), audience: [id(2)], version: 'v2' });
  append(9, { kind: 'accept', taskId: id(1), memberId: id(2), version: 'v2', originalPostIds: [ref(8)] });
  sync();
  await waitFor(() => expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Researcher 2 · 1/2'));
  append(10, { kind: 'submit', taskId: id(1), memberId: id(1), audience: [id(2)], version: 'v3' });
  append(11, { kind: 'accept', taskId: id(1), memberId: id(2), version: 'v2', originalPostIds: [ref(8)] });
  sync();
  await waitFor(() => expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Researcher 2 · 0/2'));
  expect(screen.queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(document.body.textContent).not.toMatch(/swarm-agent|private-note|v3|team_|复核/);
});
it('distinguishes empty, interrupted and missing history without exposing errors', async () => {
  render(<SessionAgentsPanel />);
  await waitLogsCount(0);
  openTab('logs');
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
  expect(screen.queryByTestId('team-panel-tabs')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Public history' })).toBeNull();
  expect(reads).toEqual([]);
});

it.each(['single_helper', 'recipe'])('keeps %s on the ordinary member path', async run => {
  otherRun = run;
  render(<SessionAgentsPanel />);
  await screen.findByTestId('agents-panel-open-' + id(0));
  expect(screen.queryByTestId('team-panel-tabs')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Public history' })).toBeNull();
  expect(reads).toEqual([]);
});

it('returns to post six after following, jumping and receiving another page without reading it', async () => {
  seed();
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);
  openTab('logs');
  const list = within(history()).getByRole('list');
  Object.defineProperties(list, { scrollHeight: { value: 600, configurable: true }, clientHeight: { value: 200 } });
  list.scrollTop = 400;
  fireEvent.click(screen.getByRole('button', { name: 'Original post 5' }));
  for (let seq = 7; seq <= 60; seq++) append(seq);
  Object.defineProperty(list, 'scrollHeight', { value: 6000 });
  sync();
  await waitLogsCount(60);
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
  await waitLogsCount(7);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('0/5');
  expect(screen.getByTestId('team-tab-members').getAttribute('aria-selected')).toBe('true');
  const pin = within(screen.getByTestId('team-urgent-actions')).getByRole('button', { name: /Returned for revision/ });
  fireEvent.click(pin);
  // Clicking pinned return auto-switches to Activity Log tab and focuses the target post.
  expect(screen.getByTestId('team-tab-logs').getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.getAttribute('data-seq')).toBe(first ? '6' : '7');
  append(8, { ...submission, version: 'v2', audience: [...submission.audience] });
  sync();
  await waitLogsCount(8);
  expect(screen.queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('0/5');
});

it('keeps a multicast submission awaiting review until every addressed reviewer accepts it', async () => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2), id(3)], version: 'v1' });
  const accept = (seq: number, reviewer: number) => append(seq, { kind: 'accept', memberId: id(reviewer), taskId: id(1),
    version: 'v1', audience: [id(1)], originalPostIds: [ref(5)] });
  accept(6, 2);
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('0/5');
  expect(screen.getByTestId('agents-panel-status-' + id(1)).textContent).toContain('Awaiting review');
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Researcher 2');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Awaiting review');
  accept(7, 3);
  sync();
  await waitLogsCount(7);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('1/5');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Researcher 2');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Accepted');
});

it('clears a hand-off once the downstream task finishes without returning it', async () => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v1' });
  render(<SessionAgentsPanel />);
  await waitLogsCount(5);
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Researcher 2');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Awaiting review');
  append(6, { kind: 'submit', memberId: id(2), taskId: id(2), audience: [], version: 'v1', originalPostIds: [ref(2)] });
  sync();
  await waitLogsCount(6);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('2/5');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Delivered');
  const lateReturn = { kind: 'return', memberId: id(2), taskId: id(1), audience: [id(1)], version: 'v1', originalPostIds: [ref(5)] } as const;
  append(7, { ...lateReturn, audience: [id(1)], originalPostIds: [ref(5)] });
  sync();
  await waitLogsCount(7);
  expect(within(screen.getByTestId('team-urgent-actions')).getByRole('button', { name: 'Returned for revision · Task 1 · 7' })).toBeTruthy();
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('1/5');
  openTab('logs');
  select('Member', id(1));
  expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Researcher 2 · 0/1');
  append(8, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v2', originalPostIds: [ref(7)] });
  append(9, { ...lateReturn, audience: [id(1)], originalPostIds: [ref(5)] });
  sync();
  await waitLogsCount(9);
  expect(screen.queryByRole('button', { name: /Returned for revision/ })).toBeNull();
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('1/5');
  expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Researcher 2 · 0/1');
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Awaiting review');
});

it.each(['block', 'cancel'] as const)('keeps a hand-off awaiting review when its only downstream task ends with %s', async kind => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  append(5, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [id(2)], version: 'v1' });
  append(6, { kind, taskId: id(2), audience: [id(2)], originalPostIds: [ref(2)] });
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);
  expect(screen.getByTestId('team-progress-summary').textContent).toContain('0/5');
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Researcher 2');
  expect(screen.getByTestId('team-flow-node-' + id(1)).textContent).toContain('Awaiting review');
});

it('keeps a cancelled waiting member on their own deliverable list', async () => {
  seed();
  append(7, { kind: 'cancel', taskId: id(5), audience: [id(5)] });
  render(<SessionAgentsPanel />);
  await waitLogsCount(7);
  openTab('flow');
  expect(screen.getByTestId('team-flow-node-' + id(5)).textContent).toContain('Reviewer 6');
  expect(screen.getByTestId('team-flow-node-' + id(5)).textContent).toContain('Cancelled');
  openTab('logs');
  select('Member', id(5));
  expect(screen.getByTestId('team-history-member-scope').textContent).toContain('Reviewer 6 · 0/1');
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
  ['zh', '小米 MiMo / MiMo v2.6 Pro', '实际模型 · 小米 MiMo / MiMo v2.6 Pro · 来源：本次运行记录',
    'DeepSeek / DeepSeek Chat', '实际模型 · DeepSeek / DeepSeek Chat · 来源：本次运行记录',
    '实际模型 · 尚未开始运行', '实际模型 · 未记录'],
  ['en', 'Xiaomi MiMo / MiMo v2.6 Pro', "Actual model · Xiaomi MiMo / MiMo v2.6 Pro · source: this run's record",
    'DeepSeek / DeepSeek Chat', "Actual model · DeepSeek / DeepSeek Chat · source: this run's record",
    'Actual model · Not started yet', 'Actual model · Not recorded'],
] as const)('shows each member the model its own run dispatched it on in %s', async (language, xiaomiPair, xiaomi, deepseekPair, deepseek, waiting, unrecorded) => {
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
  // Nothing guessed before the record loads.
  expect(document.body.textContent).not.toContain(modelLabel);
  expect(screen.queryByTestId('team-shared-model')).toBeNull();
  gate = null;
  release();
  // Homogeneous dispatched members hoist model ONCE to header, never repeating on rows 1..4; pending/unrecorded stay per-row.
  await waitFor(() => expect(screen.getByTestId('team-shared-model').textContent).toBe(`${xiaomiPair} × 4`));
  expect(screen.getByTestId('team-shared-model').getAttribute('title')).toBe(xiaomi);
  for (const i of [1, 2, 3, 4]) expect(screen.queryByTestId('agents-panel-model-' + id(i))).toBeNull();
  expect(row(5)).toContain(waiting);
  expect(row(0)).toContain(unrecorded);
  act(() => useSessionStore.setState({ currentSessionId: 'b' }));
  await waitFor(() => expect(screen.getByTestId('team-shared-model').textContent).toBe(deepseekPair));
  expect(screen.getByTestId('team-shared-model').getAttribute('title')).toBe(deepseek);
  expect(row(2, 'b')).toContain(unrecorded);
  expect(document.body.textContent).not.toMatch(/MiMo/);
  act(() => useSessionStore.setState({ currentSessionId: 'a' }));
  await waitFor(() => expect(screen.getByTestId('team-shared-model').textContent).toBe(`${xiaomiPair} × 4`));
  expect(document.body.textContent).not.toMatch(/DeepSeek|xiaomi|deepseek-chat|mimo-v2/);
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [1, 2, 3, 4, 5], 2, []);
  append(7, { taskId: id(5), audience: [id(5)] });
  db.prepare('UPDATE team_handoffs SET event_key=? WHERE seq=7').run(JSON.stringify(['assign', id(5)]));
  sync();
  await waitFor(() => expect(screen.getByTestId('team-shared-model').textContent).toBe(`${xiaomiPair} × 5`));
  expect(screen.queryByTestId('agents-panel-model-' + id(5))).toBeNull();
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
  await waitLogsCount(6);
  const collapsed = () => useAppStore.getState().workbenchCollapsed;
  const open = () => act(() => useAppStore.setState({ workbenchCollapsed: false }));
  open();
  fireEvent.click(screen.getByTestId('agents-panel-open-' + id(1)));
  expect(collapsed()).toBe(narrow);
  open();
  fireEvent.click(within(screen.getByTestId('team-urgent-actions')).getByRole('button', { name: /^Needs your approval · / }));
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
  await waitLogsCount(6);
  fireEvent.click(screen.getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  // Only now does the chat column mount again, with its own member bar.
  const column = render(<SessionMemberBar sessionId="a" />);
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
  column.unmount();
  const holds = within(screen.getByTestId('team-urgent-actions')).getAllByRole('button', { name: /^Needs your approval · / });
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
  await waitLogsCount(6);
  fireEvent.click(within(panel).getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  const view = await screen.findByTestId('member-conversation-view');
  fireEvent.click(within(view).getByRole('button', { name: 'Original post 5' }));
  expect(useAppStore.getState()).toMatchObject({ workbenchCollapsed: false, activeWorkbenchTab: 'experts' });
  expect(within(panel).getByTestId('team-tab-logs').getAttribute('aria-selected')).toBe('true');
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
  openTab('members');
  fireEvent.click(within(panel).getByTestId('agents-panel-open-' + id(1)));
  expect(useAppStore.getState().workbenchCollapsed).toBe(true);
  expect(useMemberViewStore.getState().viewingMemberId).toBe(id(1));
});

// ---------------------------------------------------------------------------
// Expert Panel UX Redesign dedicated coverage
// ---------------------------------------------------------------------------

it('defaults to Deliverables & Members tab, groups cancelled members, toggles inline deliverable preview, and navigates Flow & Logs tabs', async () => {
  seed();
  report = '# Findings\nMedian visits: 7 across all regions.';
  statusOverrides = { 1: 'completed', 5: 'cancelled' };
  useAppStore.setState({ language: 'zh' });
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);

  // Default tab is Deliverables & Members (交付与成员)
  expect(screen.getByTestId('team-tab-members').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('team-tab-members').textContent).toBe('交付与成员');
  expect(screen.getByTestId('team-tab-flow').textContent).toBe('协作流');
  expect(screen.getByTestId('team-tab-logs').textContent).toBe('活动日志 (6)');
  expect(screen.getByTestId('team-tabpanel-members')).toBeTruthy();
  expect(screen.queryByTestId('team-tabpanel-flow')).toBeNull();
  expect(screen.queryByTestId('team-tabpanel-logs')).toBeNull();

  // Cancelled member visually grouped and demoted
  expect(screen.getByTestId('team-tabpanel-members').textContent).toContain('已取消 (1)');
  expect(screen.getByTestId('agents-panel-row-' + id(5)).className).toContain('border-dashed');

  // Inline deliverable preview toggle expands and collapses finalOutput
  const previewToggle = screen.getByTestId('team-member-preview-toggle-' + id(1));
  expect(previewToggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByTestId('team-member-preview-' + id(1))).toBeNull();
  fireEvent.click(previewToggle);
  expect(previewToggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByTestId('team-member-preview-' + id(1)).textContent).toContain('Median visits: 7 across all regions.');
  fireEvent.click(previewToggle);
  expect(screen.queryByTestId('team-member-preview-' + id(1))).toBeNull();

  // Switch to Flow tab -> click node -> returns to Members tab and highlights member
  openTab('flow');
  expect(screen.getByTestId('team-tabpanel-flow')).toBeTruthy();
  expect(screen.queryByTestId('team-tabpanel-members')).toBeNull();
  fireEvent.click(screen.getByTestId('team-flow-node-' + id(1)));
  expect(screen.getByTestId('team-tab-members').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('agents-panel-row-' + id(1)).dataset.highlighted).toBe('true');

  // Clicking member card "原帖 N ›" auto-switches to Activity Log tab and focuses target post
  fireEvent.click(within(screen.getByTestId('agents-panel-row-' + id(2))).getByRole('button', { name: /原帖 6/ }));
  expect(screen.getByTestId('team-tab-logs').getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.getAttribute('data-seq')).toBe('6');

  // Activity Log category chips filter posts & advanced filters stay collapsed until toggled
  expect(screen.queryByTestId('team-history-advanced-filters')).toBeNull();
  fireEvent.click(screen.getByTestId('team-history-chip-deliver'));
  expect(Array.from(screen.getByRole('region', { name: '协作记录' }).querySelectorAll('li'), li => Number(li.dataset.seq))).toEqual([5, 6]);
  fireEvent.click(screen.getByTestId('team-history-chip-dispatch'));
  expect(Array.from(screen.getByRole('region', { name: '协作记录' }).querySelectorAll('li'), li => Number(li.dataset.seq))).toEqual([1, 2, 3, 4]);
  fireEvent.click(screen.getByTestId('team-history-chip-all'));
  expect(Array.from(screen.getByRole('region', { name: '协作记录' }).querySelectorAll('li'), li => Number(li.dataset.seq))).toEqual([1, 2, 3, 4, 5, 6]);
  fireEvent.click(screen.getByTestId('team-history-advanced-toggle'));
  expect(screen.getByTestId('team-history-advanced-filters')).toBeTruthy();
});

it('displays business explicitName consistently across member cards, flow nodes, activity log, and member conversation', async () => {
  seed();
  checkpoint(
    'a',
    { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
    [1, 2, 3, 4],
    1,
    [1, 2, 3, 4],
    { 1: '安全基线审计员', 2: '合规清单整理员' },
  );
  useAppStore.setState({ language: 'zh' });
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);

  // Member card shows business explicitName as primary title + underlying role as secondary tag
  const row1 = screen.getByTestId('agents-panel-row-' + id(1));
  expect(row1.textContent).toContain('安全基线审计员');
  expect(row1.textContent).toContain('调研员');

  // Flow tab uses business explicitName in node title and handoff relations
  openTab('flow');
  const flowNode1 = screen.getByTestId('team-flow-node-' + id(1));
  expect(flowNode1.textContent).toContain('安全基线审计员');
  expect(flowNode1.textContent).toContain('合规清单整理员');

  // Activity Log uses business explicitName in humanized post copy and member filter options
  openTab('logs');
  const region = screen.getByRole('region', { name: '协作记录' });
  expect(region.textContent).toContain('安全基线审计员');
  expect(region.textContent).toContain('合规清单整理员');
  openAdvancedFilters();
  expect(within(screen.getByRole('combobox', { name: '成员' })).getByRole('option', { name: '安全基线审计员' })).toBeTruthy();

  // MemberConversationView header aligns with business explicitName + role subtitle
  useMemberViewStore.setState({ viewingMemberId: id(1) });
  cleanup();
  render(<MemberConversationView sessionId="a" />);
  expect(await screen.findByRole('heading', { name: '安全基线审计员' })).toBeTruthy();
  expect(screen.getByText('调研员')).toBeTruthy();
});

it.each(['zh', 'en'] as const)('names a one-off division by duty and revises only the run in progress in %s', async language => {
  seed();
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [1, 2], 1, [1, 2], {}, true);
  const target = scope('a');
  // The conversation still belongs to an earlier recipe lead who has another duty in this run.
  useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({
    ...session, metadata: { teamLead: { roleId: 'explore', recipeId: 'brief', setAt: 1 } },
  })) }));
  useAppStore.setState({ language });
  act(() => useSwarmStore.setState({ activeSessionId: 'a', activeRunId: target.runId, activeTreeId: target.treeId }));
  const lead = language === 'zh' ? '主理人' : 'Lead';
  const researcher = language === 'zh' ? '调研员 2' : 'Researcher 2';
  const revise = language === 'zh' ? '调整未完成的调查范围' : 'Revise open investigations';
  render(<>
    <LaunchRequestCard request={{
      ...target, id: 'division', status: 'approved', requestedAt: 1, resolvedAt: 2, summary: 'Brief', agentCount: 2,
      dependencyCount: 1, writeAgentCount: 1, tasks: [
        { id: id(0), role: 'plan', task: 'Save', divisionDuty: 'lead', tools: [], writeAccess: true },
        { id: id(1), role: 'explore', task: 'Check', divisionDuty: 'author', tools: ['Read'], writeAccess: false },
      ],
    }} />
    <SessionAgentsPanel />
  </>);
  await waitLogsCount(6);
  expect(screen.getByTestId('launch-roster-row-' + id(0)).textContent).toContain(lead);
  expect(screen.getByTestId('launch-roster-row-' + id(1)).textContent).toContain(researcher);
  // One name per member, with neither the recipe lead mark nor the underlying role beside it.
  expect(screen.getByTestId('agents-panel-open-' + id(0)).textContent).toMatch(new RegExp(lead + '$'));
  expect(screen.getByTestId('agents-panel-open-' + id(1)).textContent).toMatch(new RegExp(researcher + '$'));
  for (const tab of ['members', 'flow', 'logs'] as const) {
    openTab(tab);
    expect(screen.getByRole('button', { name: revise })).toBeTruthy();
  }
  act(() => useSwarmStore.setState({ activeRunId: scope('b').runId }));
  expect(screen.queryByRole('button', { name: revise })).toBeNull();
});

it.each(['zh', 'en'] as const)('counts one-off work as delivered only once accepted, alike in the card and the panel in %s', async language => {
  for (let seq = 1; seq <= 4; seq++) append(seq);
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [1, 2], 1, [1, 2], {}, true);
  statusOverrides = { 1: 'completed' };
  append(5, { kind: 'submit', memberId: id(1), audience: [id(5)], version: 'v1', originalPostIds: [ref(1)] });
  useAppStore.setState({ language });
  render(<>
    <LaunchRequestCard request={{
      ...scope('a'), id: 'division', status: 'approved', requestedAt: 1, resolvedAt: 2, summary: 'Brief', agentCount: roles.length,
      dependencyCount: 1, writeAgentCount: 1, tasks: roles.map((role, i) => ({
        id: id(i), role, task: 'Check', divisionDuty: i === 0 ? 'lead' : i === 5 ? 'review' : 'author', tools: [], writeAccess: i === 0,
      })),
    }} />
    <SessionAgentsPanel />
  </>);
  await waitLogsCount(5);
  const review = language === 'zh' ? '待复核' : 'Awaiting review';
  const grouped = language === 'zh' ? '已交付 (1)' : 'Delivered (1)';
  const agree = (count: string) => {
    expect(screen.getByTestId('launch-delivery-pill').textContent).toContain(count);
    expect(screen.getByTestId('team-progress-summary').textContent).toContain(count);
  };
  await waitFor(() => agree('0/6'));
  // The lead's one write is the saved brief. No member of a division works in a copy of the project.
  expect(screen.queryByTestId('swarm-launch-task-isolated-' + id(0))).toBeNull();
  expect(screen.getByTestId('launch-roster-row-' + id(1)).textContent).toContain(review);
  expect(screen.getByTestId('agents-panel-status-' + id(1)).textContent).toBe(review);
  expect(screen.queryByText(grouped)).toBeNull();
  append(6, { kind: 'accept', memberId: id(5), taskId: id(1), audience: [id(1)], version: 'v1', originalPostIds: [ref(5)] });
  sync();
  await waitFor(() => agree('1/6'));
  expect(screen.getByTestId('launch-roster-row-' + id(1)).textContent).not.toContain(review);
  expect(screen.getByText(grouped)).toBeTruthy();
});

it('renders per-row model badges instead of a shared header badge when dispatched members use heterogeneous models', async () => {
  seed();
  checkpoint(
    'a',
    {
      1: { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
      2: { provider: 'deepseek', model: 'deepseek-chat' },
      3: { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
      4: { provider: 'deepseek', model: 'deepseek-chat' },
    },
    [1, 2, 3, 4],
  );
  useAppStore.setState({ language: 'en' });
  render(<SessionAgentsPanel />);
  await waitLogsCount(6);

  await waitFor(() => expect(screen.getByTestId('agents-panel-model-' + id(1)).textContent).toContain('Xiaomi MiMo / MiMo v2.6 Pro'));
  expect(screen.queryByTestId('team-shared-model')).toBeNull();
  expect(screen.getByTestId('agents-panel-model-' + id(2)).textContent).toContain('DeepSeek / DeepSeek Chat');
  expect(screen.getByTestId('agents-panel-model-' + id(5)).textContent).toContain('Actual model · Not started yet');
  expect(screen.getByTestId('agents-panel-model-' + id(0)).textContent).toContain('Actual model · Not recorded');
});

it('links LaunchRequestCard roster rows to right-panel member highlight, collapses raw prompts, and avoids bulky alert banners', async () => {
  seed();
  append(7, { kind: 'submit', memberId: id(1), taskId: id(1), audience: [], version: 'v2', originalPostIds: [ref(6)] });
  append(8, { kind: 'cancel', taskId: id(5), audience: [id(5)] });
  statusOverrides = { 1: 'completed', 2: 'completed', 3: 'cancelled', 4: 'cancelled', 5: 'cancelled' };
  const targetScope = scope('a');
  const scopeKey = getSwarmRunScopeKey(targetScope);
  useAppStore.setState({ language: 'zh', activeWorkbenchTab: null });
  // Start right panel on Activity Log tab to verify LaunchRequestCard click switches it back to Deliverables & Members.
  useTeamReadingStore.getState().setActiveTab(scopeKey, 'logs');

  const approvedRequest = {
    id: 'launch-ux',
    sessionId: targetScope.sessionId,
    runId: targetScope.runId,
    treeId: targetScope.treeId,
    status: 'approved' as const,
    requestedAt: 1,
    resolvedAt: 2,
    summary: '安全与合规巡检',
    agentCount: 2,
    dependencyCount: 0,
    writeAgentCount: 1,
    tasks: [
      { id: id(1), role: 'explore', explicitName: '安全基线审计员', task: '详细原始提示词：检查安全策略与权限配置。', tools: [], writeAccess: false },
      { id: id(5), role: 'reviewer', explicitName: '终审复核员', task: '详细原始提示词：核对交付清单并出具报告。', tools: [], writeAccess: true },
    ],
  };

  render(
    <>
      <LaunchRequestCard request={approvedRequest} />
      <SessionMemberBar sessionId="a" />
      <SessionAgentsPanel />
    </>,
  );

  await waitLogsCount(8);
  const card = screen.getByTestId('swarm-launch-history');
  // Compact neutral pills in header; no bulky alert banner inside LaunchRequestCard
  expect(within(card).queryByRole('alert')).toBeNull();
  expect(within(card).getByTestId('launch-run-state-pill').textContent).toBe('已停止');
  expect(within(card).getByTestId('launch-delivery-pill').textContent).toBe('1/2 已交付');

  // Role roster renders business explicitName, permission pills, and cancelled strikethrough
  const row1 = within(card).getByTestId('launch-roster-row-' + id(1));
  expect(row1.textContent).toContain('安全基线审计员');
  expect(row1.textContent).toContain('只读');
  expect(row1.textContent).toContain('已交付');
  const row5 = within(card).getByTestId('launch-roster-row-' + id(5));
  expect(row5.textContent).toContain('终审复核员');
  expect(row5.textContent).toContain('可写');
  expect(row5.textContent).toContain('已取消');

  // Raw prompts remain collapsed under secondary toggle until clicked
  const rawPrompts = within(card).getByTestId('launch-raw-prompts') as HTMLDetailsElement;
  expect(rawPrompts.open).toBe(false);
  expect(within(rawPrompts).queryByRole('list')).toBeNull();
  fireEvent.click(rawPrompts.querySelector('summary')!);
  expect(rawPrompts.open).toBe(true);
  expect(within(rawPrompts).getByRole('list').textContent).toContain('详细原始提示词：检查安全策略与权限配置。');

  // Clicking a member row opens experts tab, switches to Members tab, and highlights the member card
  fireEvent.click(row1);
  expect(useAppStore.getState().activeWorkbenchTab).toBe('experts');
  expect(screen.getByTestId('team-tab-members').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('agents-panel-row-' + id(1)).dataset.highlighted).toBe('true');

  // SessionMemberBar shows compact human status without raw "0 人执行 · 0 人待命 · N 条记录" noise
  const bar = screen.getByTestId('session-member-bar-collapsed');
  expect(bar.textContent).toContain('1/5 已交付');
  expect(bar.textContent).toContain('3 已取消');
  expect(bar.textContent).toContain('查看交付');
  expect(bar.textContent).not.toMatch(/0 人执行|0 人待命|条记录/);
});

// ---------------------------------------------------------------------------
// PR #5310 ai-review Important #1 & #2 regression tests
// ---------------------------------------------------------------------------

it('renders inline deliverable preview from real metadata-only SwarmTraceWriter filesChanged and TeamRecord submit posts when finalOutput is stripped', async () => {
  const target = scope('a');
  const storageId = createSwarmTraceStorageId(target);
  const traceDb = new Database(':memory:');
  applySchema(traceDb, createLogger('TeamTraceFixture'));
  const traceRepo = new SwarmTraceRepository(traceDb);
  const writer = new SwarmTraceWriter(traceRepo);

  const member1 = id(1);
  const member2 = id(2);
  const changedPaths = ['/workspace/docs/audit-report.md', '/workspace/src/policy.ts'];

  try {
    writer.install();
    const bus = getEventBus();
    const publish = (event: SwarmEvent) => bus.publish('swarm', event.type, event, { sessionId: target.sessionId });

    publish({
      type: 'swarm:started',
      timestamp: 100,
      sessionId: target.sessionId,
      runId: target.runId,
      treeId: target.treeId,
      traceDetail: 'metadata',
      data: {
        statistics: { total: 2, completed: 0, failed: 0, running: 2, pending: 0, parallelPeak: 2, totalTokens: 0, totalToolCalls: 0 },
      },
    });
    publish({
      type: 'swarm:agent:completed',
      timestamp: 200,
      sessionId: target.sessionId,
      runId: target.runId,
      treeId: target.treeId,
      traceDetail: 'metadata',
      data: {
        agentId: member1,
        agentState: {
          id: member1,
          name: 'explore',
          role: 'explore',
          status: 'completed',
          startTime: 100,
          endTime: 200,
          iterations: 2,
          toolCalls: 3,
          filesChanged: changedPaths,
          finalOutput: 'SENSITIVE_BODY_MUST_BE_STRIPPED_BY_METADATA_MODE',
        },
      },
    });
    publish({
      type: 'swarm:agent:completed',
      timestamp: 250,
      sessionId: target.sessionId,
      runId: target.runId,
      treeId: target.treeId,
      traceDetail: 'metadata',
      data: {
        agentId: member2,
        agentState: {
          id: member2,
          name: 'tester',
          role: 'tester',
          status: 'completed',
          startTime: 100,
          endTime: 250,
          iterations: 1,
          toolCalls: 1,
          filesChanged: [],
          finalOutput: 'ANOTHER_STRIPPED_OUTPUT',
        },
      },
    });
    publish({
      type: 'swarm:completed',
      timestamp: 300,
      sessionId: target.sessionId,
      runId: target.runId,
      treeId: target.treeId,
      traceDetail: 'metadata',
      data: {
        statistics: { total: 2, completed: 2, failed: 0, running: 0, pending: 0, parallelPeak: 2, totalTokens: 0, totalToolCalls: 4 },
        result: { success: true, totalTime: 200 },
      },
    });
    await writer.dispose();

    // Verify real host metadata projection genuinely stripped finalOutput while preserving host filesChanged.
    const persisted = traceRepo.getRunDetail(storageId);
    expect(persisted).not.toBeNull();
    const persistedMember1 = persisted!.agents.find(a => a.agentId === member1);
    expect(persistedMember1?.finalOutput).toBeFalsy();
    expect(persistedMember1?.filesChanged).toEqual(changedPaths);

    // Seed real TeamRecordRepository submit + accept handoff posts + explicitName checkpoint.
    append(1, { kind: 'assign', taskId: member1, audience: [member1], recordedAt: new Date(2026, 0, 5, 10, 0).getTime() });
    append(2, { kind: 'assign', taskId: member2, audience: [member2], recordedAt: new Date(2026, 0, 5, 10, 1).getTime() });
    append(3, {
      kind: 'submit',
      memberId: member1,
      taskId: member1,
      audience: [member2],
      version: 'v1',
      originalPostIds: [ref(1)],
      recordedAt: new Date(2026, 0, 5, 10, 5).getTime(),
    });
    append(4, {
      kind: 'accept',
      memberId: member2,
      taskId: member1,
      audience: [member1],
      version: 'v1',
      originalPostIds: [ref(3)],
      recordedAt: new Date(2026, 0, 5, 10, 6).getTime(),
    });
    checkpoint(
      'a',
      { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
      [1, 2],
      1,
      [1, 2],
      { 1: '安全基线审计员', 2: '终审复核员' },
    );

    vi.stubGlobal('codeAgentAPI', {
      invoke: async (channel: string, query: TeamRecordQuery & { runId?: string }) => {
        if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) {
          return traceRepo.listRuns(5).filter(item => item.sessionId === target.sessionId);
        }
        if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return traceRepo.getRunDetail(query.runId!);
        if (channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD) return host.read({ ...query, limit: 20 });
        return null;
      },
      on: () => () => {},
    });

    useAppStore.setState({ language: 'zh' });
    render(<SessionAgentsPanel />);
    await waitLogsCount(4);

    // Preview toggle renders even though finalOutput was stripped by traceDetail: 'metadata'.
    const toggle = screen.getByTestId('team-member-preview-toggle-' + member1);
    expect(toggle.textContent).toContain('audit-report.md');
    expect(document.body.textContent).not.toContain('SENSITIVE_BODY_MUST_BE_STRIPPED_BY_METADATA_MODE');

    fireEvent.click(toggle);
    const preview = screen.getByTestId('team-member-preview-' + member1);
    // Host-verified changed files with basenames + full path title
    const auditBadge = within(preview).getByText('audit-report.md');
    expect(auditBadge.getAttribute('title')).toBe('/workspace/docs/audit-report.md');
    const policyBadge = within(preview).getByText('policy.ts');
    expect(policyBadge.getAttribute('title')).toBe('/workspace/src/policy.ts');
    // Submitted deliverable receipt + handoff recipient business name + localized timestamp
    expect(preview.textContent).toContain('任务 1');
    expect(preview.textContent).toContain('终审复核员');
    expect(preview.textContent).toContain('2026/01/05 10:05');

    // Clicking preview "原帖 3 ›" auto-switches to Activity Log and focuses seq 3
    fireEvent.click(within(preview).getByTestId('team-member-preview-post-3'));
    expect(screen.getByTestId('team-tab-logs').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement?.getAttribute('data-seq')).toBe('3');
  } finally {
    await writer.dispose();
    shutdownEventBus();
    traceDb.close();
  }
});

it('switches right panel to a historical Team A run when clicking its LaunchRequestCard member and returns to active Team B via team-return-latest', async () => {
  const scopeA: SwarmRunScope = { sessionId: 'a', treeId: 'tree-a', runId: 'team_' + '1'.repeat(32) };
  const scopeB: SwarmRunScope = { sessionId: 'a', treeId: 'tree-b', runId: 'team_' + '2'.repeat(32) };
  const storageA = createSwarmTraceStorageId(scopeA);
  const storageB = createSwarmTraceStorageId(scopeB);
  const keyA = getSwarmRunScopeKey(scopeA);
  const keyB = getSwarmRunScopeKey(scopeB);

  const memberA = createScopedSwarmAgentId(scopeA, 'agent_explore_1');
  const memberB = createScopedSwarmAgentId(scopeB, 'agent_explore_1');

  db.prepare("DELETE FROM durable_runs WHERE session_id='a'").run();
  for (const [sc, key, memberId, explicitName, postCount, runStatus] of [
    [scopeA, keyA, memberA, '历史调研员', 2, 'completed'],
    [scopeB, keyB, memberB, '当前架构师', 3, 'running'],
  ] as const) {
    if (runStatus === 'completed') {
      db.prepare("INSERT INTO durable_runs(run_id,session_id,engine_kind,status,attempt,envelope_json,created_at,updated_at,terminal_event_seq,terminal_at) VALUES(?,?,'agent_team','completed',1,'{}',1,2,2,2)")
        .run(sc.runId, sc.sessionId);
    } else {
      db.prepare("INSERT INTO durable_runs(run_id,session_id,engine_kind,status,attempt,envelope_json,created_at,updated_at) VALUES(?,?,'agent_team','running',1,'{}',1,1)")
        .run(sc.runId, sc.sessionId);
    }
    db.prepare('INSERT INTO team_records VALUES(?,?,0,0)').run(key, sc.runId);
    for (let seq = 1; seq <= postCount; seq++) {
      const post: TeamPost = {
        seq,
        postId: createScopedSwarmMessageId(sc, 'public-' + seq),
        kind: seq === 1 ? 'assign' : 'submit',
        memberId: seq === 1 ? undefined : memberId,
        taskId: memberId,
        workstreamId: sc.runId,
        goalId: 'goal',
        audience: seq === 1 ? [memberId] : [],
        version: seq === 1 ? undefined : 'v1',
        originalPostIds: [],
        recordedAt: seq * 1000,
      };
      db.prepare('INSERT INTO team_handoffs VALUES(?,?,?,?)').run(sc.runId, key, seq, JSON.stringify(['assign', memberId, seq]));
      db.prepare('INSERT INTO team_posts VALUES(?,?,?,?)').run(key, seq, post.postId, JSON.stringify(post));
      db.prepare('UPDATE team_records SET last_seq=? WHERE scope=?').run(seq, key);
    }
    const state = {
      schemaVersion: 1,
      kind: 'agent_team',
      teamId: sc.runId,
      treeId: sc.treeId,
      scope: sc,
      parentRunId: 'goal',
      revisions: 1,
      pendingApprovalRefs: [],
      runningChildRefs: [],
      taskGraph: [{
        id: memberId,
        role: 'explore',
        task: 'brief',
        dependsOn: [],
        model: { provider: 'xiaomi', model: 'mimo-v2.6-pro' },
        tools: [],
        permissionProfile: 'readonly',
        sideEffect: false,
        status: 'dispatched',
        operationId: 'node:1',
        artifactRefs: [],
        definition: { explicitName },
      }],
      mailbox: { nextSeq: 1, committedCursor: 0, pending: [], consumedMessageIds: [] },
    };
    db.prepare("INSERT INTO durable_run_checkpoints VALUES(?,1,1,1,'running','{}',?,'x',1)").run(sc.runId, JSON.stringify(state));
  }

  const runA = { id: storageA, sessionId: 'a', status: 'completed', startedAt: 100, endedAt: 200, totalTokensIn: 10, totalTokensOut: 20 };
  const runB = { id: storageB, sessionId: 'a', status: 'running', startedAt: 300, endedAt: null, totalTokensIn: 30, totalTokensOut: 40 };
  const detailByStorageId: Record<string, unknown> = {
    [storageA]: {
      run: runA,
      events: [],
      agents: [{ agentId: memberA, runId: storageA, name: 'explore', role: 'explore', status: 'completed', toolCalls: 1, tokensIn: 10, tokensOut: 20, filesChanged: [] }],
    },
    [storageB]: {
      run: runB,
      events: [],
      agents: [{ agentId: memberB, runId: storageB, name: 'explore', role: 'explore', status: 'running', toolCalls: 2, tokensIn: 30, tokensOut: 40, filesChanged: [] }],
    },
  };

  vi.stubGlobal('codeAgentAPI', {
    invoke: async (channel: string, query: TeamRecordQuery & { runId?: string }) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return [runB, runA];
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return detailByStorageId[query.runId ?? ''] ?? null;
      if (channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD) return host.read({ ...query, limit: 20 });
      return null;
    },
    on: () => () => {},
  });

  useAppStore.setState({ language: 'zh', activeWorkbenchTab: null });
  useSwarmStore.setState({ activeSessionId: 'a', activeRunId: scopeB.runId, activeTreeId: scopeB.treeId, agents: [], eventLog: [] });

  const launchA = {
    id: 'launch-a',
    ...scopeA,
    status: 'approved' as const,
    requestedAt: 100,
    resolvedAt: 101,
    summary: '历史任务 A',
    agentCount: 1,
    dependencyCount: 0,
    writeAgentCount: 0,
    tasks: [{ id: memberA, role: 'explore', explicitName: '历史调研员', task: '检查历史方案', tools: [], writeAccess: false }],
  };
  const launchB = {
    id: 'launch-b',
    ...scopeB,
    status: 'approved' as const,
    requestedAt: 300,
    resolvedAt: 301,
    summary: '当前任务 B',
    agentCount: 1,
    dependencyCount: 0,
    writeAgentCount: 0,
    tasks: [{ id: memberB, role: 'explore', explicitName: '当前架构师', task: '推进当前方案', tools: [], writeAccess: false }],
  };

  function DualTeamChatShell() {
    const viewing = useMemberViewStore(state => state.viewingMemberId);
    return (
      <>
        {viewing ? <MemberConversationView sessionId="a" /> : <div data-testid="dual-team-main-chat">main chat</div>}
        <div data-testid="dual-team-composer" hidden={Boolean(viewing)}>composer</div>
      </>
    );
  }

  render(
    <>
      <div data-testid="card-a"><LaunchRequestCard request={launchA} /></div>
      <div data-testid="card-b"><LaunchRequestCard request={launchB} /></div>
      <DualTeamChatShell />
      <SessionAgentsPanel />
    </>,
  );

  // Initially panel displays active Team B and hides return-to-latest button
  const panel = screen.getByTestId('session-agents-panel');
  await waitFor(() => expect(within(panel).getByTestId('agents-panel-row-' + memberB).textContent).toContain('当前架构师'));
  expect(within(panel).queryByTestId('agents-panel-row-' + memberA)).toBeNull();
  expect(within(panel).queryByTestId('team-return-latest')).toBeNull();

  // Clicking a member in historical Team A's LaunchRequestCard switches right panel to Team A's full scope
  const cardARow = within(screen.getByTestId('card-a')).getByTestId('launch-roster-row-' + memberA);
  const cardBRow = within(screen.getByTestId('card-b')).getByTestId('launch-roster-row-' + memberB);
  fireEvent.click(cardARow);

  expect(useAppStore.getState().activeWorkbenchTab).toBe('experts');
  expect(useTeamReadingStore.getState().selectedRunScopes.a).toEqual(scopeA);
  await waitFor(() => expect(within(panel).getByTestId('agents-panel-row-' + memberA).textContent).toContain('历史调研员'));
  expect(within(panel).getByTestId('agents-panel-row-' + memberA).dataset.highlighted).toBe('true');
  expect(within(panel).queryByTestId('agents-panel-row-' + memberB)).toBeNull();
  // Scope-isolated highlight: Team A card row highlighted, Team B card row NOT falsely highlighted
  expect(cardARow.className).toContain('ring-1');
  expect(cardBRow.className).not.toContain('ring-1');

  // Open historical Team A member's full conversation view (hides main chat & composer)
  fireEvent.click(within(panel).getByTestId('agents-panel-open-' + memberA));
  expect(useMemberViewStore.getState().viewingMemberId).toBe(memberA);
  await waitFor(() => expect(screen.getByTestId('member-conversation-view').textContent).toContain('历史调研员'));
  expect(screen.queryByTestId('dual-team-main-chat')).toBeNull();
  expect(screen.getByTestId('dual-team-composer').hidden).toBe(true);

  // Clicking "返回最新运行" exits historical member conversation, restores chat + composer, and returns to Team B
  const returnLatest = within(panel).getByTestId('team-return-latest');
  fireEvent.click(returnLatest);
  expect(useTeamReadingStore.getState().selectedRunScopes.a).toBeUndefined();
  expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
  expect(screen.queryByTestId('member-conversation-view')).toBeNull();
  expect(screen.getByTestId('dual-team-main-chat')).toBeTruthy();
  expect(screen.getByTestId('dual-team-composer').hidden).toBe(false);
  await waitFor(() => expect(within(panel).getByTestId('agents-panel-row-' + memberB).textContent).toContain('当前架构师'));
  expect(within(panel).queryByTestId('agents-panel-row-' + memberA)).toBeNull();
  expect(within(panel).queryByTestId('team-return-latest')).toBeNull();
});

it.each(['zh', 'en'] as const)('shows the new assignment to its member and only a receipt to the one still waiting in %s', async language => {
  const [appendix, final] = [id(3), id(4)];
  const words = language === 'zh'
    ? { duty: '新分工：只交附表', received: '已收到调整，尚未执行', assign: '你向 附表整理 分派了新分工：只交附表', revise: '你向 终稿整理 通知了范围调整' }
    : { duty: 'New assignment: 只交附表', received: 'Revision received, work has not started yet', assign: 'You gave 附表整理 a new assignment: 只交附表', revise: 'You told 终稿整理 about the revised scope' };
  append(1, { taskId: appendix, audience: [appendix], revision: 1, assignment: '只交附表' });
  append(2, { kind: 'revise', taskId: final, audience: [final], revision: 1 });
  append(3, { taskId: appendix, audience: [appendix] });
  checkpoint('a', { provider: 'xiaomi', model: 'mimo-v2.6-pro' }, [3], 3, [], { 3: '附表整理', 4: '终稿整理' });
  const { state_json } = db.prepare('SELECT state_json FROM durable_run_checkpoints').get() as { state_json: string };
  const state = JSON.parse(state_json);
  for (const node of state.taskGraph) if ([appendix, final].includes(node.id)) node.revision = 1;
  db.prepare('UPDATE durable_run_checkpoints SET state_json=?').run(JSON.stringify({ ...state, revisions: ['redirect'] }));
  useAppStore.setState({ language });
  statusOverrides = { 4: 'pending' };
  render(<><SessionAgentsPanel /><MemberConversationView sessionId="a" /></>);
  await waitLogsCount(3);

  expect((await screen.findByTestId('team-member-assignment-' + appendix)).textContent).toBe(words.duty);
  expect(screen.getByTestId('team-member-received-' + final).textContent).toBe(words.received);
  expect(screen.queryByTestId('team-member-received-' + appendix)).toBeNull();
  expect(screen.queryByTestId('team-member-assignment-' + final)).toBeNull();

  openTab('logs');
  const entry = (seq: number) => document.querySelector(`li[data-seq="${seq}"]`)?.textContent;
  expect(entry(1)).toContain(words.assign);
  expect(entry(2)).toContain(words.revise);
  expect(entry(2)).not.toContain('只交附表');

  act(() => useMemberViewStore.setState({ viewingMemberId: appendix }));
  expect((await screen.findByTestId('member-new-assignment')).textContent).toBe(words.duty);

  // Once the team is over, "not started yet" would promise work that will never happen.
  cleanup();
  statusOverrides = { 4: 'failed' };
  render(<SessionAgentsPanel />);
  await waitLogsCount(3);
  openTab('members');
  expect(screen.getByTestId('team-member-assignment-' + appendix).textContent).toBe(words.duty);
  expect(screen.queryByTestId('team-member-received-' + final)).toBeNull();
});
