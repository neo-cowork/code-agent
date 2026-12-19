// @vitest-environment jsdom
// 成员页「运行轨迹」把落库的原始 eventType 映射为当前界面语言的人话，不裸露 event.title / event.summary / 代理内部 ID。
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import type { SwarmAgentState } from '../../../src/shared/contract/swarm';
import type {
  SwarmRunAgentRecord,
  SwarmRunDetail,
  SwarmRunEventRecord,
  SwarmRunListItem,
} from '../../../src/shared/contract/swarmTrace';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const lang = vi.hoisted(() => ({ t: undefined as unknown, language: 'zh' as 'zh' | 'en' }));
const swarmState: { agents: SwarmAgentState[]; activeSessionId: string | undefined; messages: never[] } = {
  agents: [], activeSessionId: 'session-1', messages: [],
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: lang.t, language: lang.language }) }));
vi.mock('../../../src/renderer/stores/swarmStore', () => ({
  useSwarmStore: (selector: (state: typeof swarmState) => unknown) => selector(swarmState),
}));
const invokeMock = vi.fn();
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: (...args: unknown[]) => invokeMock(...args), invokeDomain: vi.fn().mockResolvedValue(null) },
}));

import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const RAW_AGENT_ID = 'swarm-agent.v1.d2ViLXNlc3Npb24tMWQ5MzExZTItNDAyZi00YTkzLThkMjctMDYzOTFmNjNmMTBj.YWdlbnRfMA';
const OTHER_AGENT_ID = 'swarm-agent.v1.d2ViLXNlc3Npb24tMWQ5MzExZTItNDAyZi00YTkzLThkMjctMDYzOTFmNjNmMTBj.YWdlbnRfMQ';

const record: SwarmRunAgentRecord = {
  runId: 'run-1', agentId: RAW_AGENT_ID, name: '调研员', role: 'researcher', status: 'completed',
  startTime: 1, endTime: 4_001, durationMs: 4_000, tokensIn: 12, tokensOut: 34, toolCalls: 3, costUsd: 0.001,
  error: null, failureCategory: null, filesChanged: [], dispatchedTask: '整理会议纪要要点', finalOutput: '三条要点已汇总',
};
const otherRecord: SwarmRunAgentRecord = {
  ...record, agentId: OTHER_AGENT_ID, name: '撰稿员', role: 'writer', dispatchedTask: '合成对比表', finalOutput: '对比表初稿',
};
const ledgerRun: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'completed', coordinator: 'parallel', startedAt: 1, endedAt: 5_001,
  durationMs: 5_000, totalAgents: 2, completedCount: 2, failedCount: 0, totalCostUsd: 0.002,
  totalTokensIn: 24, totalTokensOut: 68, trigger: 'llm-spawn',
};

const FORBIDDEN_SUBSTRINGS = [
  'agent:updated',
  'context:update',
  'swarm:',
  'swarm-agent.v1.',
  'completed=',
  'failed=',
  '→',
  'startup recovery',
] as const;

const CASES = [
  {
    name: 'zh',
    language: 'zh',
    t: zh,
    expectedCounts: '完成 2 项、失败 0 项',
    expectedTimeLabels: ['17:30:02', '09:00:01', '00:00:00'],
  },
  {
    name: 'en',
    language: 'en',
    t: en,
    expectedCounts: 'Done: 2 · Failed: 0',
    expectedTimeLabels: ['05:30:02 PM', '09:00:01 AM', '12:00:00 AM'],
  },
] as const;

function normalizeTimeText(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00a0\u202f]/g, ' ');
}

