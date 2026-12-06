import { afterEach, expect, it, vi } from 'vitest';
import { f08 } from '../../../scripts/e2e-core/backgroundFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

afterEach(() => vi.useRealTimers());

it.each([true, false])('records the running task at handoff (composer stop still visible: %s)', async (keepComposerStop) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  let status = '';
  let reply = '';
  let composerStop = true;
  const hidden = { first: () => ({ isVisible: async () => false }) };
  const page = {
    locator: () => ({ innerText: async () => status ? `后台任务 1 后台 ${status} 周报` : '' }),
    getByRole: () => hidden,
    getByText: () => hidden,
    getByTestId: (id: string) => ({
      count: async () => id === 'composer-stop-button' && composerStop ? 1 : 0,
      first: () => ({ isVisible: async () => id === 'background-session-stop' && status === '进行中' }),
    }),
  } as unknown as AttemptEnv['page'];
  const env: AttemptEnv = {
    page,
    server: {} as AttemptEnv['server'],
    sessionIds: ['f08-session'],
    startedAtMs: Date.now(),
    sseFile: '',
    scratch: {},
    note: vi.fn(),
    readDb: async () => ({
      file: '',
      data: {
        messages: reply ? [{ session_id: 'f08-session', role: 'assistant', content: reply }] : [],
        sessions: [],
        toolEvents: [],
        pendingApprovals: [],
        permissionDecisions: [],
        cronJobs: [],
        cronExecutions: [],
      },
    }),
  };

  setTimeout(() => { status = '进行中'; }, 1_000);
  setTimeout(() => {
    composerStop = keepComposerStop;
    reply = '已交给后台处理。';
  }, 2_000);
  setTimeout(() => {
    composerStop = false;
    status = '完成';
    reply = '后台任务已完成，周报已写好。';
  }, 10_000);

  const handoff = f08.steps[1].run(env);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(env.note).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10_000);
  await handoff;

  expect(env.note).toHaveBeenCalledOnce();
  expect(env.note).toHaveBeenCalledWith(expect.stringMatching(/^面板条目：进行中 周报（等待 [2-9]\.\d 秒）$/));
});
