// @vitest-environment jsdom
// ============================================================================
// N-FIX-STANDBY-MEMBER-DETAIL-EMPTY-NAME：预选团队还没发第一句话时，从「专家」面板点开
// 待命成员——成员页要显示与面板行同一个名字 + 「待命 / Standby」，不能是空标题加
// 「已经收工 / has finished」（FB-4634）。跑过的成员（运行中 / 已收工）维持原详情。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';

let language: 'zh' | 'en' = 'zh';
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
const appState = {
  get language() { return language; },
  activeAgentId: null as string | null,
  setWorkbenchCollapsed: vi.fn(),
  pendingPermissionRequest: null,
  pendingPermissionSessionId: null,
  queuedPermissionRequests: {},
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: language === 'zh' ? zh : en }) }));
vi.mock('../../../src/renderer/stores/appStore', () => {
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState);
  useAppStore.getState = () => appState;
  return { useAppStore };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useVoiceCallStore } from '../../../src/renderer/stores/voiceCallStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';

const SESSION_ID = 'session-1';

function registryEntry(id: string, profession: string) {
  return { id, name: id, description: '', source: 'builtin' as const, modelTier: 'balanced' as const, readonly: true, tools: [], profession };
}

async function renderPanelAndMemberView() {
  const ActiveMemberSlot: React.FC = () => {
    const viewingMemberId = useMemberViewStore((state) => state.viewingMemberId);
    return viewingMemberId ? <MemberConversationView sessionId={SESSION_ID} /> : null;
  };
  const view = render(
    <div>
      <SessionAgentsPanel />
      <ActiveMemberSlot />
    </div>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

async function openRow(key: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId(`agents-panel-open-${key}`));
    await Promise.resolve();
  });
}

function panelRowName(key: string): string {
  const row = screen.getByTestId(`agents-panel-open-${key}`);
  return row.querySelector('.font-medium')?.textContent ?? '';
}

