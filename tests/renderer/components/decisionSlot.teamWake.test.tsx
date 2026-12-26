// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Message, PermissionRequest } from '../../../src/shared/contract';
import { createSwarmTraceStorageId } from '../../../src/shared/contract/swarm';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { languages } from '../../../src/renderer/i18n';
import type { AgentRow } from '../../../src/renderer/utils/agentRows';
import { teamProgress } from '../../../src/renderer/utils/teamProgress';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useTeamReadingStore } from '../../../src/renderer/stores/teamReadingStore';
import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';
const storeState = vi.hoisted(() => ({
  language: 'en' as 'en' | 'zh', pendingPermissionRequest: null as PermissionRequest | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, PermissionRequest[]>,
  setPendingPermissionRequest: vi.fn(),
  recordPermissionDecision: vi.fn(),
}));
const currentSession = vi.hoisted(() => ({ id: 'session-current' as string | null }));
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const stallListeners = vi.hoisted(() => new Set<(payload: unknown) => void>());

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[storeState.language], language: storeState.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: { currentSessionId: string | null; messages: Message[]; sessions: never[]; sessionTasks: { id: string; subject: string }[] }) => unknown) => (
      selector({ currentSessionId: currentSession.id, messages: [], sessions: [], sessionTasks: [{ id: 'private-id', subject: 'Weekly brief' }] })
    ),
    { getState: () => ({ currentSessionId: currentSession.id, messages: [], sessions: [] }) },
  ),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
// 代理行成员数据会顺带读一次 swarm 账本（与审批无关），不计入审批 invoke 的调用断言
const approvalInvoke = vi.hoisted(() => (channel: string, ...args: unknown[]) => (
  channel === 'swarm:list-trace-runs' ? Promise.resolve([]) : invoke(channel, ...args)
));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: approvalInvoke },
  ipcService: {
    invoke: approvalInvoke,
    on: (_channel: string, callback: (payload: unknown) => void) => {
      stallListeners.add(callback);
      return () => { stallListeners.delete(callback); };
    },
  },
}));


const sessionId = 'session-current';
const runId = 'team_' + 'a'.repeat(32);
const storage = createSwarmTraceStorageId({ sessionId, runId, treeId: runId });
const members = ['Review', 'Observer', 'Appendix'].map((explicitName, index) => ({
  memberId: explicitName, explicitName, role: index === 1 ? 'plan' : 'reviewer',
  status: index === 1 ? 'observing' : 'prepared', received: 0, applied: 0, revision: 0,
}));
const rows = ['Appendix', 'Review'].map((key): AgentRow => ({
  key, roleId: 'reviewer', kind: 'expert', name: key, isLead: false, stoppable: false, status: 'waiting',
  member: { key, roleId: 'reviewer', name: key, isLead: false, status: 'standby',
    record: { runId: storage, status: 'pending' } },
}));
vi.mock('../../../src/renderer/hooks/useSessionAgentRows', () => ({
  useSessionAgentRows: (id: string) => ({ rows: id === sessionId ? rows : [] }),
}));
const blockers = [{ taskId: 'Review', blocker: 'assignment' }, { taskId: 'Appendix', blocker: 'handoff' }];
let page: { stallBlockers?: typeof blockers; waiting?: string };
beforeEach(() => {
  currentSession.id = sessionId;
  storeState.language = 'en';
  storeState.queuedPermissionRequests = {};
  stallListeners.clear();
  page = {};
  invoke.mockClear().mockImplementation(async channel => channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD
    ? { posts: [], models: [], members, nextAfter: 0, hasMore: false, incomplete: false, ...page } : undefined);
  useSwarmStore.setState({ activeSessionId: sessionId, lastEventAt: 1 });
});
afterEach(() => {
  cleanup();
  releaseApprovalResponse('first');
  releaseApprovalResponse('second');
});

