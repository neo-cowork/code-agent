// 频道会话里后台任务停靠审批：任务名从用户的话派生，不取宿主转交给后台任务的说明（relayedInput）。
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../../src/shared/contract';

const USER_WORDS = '用浏览器面板打开读书会报名页，我自己来填';
const RELAYED_BRIEF = '用 Neo 自带的浏览器面板（builtin.browserControl 插件）打开报名页，严禁执行 `open -a "Google Chrome"`。';

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getSession: (id: string) => ({ id, title: '[Channel] companion' }),
    getMessages: () => [
      { role: 'user', content: USER_WORDS },
      { role: 'user', isMeta: true, content: RELAYED_BRIEF, metadata: { relayedInput: { source: 'delegated-task', taskId: 'task-1' } } },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-2' }] },
    ] as unknown as Message[],
  }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { approvalTaskTitle } from '../../../../src/host/services/sessionAutomation/parkedApprovalTaskTitle';

describe('channel parked-approval task title skips relayed input', () => {
  it('names the task from the user words, not the background-task brief', () => {
    const title = approvalTaskTitle('sess-relayed', { toolCallId: 'call-2' });
    expect(title).toBe('用浏览器面板打开读书会报名页');
    expect(title ?? '').not.toMatch(/builtin\.|open -a/);
  });
});
