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

/** 步骤 4 的库，行的形状照 2026-12-25 r15 第 3 次的 db-40.json（tool_events 45、46），会话和回合 id 换成假的。 */
const SESSION = 'f08-session';
const TURN = 'turn-1';
const handoffResult = (turnId = TURN) => ({
  session_id: SESSION, role: 'tool',
  tool_results: JSON.stringify([{
    toolCallId: 'call_1', success: false, error: 'HANDED_OFF_TO_BACKGROUND', duration: 0,
    metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: `host-handoff:${turnId}` },
  }]),
});
const saidStarted = { session_id: SESSION, role: 'tool', tool_results: JSON.stringify([{ toolCallId: 'call_2', success: true, output: '后台任务「整理周报」已开始，尚未完成；完成后会在这里告诉你结果。' }]) };
const delegated = ({ callId = `host-handoff:${TURN}`, key = `fg-handoff:${SESSION}:${TURN}`, status = 'success', execution = 'run-1' } = {}) => [
  { session_id: SESSION, execution_id: execution, tool_name: 'delegate_task', phase: 'begin', status: null, tool_call_id: callId, params_json: JSON.stringify({ title: '整理周报', lane_key: key, submission_key: key }) },
  { session_id: SESSION, execution_id: execution, tool_name: 'delegate_task', phase: 'complete', status, tool_call_id: null, params_json: null },
];
const byModel = { callId: 'call_2', key: 'weekly-report', execution: 'run-2' };

async function stepFour(messages: Array<Record<string, unknown>>, toolEvents: Array<Record<string, unknown>>, status = 'completed'): Promise<string> {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const { env } = fakeAttempt();
  const db = dbWith(messages);
  env.readDb = async () => ({ ...db, data: { ...db.data, toolEvents, sessions: [{ id: SESSION, status }] } });
  const outcome = f08.steps[3].run(env).then(() => 'pass', (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(70_000);
  return outcome;
}

it('step 4 accepts a task the product handed off itself when every id matches', async () => {
  expect(await stepFour([handoffResult()], delegated())).toBe('pass');
});

it('step 4 still accepts a task the model delegated itself by its sentence', async () => {
  expect(await stepFour([saidStarted], delegated(byModel))).toBe('pass');
});

it.each([
  ['the handoff result points at another turn', [handoffResult('turn-2')], delegated()],
  ['the submission key belongs to another turn', [handoffResult()], delegated({ key: `fg-handoff:${SESSION}:turn-2` })],
  ['the submission key belongs to another session', [handoffResult()], delegated({ key: `fg-handoff:other-session:${TURN}` })],
  ['the task started under another turn', [handoffResult()], delegated({ callId: 'host-handoff:turn-2' })],
  ['there is no handoff record', [], delegated()],
  ['the handoff record sits in another session', [{ ...handoffResult(), session_id: 'other-session' }], delegated()],
])('step 4 refuses a product handoff when %s', async (_label, messages, events) => {
  expect(await stepFour(messages, events)).toContain('会话里没有对得上的 HANDED_OFF_TO_BACKGROUND 记录');
});

it('step 4 refuses a model delegation without its sentence, with or without a product record beside it', async () => {
  expect(await stepFour([], delegated(byModel))).toContain('delegate_task 的输出里没有');
  expect(await stepFour([handoffResult()], [...delegated(), ...delegated(byModel)])).toContain('delegate_task 的输出里没有');
});

it('step 4 refuses a handoff whose delegate_task did not succeed, even when another execution did', async () => {
  expect(await stepFour([handoffResult()], delegated({ status: 'error' }))).toContain('没有 delegate_task complete success');
  expect(await stepFour([handoffResult()], [...delegated({ status: 'error' }), ...delegated(byModel)])).toContain('delegate_task 的输出里没有');
});

it('step 4 still needs the session to be completed on both paths', async () => {
  expect(await stepFour([handoffResult()], delegated(), 'error')).toContain('应为 completed');
  expect(await stepFour([saidStarted], delegated(byModel), 'error')).toContain('应为 completed');
});
