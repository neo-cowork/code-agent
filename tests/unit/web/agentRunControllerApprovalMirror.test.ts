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

const SYNC_CHANNEL = 'agent:permission-sync';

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
  const originWindow = fakeResponse();
  const secondWindow = fakeResponse();
  registerSSEClient(originWindow.res, true, 'origin-window');
  registerSSEClient(secondWindow.res, true, 'second-window');
  const controller = new AgentRunController({
    res: direct.res,
    runId: 'run-d06f54ea',
    sessionId: 'session-1',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tryGetSessionManager: async () => null,
    mirrorToBroadcast: false,
    originClientInstanceId: 'origin-window',
  });
  return { controller, direct, originWindow, secondWindow };
}

describe('直连轮的审批请求镜像到全局广播', () => {
  afterEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  it('发起窗口的响应流还开着时，第二个窗口也收到带 agentId/runId 的审批同步帧', () => {
    const { controller, direct, secondWindow } = setup();
    controller.emitAgentEvent({ type: 'permission_request', data: childApproval } as never);
    controller.flush();

    const seen = parsedFrames(secondWindow.frames).filter((frame) => frame.channel === SYNC_CHANNEL);
    expect(seen).toHaveLength(1);
    expect(seen[0].channel).toBe(SYNC_CHANNEL);
    expect(seen[0].args.sessionId).toBe('session-1');
    expect(seen[0].args.request).toMatchObject({ id: 'perm-child-1', agentId: 'agent_coder_b824b05e', runId: 'run-d06f54ea' });
    // 发起窗口仍从自己的响应流拿到（renderer 按请求 id 去重）
    expect(direct.frames.join('')).toContain('event: permission_request');
  });

  it('同步帧走独立通道、不带 seq，不占发起窗口 agent:event 的会话序号账（发起窗口不会因它丢掉更小 seq 的流事件）', () => {
    const { controller, originWindow } = setup();
    controller.emitAgentEvent({ type: 'permission_request', data: childApproval } as never);
    controller.flush();
    const frames = parsedFrames(originWindow.frames);
    expect(frames.filter((frame) => frame.channel === 'agent:event')).toEqual([]);
    expect(frames[0].channel).toBe(SYNC_CHANNEL);
    expect('seq' in frames[0].args).toBe(false);
  });

  it('发起窗口不会从全局广播重复收到同一条流上的别的事件；其他窗口照常镜像收到', () => {
    const { controller, originWindow, secondWindow } = setup();
    controller.emitAgentEvent({ type: 'tool_call_start', data: { id: 't1', name: 'Read' } } as never);
    controller.flush();
    expect(originWindow.frames).toEqual([]);
    const mirrored = parsedFrames(secondWindow.frames);
    expect(mirrored.some((frame) => frame.channel === 'agent:event' && frame.args.type === 'tool_call_start')).toBe(true);
  });

  it('已裁决的审批同步帧与流上那份内容一致（含 decision）：两份先到后到都一样', () => {
    const { controller, direct, secondWindow } = setup();
    controller.emitAgentEvent({
      type: 'permission_request',
      data: { ...childApproval, resolved: true, decision: 'timeout' },
    } as never);
    controller.flush();

    const synced = parsedFrames(secondWindow.frames).filter((frame) => frame.channel === SYNC_CHANNEL);
    expect(synced).toHaveLength(1);
    const onStream = direct.frames
      .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
      .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);
    expect(onStream).toHaveLength(1);
    expect(synced[0].args.request).toEqual(onStream[0]);
    expect((synced[0].args.request as Record<string, unknown>).decision).toBe('timeout');
  });
});
