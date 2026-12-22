import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { f14 } from '../../../scripts/e2e-core/memoryFlow';
import type { AttemptEnv, DbSnapshot } from '../../../scripts/e2e-core/types';

describe('F14 rule confirmation', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f14-'));
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T14:40:31Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function attempt() {
    const hidden = { isVisible: async () => false };
    const data: DbSnapshot = {
      sessions: [{ id: 'child', parent_session_id: 'root' }],
      messages: [
        { session_id: 'root', role: 'user', content: '记住周报格式' },
        { session_id: 'root', role: 'assistant', content: '[连接中断 — 部分回答已保留]' },
        { session_id: 'other', role: 'system', content: '<failed-run-continuation-context>\n失败错误：unrelated' },
      ],
      toolEvents: [], pendingApprovals: [], permissionDecisions: [], cronJobs: [], cronExecutions: [],
    };
    const env: AttemptEnv = {
      page: {
        getByRole: () => hidden,
        getByTestId: () => ({ first: () => hidden }),
      } as unknown as AttemptEnv['page'],
      server: { dataDir } as AttemptEnv['server'],
      startedAtMs: Date.now(), sessionIds: ['root'], note: vi.fn(), scratch: {}, sseFile: '',
      readDb: async () => ({ file: '', data }),
    };
    return { env, data };
  }

  it('reports a newly recorded child turn failure and counts only this attempt’s timeout events', async () => {
    const { env, data } = attempt();
    const dir = path.join(dataDir, 'logs');
    fs.mkdirSync(dir);
    const retry = '流式瞬态错误 "first-byte timeout"';
    const log = (message: string, offset: number, sessionId = 'child') =>
      JSON.stringify({ timestamp: new Date(env.startedAtMs + offset).toISOString(), sessionId, message });
    fs.writeFileSync(path.join(dir, 'code-agent-2026-12-19.log'), [
      log(retry, -1), log(retry, 100, 'other'), log(retry, 200), log(retry, 300),
      log('首字节超时重试已达上限 (2)，放弃重试: "first-byte timeout"', 400),
      log('Model inference error: first-byte timeout', 500),
    ].join('\n'));

    const result = f14.steps[1].run(env).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1000);
    data.messages.push({
      session_id: 'child', role: 'system',
      content: '<failed-run-continuation-context>\n失败错误：first-byte timeout\n</failed-run-continuation-context>',
    });
    await vi.runAllTimersAsync();
    expect(await result).toContain('终态错误结束：first-byte timeout（模型服务首字节超时 3 次，供应商侧，模型分支）');
    expect(Date.now() - env.startedAtMs).toBeLessThan(5000);
  });

  it('keeps the 180 s deadline for a partial reply and an unrelated session failure', async () => {
    const { env } = attempt();
    const result = expect(f14.steps[1].run(env)).rejects.toThrow('等待超时（180s）');
    await vi.runAllTimersAsync();
    await result;
    expect(Date.now() - env.startedAtMs).toBe(180_000);
  });
});
