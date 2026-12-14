import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PermissionRequest } from '../../../src/shared/contract';
import {
  deliveredAnswerKind,
  resolvedBroadcastFor,
  shouldMirrorPermissionRequest,
} from '../../../src/web/crossWindowAnswerSync';

const known = {
  id: 'req-1',
  sessionId: 'sess-1',
  type: 'file_write',
  tool: 'Write',
  timestamp: 1,
  agentId: 'agent_coder_1',
  runId: 'run-1',
} as PermissionRequest;

describe('cross-window answer sync', () => {
  it('直连轮只镜像 permission_request', () => {
    expect(shouldMirrorPermissionRequest('permission_request')).toBe(true);
    expect(shouldMirrorPermissionRequest('message')).toBe(false);
    expect(shouldMirrorPermissionRequest('permission_resolved')).toBe(false);
  });

  it('前台岛和 TaskManager 广播捕获到的整张请求，不带 decision', () => {
    for (const source of ['foreground-permission-island', 'task-manager'] as const) {
      expect(deliveredAnswerKind({ source, requestId: 'req-1', sessionId: 'other' })).toBe(source);
      const broadcast = resolvedBroadcastFor(source, {
        knownRequest: known,
        sessionId: 'other',
        requestId: 'req-1',
      });
      expect(broadcast?.sessionId).toBe('sess-1');
      expect(broadcast?.request).toMatchObject({
        id: 'req-1',
        agentId: 'agent_coder_1',
        runId: 'run-1',
        resolved: true,
      });
      expect(broadcast?.request).not.toHaveProperty('decision');
    }
    expect(resolvedBroadcastFor('foreground-permission-island', { requestId: 'req-1', sessionId: 'other' })).toBeNull();
  });

  it('停车恢复和死行收口只广播 id 与 resolved', () => {
    expect(deliveredAnswerKind({
      resumed: 'executed',
      requestId: 'appr',
      sessionId: 'sess',
      source: 'task-manager',
    })).toBe('parked-resumed');
    expect(deliveredAnswerKind({ closed: true, requestId: 'appr', sessionId: 'sess' })).toBe('parked-closed');
    for (const kind of ['parked-resumed', 'parked-closed'] as const) {
      expect(resolvedBroadcastFor(kind, { sessionId: 'sess', requestId: 'appr' })).toEqual({
        sessionId: 'sess',
        request: { id: 'appr', sessionId: 'sess', resolved: true },
      });
    }
    expect(resolvedBroadcastFor('parked-resumed', {
      knownRequest: { ...known, sessionId: undefined },
      requestId: 'appr',
    })?.sessionId).toBe('global');
  });

  it('团队启动和提问走自己的通道，不另发 permission-sync', () => {
    expect(deliveredAnswerKind({ source: 'team-launch-approval', requestId: 'launch', sessionId: 'sess' }))
      .toBe('team-launch-approval');
    expect(resolvedBroadcastFor('team-launch-approval', {
      knownRequest: known,
      requestId: 'launch',
      sessionId: 'sess',
    })).toBeNull();
    expect(resolvedBroadcastFor('user-question', { requestId: 'question', sessionId: 'sess' })).toBeNull();
  });

  it('开发审批、定时任务和频道配对保持原样，不广播', () => {
    for (const source of ['web-dev-real-approval', 'cloud-cron', 'channel-pairing'] as const) {
      expect(deliveredAnswerKind({ source, requestId: 'x', sessionId: 'sess' })).toBe(source);
      expect(resolvedBroadcastFor(source, { knownRequest: known, requestId: 'x', sessionId: 'sess' })).toBeNull();
    }
    expect(deliveredAnswerKind(undefined)).toBeNull();
    expect(deliveredAnswerKind({ requestId: 'x' })).toBeNull();
    expect(() => deliveredAnswerKind({ source: 'not-a-kind' })).toThrow(/no sync decision: not-a-kind/);
  });

  it('生产投递写出的成功 source 必须已有同步裁决，漏接就抛', () => {
    const text = readFileSync(new URL('../../../src/web/webPermissionResponseHandler.ts', import.meta.url), 'utf8');
    const sources = [...text.matchAll(/source:\s*'([^']+)'/g)].map((match) => match[1]);
    for (const source of sources) {
      expect(deliveredAnswerKind({ source, requestId: 'req', sessionId: 'sess' })).toBe(source);
    }
    expect(sources).toEqual([
      'web-dev-real-approval',
      'cloud-cron',
      'channel-pairing',
      'team-launch-approval',
      'foreground-permission-island',
      'task-manager',
    ]);
  });

  it('整张请求的会话优先用请求上的，缺了再用投递会话，再缺用 global', () => {
    const noSession = { ...known, sessionId: undefined };
    expect(resolvedBroadcastFor('task-manager', {
      knownRequest: noSession,
      sessionId: 'from-data',
      requestId: 'req-1',
    })?.sessionId).toBe('from-data');
    expect(resolvedBroadcastFor('task-manager', {
      knownRequest: noSession,
      requestId: 'req-1',
    })?.sessionId).toBe('global');
  });
});
