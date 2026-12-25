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
});
