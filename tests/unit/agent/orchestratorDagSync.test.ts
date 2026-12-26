// ============================================================================
// orchestratorDagSync.initRunDag — run 主线 DAG 初始化（F-4c 抽出，补测钉住行为）
// ----------------------------------------------------------------------------
// TaskDAG / sendDAGInitEvent / dagManager 全 mock：验 dagId 拼法、DAG 建节点、
// 初始化事件下发，以及 dagAwareOnEvent「透传 onEvent + 映射进 DAG 状态广播」双职责。
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../src/shared/contract';

const addAgentTask = vi.fn();
const TaskDAGCtor = vi.fn();
const sendDAGInitEvent = vi.fn();
const mapAgentEventToDAGStatus = vi.fn();
const buildDAGStatusEvent = vi.fn();
const localeState = vi.hoisted(() => ({ locale: 'en' as 'zh' | 'en' }));

vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => localeState.locale,
}));

vi.mock('../../../src/host/scheduler/TaskDAG', () => ({
  TaskDAG: class {
    constructor(...args: unknown[]) {
      TaskDAGCtor(...args);
    }
    addAgentTask(...args: unknown[]) {
      addAgentTask(...args);
    }
  },
}));
vi.mock('../../../src/host/scheduler/dagEventBridge', () => ({
  sendDAGInitEvent: (...args: unknown[]) => sendDAGInitEvent(...args),
}));
vi.mock('../../../src/host/agent/orchestrator/dagManager', () => ({
  mapAgentEventToDAGStatus: (...args: unknown[]) => mapAgentEventToDAGStatus(...args),
  buildDAGStatusEvent: (...args: unknown[]) => buildDAGStatusEvent(...args),
  mapAutoAgentStatusToDAGStatus: vi.fn(),
}));

import { initRunDag } from '../../../src/host/agent/orchestratorDagSync';
import { buildTurnPrompt } from '../../../src/host/loop/loopPrompt';
import {
  buildSubagentCompletionRecord,
  formatSystemReminderForCompletions,
} from '../../../src/host/agent/subagentCompletionNotification';
import { backgroundWakePromptHead } from '../../../src/host/agent/runtime/backgroundWakeMessage';

const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function makeCompletionRecord(
  overrides: Partial<Parameters<typeof buildSubagentCompletionRecord>[0]> = {},
) {
  return buildSubagentCompletionRecord({
    agentId: 'wf-9f2a',
    title: 'workflow Review weekly-report.md',
    kind: 'user_visible',
    status: 'completed',
    output: 'Finished parallel review',
    startedAt: 1_000,
    finishedAt: 13_345,
    ...overrides,
  });
}

const evt: AgentEvent = { type: 'error', data: { message: 'boom' } };

