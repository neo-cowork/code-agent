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
  rememberSteerWorkingDirectory,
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

  it('纯文件删除跨 cd 与事后校验写法仍识得同一已解析目标；换文件、换目录、加操作或升级递归都不误拦', () => {
    const dir = '/tmp/steer-base6-任务 文件夹';
    const otherDir = '/tmp/steer-base6-other';
    const longCmd = `cd "${dir}" && rm -v 旧草稿2.md && test ! -e 旧草稿2.md && echo "旧草稿2.md 已确认删除"`;
    const shortCmd = 'rm -v 旧草稿2.md';
    const withCwd = (callId: string, cwd: string, overrides: Partial<PermissionRequest>) => {
      rememberSteerWorkingDirectory(callId, cwd);
      return request({ parentToolUseId: callId, ...overrides });
    };

    beginSteerSupersede('s1');
    noteSteerSuperseded(withCwd('call-base6-long', dir, {
      id: 'perm-base6-long',
      argsFingerprint: 'fp-base6-long',
      details: { command: longCmd },
    }));

    // 同一个已解析文件，去掉 cd 与 test/echo 后仍被拦下。
    for (const [idx, retryCmd] of [
      shortCmd,
      'rm "./旧草稿2.md"',
      `rm -f "${dir}/旧草稿2.md"`,
      'unlink 旧草稿2.md',
    ].entries()) {
      expect(refuseSupersededReRequest(withCwd(`call-base6-retry-${idx}`, dir, {
        id: `perm-base6-retry-${idx}`,
        argsFingerprint: `fp-base6-retry-${idx}`,
        details: { command: retryCmd },
      }), () => {})).toMatchObject({ approved: false, denialSource: 'cancelled' });
    }

    // 不同目标、不同目录、额外目标、升级递归、混入其他操作、写重定向、通配符均照常出卡。
    for (const [idx, [allowedCmd, cwd]] of ([
      ['rm -v 旧草稿3.md', dir],
      [`cd "${otherDir}" && rm -v 旧草稿2.md`, dir],
      ['rm -v 旧草稿2.md', otherDir],
      ['rm -v 旧草稿2.md 旧草稿3.md', dir],
      ['rm -rf 旧草稿2.md', dir],
      ['rm -v 旧草稿2.md && mv 周报.md 归档/', dir],
      ['mv 旧草稿2.md 归档/', dir],
      ['rm -v 旧草稿2.md > log.txt', dir],
      ['rm -v *.md', dir],
    ] as const).entries()) {
      expect(refuseSupersededReRequest(withCwd(`call-base6-allow-${idx}`, cwd, {
        id: `perm-base6-allow-${idx}`,
        argsFingerprint: `fp-base6-allow-${idx}`,
        details: { command: allowedCmd },
      }), () => {})).toBeUndefined();
    }

    // 反向对称：短命令被作废后，加回 cd 与事后校验的长命令同样被拦下。
    beginSteerSupersede('s1');
    noteSteerSuperseded(withCwd('call-base6-short', dir, {
      id: 'perm-base6-short',
      argsFingerprint: 'fp-base6-short',
      details: { command: shortCmd },
    }));
    expect(refuseSupersededReRequest(withCwd('call-base6-long-retry', dir, {
      id: 'perm-base6-long-retry',
      argsFingerprint: 'fp-base6-long-retry',
      details: { command: longCmd },
    }), () => {})).toMatchObject({ approved: false, denialSource: 'cancelled' });

    clearSteerSupersede('s1');
    expect(refuseSupersededReRequest(withCwd('call-base6-after-clear', dir, {
      id: 'perm-base6-after-clear',
      argsFingerprint: 'fp-base6-after-clear',
      details: { command: shortCmd },
    }), () => {})).toBeUndefined();

    // 后台任务内转发改向（preserveExisting: true）不得清空会话刚刚记下的改向指纹。
    beginSteerSupersede('s1', 'user-steer-1');
    noteSteerSuperseded(withCwd('call-preserve-1', dir, {
      id: 'perm-preserve-1',
      argsFingerprint: 'fp-preserve-1',
      details: { command: longCmd },
    }));
    beginSteerSupersede('s1', undefined, { preserveExisting: true });
    expect(refuseSupersededReRequest(withCwd('call-preserve-retry', dir, {
      id: 'perm-preserve-retry',
      argsFingerprint: 'fp-preserve-retry',
      details: { command: shortCmd },
    }), () => {})).toMatchObject({ approved: false, denialSource: 'cancelled' });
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