const actions = [
  ['list', 'View the task list', '查看任务清单'],
  ['get', 'View task details', '查看任务详情'],
  ['create', 'Create a task', '新建任务'],
  ['update', 'Update a task', '更新任务'],
  ['replace', 'Replace the entire task list', '替换整个任务清单'],
  ['patch', 'Add or update tasks', '批量新增或更新任务'],
];
for (const language of ['zh', 'en'] as const) {
  for (const [action, en, zh] of actions) {
    for (const tool of ['TaskManager', ...(['patch', 'replace'].includes(action) ? [] : ['task_' + action])]) {
      it(`names action ${language} ${tool} ${action} and responds to the selected member`, async () => {
        storeState.language = language;
        const manager = tool === 'TaskManager';
        const details = {
          ...(manager ? { action, preview: { type: 'generic' as const, summary: tool, diff: 'action: ' + action } } : {}),
          ...(['get', 'update'].includes(action) ? { taskId: 'private-id' } : {}),
          ...(['create', 'update'].includes(action) ? { subject: 'Report' } : {}),
          ...(action === 'update' ? { status: 'in_progress' } : {}),
          ...(['patch', 'replace'].includes(action) ? { tasks: [{ content: 'Report', status: 'in_progress' }] } : {}),
        };
        const request: PermissionRequest = { id: 'first', sessionId, tool, agentId: 'Review',
          type: manager || !['get', 'list'].includes(action) ? 'file_write' : 'command', details, timestamp: 1 };
        storeState.queuedPermissionRequests[sessionId] = [request, { ...request, id: 'second', agentId: 'Appendix' }];
        render(<DecisionSlot />);
        const label = language === 'en' ? 'Reviewer 2 (Appendix)' : '审阅员 2（Appendix）';
        const title = language === 'en' ? en : zh;
        await waitFor(() => expect(screen.getByTestId('permission-card').textContent)
          .toContain(language === 'en' ? 'Reviewer 1 (Review)' : '审阅员 1（Review）'));
        const tab = await screen.findByText(text => text.includes(label) && text.includes(title));
        fireEvent.click(tab);
        const card = screen.getByTestId('permission-card').textContent!;
        expect(card).toContain(label);
        expect(card).toContain(title);
        expect(card).toContain(language === 'en' ? 'Allow this agent to ' + en.toLowerCase() : '允许' + zh);
        expect(card).not.toContain(languages[language].decisionCard.permission.genericApprovalQuestion);
        expect(card).not.toMatch(/TaskManager|task_|action:|private-id|in_progress/);
        if (!['get', 'list'].includes(action)) expect(card).toContain('Report');
        if (['update', 'replace', 'patch'].includes(action)) expect(card).toContain(language === 'en' ? 'In progress' : '进行中');
        fireEvent.keyDown(window, { key: manager ? 'y' : 'n' });
        await waitFor(() => expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE,
          'second', manager ? 'allow' : 'deny', sessionId));
      });
    }
  }
}

it('keeps roster numbers before and after a later member starts first', () => {
  const later = { ...rows[0], status: 'working' as const, member: { ...rows[0].member!,
    status: 'running' as const, record: { runId: storage, status: 'running' as const } } };
  for (const list of [[...rows].reverse(), [later, rows[1]]]) {
    const progress = teamProgress(list, storage, [], languages.en, members);
    expect(progress.names.get('Appendix')).toBe('Reviewer 2');
    expect(progress.names.get('Review')).toBe('Reviewer 1');
    expect(progress.fullNames.get('Appendix')).toBe('Reviewer 2 (Appendix)');
  }
});

it('offers the composer only the members the host still holds, for the open conversation', async () => {
  const offered = () => useTeamReadingStore.getState().waitingMembers;
  invoke.mockImplementation(async () => ({ posts: [], models: [], nextAfter: 0, hasMore: false, incomplete: false,
    members: members.map(member => member.memberId === 'Appendix' ? { ...member, assignable: true } : member) }));
  const { rerender } = render(<DecisionSlot />);
  await waitFor(() => expect(offered()).toEqual([{ id: 'Appendix', explicitName: 'Appendix', name: 'Reviewer 2 (Appendix)' }]));
  currentSession.id = 'other';
  rerender(<DecisionSlot />);
  expect(offered()).toEqual([]);
});

