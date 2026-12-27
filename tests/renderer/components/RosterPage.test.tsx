// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RolePanelEntry } from '../../../src/shared/contract/roleAssets';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { RosterPage } from '../../../src/renderer/components/features/expert/RosterPage';
import { SidebarProjectDetail } from '../../../src/renderer/components/features/sidebar/SidebarProjectDetail';
import { TeamRecipeDetailPage } from '../../../src/renderer/components/features/expert/TeamRecipeDetailPage';
import { formatAgentNoticeToast } from '../../../src/renderer/components/AgentNoticeToast';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import * as invite from '../../../src/renderer/utils/inviteExpert';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const service = { ...original.default, invokeDomain: invoke };
  return { ...original, default: service, ipcService: service, invokeDomain: invoke };
});

function role(roleId: string, overrides: Partial<RolePanelEntry> = {}): RolePanelEntry {
  return { roleId, source: 'user', description: 'Research', memoryCount: 0, lastWork: null, ...overrides };
}

async function mount(entries: RolePanelEntry[], onNewChat = vi.fn()) {
  invoke.mockImplementation(async (domain, action) => {
    if (domain === IPC_DOMAINS.ROLES && action === 'list') return entries;
    if (action === 'resolveExpertHome') return { kind: 'home', sessionId: 'existing' };
    return null;
  });
  render(<RosterPage onNewChat={onNewChat} />);
  await screen.findByTestId(`roster-page-${entries[0].roleId}`);
  return within(screen.getByTestId('roster-page'));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  invoke.mockReset();
  useRoleLabelsStore.setState(useRoleLabelsStore.getInitialState());
  useAppStore.setState({ language: 'zh', pendingRoleChatSeed: null });
  useSessionStore.setState(useSessionStore.getInitialState());
});