describe('SessionAgentsPanel → MemberConversationView: standby member detail', () => {
  beforeEach(() => {
    language = 'zh';
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    useSwarmStore.setState({
      activeSessionId: undefined, activeRunId: undefined, activeTreeId: undefined,
      lastEventAt: undefined, eventLog: [], agents: [], messages: [],
    });
    useSessionStore.setState({ sessions: [], currentSessionId: SESSION_ID });
    useTeamRecipeStore.setState({
      recipes: [{
        id: 'product-spec',
        name: '产品规格',
        description: '',
        category: 'product',
        lead: { roleId: '牧之', briefTemplate: '统筹 {topic}' },
        members: [
          { roleId: '溯真', taskTemplate: '调研 {topic}' },
          { roleId: '青禾', taskTemplate: '表达 {topic}' },
        ],
      }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'product-spec', standbyExcludedMemberKeys: [] });
    useAgentRegistryStore.setState({
      entries: [registryEntry('牧之', '资深产品经理'), registryEntry('溯真', '竞品与市场情报分析师'), registryEntry('青禾', '内容主理人')],
      isLoaded: true,
    });
    useMemberViewStore.setState({ viewingMemberId: null });
    useVoiceCallStore.getState().reset();
    useBackgroundTaskStore.setState({ tasks: [] });
  });

  afterEach(() => cleanup());

  it.each([
    { lang: 'zh' as const, members: [['牧之-0', '牧之'], ['溯真-1', '溯真'], ['青禾-2', '青禾']], standby: '待命', finished: '已经收工', back: '返回主会话' },
    { lang: 'en' as const, members: [['牧之-0', 'Muzhi'], ['溯真-1', 'Suzhen'], ['青禾-2', 'Qinghe']], standby: 'Standby', finished: 'has finished', back: 'Back to main chat' },
  ])('$lang: each standby member shows the panel-row name and standby status, no finished hint, back returns to chat', async ({ lang, members, standby, finished, back }) => {
    language = lang;
    await renderPanelAndMemberView();

    for (const [key, name] of members) {
      expect(panelRowName(key)).toBe(name);
      await openRow(key);
      expect(useMemberViewStore.getState().viewingMemberId).toBe(key);

      const view = screen.getByTestId('member-conversation-view');
      const heading = within(view).getByRole('heading', { level: 2 });
      expect(heading.textContent).toBe(name);
      expect(heading.textContent).toBe(panelRowName(key));
      expect(within(view).getByTestId('member-standby-status').textContent).toBe(standby);
      expect(within(view).queryByTestId('member-input-finished')).toBeNull();
      expect(within(view).queryByTestId('member-input-bar')).toBeNull();
      expect(within(view).queryByTestId('member-view-stop')).toBeNull();
      expect(view.textContent).not.toContain(finished);
      expect(within(view).getByTestId('member-dispatched-task').textContent).toContain((lang === 'zh' ? zh : en).expert.workRecord.noTask);
      expect(within(view).getByTestId('member-final-output').textContent).toContain((lang === 'zh' ? zh : en).expert.workRecord.noOutput);

      const backButton = within(view).getByTestId('member-view-back');
      expect(backButton.textContent).toBe(back);
      fireEvent.click(backButton);
      expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
      expect(screen.queryByTestId('member-conversation-view')).toBeNull();
    }
  });

  it('en: shows the localized profession as a subtitle under the standby name', async () => {
    language = 'en';
    await renderPanelAndMemberView();
    await openRow('牧之-0');
    const view = screen.getByTestId('member-conversation-view');
    expect(view.textContent).toContain('Senior Product Manager');
    expect(view.textContent).not.toMatch(/\p{Script=Han}/u);
  });

  it('a custom standby role keeps the same name as its panel row', async () => {
    useTeamRecipeStore.setState({
      recipes: [{ id: 'custom', name: 'Custom', description: '', category: 'product', members: [{ roleId: 'my-analyst', taskTemplate: '{topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'custom', standbyExcludedMemberKeys: [] });
    await renderPanelAndMemberView();
    await openRow('my-analyst-0');
    const heading = within(screen.getByTestId('member-conversation-view')).getByRole('heading', { level: 2 });
    expect(heading.textContent).toBe('my-analyst');
    expect(heading.textContent).toBe(panelRowName('my-analyst-0'));
  });

  describe('members with a run record keep their existing detail', () => {
    const baseRecord: SwarmRunAgentRecord = {
      runId: 'run-1', agentId: 'muzhi-run', name: '牧之', role: '牧之', status: 'running',
      startTime: 1, endTime: null, durationMs: null, tokensIn: 1, tokensOut: 2, toolCalls: 3, costUsd: 0.001,
      error: null, failureCategory: null, filesChanged: [], dispatchedTask: '统筹规格', finalOutput: null,
    } as SwarmRunAgentRecord;
    const records: SwarmRunAgentRecord[] = [
      baseRecord,
      { ...baseRecord, agentId: 'qinghe-run', name: '青禾', role: '青禾', status: 'completed', endTime: 4_001, durationMs: 4_000, dispatchedTask: '起草表达', finalOutput: '初稿已完成' },
    ];
    const run: SwarmRunListItem = {
      id: 'run-1', sessionId: SESSION_ID, status: 'running', coordinator: 'parallel', startedAt: 1, endedAt: null, durationMs: null,
      totalAgents: 2, completedCount: 1, failedCount: 0, totalCostUsd: 0.002, totalTokensIn: 2, totalTokensOut: 4, trigger: 'llm-spawn',
    } as SwarmRunListItem;
    const detail: SwarmRunDetail = {
      run: { ...run, totalToolCalls: 6, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
      agents: records,
      events: [],
    } as SwarmRunDetail;

    beforeEach(() => {
      invokeMock.mockImplementation((channel: unknown) => {
        if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([run]);
        if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
        return Promise.resolve([]);
      });
    });

    it.each(['zh', 'en'] as const)('%s: running member shows live detail with stop button and live input', async (lang) => {
      language = lang;
      await renderPanelAndMemberView();
      await waitFor(() => expect(screen.getByTestId('agents-panel-open-muzhi-run')).toBeTruthy());
      await openRow('muzhi-run');
      const view = screen.getByTestId('member-conversation-view');
      expect(within(view).queryByTestId('member-standby-status')).toBeNull();
      expect(within(view).getByTestId('member-view-stop')).toBeTruthy();
      expect(within(view).getByTestId('member-input')).toBeTruthy();
      expect(within(view).queryByTestId('member-input-finished')).toBeNull();
      expect(within(view).getByTestId('member-dispatched-task').textContent).toContain('统筹规格');
    });

    it.each(['zh', 'en'] as const)('%s: completed member shows its output and the finished hint', async (lang) => {
      language = lang;
      await renderPanelAndMemberView();
      await waitFor(() => expect(screen.getByTestId('agents-panel-open-qinghe-run')).toBeTruthy());
      await openRow('qinghe-run');
      const view = screen.getByTestId('member-conversation-view');
      expect(within(view).queryByTestId('member-standby-status')).toBeNull();
      expect(within(view).queryByTestId('member-view-stop')).toBeNull();
      expect(within(view).getByTestId('member-final-output').textContent).toContain('初稿已完成');
      expect(within(view).getByTestId('member-input-finished').textContent).toContain(lang === 'zh' ? '已经收工' : 'has finished');
    });
  });
});
