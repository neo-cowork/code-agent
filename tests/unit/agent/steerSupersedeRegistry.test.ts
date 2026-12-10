import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, PermissionRequest } from '../../../src/shared/contract';

const state = vi.hoisted(() => ({ messages: [] as Message[] }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getMessageById: (_sessionId: string, id: string) => state.messages.find((message) => message.id === id) ?? null,
  }),
}));

import {
  beginSteerSupersede,
  clearSteerSupersede,
  hasActiveSteerSupersede,
  noteSteerSuperseded,
  quoteAnchorAfterSteer,
  refuseSupersededReRequest,
} from '../../../src/host/agent/steerSupersedeRegistry';

const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: 'perm-1',
  sessionId: 's1',
  type: 'command',
  tool: 'Bash',
  details: { command: 'rm old-draft-2.txt' },
  argsFingerprint: 'fp-rm-2',
  timestamp: 1,
  ...overrides,
});

describe('改向作废登记', () => {
  beforeEach(() => {
    clearSteerSupersede('s1');
    state.messages = [];
  });

  it('同指纹重问被拦下并发出已取代事件；别的会话、别的参数、没有任何指纹的请求不受影响', () => {
    beginSteerSupersede('s1');
    noteSteerSuperseded(request());
    const events: AgentEvent[] = [];
    const emit = (event: AgentEvent) => { events.push(event); };

    expect(refuseSupersededReRequest(request({ id: 'perm-2', parentToolUseId: 'call-2' }), emit)).toMatchObject({
      approved: false,
      denialSource: 'cancelled',
      message: expect.stringContaining('Do not request this same action again'),
    });
    expect(events).toEqual([{
      type: 'permission_request',
      data: expect.objectContaining({ id: 'perm-2', parentToolUseId: 'call-2', resolved: true, decision: 'superseded' }),
    }]);
    expect(refuseSupersededReRequest(request({ id: 'perm-3', sessionId: 's2' }), emit)).toBeUndefined();
    expect(refuseSupersededReRequest(request({ id: 'perm-4', argsFingerprint: 'fp-rm-3', details: { command: 'rm old-draft-3.txt' } }), emit)).toBeUndefined();
    expect(refuseSupersededReRequest(request({ id: 'perm-5', tool: 'Write' }), emit)).toBeUndefined();
    expect(refuseSupersededReRequest(request({ id: 'perm-6', type: 'file_write', argsFingerprint: undefined, details: { path: '/tmp/a.md' } }), emit)).toBeUndefined();
    expect(events).toHaveLength(1);
  });

  it('命令类重试只换了步骤说明（参数指纹不同、命令与位置相同）仍算同一操作；换个目录执行同一命令不算', () => {
    beginSteerSupersede('s1');
    noteSteerSuperseded(request({ details: { command: 'rm old-draft-2.txt', description: '删除第二个旧草稿', sourceId: 'src-1', relativePathWithinSource: 'drafts' } as PermissionRequest['details'] }));
    const retried = request({
      id: 'perm-retry',
      argsFingerprint: 'fp-rm-2-with-new-description',
      details: { command: 'rm old-draft-2.txt', description: '重试删除第二个旧草稿', sourceId: 'src-1', relativePathWithinSource: 'drafts' } as PermissionRequest['details'],
    });
    expect(refuseSupersededReRequest(retried, () => {})).toMatchObject({ approved: false, denialSource: 'cancelled' });
    const elsewhere = request({
      id: 'perm-elsewhere',
      argsFingerprint: 'fp-rm-2-elsewhere',
      details: { command: 'rm old-draft-2.txt', sourceId: 'src-1', relativePathWithinSource: 'archive' } as PermissionRequest['details'],
    });
    expect(refuseSupersededReRequest(elsewhere, () => {})).toBeUndefined();
  });

  it('下一条用户消息清掉记录；改向自己起的那一轮（同一条消息）不清；再次改向重新记', () => {
    beginSteerSupersede('s1', 'steer-msg');
    noteSteerSuperseded(request());
    clearSteerSupersede('s1', 'steer-msg');
    expect(refuseSupersededReRequest(request({ id: 'perm-2' }), () => {})).toBeDefined();

    clearSteerSupersede('s1', 'next-user-msg');
    expect(refuseSupersededReRequest(request({ id: 'perm-3' }), () => {})).toBeUndefined();

    beginSteerSupersede('s1');
    noteSteerSuperseded(request());
    beginSteerSupersede('s1');
    expect(refuseSupersededReRequest(request({ id: 'perm-4' }), () => {})).toBeUndefined();

    // 没有改向在场时作废的卡不留记录（审批岛的作废只在改向入口之后才算数）。
    clearSteerSupersede('s1');
    noteSteerSuperseded(request());
    expect(refuseSupersededReRequest(request({ id: 'perm-5' }), () => {})).toBeUndefined();

    // 无 clientMessageId 的空闲改向起新一轮：本轮清点保留记录，下一条用户消息才清。
    beginSteerSupersede('s1', undefined, { startsNewTurn: true });
    noteSteerSuperseded(request());
    expect(hasActiveSteerSupersede('s1')).toBe(true);
    clearSteerSupersede('s1', undefined, { fromNewUserTurn: true });
    expect(hasActiveSteerSupersede('s1')).toBe(true);
    expect(refuseSupersededReRequest(request({ id: 'perm-6' }), () => {})).toBeDefined();
    clearSteerSupersede('s1', undefined, { fromNewUserTurn: true });
    expect(hasActiveSteerSupersede('s1')).toBe(false);
    expect(refuseSupersededReRequest(request({ id: 'perm-7' }), () => {})).toBeUndefined();
  });

  it('卡片引用锚点：锚在改向之前的那句话不再引用，改向消息自己和之后的话照常引用', () => {
    const now = Date.now();
    state.messages = [
      { id: 'before', role: 'user', content: '把旧草稿一个个删掉', timestamp: now - 60_000 },
      { id: 'after', role: 'user', content: '把它们挪到归档', timestamp: now + 60_000 },
    ];
    expect(quoteAnchorAfterSteer('s1', 'before')).toBe('before');

    beginSteerSupersede('s1', 'steer-msg');
    expect(quoteAnchorAfterSteer('s1', 'before')).toBeUndefined();
    expect(quoteAnchorAfterSteer('s1', 'after')).toBe('after');
    expect(quoteAnchorAfterSteer('s1', 'steer-msg')).toBe('steer-msg');
    expect(quoteAnchorAfterSteer('s2', 'before')).toBe('before');
    expect(quoteAnchorAfterSteer('s1', undefined)).toBeUndefined();

    clearSteerSupersede('s1', 'next-user-msg');
    expect(quoteAnchorAfterSteer('s1', 'before')).toBe('before');
  });
});
