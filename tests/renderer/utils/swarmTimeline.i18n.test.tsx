// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SwarmAgentState, SwarmEvent } from '../../../src/shared/contract/swarm';
import { languages } from '../../../src/renderer/i18n';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn(() => Promise.resolve()),
    invokeDomain: vi.fn(() => Promise.resolve()),
    on: vi.fn(() => () => undefined),
    off: vi.fn(),
  },
}));

import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { buildTimelineEntry, formatTimelineEntry } from '../../../src/renderer/utils/swarmTimeline';
import { DiscussionStream, formatRelativeTime } from '../../../src/renderer/components/features/swarm/DiscussionStream';
import { buildTurnExecutionClarityProjection } from '../../../src/renderer/utils/turnTimelineProjection';

const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function makeAgent(id: string, name: string, overrides: Partial<SwarmAgentState> = {}): SwarmAgentState {
  return {
    id,
    name,
    role: 'researcher',
    status: 'running',
    iterations: 1,
    ...overrides,
  };
}

function makeEvent(type: SwarmEvent['type'], data: SwarmEvent['data'], timestamp: number): SwarmEvent {
  return {
    type,
    sessionId: 'session-1',
    runId: 'run-1',
    treeId: 'tree-1',
    timestamp,
    data,
  };
}

describe('swarmTimeline i18n (Acceptance ③)', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'zh' });
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope('session-1', 'run-1');
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it('formats every event type handled by buildTimelineEntry with and without run text in zh and en', () => {
    const agents = [makeAgent('a1', 'Scout')];
    const prevAgents = [makeAgent('a1', 'Scout', { status: 'ready' })];

    const cases: Array<{
      name: string;
      event: SwarmEvent;
      zhTitle: string;
      zhSummary: string;
      enExpectedSummary?: string;
    }> = [
      {
        name: 'launch:requested without text',
        event: makeEvent('swarm:launch:requested', {}, 1),
        zhTitle: '等待启动确认',
        zhSummary: '待确认并行编排',
      },
      {
        name: 'launch:requested with text',
        event: makeEvent('swarm:launch:requested', {
          launchRequest: {
            id: 'lr-1',
            sessionId: 'session-1',
            runId: 'run-1',
            treeId: 'tree-1',
            status: 'pending',
            requestedAt: 1,
            summary: 'Run two assistants',
            agentCount: 2,
            dependencyCount: 0,
            writeAgentCount: 0,
            tasks: [],
          },
        }, 2),
        zhTitle: '等待启动确认',
        zhSummary: 'Run two assistants',
        enExpectedSummary: 'Run two assistants',
      },
      {
        name: 'launch:approved without text',
        event: makeEvent('swarm:launch:approved', {}, 3),
        zhTitle: '启动已确认',
        zhSummary: '准备开始执行',
      },
      {
        name: 'launch:approved with text',
        event: makeEvent('swarm:launch:approved', {
          launchRequest: {
            id: 'lr-1',
            sessionId: 'session-1',
            runId: 'run-1',
            treeId: 'tree-1',
            status: 'approved',
            requestedAt: 1,
            summary: 'Run two assistants',
            feedback: 'Approved by user',
            agentCount: 2,
            dependencyCount: 0,
            writeAgentCount: 0,
            tasks: [],
          },
        }, 4),
        zhTitle: '启动已确认',
        zhSummary: 'Approved by user',
        enExpectedSummary: 'Approved by user',
      },
      {
        name: 'launch:rejected without text',
        event: makeEvent('swarm:launch:rejected', {}, 5),
        zhTitle: '启动已取消',
        zhSummary: '并行编排被取消',
      },
      {
        name: 'launch:rejected with text',
        event: makeEvent('swarm:launch:rejected', {
          launchRequest: {
            id: 'lr-1',
            sessionId: 'session-1',
            runId: 'run-1',
            treeId: 'tree-1',
            status: 'rejected',
            requestedAt: 1,
            summary: 'Run two assistants',
            feedback: 'Not needed now',
            agentCount: 2,
            dependencyCount: 0,
            writeAgentCount: 0,
            tasks: [],
          },
        }, 6),
        zhTitle: '启动已取消',
        zhSummary: 'Not needed now',
        enExpectedSummary: 'Not needed now',
      },
      {
        name: 'started with count 0',
        event: makeEvent('swarm:started', {}, 7),
        zhTitle: '编排开始',
        zhSummary: '启动 0 个并行 agent',
        enExpectedSummary: 'Started 0 parallel assistants',
      },
      {
        name: 'started with count 1',
        event: makeEvent('swarm:started', {
          statistics: { total: 1, completed: 0, failed: 0, running: 1, pending: 0, parallelPeak: 1, totalTokens: 0, totalToolCalls: 0 },
        }, 8),
        zhTitle: '编排开始',
        zhSummary: '启动 1 个并行 agent',
        enExpectedSummary: 'Started 1 parallel assistant',
      },
      {
        name: 'started with count 2',
        event: makeEvent('swarm:started', {
          statistics: { total: 2, completed: 0, failed: 0, running: 2, pending: 0, parallelPeak: 2, totalTokens: 0, totalToolCalls: 0 },
        }, 9),
        zhTitle: '编排开始',
        zhSummary: '启动 2 个并行 agent',
        enExpectedSummary: 'Started 2 parallel assistants',
      },
      {
        name: 'agent:added without role',
        event: makeEvent('swarm:agent:added', { agentState: makeAgent('a1', 'Scout', { role: '' }) }, 10),
        zhTitle: 'Scout 已加入',
        zhSummary: '等待分配任务',
      },
      {
        name: 'agent:added with role',
        event: makeEvent('swarm:agent:added', { agentState: makeAgent('a1', 'Scout', { role: 'notes-analyst' }) }, 11),
        zhTitle: 'Scout 已加入',
        zhSummary: 'notes-analyst',
        enExpectedSummary: 'notes-analyst',
      },
      {
        name: 'agent:updated without report',
        event: makeEvent('swarm:agent:updated', { agentState: makeAgent('a1', 'Scout', { status: 'running' }) }, 12),
        zhTitle: 'Scout running',
        zhSummary: '状态已刷新',
      },
      {
        name: 'agent:updated with report',
        event: makeEvent('swarm:agent:updated', { agentState: makeAgent('a1', 'Scout', { status: 'running', lastReport: 'Read 3 files' }) }, 13),
        zhTitle: 'Scout running',
        zhSummary: 'Read 3 files',
        enExpectedSummary: 'Read 3 files',
      },
      {
        name: 'agent:completed without report',
        event: makeEvent('swarm:agent:completed', { agentState: makeAgent('a1', 'Scout', { status: 'completed' }) }, 14),
        zhTitle: 'Scout 已完成',
        zhSummary: '任务交付完成',
      },
      {
        name: 'agent:completed with report',
        event: makeEvent('swarm:agent:completed', { agentState: makeAgent('a1', 'Scout', { status: 'completed', lastReport: 'All decisions extracted' }) }, 15),
        zhTitle: 'Scout 已完成',
        zhSummary: 'All decisions extracted',
        enExpectedSummary: 'All decisions extracted',
      },
      {
        name: 'agent:failed without error',
        event: makeEvent('swarm:agent:failed', { agentState: makeAgent('a1', 'Scout', { status: 'failed' }) }, 16),
        zhTitle: 'Scout 失败',
        zhSummary: '执行异常',
      },
      {
        name: 'agent:failed with error',
        event: makeEvent('swarm:agent:failed', { agentState: makeAgent('a1', 'Scout', { status: 'failed', error: 'Timeout reached' }) }, 17),
        zhTitle: 'Scout 失败',
        zhSummary: 'Timeout reached',
        enExpectedSummary: 'Timeout reached',
      },
      {
        name: 'agent:plan_review without content',
        event: makeEvent('swarm:agent:plan_review', { agentId: 'a1' }, 18),
        zhTitle: 'Scout 请求审批',
        zhSummary: '等待用户确认计划',
      },
      {
        name: 'agent:plan_review with content',
        event: makeEvent('swarm:agent:plan_review', { agentId: 'a1', plan: { id: 'p1', agentId: 'a1', content: 'Edit config file' } }, 19),
        zhTitle: 'Scout 请求审批',
        zhSummary: 'Edit config file',
        enExpectedSummary: 'Edit config file',
      },
      {
        name: 'agent:plan_approved without feedback',
        event: makeEvent('swarm:agent:plan_approved', { agentId: 'a1' }, 20),
        zhTitle: 'Scout 审批通过',
        zhSummary: '继续执行',
      },
      {
        name: 'agent:plan_approved with feedback',
        event: makeEvent('swarm:agent:plan_approved', { agentId: 'a1', plan: { id: 'p1', agentId: 'a1', content: 'x', feedback: 'Proceed carefully' } }, 21),
        zhTitle: 'Scout 审批通过',
        zhSummary: 'Proceed carefully',
        enExpectedSummary: 'Proceed carefully',
      },
      {
        name: 'agent:plan_rejected without feedback',
        event: makeEvent('swarm:agent:plan_rejected', { agentId: 'a1' }, 22),
        zhTitle: 'Scout 审批驳回',
        zhSummary: '等待调整方案',
      },
      {
        name: 'agent:plan_rejected with feedback',
        event: makeEvent('swarm:agent:plan_rejected', { agentId: 'a1', plan: { id: 'p1', agentId: 'a1', content: 'x', feedback: 'Try read-only first' } }, 23),
        zhTitle: 'Scout 审批驳回',
        zhSummary: 'Try read-only first',
        enExpectedSummary: 'Try read-only first',
      },
      {
        name: 'agent:message without content',
        event: makeEvent('swarm:agent:message', { agentId: 'a1' }, 24),
        zhTitle: 'Agent 协作消息',
        zhSummary: '',
        enExpectedSummary: '',
      },
      {
        name: 'agent:message with content',
        event: makeEvent('swarm:agent:message', { agentId: 'a1', message: { id: 'm1', from: 'a1', to: 'a2', content: 'Handoff ready', messageType: 'handoff' } }, 25),
        zhTitle: 'Agent 协作消息',
        zhSummary: 'Handoff ready',
        enExpectedSummary: 'Handoff ready',
      },
      {
        name: 'user:message with content',
        event: makeEvent('swarm:user:message', { agentId: 'a1', message: { id: 'm2', from: 'user', to: 'a1', content: 'Focus on Q4', messageType: 'user' } }, 26),
        zhTitle: '用户介入',
        zhSummary: 'Focus on Q4',
        enExpectedSummary: 'Focus on Q4',
      },
      {
        name: 'completed without aggregation',
        event: makeEvent('swarm:completed', {}, 27),
        zhTitle: '编排完成',
        zhSummary: '并行任务已汇总',
      },
      {
        name: 'completed with aggregation',
        event: makeEvent('swarm:completed', {
          result: {
            success: true,
            totalTime: 100,
            agentResults: new Map(),
            aggregation: {
              summary: 'Merged summary ready',
              filesChanged: [],
              totalCost: 0,
              totalDuration: 100,
              speedup: 1,
              successRate: 1,
              totalIterations: 1,
            },
          },
        }, 28),
        zhTitle: '编排完成',
        zhSummary: 'Merged summary ready',
        enExpectedSummary: 'Merged summary ready',
      },
      {
        name: 'cancelled',
        event: makeEvent('swarm:cancelled', {}, 29),
        zhTitle: '编排已取消',
        zhSummary: '任务被中止',
      },
      {
        name: 'context:update finding',
        event: makeEvent('swarm:context:update', { agentId: 'a1', contextUpdate: { kind: 'finding', agentId: 'a1', role: 'Analyst', content: 'Found 2 risks', at: 30 } }, 30),
        zhTitle: 'Analyst 发现',
        zhSummary: 'Found 2 risks',
        enExpectedSummary: 'Found 2 risks',
      },
      {
        name: 'context:update decision',
        event: makeEvent('swarm:context:update', { agentId: 'a1', contextUpdate: { kind: 'decision', agentId: 'a1', role: 'Lead', content: 'Ship Friday', at: 31 } }, 31),
        zhTitle: 'Lead 决策',
        zhSummary: 'Ship Friday',
        enExpectedSummary: 'Ship Friday',
      },
      {
        name: 'context:update status',
        event: makeEvent('swarm:context:update', { agentId: 'a1', contextUpdate: { kind: 'status', agentId: 'a1', role: 'Writer', content: 'Drafting summary', at: 32 } }, 32),
        zhTitle: 'Writer 进展',
        zhSummary: 'Drafting summary',
        enExpectedSummary: 'Drafting summary',
      },
      {
        name: 'context:update result',
        event: makeEvent('swarm:context:update', { agentId: 'a1', contextUpdate: { kind: 'result', agentId: 'a1', role: 'Writer', content: 'Summary done', at: 33 } }, 33),
        zhTitle: 'Writer 交付',
        zhSummary: 'Summary done',
        enExpectedSummary: 'Summary done',
      },
    ];

    for (const tc of cases) {
      const entry = buildTimelineEntry(tc.event, agents, prevAgents);
      expect(entry, tc.name).not.toBeNull();
      expect(entry?.title, `${tc.name} must not freeze title`).toBeUndefined();
      if (tc.enExpectedSummary === undefined) {
        expect(entry?.summary, `${tc.name} must not freeze fallback summary`).toBeUndefined();
      }

      const zhOut = formatTimelineEntry(entry!, 'zh');
      expect(zhOut.title, `${tc.name} zh title`).toBe(tc.zhTitle);
      expect(zhOut.summary, `${tc.name} zh summary`).toBe(tc.zhSummary);

      const enOut = formatTimelineEntry(entry!, 'en');
      expect(enOut.title, `${tc.name} en title`).not.toMatch(CJK_RE);
      expect(enOut.summary, `${tc.name} en summary`).not.toMatch(CJK_RE);
      if (tc.enExpectedSummary !== undefined) {
        expect(enOut.summary, `${tc.name} en expected summary`).toBe(tc.enExpectedSummary);
      }
    }
  });

  it('formats relative time with proper plurals for 1 and 2 in zh and en', () => {
    const now = 10_000_000;
    expect(formatRelativeTime(now - 5_000, now, 'zh')).toBe('刚刚');
    expect(formatRelativeTime(now - 5_000, now, 'en')).toBe('Just now');
    expect(formatRelativeTime(now - 15_000, now, 'zh')).toBe('15 秒前');
    expect(formatRelativeTime(now - 15_000, now, 'en')).toBe('15 seconds ago');
    expect(formatRelativeTime(now - 60_000, now, 'zh')).toBe('1 分钟前');
    expect(formatRelativeTime(now - 60_000, now, 'en')).toBe('1 minute ago');
    expect(formatRelativeTime(now - 120_000, now, 'en')).toBe('2 minutes ago');
    expect(formatRelativeTime(now - 3_600_000, now, 'zh')).toBe('1 小时前');
    expect(formatRelativeTime(now - 3_600_000, now, 'en')).toBe('1 hour ago');
    expect(formatRelativeTime(now - 7_200_000, now, 'en')).toBe('2 hours ago');
    expect(formatRelativeTime(now - 86_400_000, now, 'zh')).toBe('1 天前');
    expect(formatRelativeTime(now - 86_400_000, now, 'en')).toBe('1 day ago');
    expect(formatRelativeTime(now - 172_800_000, now, 'en')).toBe('2 days ago');
  });

  it('re-renders the same DiscussionStream entries when switching UI language after events arrive', () => {
    const store = useSwarmStore.getState();
    store.handleEvent(makeEvent('swarm:started', {
      statistics: { total: 2, completed: 0, failed: 0, running: 2, pending: 0, parallelPeak: 2, totalTokens: 0, totalToolCalls: 0 },
    }, Date.now() - 30_000));
    store.handleEvent(makeEvent('swarm:agent:added', {
      agentState: makeAgent('a1', 'Decisions', { role: '' }),
    }, Date.now() - 20_000));
    store.handleEvent(makeEvent('swarm:agent:completed', {
      agentState: makeAgent('a1', 'Decisions', { status: 'completed' }),
    }, Date.now() - 10_000));

    useAppStore.setState({ language: 'en' });
    render(<DiscussionStream previewCount={10} />);

    const stream = screen.getByTestId('discussion-stream');
    expect(stream.textContent).toContain('Discussion');
    expect(stream.textContent).toContain('Parallel run started');
    expect(stream.textContent).toContain('Started 2 parallel assistants');
    expect(stream.textContent).toContain('Decisions joined');
    expect(stream.textContent).toContain('Decisions finished');
    expect(stream.textContent).not.toMatch(CJK_RE);
    expect(screen.getByTestId('discussion-stream-toggle').getAttribute('title')).toBe('Expand full discussion');

    act(() => {
      useAppStore.getState().setLanguage('zh');
    });

    expect(stream.textContent).toContain('讨论流');
    expect(stream.textContent).toContain('编排开始');
    expect(stream.textContent).toContain('启动 2 个并行 agent');
    expect(stream.textContent).toContain('Decisions 已加入');
    expect(stream.textContent).toContain('Decisions 已完成');
    expect(screen.getByTestId('discussion-stream-toggle').getAttribute('title')).toBe('展开完整讨论流');

    act(() => {
      useAppStore.getState().setLanguage('en');
    });

    expect(stream.textContent).toContain('Parallel run started');
    expect(stream.textContent).not.toMatch(CJK_RE);
  });

  it('follows the language for the parallel-routing started step in turnTimelineProjection', () => {
    const store = useSwarmStore.getState();
    store.handleEvent(makeEvent('swarm:started', {
      statistics: { total: 2, completed: 0, failed: 0, running: 2, pending: 0, parallelPeak: 2, totalTokens: 0, totalToolCalls: 0 },
    }, 240));
    const events = useSwarmStore.getState().eventLog;

    const baseArgs = {
      projection: {
        sessionId: 'session-1',
        activeTurnIndex: -1,
        turns: [{
          turnNumber: 1,
          turnId: 'turn-1',
          status: 'completed' as const,
          startTime: 200,
          endTime: 300,
          nodes: [{
            id: 'user-1',
            type: 'user' as const,
            timestamp: 200,
            content: 'Run in parallel',
            metadata: { workbench: { routingMode: 'parallel' as const } },
          }],
        }],
      },
      capabilities: { skills: [], connectors: [], mcpServers: [] },
      launchRequests: [],
      swarmEvents: events,
      routingEvents: [],
    };

    const zhProjection = buildTurnExecutionClarityProjection({
      ...baseArgs,
      language: 'zh',
      hookCopy: languages.zh.turnHooks,
    });
    const zhRouting = zhProjection.turns[0]?.nodes.find((n) => n.turnTimeline?.kind === 'routing_evidence')?.turnTimeline?.routingEvidence;
    expect(zhRouting?.steps.find((s) => s.status === 'started')?.label).toBe('启动 2 个并行 agent');

    const enProjection = buildTurnExecutionClarityProjection({
      ...baseArgs,
      language: 'en',
      hookCopy: languages.en.turnHooks,
    });
    const enRouting = enProjection.turns[0]?.nodes.find((n) => n.turnTimeline?.kind === 'routing_evidence')?.turnTimeline?.routingEvidence;
    const enLabel = enRouting?.steps.find((s) => s.status === 'started')?.label ?? '';
    expect(enLabel).toBe('Started 2 parallel assistants');
    expect(enLabel).not.toMatch(CJK_RE);
  });
});