describe('initRunDag', () => {
  afterEach(() => vi.clearAllMocks());

  it('dagId 用 sessionId；建单 main 节点并发初始化事件', () => {
    initRunDag({ runId: 'r1', sessionId: 'sess-1', content: '帮我实现登录', onEvent: vi.fn() });

    expect(TaskDAGCtor).toHaveBeenCalledWith('conv-sess-1:r1', '帮我实现登录');
    expect(addAgentTask).toHaveBeenCalledTimes(1);
    expect(sendDAGInitEvent).toHaveBeenCalledTimes(1);
  });

  it('长 content：DAG 标题截 50 + 省略号，节点描述截 100', () => {
    const long = 'x'.repeat(120);
    initRunDag({ runId: 'r1', sessionId: 's', content: long, onEvent: vi.fn() });

    expect(TaskDAGCtor).toHaveBeenCalledWith('conv-s:r1', 'x'.repeat(50) + '...');
    const meta = addAgentTask.mock.calls[0][2] as { description: string };
    expect(meta.description).toBe('x'.repeat(100));
  });

  it('dagAwareOnEvent 先透传 onEvent；状态映射命中时广播 DAG 事件', () => {
    mapAgentEventToDAGStatus.mockReturnValue({ some: 'status' });
    buildDAGStatusEvent.mockReturnValue({ viz: 'event' });
    const onEvent = vi.fn();
    const broadcastDAGEvent = vi.fn();

    const { dagAwareOnEvent } = initRunDag({ runId: 'r1', sessionId: 's', content: 'c', onEvent, broadcastDAGEvent });
    dagAwareOnEvent(evt);

    expect(onEvent).toHaveBeenCalledWith(evt);
    expect(buildDAGStatusEvent).toHaveBeenCalledWith('conv-s:r1', { some: 'status' });
    expect(broadcastDAGEvent).toHaveBeenCalledWith({ viz: 'event' });
  });

  it('状态映射未命中（null）时只透传，不广播', () => {
    mapAgentEventToDAGStatus.mockReturnValue(null);
    const onEvent = vi.fn();
    const broadcastDAGEvent = vi.fn();

    const { dagAwareOnEvent } = initRunDag({ runId: 'r1', sessionId: 's', content: 'c', onEvent, broadcastDAGEvent });
    dagAwareOnEvent(evt);

    expect(onEvent).toHaveBeenCalledWith(evt);
    expect(broadcastDAGEvent).not.toHaveBeenCalled();
  });

  it('strips buildTurnPrompt loop directives from DAG name and node description while leaving model prompt byte-identical', () => {
    const userPrompt = 'Review weekly-report.md and report risks';
    const turnPrompt = buildTurnPrompt({ prompt: userPrompt, turn: 2, until: 'All risks listed' });
    const snapshotBefore = String(turnPrompt);

    initRunDag({ runId: 'r-loop', sessionId: 'sess-loop', content: turnPrompt, onEvent: vi.fn() });

    expect(turnPrompt).toBe(snapshotBefore);
    expect(TaskDAGCtor).toHaveBeenCalledWith('conv-sess-loop:r-loop', userPrompt);
    const payload = addAgentTask.mock.calls[0][1] as { prompt: string };
    const meta = addAgentTask.mock.calls[0][2] as { description: string };
    expect(payload.prompt).toBe(snapshotBefore);
    expect(meta.description).toBe(userPrompt);
    expect(meta.description).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('strips loop directives before truncating long user prompts', () => {
    const longUserPrompt = 'A'.repeat(120);
    const turnPrompt = buildTurnPrompt({ prompt: longUserPrompt, turn: 1 });

    initRunDag({ runId: 'r-long', sessionId: 'sess-loop', content: turnPrompt, onEvent: vi.fn() });

    expect(TaskDAGCtor).toHaveBeenCalledWith('conv-sess-loop:r-long', `${'A'.repeat(50)}...`);
    const meta = addAgentTask.mock.calls[0][2] as { description: string };
    expect(meta.description).toBe('A'.repeat(100));
  });

  it.each([
    {
      name: 'completed single task (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'completed' })],
      expected: 'Background task completed',
    },
    {
      name: 'completed single task (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'completed' })],
      expected: '后台任务已完成',
    },
    {
      name: 'completed single task with stalled words in output (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'completed', output: 'Checked report: 2 background tasks stalled in vendor pipeline' })],
      expected: 'Background task completed',
    },
    {
      name: 'completed single task with stalled words in output (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'completed', output: 'Checked report: 2 background tasks stalled in vendor pipeline' })],
      expected: '后台任务已完成',
    },
    {
      name: 'failed single task (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'failed', error: 'Network error' })],
      expected: 'Background task failed',
    },
    {
      name: 'failed single task (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'failed', error: 'Network error' })],
      expected: '后台任务执行失败',
    },
    {
      name: 'cancelled single task (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'cancelled' })],
      expected: 'Background task cancelled',
    },
    {
      name: 'cancelled single task (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'cancelled' })],
      expected: '后台任务已取消',
    },
    {
      name: 'killed single task (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'killed' })],
      expected: 'Background task stopped',
    },
    {
      name: 'killed single task (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'killed' })],
      expected: '后台任务已中止',
    },
    {
      name: 'completed + failed batch (en)',
      locale: 'en' as const,
      records: [
        makeCompletionRecord({ agentId: 'wf-1', status: 'completed' }),
        makeCompletionRecord({ agentId: 'wf-2', status: 'failed', error: 'Boom' }),
      ],
      expected: 'Background tasks updated with failures',
    },
    {
      name: 'completed + failed batch (zh)',
      locale: 'zh' as const,
      records: [
        makeCompletionRecord({ agentId: 'wf-1', status: 'completed' }),
        makeCompletionRecord({ agentId: 'wf-2', status: 'failed', error: 'Boom' }),
      ],
      expected: '后台任务有更新（含失败）',
    },
    {
      name: 'stalled single task (en)',
      locale: 'en' as const,
      records: [makeCompletionRecord({ status: 'stalled' })],
      expected: 'Background task stalled',
    },
    {
      name: 'stalled single task (zh)',
      locale: 'zh' as const,
      records: [makeCompletionRecord({ status: 'stalled' })],
      expected: '后台任务暂无进展',
    },
    {
      name: 'mixed updates (en)',
      locale: 'en' as const,
      records: [
        makeCompletionRecord({ agentId: 'wf-1', status: 'completed' }),
        makeCompletionRecord({ agentId: 'wf-2', status: 'stalled' }),
      ],
      expected: 'Background tasks updated',
    },
    {
      name: 'mixed updates (zh)',
      locale: 'zh' as const,
      records: [
        makeCompletionRecord({ agentId: 'wf-1', status: 'completed' }),
        makeCompletionRecord({ agentId: 'wf-2', status: 'stalled' }),
      ],
      expected: '后台任务已更新',
    },
  ])('replaces pure system-reminder wake turn with localized summary for $name while preserving payload.prompt', ({ locale, records, expected }) => {
    localeState.locale = locale;
    const wakeContent = formatSystemReminderForCompletions(records, { delivery: 'wake' });
    const snapshot = String(wakeContent);

    initRunDag({ runId: 'r-wake', sessionId: 'sess-wake', content: wakeContent, onEvent: vi.fn() });

    const graphName = String(TaskDAGCtor.mock.calls[0]?.[1] ?? '');
    const payload = addAgentTask.mock.calls[0]?.[1] as { prompt: string };
    const meta = addAgentTask.mock.calls[0]?.[2] as { description: string };

    expect(payload.prompt).toBe(snapshot);
    expect(graphName).toBe(expected);
    expect(meta.description).toBe(expected);
    for (const shown of [graphName, meta.description]) {
      expect(shown).not.toContain('<system-reminder>');
      expect(shown).not.toContain('subagent_notification');
      expect(shown).not.toContain('duration_ms');
      expect(shown).not.toContain('wf-9f2a');
      expect(shown).not.toContain('{');
      if (locale === 'en') {
        expect(shown).not.toMatch(CJK_RE);
      }
    }
  });

  it('keeps real user words when they sit next to a system-reminder block while preserving payload.prompt', () => {
    localeState.locale = 'en';
    const reminder = formatSystemReminderForCompletions([makeCompletionRecord()], { delivery: 'inline' });
    const userWords = 'Summarize the top two risks from weekly-report.md';
    const combined = `${reminder}\n\n${userWords}`;
    const snapshot = String(combined);

    initRunDag({ runId: 'r-mixed', sessionId: 'sess-mixed', content: combined, onEvent: vi.fn() });

    const graphName = String(TaskDAGCtor.mock.calls[0]?.[1] ?? '');
    const payload = addAgentTask.mock.calls[0]?.[1] as { prompt: string };
    const meta = addAgentTask.mock.calls[0]?.[2] as { description: string };

    expect(payload.prompt).toBe(snapshot);
    expect(graphName).toBe(userWords);
    expect(meta.description).toBe(userWords);
    expect(graphName).not.toContain('<system-reminder>');
    expect(meta.description).not.toContain('<system-reminder>');
    expect(graphName).not.toMatch(CJK_RE);
    expect(meta.description).not.toMatch(CJK_RE);
  });

  it.each([
    {
      name: 'foregroundWake completed (en)',
      locale: 'en' as const,
      outcome: '完成' as const,
      expected: 'Background task completed',
    },
    {
      name: 'foregroundWake completed (zh)',
      locale: 'zh' as const,
      outcome: '完成' as const,
      expected: '后台任务已完成',
    },
    {
      name: 'foregroundWake failed (en)',
      locale: 'en' as const,
      outcome: '失败' as const,
      expected: 'Background task failed',
    },
    {
      name: 'foregroundWake failed (zh)',
      locale: 'zh' as const,
      outcome: '失败' as const,
      expected: '后台任务执行失败',
    },
  ])('replaces foregroundWake prompt with localized summary for $name while preserving payload.prompt', ({ locale, outcome, expected }) => {
    localeState.locale = locale;
    const wakeText = `${backgroundWakePromptHead('Weekly summary', outcome)}Saved weekly-summary.md。本通知不提供审批统计，子任务自身也看不到是否弹过确认卡。不要写退出码。`;
    const snapshot = String(wakeText);

    initRunDag({ runId: 'r-fg-wake', sessionId: 'sess-fg-wake', content: wakeText, onEvent: vi.fn() });

    const graphName = String(TaskDAGCtor.mock.calls[0]?.[1] ?? '');
    const payload = addAgentTask.mock.calls[0]?.[1] as { prompt: string };
    const meta = addAgentTask.mock.calls[0]?.[2] as { description: string };

    expect(payload.prompt).toBe(snapshot);
    expect(graphName).toBe(expected);
    expect(meta.description).toBe(expected);
    for (const shown of [graphName, meta.description]) {
      expect(shown).not.toContain('Saved weekly-summary.md');
      expect(shown).not.toContain('本通知不提供审批统计');
      expect(shown).not.toContain('Weekly summary');
      if (locale === 'en') {
        expect(shown).not.toMatch(CJK_RE);
      }
    }
  });
});
