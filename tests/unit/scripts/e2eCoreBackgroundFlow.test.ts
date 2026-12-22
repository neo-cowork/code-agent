import { afterEach, expect, it, vi } from 'vitest';
import { f08 } from '../../../scripts/e2e-core/backgroundFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

afterEach(() => vi.useRealTimers());

/** 只够 F08 步骤 2、3 用的假页面：右栏「后台任务」一行、两个停止键、一张后台审批卡、库里的助手回复。 */
function fakeAttempt() {
  const ui = { status: '', reply: '', composerStop: true, card: false, onAllow: () => {} };
  const hidden = { first: () => ({ isVisible: async () => false }) };
  const card = {
    // File approvals have no command disclosure.
    locator: () => ({ count: async () => 0 }),
    isVisible: async () => ui.card,
    innerText: async () => '要写入文件 周报.md',
    getByRole: (_role: string, { name }: { name: string }) => ({
      count: async () => (ui.card && name === '允许' ? 1 : 0),
      click: async () => { ui.card = false; ui.onAllow(); },
    }),
  };
  const page = {
    locator: () => ({
      innerText: async () => ui.status ? `后台任务 1 后台 ${ui.status} 周报` : '',
      filter: () => ({ evaluateAll: async () => ui.card ? ['perm-background-write'] : [] }),
      getByTestId: () => card,
    }),
    getByRole: () => hidden,
    getByText: () => hidden,
    getByTestId: (id: string) => ({
      count: async () => id === 'composer-stop-button' && ui.composerStop ? 1 : 0,
      first: () => ({
        isVisible: async () => id === 'permission-card'
          ? ui.card
          : id === 'background-session-stop' && (ui.status === '进行中' || ui.status === '等你确认'),
      }),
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
        messages: ui.reply ? [{ session_id: 'f08-session', role: 'assistant', content: ui.reply }] : [],
        sessions: [],
        toolEvents: [],
        pendingApprovals: [],
        permissionDecisions: [],
        cronJobs: [],
        cronExecutions: [],
      },
    }),
  };
  return { ui, env };
}

it.each([true, false])('records the running task at handoff (composer stop still visible: %s)', async (keepComposerStop) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();

  setTimeout(() => { ui.status = '进行中'; }, 1_000);
  setTimeout(() => {
    ui.composerStop = keepComposerStop;
    ui.reply = '已交给后台处理。';
  }, 2_000);
  setTimeout(() => {
    ui.composerStop = false;
    ui.status = '完成';
    ui.reply = '后台任务已完成，周报已写好。';
  }, 10_000);

  const handoff = f08.steps[1].run(env);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(env.note).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10_000);
  await handoff;

  expect(env.note).toHaveBeenCalledOnce();
  expect(env.note).toHaveBeenCalledWith(expect.stringMatching(/^面板条目：进行中 周报（等待 [2-9]\.\d 秒）$/));
});

// 后台写周报文件的审批卡在步骤 2 交接返回之后才弹。等卡时右栏照旧写「进行中」，或者在任务有待批审批时改写「等你确认」。
// 批准后后台还要再跑 300 秒（模型断流续接那种慢），整段仍在步骤 3 的 600 秒内。
it.each(['进行中', '等你确认'])('approves the background card raised after the handoff (row while the card waits: %s)', async (waitingLabel) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();
  ui.onAllow = () => {
    ui.status = '进行中';
    setTimeout(() => {
      ui.composerStop = false;
      ui.status = '完成';
      ui.reply = '周报写好了，放在工作区里。';
    }, 300_000);
  };

  setTimeout(() => { ui.status = '进行中'; }, 1_000);
  setTimeout(() => { ui.reply = '已交给后台处理。'; }, 2_000);
  setTimeout(() => {
    ui.card = true;
    ui.status = waitingLabel;
  }, 5_000);

  const outcome = (async () => {
    await f08.steps[1].run(env);
    await f08.steps[2].run(env);
  })().then(() => 'pass', (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(700_000);

  expect(await outcome).toBe('pass');
  expect(vi.mocked(env.note).mock.calls).toEqual([
    [expect.stringMatching(/^面板条目：进行中 周报（等待 [2-4]\.\d 秒）$/)],
    ['后台任务弹了审批卡，脚本点了「允许」'],
  ]);
});

it('records the row that ended the wait even if an approval immediately replaces it', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();
  ui.status = '进行中';
  ui.composerStop = false;
  ui.reply = '已交给后台处理。';
  setTimeout(() => { ui.status = '等你确认'; }, 400);

  const outcome = f08.steps[1].run(env).then(() => 'pass', (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await outcome).toBe('pass');
  expect(env.note).toHaveBeenCalledWith(expect.stringContaining('面板条目：进行中 周报'));
});

it('keeps the foreground timeout when no task has appeared', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { env } = fakeAttempt();
  const outcome = f08.steps[1].run(env).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(242_000);
  expect(await outcome).toBe('等待回合收尾超时（240s）');
  expect(env.note).toHaveBeenCalledWith(expect.stringContaining('未看到后台任务条目'));
});