it('refreshes blockers without posts and drops old notices on resume', async () => {
  page = { stallBlockers: blockers };
  const { rerender } = render(<DecisionSlot />);
  const line = () => screen.queryByTestId('stall-notice')?.textContent;
  const refresh = async (next: typeof page) => {
    page = next;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
  };
  const emit = () => act(() => stallListeners.forEach(listener => listener({
    sessionId, phase: 'tool', detail: 'spawn_agent', level: 'hint',
  })));
  emit();
  await waitFor(() => expect(line()).toContain('lead needs to assign work to Reviewer 1 (Review) and hand off to Reviewer 2 (Appendix)'));
  expect(line()).toContain('Cmd/Ctrl+Enter');
  expect(screen.getByTestId('stall-notice-stop')).toBeTruthy();
  currentSession.id = 'other';
  rerender(<DecisionSlot />);
  expect(line()).toBeUndefined();
  currentSession.id = sessionId;
  rerender(<DecisionSlot />);
  await waitFor(() => expect(line()).toContain('hand off'));
  await refresh({ stallBlockers: blockers.slice(1) });
  expect(line()).not.toContain('assign work');
  expect(line()).toContain('hand off');
  emit();
  await refresh({});
  expect(line()).toBeUndefined();
  emit();
  expect(line()).toContain('Stuck');
  act(() => stallListeners.forEach(listener => listener({ sessionId, clear: true })));
  for (const waiting of ['approval', 'input']) {
    await refresh({ waiting, stallBlockers: blockers });
    expect(line()).toBeUndefined();
  }
});

it.each(['en', 'zh'] as const)('preserves the target and update details without exposing identifiers in %s', async language => {
  storeState.language = language;
  const base = {
    taskId: 'private-id',
    preview: { type: 'generic' as const, summary: 'task_update', diff: 'taskId: private-id' },
  };
  const request: PermissionRequest = { id: 'first', sessionId, tool: 'task_update', agentId: 'Review',
    type: 'file_write', timestamp: 1, details: { ...base, description: 'Compare medians' } };
  const deletion = { ...request, id: 'second', details: { ...base, status: 'deleted' } };
  storeState.queuedPermissionRequests[sessionId] = [request, deletion];
  const view = render(<DecisionSlot />);
  const card = () => screen.getByTestId('permission-card').textContent!;
  await waitFor(() => expect(card()).toContain('Compare medians'));
  expect(card()).toContain('Weekly brief');
  const target = language === 'en' ? 'Delete a task' : '删除任务';
  fireEvent.click(screen.getByText(text => text.includes(target) && text.includes('Weekly brief')));
  expect(card()).toContain(target);
  expect(card()).toContain('Weekly brief');
  expect(card()).not.toMatch(/task_update|private-id|deleted/);
  const blocked = { ...base, status: 'blocked', blockedReason: 'Awaiting source data', addBlockedBy: ['other-id'] };
  storeState.queuedPermissionRequests[sessionId] = [{ ...request, details: blocked }];
  view.rerender(<DecisionSlot />);
  expect(card()).toContain('Awaiting source data');
  expect(card()).toContain(language === 'en' ? 'Task title unavailable' : '未找到任务标题');
  expect(card()).not.toMatch(/private-id|other-id/);
  const update = { ...base, subject: 'Checked report', completionEvidence: 'Checked both files', owner: 'Appendix', status: 'completed' };
  storeState.queuedPermissionRequests[sessionId] = [{ ...request, details: { ...update } }];
  view.rerender(<DecisionSlot />);
  expect(card()).toContain('Checked both files');
  expect(card()).toContain(language === 'en' ? 'Reviewer 2 (Appendix)' : '审阅员 2（Appendix）');
});