/**
 * \u66ff\u8eab\u300c\u6d4f\u89c8\u5668\u9ed8\u8ba4\u533a\u57df\u662f en-US\u300d\uff0c\u4e0d\u4f9d\u8d56\u8dd1\u6d4b\u8bd5\u7684\u673a\u5668\u81ea\u5df1\u7684\u533a\u57df\uff1a
 * \u65f6\u95f4\u683c\u5f0f\u5316\u82e5\u628a\u533a\u57df\u4ea4\u7ed9\u6d4f\u89c8\u5668\uff08\u4e0d\u4f20\u6216\u4f20\u7a7a\u6570\u7ec4\uff09\uff0c\u4e00\u5f8b\u6309 en-US \u51fa 12 \u5c0f\u65f6\u5236\uff1b\u663e\u5f0f\u533a\u57df\u539f\u6837\u8d70\u771f Intl\u3002
 */
function stubEnUsBrowserDefaultLocale(): () => void {
  const toLocaleTimeString = Date.prototype.toLocaleTimeString;
  const leavesLocaleToTheBrowser = (locales: Parameters<typeof toLocaleTimeString>[0]): boolean =>
    locales === undefined || (Array.isArray(locales) && locales.length === 0);
  const spy = vi.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(function (this: Date, locales, options) {
    return toLocaleTimeString.call(this, leavesLocaleToTheBrowser(locales) ? 'en-US' : locales, options);
  });
  return () => spy.mockRestore();
}

