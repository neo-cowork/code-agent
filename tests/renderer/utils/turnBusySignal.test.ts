import { describe, expect, it } from 'vitest';
import type { TraceNode, TraceTurn } from '../../../src/shared/contract/trace';
import { resolveBusySignal } from '../../../src/renderer/utils/turnBusySignal';

const TURN_START = 1_000;

function toolNode(id: string, result: string | undefined, metadata?: Record<string, unknown>): TraceNode {
  return {
    id, type: 'tool_call', content: '', timestamp: TURN_START + 1,
    toolCall: { id, name: 'Bash', args: {}, result, metadata },
  };
}

// 形状同 host bouncedToolCallSeal 的 handedOff 封口结果。
const handedOff = toolNode('t1', 'HANDED_OFF_TO_BACKGROUND', { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND' });
const plainDone = toolNode('t2', 'ok', {});

function turn(nodes: TraceNode[]): TraceTurn {
  return { turnNumber: 1, turnId: 'turn-1', nodes, status: 'streaming', startTime: TURN_START };
}

const live = { createdAt: TURN_START + 5, live: true };
const done = { createdAt: TURN_START + 5, live: false };

describe('resolveBusySignal 后台交接', () => {
  it('(i) 已交接调用有结果且后台任务在跑 → tool，不落 text-caret', () => {
    expect(resolveBusySignal(turn([handedOff]), { tasks: [live] })).toBe('tool');
  });
  it('(ii) 同一轮任务终态后 → text-caret', () => {
    expect(resolveBusySignal(turn([handedOff]), { tasks: [done] })).toBe('text-caret');
  });
  it('(iii) 普通工具完成后等模型继续 → text-caret', () => {
    expect(resolveBusySignal(turn([plainDone]), { tasks: [] })).toBe('text-caret');
  });
  it('(iv) 有存活后台任务但本轮没有交接调用 → text-caret', () => {
    expect(resolveBusySignal(turn([plainDone]), { tasks: [live], awaitingLedger: true })).toBe('text-caret');
  });
  it('(v) 交接调用存在，但任务早于本轮开始 → text-caret', () => {
    expect(resolveBusySignal(turn([handedOff]), { tasks: [{ createdAt: TURN_START - 1, live: true }] })).toBe('text-caret');
    expect(resolveBusySignal(turn([handedOff]))).toBe('text-caret');
  });
  it('(vi) 任务未到账本且在宽限内 → tool；宽限过后 → text-caret；任务已终态不受宽限影响', () => {
    expect(resolveBusySignal(turn([handedOff]), { tasks: [], awaitingLedger: true })).toBe('tool');
    expect(resolveBusySignal(turn([handedOff]), { tasks: [], awaitingLedger: false })).toBe('text-caret');
    expect(resolveBusySignal(turn([handedOff]), { tasks: [done], awaitingLedger: true })).toBe('text-caret');
  });

  it('(vii) delegate_task 已受理/排队交接且后台任务在跑（或按 taskId/toolCallId 匹配）→ tool，不留「正在整理回复」', () => {
    const preannounce: TraceNode = {
      id: 'a1',
      type: 'assistant_text',
      content: '我先把这项任务交给后台执行，完成后回到这里交付结果。',
      timestamp: TURN_START + 1,
      metadata: { backgroundTaskPreannounce: { text: '我先把这项任务交给后台执行，完成后回到这里交付结果。', toolCallId: 'd1' } },
    };
    const delegateAccepted: TraceNode = {
      id: 'd1',
      type: 'tool_call',
      content: '',
      timestamp: TURN_START + 2,
      toolCall: {
        id: 'd1',
        name: 'delegate_task',
        args: { short_name: '园艺录入' },
        result: '已交给后台任务「园艺录入」处理。',
        success: true,
        metadata: {
          sessionTask: {
            outcome: 'accepted',
            tasks: [{ taskId: 'bg-garden', shortName: '园艺录入', status: 'running' }],
          },
        },
      },
    };
    // Live task matched by taskId (even if createdAt precedes turn.startTime due to clock skew or reuse)
    expect(resolveBusySignal(turn([preannounce, delegateAccepted]), {
      tasks: [{ id: 'bg-garden', createdAt: TURN_START - 50, live: true }],
    })).toBe('tool');
    // Preannounced delegate handoff clears organizingStreamingReply immediately even before ledger arrival
    expect(resolveBusySignal(turn([preannounce, delegateAccepted]), { tasks: [], awaitingLedger: false })).toBe('tool');
    expect(resolveBusySignal(turn([preannounce, delegateAccepted]))).toBe('tool');
    // Once the delegated task settles, normal busy signal resumes
    expect(resolveBusySignal(turn([preannounce, delegateAccepted]), {
      tasks: [{ id: 'bg-garden', createdAt: TURN_START + 2, live: false }],
    })).toBe('text-caret');
  });

  it('(viii) delegate_task 之后若模型开始流式输出正文，仍允许 text-caret', () => {
    const delegateAccepted: TraceNode = {
      id: 'd1',
      type: 'tool_call',
      content: '',
      timestamp: TURN_START + 1,
      toolCall: {
        id: 'd1',
        name: 'delegate_task',
        args: {},
        result: '已交给后台任务处理。',
        success: true,
        metadata: {
          sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'bg-1', shortName: '园艺录入', status: 'running' }] },
        },
      },
    };
    const trailingText: TraceNode = {
      id: 'a2',
      type: 'assistant_text',
      content: '已经开始处理。',
      timestamp: TURN_START + 2,
    };
    expect(resolveBusySignal(turn([delegateAccepted, trailingText]), {
      tasks: [{ id: 'bg-1', createdAt: TURN_START + 1, live: true }],
    })).toBe('text-caret');
  });
});