describe('RosterPage', () => {
  it('keeps the lead first and Mine order, then calls goToExpertThread with the clicked id and name', async () => {
    const go = vi.spyOn(invite, 'goToExpertThread');
    useSessionStore.setState({ currentSessionId: 'existing' });
    const rows = await mount([role('zulu'), role('alpha', { displayName: 'Alice' })]);
    expect(rows.getAllByRole('button').map((row) => row.dataset.testid)).toEqual([
      'roster-page-lead', 'roster-page-zulu', 'roster-page-alpha',
    ]);
    expect(rows.queryByRole('searchbox')).toBeNull();
    await act(async () => { fireEvent.click(rows.getByText('Alice')); });
    expect(go).toHaveBeenCalledWith('alpha', { title: 'Alice' });
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'resolveExpertHome', { roleId: 'alpha', title: 'Alice', workspaceSessionId: 'existing' });
  });

  it.each([
    {
      language: 'en' as const,
      summary: '2 idle wakes in the last 7 days (primary source: Research lead)',
      action: 'Hand this to it',
      promptFragment: 'wait for me to approve the confirmation card',
    },
    {
      language: 'zh' as const,
      summary: '过去 7 天有 2 次空转唤醒（主要来源：Research lead）',
      action: '交给它处理',
      promptFragment: '确认卡上批准',
    },
  ])('shows the delegating role, hides zero idle counts and opens a plain-language role conversation ($language)', async ({ language, summary, action, promptFragment }) => {
    useAppStore.setState({ language });
    const entries = [role('idle', { displayName: 'Researcher' }), role('lead', { displayName: 'Research lead' }), role('active')];
    useRoleLabelsStore.getState().setRoles(entries);
    useSessionStore.setState({ currentSessionId: 'existing' });
    invoke.mockImplementation(async (_domain, rpcAction, payload) => {
      if (rpcAction === 'wakeLedgerGet') {
        return { idleWakes: payload.roleId === 'idle'
          ? { count: 2, topSource: { kind: 'role', roleId: 'lead' } }
          : { count: 0 } };
      }
      if (rpcAction === 'resolveExpertHome') return { kind: 'home', sessionId: 'existing' };
      return null;
    });
    render(<RosterPage onNewChat={vi.fn()} />);
    expect(await screen.findByText(summary)).toBeTruthy();
    expect(screen.getAllByTestId('role-idle-wake-insight')).toHaveLength(1);
    const handoff = screen.getByRole('button', { name: action });
    expect(handoff.parentElement?.closest('button')).toBeNull();
    await act(async () => { fireEvent.click(handoff); });
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'resolveExpertHome', expect.objectContaining({ roleId: 'idle', title: 'Researcher' }));
    const seed = useAppStore.getState().pendingRoleChatSeed ?? '';
    expect(seed).toContain(summary);
    expect(seed).toContain(language === 'en' ? 'Reply in English throughout' : '请用中文回复');
    expect(seed).toContain(language === 'en' ? 'plain text' : '纯文本');
    expect(seed).toContain(language === 'en' ? 'send me a card' : '请发一张确认卡');
    expect(seed).toContain(promptFragment);
    expect(seed).not.toMatch(/schedule one wake per day|每天只定时唤醒一次/);
    expect(seed).not.toContain('set_role_proactivity');
    expect(seed).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    expect(invoke.mock.calls.some(([, rpcAction]) => rpcAction === 'setProactivity')).toBe(false);
  });

  it.each([
    ['zh', '0 0 */3 * * *', '每 3 小时'],
    ['en', '0 0 */3 * * *', 'Every 3 hours'],
    ['zh', '0 */30 9-17 * * *', '每天 09:00–17:59 每 30 分钟'],
    ['en', '0 */30 9-17 * * *', 'Every 30 minutes, 09:00–17:59, every day'],
  ] as const)('hands off frequent scheduled wakes for a once-daily proposal (%s, %s)', async (language, currentCadence, schedule) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 28, 0, 30) });
    useAppStore.setState({ language });
    useSessionStore.setState({ currentSessionId: 'existing' });
    useRoleLabelsStore.getState().setRoles([role('researcher')]);
    invoke.mockImplementation(async (_domain, action) => {
      if (action === 'wakeLedgerGet') return {
        idleWakes: { count: 4, topSource: 'schedule', currentLevel: 'realtime', currentCadence, wakesRepeatDaily: true },
      };
      if (action === 'resolveExpertHome') return { kind: 'home', sessionId: 'existing' };
      return null;
    });
    render(<RosterPage onNewChat={vi.fn()} />);
    const handoff = await screen.findByRole('button', { name: language === 'en' ? 'Hand this to it' : '交给它处理' });
    await act(async () => { fireEvent.click(handoff); });
    const seed = useAppStore.getState().pendingRoleChatSeed;
    expect(seed).toContain(schedule);
    expect(seed).toContain(language === 'en' ? 'schedule one wake per day' : '每天只定时唤醒一次');
    // The daily cap and quiet hours decide how many scheduled times become wakes, so the message never counts them.
    expect(seed).not.toMatch(/每天计划唤醒 \d+ 次|\d+ wakes per day/);
    expect(seed).toContain(language === 'en' ? 'more than once a day' : '每天会定时唤醒不止一次');
    expect(seed).toContain(language === 'en' ? 'send me a card proposing to schedule' : '请发一张确认卡，提议改为');
    expect(seed).not.toMatch(/once_a_day|set_role_proactivity/);
    expect(invoke.mock.calls.some(([, action]) => action === 'setProactivity')).toBe(false);
  });

  it('routes the lead to New task without calling goToExpertThread', async () => {
    const go = vi.spyOn(invite, 'goToExpertThread');
    const newTask = vi.fn();
    const rows = await mount([role('alpha')], newTask);
    fireEvent.click(rows.getByTestId('roster-page-lead'));
    expect(newTask).toHaveBeenCalledOnce();
    expect(go).not.toHaveBeenCalled();
  });

  it('filters 50 experts to one by display name or id and explains an empty result', async () => {
    const rows = await mount(Array.from({ length: 50 }, (_, i) => role('role-' + i, { displayName: 'Person ' + i })));
    const input = rows.getByRole('searchbox');
    for (const value of ['pErSoN 49', 'ROLE-49']) {
      fireEvent.change(input, { target: { value } });
      expect(rows.getAllByRole('button')).toEqual([rows.getByTestId('roster-page-role-49')]);
    }
    fireEvent.change(input, { target: { value: 'absent' } });
    expect(rows.queryAllByRole('button')).toHaveLength(0);
    expect(rows.getByRole('status').textContent).toBe('没有叫这个名字的同事');
  });

  it('shows work before profession before description and updates running expert dots', async () => {
    const rows = await mount([role('a', { lastWork: 'Finished', profession: 'Analyst' }), role('b', { profession: 'Editor' }), role('c')]);
    for (const line of ['Finished', 'Editor', 'Research']) expect(rows.getByText(line)).toBeTruthy();
    const session: SessionWithMeta = {
      id: 'one', title: 'Review', status: 'running', modelConfig: useAppStore.getState().modelConfig,
      createdAt: 1, updatedAt: 1, messageCount: 1, turnCount: 1,
      metadata: { expertThread: { roleId: 'b', setAt: 1 } },
    };
    act(() => useSessionStore.setState({ sessions: [session] }));
    expect(rows.getByTestId('roster-page-b').contains(rows.getByTitle('正在工作'))).toBe(true);
    act(() => useSessionStore.setState({ sessions: [{ ...session, status: 'idle' }] }));
    expect(rows.queryByTitle('正在工作')).toBeNull();
  });

  it('keeps uncached routing names raw and localizes a visual save before the list arrives', () => {
    const handoff = () => formatAgentNoticeToast({
      reasonCode: 'agent_routed', params: { agentName: '数据分析师' },
    }, languages.en);
    expect(handoff()).toBe('Handed this to "数据分析师"');
    useRoleLabelsStore.getState().setRoleLabel({ roleId: '数据分析师', displayName: '知微' });
    expect(handoff()).toBe('Handed this to "Zhiwei"');
  });

  it.each(['zh', 'en'] as const)('uses the same four names on project chips, team candidates, roster and handoff (%s)', async (language) => {
    useAppStore.setState({ language });
    const entries = [
      role('数据分析师', { source: 'builtin', displayName: '知微', profession: '数据分析师' }),
      role('custom', { displayName: '  Alice  ' }), role('Bob'), role('lost', { source: 'orphan' }),
    ];
    const expected = language === 'zh' ? ['知微', 'Alice', 'Bob', '角色资料待补'] : ['Zhiwei', 'Alice', 'Bob', 'Role details needed'];
    const rows = await mount(entries);
    const roleIds = entries.map((entry) => entry.roleId);
    const project = render(<SidebarProjectDetail fallbackSessionCount={0} meta={{ name: 'Demo', roleIds, roleCount: 4 }} />);
    const team = render(<TeamRecipeDetailPage entries={entries} editable={false} onBack={vi.fn()} onCopied={vi.fn()} onSaved={vi.fn()}
      recipe={{ id: 'demo', name: 'Demo', description: '', category: 'research', members: roleIds.map((roleId) => ({ roleId, taskTemplate: 'Review' })) }} />);
    roleIds.forEach((roleId, i) => {
      const name = expected[i];
      expect(within(project.container).getByText(name)).toBeTruthy();
      expect(within(team.container).getByText(name)).toBeTruthy();
      expect(within(rows.getByTestId('roster-page-' + roleId)).getByText(name)).toBeTruthy();
      expect(formatAgentNoticeToast({ reasonCode: 'agent_routed', params: { agentName: roleId } }, languages[language]))
        .toBe(language === 'zh' ? `已交给「${name}」处理` : `Handed this to "${name}"`);
    });
  });
});