function dbWith(messages: Array<Record<string, unknown>>): Awaited<ReturnType<AttemptEnv['readDb']>> {
  return {
    file: 'db-f08.json',
    data: {
      messages,
      sessions: [{ id: 'f08-session', status: 'error' }],
      toolEvents: [],
      pendingApprovals: [],
      permissionDecisions: [],
      cronJobs: [],
      cronExecutions: [],
    },
  };
}

/** 停止键消失且右栏没有后台任务：回合已收尾，步骤 2 走到缺行诊断。 */
async function finishTurnWithoutRow(env: AttemptEnv, ui: { composerStop: boolean }): Promise<string> {
  setTimeout(() => { ui.composerStop = false; }, 500);
  const outcome = f08.steps[1].run(env).then(() => 'pass', (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(5_000);
  return outcome;
}

it('names the recorded first-byte timeout when the handoff turn dies before a row (continuation context)', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();
  env.readDb = async () => dbWith([
    { session_id: 'f08-session', role: 'user', content: '把这三个页面整理成周报，放后台去做，做完告诉我' },
    { session_id: 'f08-session', role: 'assistant', content: '我先把周报交给后台。\n\n[连接中断 — 部分回答已保留]' },
    {
      session_id: 'f08-session',
      role: 'system',
      content: '<failed-run-continuation-context>\n失败错误：first-byte timeout\n</failed-run-continuation-context>',
    },
  ]);
  expect(await finishTurnWithoutRow(env, ui)).toBe('回合结束了，「后台任务」面板里没有任务');
  expect(env.note).toHaveBeenCalledWith('交接前回合已以终态错误结束：first-byte timeout（面板里没有后台任务）');
  expect(vi.mocked(env.note).mock.calls.some((call) => String(call[0]).includes('模型没有走 delegate_task'))).toBe(false);
});

it('names RUN_FAILED from agentError metadata and still fails the missing row', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();
  env.readDb = async () => dbWith([
    { session_id: 'f08-session', role: 'user', content: '把这三个页面整理成周报，放后台去做，做完告诉我' },
    {
      session_id: 'f08-session',
      role: 'system',
      content: '<failed-run-continuation-context>\n失败错误：first-byte timeout\n</failed-run-continuation-context>',
    },
    {
      session_id: 'f08-session',
      role: 'assistant',
      content: '',
      metadata: JSON.stringify({
        agentError: { code: 'RUN_FAILED', rawMessage: 'first-byte timeout', category: 'network', goalAbort: false },
      }),
    },
  ]);
  expect(await finishTurnWithoutRow(env, ui)).toBe('回合结束了，「后台任务」面板里没有任务');
  expect(env.note).toHaveBeenCalledWith('交接前回合已以终态错误结束：RUN_FAILED first-byte timeout（面板里没有后台任务）');
});

it('keeps the missing-row model branch when the turn finished without a recorded terminal error', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { ui, env } = fakeAttempt();
  env.readDb = async () => dbWith([
    { session_id: 'f08-session', role: 'user', content: '把这三个页面整理成周报，放后台去做，做完告诉我' },
    { session_id: 'f08-session', role: 'assistant', content: '我先在前台整理。\n\n[连接中断 — 部分回答已保留]' },
  ]);
  expect(await finishTurnWithoutRow(env, ui)).toBe('回合结束了，「后台任务」面板里没有任务');
  expect(env.note).toHaveBeenCalledWith('模型没有走 delegate_task，面板里没有后台任务（模型分支）');
});
