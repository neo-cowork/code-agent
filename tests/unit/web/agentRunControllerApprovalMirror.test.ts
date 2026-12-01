// ============================================================================
// N-WF-STALL-SPAWN-AGENT-RW1201 —— 直连轮里子代理的审批请求，别的窗口也要收得到
// ----------------------------------------------------------------------------
// 直连轮（发起窗口的 /api/run 响应流还开着）的事件只写那条流。第二个窗口早早就连着
// /api/events，却永远等不到审批卡出现，专家行没有「需要授权」，静默 2 分钟后被报成「暂无进展」。
// 这里用真实的 SSE 广播（registerSSEClient / broadcastSSE）和一个「第二窗口」的假连接，
// 判据是第二窗口真收到的帧。
// ============================================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { AgentRunController } from '../../../src/web/routes/agentRunController';
import { __resetSSEReplayBufferForTests, registerSSEClient, sseClients } from '../../../src/web/helpers/sse';

function fakeResponse(): { res: Response; frames: string[] } {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write: (chunk: string) => { frames.push(chunk); return true; },
    end: () => undefined,
  } as unknown as Response;
  return { res, frames };
}

function parsedFrames(frames: string[]): Array<{ channel: string; args: Record<string, unknown> }> {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)));
}

const childApproval = {
  id: 'perm-child-1',
  sessionId: 'session-1',
  agentId: 'agent_coder_b824b05e',
  runId: 'run-d06f54ea',
  parentToolUseId: 'call-spawn-1',
  type: 'file_write',
  tool: 'Write',
  details: { path: '~/Documents/周报.md' },
  timestamp: 1796131064851,
};

function setup() {
  const direct = fakeResponse();
  const secondWindow = fakeResponse();
  registerSSEClient(secondWindow.res, true);
  const controller = new AgentRunController({
    res: direct.res,
    runId: 'run-d06f54ea',
    sessionId: 'session-1',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tryGetSessionManager: async () => null,
    mirrorToBroadcast: false,
  });
  return { controller, direct, secondWindow };
}

describe('直连轮的审批请求镜像到全局广播', () => {
  afterEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  it('发起窗口的响应流还开着时，第二个窗口也收到带 agentId/runId 的 permission_request', () => {
    const { controller, direct, secondWindow } = setup();
    controller.emitAgentEvent({ type: 'permission_request', data: childApproval } as never);
    controller.flush();

    const seen = parsedFrames(secondWindow.frames).filter((frame) => frame.args.type === 'permission_request');
    expect(seen).toHaveLength(1);
    expect(seen[0].channel).toBe('agent:event');
    expect(seen[0].args.sessionId).toBe('session-1');
    expect(seen[0].args.data).toMatchObject({ id: 'perm-child-1', agentId: 'agent_coder_b824b05e', runId: 'run-d06f54ea' });
    // 发起窗口仍从自己的响应流拿到（renderer 按请求 id 去重）
    expect(direct.frames.join('')).toContain('event: permission_request');
  });

  it('只镜像审批：同一条流上的别的事件不被广播（发起窗口不会重复收到）', () => {
    const { controller, secondWindow } = setup();
    controller.emitAgentEvent({ type: 'tool_call_start', data: { id: 't1', name: 'Read' } } as never);
    controller.flush();
    expect(secondWindow.frames.join('')).not.toContain('tool_call_start');
  });

  it('已裁决的审批镜像副本与流上那份内容、seq 完全一致（含 decision）：renderer 序号派发器留先到的，不丢终态', () => {
    const { controller, direct, secondWindow } = setup();
    controller.emitAgentEvent({
      type: 'permission_request',
      data: { ...childApproval, resolved: true, decision: 'timeout' },
    } as never);
    controller.flush();

    const mirrored = parsedFrames(secondWindow.frames).filter((frame) => frame.args.type === 'permission_request');
    expect(mirrored).toHaveLength(1);
    const onStream = direct.frames
      .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
      .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);
    expect(onStream).toHaveLength(1);
    expect(mirrored[0].args.data).toEqual(onStream[0]);
    expect((mirrored[0].args.data as Record<string, unknown>).decision).toBe('timeout');
    // seq 由批处理器按会话游标派发，镜像副本沿用同一个
    expect(typeof onStream[0].seq).toBe('number');
    expect(mirrored[0].args.seq).toBe(onStream[0].seq);
  });
});