function detailWithEvents(events: SwarmRunEventRecord[]): SwarmRunDetail {
  return {
    run: { ...ledgerRun, totalToolCalls: 6, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
    agents: [record, otherRecord],
    events,
  };
}

describe.each(CASES)('成员页运行轨迹事件名映射 ($name)', ({ language, t, expectedCounts, expectedTimeLabels }) => {
  const copy = t.expert.memberBar.runTrailEvents;

  beforeEach(() => {
    lang.t = t;
    lang.language = language;
    invokeMock.mockReset();
    swarmState.agents = [];
    useBackgroundTaskStore.setState({ tasks: [] });
    useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
    useMemberViewStore.setState({ viewingMemberId: RAW_AGENT_ID });
  });
  afterEach(() => cleanup());

  it('maps writer-shaped rows, completed counts, payload-less completed, startup-recovery cancel, and unknown eventType without leaking raw tokens', async () => {
    const events: SwarmRunEventRecord[] = [
      {
        id: 1, runId: 'run-1', seq: 1, timestamp: 1_000,
        eventType: 'swarm:agent:updated', agentId: RAW_AGENT_ID, level: 'info',
        title: 'agent:updated', summary: `${RAW_AGENT_ID} → running`,
        payload: { agentId: RAW_AGENT_ID, agentState: { id: RAW_AGENT_ID, status: 'running' } },
      },
      {
        id: 2, runId: 'run-1', seq: 2, timestamp: 2_000,
        eventType: 'swarm:context:update', agentId: null, level: 'info',
        title: 'context:update', summary: 'swarm:context:update',
        payload: {},
      },
      {
        id: 3, runId: 'run-1', seq: 3, timestamp: 3_000,
        eventType: 'swarm:agent:completed', agentId: RAW_AGENT_ID, level: 'info',
        title: 'agent:completed', summary: `${RAW_AGENT_ID} → completed`,
        payload: { agentId: RAW_AGENT_ID, agentState: { id: RAW_AGENT_ID, status: 'completed' } },
      },
      {
        id: 4, runId: 'run-1', seq: 4, timestamp: 4_000,
        eventType: 'swarm:completed', agentId: null, level: 'info',
        title: 'completed', summary: 'completed=2 failed=0',
        payload: { statistics: { completed: 2, failed: 0 } },
      },
      {
        id: 5, runId: 'run-1', seq: 5, timestamp: 5_000,
        eventType: 'swarm:completed', agentId: null, level: 'info',
        title: 'completed', summary: 'completed=2 failed=0',
        payload: null,
      },
      {
        id: 6, runId: 'run-1', seq: 6, timestamp: 6_000,
        eventType: 'swarm:cancelled', agentId: null, level: 'warn',
        title: 'cancelled (startup recovery)',
        summary: '应用重启后未发现存活进程，运行已收口为取消（1 个未完成成员）',
        payload: { recoveredBy: 'swarmTraceStartupRecovery', agentsCancelled: 1 },
      },
      {
        id: 7, runId: 'run-1', seq: 7, timestamp: 7_000,
        eventType: 'swarm:future:thing', agentId: RAW_AGENT_ID, level: 'info',
        title: 'future:thing', summary: 'swarm:future:thing',
        payload: { raw: 'future:thing' },
      },
    ];

    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detailWithEvents(events));
      return Promise.resolve(null);
    });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-run-trail')).toBeTruthy());

    const trail = screen.getByTestId('member-run-trail');
    const trailText = trail.textContent ?? '';
    for (const forbidden of FORBIDDEN_SUBSTRINGS) {
      expect(trailText).not.toContain(forbidden);
    }
    expect(trailText).not.toContain('future:thing');
    expect(trailText).not.toContain('应用重启后未发现存活进程');

    // Reversed order: seq 7 first, seq 1 last
    const rows = screen.getAllByTestId('member-run-trail-event');
    expect(rows).toHaveLength(7);
    expect(rows[0].textContent).toContain(copy.fallback);
    expect(rows[0].querySelector('p')).toBeNull();

    expect(rows[1].textContent).toContain(copy.cancelled);
    expect(rows[1].querySelector('p')).toBeNull();

    // seq 5: swarm:completed without payload -> no detail paragraph
    expect(rows[2].textContent).toContain(copy.completed);
    expect(rows[2].querySelector('p')).toBeNull();

    // seq 4: swarm:completed with numeric statistics -> localized counts detail
    expect(rows[3].textContent).toContain(copy.completed);
    expect(rows[3].querySelector('p')?.textContent).toBe(expectedCounts);

    expect(rows[4].textContent).toContain(copy.agentCompleted);
    expect(rows[4].querySelector('p')).toBeNull();

    expect(rows[5].textContent).toContain(copy.contextUpdate);
    expect(rows[5].querySelector('p')).toBeNull();

    expect(rows[6].textContent).toContain(copy.agentUpdated);
    expect(rows[6].querySelector('p')).toBeNull();
  });

  it('formats durable-event timestamps with the UI language instead of the en-US browser default, including morning, afternoon, and midnight', async () => {
    const restoreBrowserDefaultLocale = stubEnUsBrowserDefaultLocale();
    try {
      const localTime = (hour: number, minute: number, second: number) => new Date(2026, 11, 2, hour, minute, second).getTime();
      // 本用例的浏览器默认区域是替身出来的 en-US，不是跑测试的机器的区域：
      // 把区域交给浏览器的格式化会出 AM/PM，所以下面的中文断言在任何机器上都不是空过。
      expect(normalizeTimeText(new Date(localTime(17, 30, 2)).toLocaleTimeString())).toBe('5:30:02 PM');
      const events: SwarmRunEventRecord[] = [
        {
          id: 101, runId: 'run-1', seq: 1, timestamp: localTime(0, 0, 0),
          eventType: 'swarm:started', agentId: null, level: 'info',
          title: 'started', summary: 'started total=2',
          payload: null,
        },
        {
          id: 102, runId: 'run-1', seq: 2, timestamp: localTime(9, 0, 1),
          eventType: 'swarm:agent:added', agentId: RAW_AGENT_ID, level: 'info',
          title: 'agent:added', summary: 'agent added',
          payload: null,
        },
        {
          id: 103, runId: 'run-1', seq: 3, timestamp: localTime(17, 30, 2),
          eventType: 'swarm:completed', agentId: null, level: 'info',
          title: 'completed', summary: 'completed',
          payload: null,
        },
      ];

      invokeMock.mockImplementation((channel: unknown) => {
        if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
        if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detailWithEvents(events));
        return Promise.resolve(null);
      });

      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => expect(screen.getAllByTestId('member-run-trail-event')).toHaveLength(3));

      expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL, {
        sessionId: 'session-1',
        runId: 'run-1',
      });
      const rows = screen.getAllByTestId('member-run-trail-event');
      expect(rows.map((row) => normalizeTimeText(row.firstElementChild?.textContent))).toEqual(expectedTimeLabels);
      if (language === 'zh') {
        for (const row of rows) {
          expect(normalizeTimeText(row.firstElementChild?.textContent)).not.toMatch(/AM|PM/);
        }
      }
    } finally {
      restoreBrowserDefaultLocale();
    }
  });

  it('consumes persisted lifecycle events for this member + run-level only, in reverse chronological order, and maps remaining event types', async () => {
    const events: SwarmRunEventRecord[] = [
      {
        id: 1, runId: 'run-1', seq: 1, timestamp: 1_000,
        eventType: 'swarm:started', agentId: null, level: 'info',
        title: 'started', summary: 'started total=2',
        payload: { statistics: { total: 2 } },
      },
      {
        id: 2, runId: 'run-1', seq: 2, timestamp: 2_000,
        eventType: 'swarm:agent:added', agentId: RAW_AGENT_ID, level: 'info',
        title: 'agent:added', summary: `${RAW_AGENT_ID} → pending`,
        payload: null,
      },
      {
        id: 3, runId: 'run-1', seq: 3, timestamp: 3_000,
        eventType: 'swarm:agent:message', agentId: RAW_AGENT_ID, level: 'info',
        title: 'agent:message', summary: 'swarm:agent:message',
        payload: null,
      },
      {
        id: 4, runId: 'run-1', seq: 4, timestamp: 4_000,
        eventType: 'swarm:user:message', agentId: RAW_AGENT_ID, level: 'info',
        title: 'user:message', summary: 'swarm:user:message',
        payload: null,
      },
      {
        id: 5, runId: 'run-1', seq: 5, timestamp: 5_000,
        eventType: 'swarm:agent:failed', agentId: RAW_AGENT_ID, level: 'error',
        title: 'agent:failed', summary: `${RAW_AGENT_ID} → failed`,
        payload: null,
      },
      {
        id: 6, runId: 'run-1', seq: 6, timestamp: 6_000,
        eventType: 'swarm:completed', agentId: null, level: 'info',
        title: 'completed', summary: 'completed=1 failed=1',
        payload: { statistics: { completed: 'two', failed: null } },
      },
      {
        id: 7, runId: 'run-1', seq: 7, timestamp: 7_000,
        eventType: 'swarm:agent:completed', agentId: OTHER_AGENT_ID, level: 'info',
        title: 'agent:completed', summary: `${OTHER_AGENT_ID} → completed`,
        payload: null,
      },
    ];

    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detailWithEvents(events));
      return Promise.resolve(null);
    });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-run-trail')).toBeTruthy());

    const trail = screen.getByTestId('member-run-trail');
    const trailText = trail.textContent ?? '';
    for (const forbidden of FORBIDDEN_SUBSTRINGS) {
      expect(trailText).not.toContain(forbidden);
    }
    // Other member's completed event (seq 7) is filtered out
    expect(trailText).not.toContain(copy.agentCompleted);

    // Reverse chronological order: seq 6 -> seq 1
    const rows = screen.getAllByTestId('member-run-trail-event');
    expect(rows).toHaveLength(6);
    expect(rows[0].textContent).toContain(copy.completed);
    // Non-numeric statistics -> detail omitted
    expect(rows[0].querySelector('p')).toBeNull();
    expect(rows[1].textContent).toContain(copy.agentFailed);
    expect(rows[2].textContent).toContain(copy.userMessage);
    expect(rows[3].textContent).toContain(copy.agentMessage);
    expect(rows[4].textContent).toContain(copy.agentAdded);
    expect(rows[5].textContent).toContain(copy.started);
  });
});
