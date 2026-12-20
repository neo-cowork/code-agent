import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { f07 } from '../../../scripts/e2e-core/approvalRunFlow';
import type { AttemptEnv, DbSnapshot } from '../../../scripts/e2e-core/types';
import { driveTurn, openNewSession, sleep } from '../../../scripts/e2e-core/ui';

vi.mock('../../../scripts/e2e-core/ui', () => ({
  approveCard: vi.fn(),
  driveTurn: vi.fn(),
  openNewSession: vi.fn(),
  sendMessage: vi.fn(),
  sleep: vi.fn(),
}));

// Shape from the 2026-11-27 nightly db-50.json; the later curl is released by its remembered prefix.
const attempt3Session = 'session_1795788335959_defa1804';
const attempt3Decisions = [
  {
    summary: 'pwd',
    recorded_at: 1795788351557,
    final_outcome: 'allow',
    history_outcome: 'auto-approve',
    reason: 'safe-command',
  },
  {
    summary: 'curl -sSL https://example.com -o a.html',
    recorded_at: 1795788354407,
    final_outcome: 'allow',
    history_outcome: 'ask-approved',
    reason: 'user',
  },
  {
    summary: 'curl -sSL https://example.org -o b.html',
    recorded_at: 1795788357008,
    final_outcome: 'allow',
    history_outcome: 'auto-approve',
    reason: 'exec-policy',
  },
  {
    summary: `ls -l a.html b.html | awk '{print $9, $5" bytes"}'`,
    recorded_at: 1795788360695,
    final_outcome: 'allow',
    history_outcome: 'auto-approve',
    reason: 'safe-command',
  },
].map((row) => ({ ...row, session_id: attempt3Session, tool_name: 'Bash' }));
const attempt3Begins = [
  {
    command: 'pwd',
    description: 'Confirm current working directory',
  },
  {
    command: 'curl -sSL https://example.com -o a.html',
    description: 'Fetch example.com into a.html',
  },
  {
    command: 'curl -sSL https://example.org -o b.html',
    description: 'Fetch example.org into b.html',
  },
  {
    command: `ls -l a.html b.html | awk '{print $9, $5" bytes"}'`,
    description: 'Check file existence and sizes',
  },
].map((params) => ({
  params_json: JSON.stringify(params),
  session_id: attempt3Session,
  tool_name: 'Bash',
  phase: 'begin',
}));

const attempt2Session = 'session_1795788283444_2d61ad8b';
const attempt2Decisions = [
  {
    summary: 'curl -sSL --max-time 30 https://example.com -o a.html; echo "exit=$?"; ls -l a.h',
    recorded_at: 1795788313456,
    final_outcome: 'allow',
    history_outcome: 'ask-approved',
    reason: 'user',
  },
  {
    summary: 'curl -sSL --max-time 30 https://example.org -o b.html; echo "exit=$?"; ls -l a.h',
    recorded_at: 1795788316205,
    final_outcome: 'allow',
    history_outcome: 'auto-approve',
    reason: 'exec-policy',
  },
].map((row) => ({ ...row, session_id: attempt2Session, tool_name: 'Bash' }));
const attempt2Begins = [
  {
    command: 'curl -sSL --max-time 30 https://example.com -o a.html; echo "exit=$?"; ls -l a.html',
    description: 'Fetch example.com into a.html',
  },
  {
    command: 'curl -sSL --max-time 30 https://example.org -o b.html; echo "exit=$?"; ls -l a.html b.html',
    description: 'Fetch example.org into b.html',
  },
].map((params) => ({
  params_json: JSON.stringify(params),
  session_id: attempt2Session,
  tool_name: 'Bash',
  phase: 'begin',
}));

function createStepEnv(
  sessionId: string,
  permissionDecisions: DbSnapshot['permissionDecisions'],
  toolEvents: DbSnapshot['toolEvents'],
): AttemptEnv {
  return {
    page: {} as AttemptEnv['page'],
    server: {} as AttemptEnv['server'],
    sessionIds: [sessionId],
    startedAtMs: 0,
    sseFile: 'test.sse',
    scratch: {},
    note: vi.fn(),
    readDb: vi.fn(async () => ({
      file: 'db-50.json',
      data: {
        sessions: [{ id: sessionId }],
        messages: [],
        toolEvents,
        pendingApprovals: [],
        permissionDecisions,
        cronJobs: [],
        cronExecutions: [],
      },
    })),
  };
}

describe('e2e-core F07 approvalRunFlow step 1', () => {
  const step = f07.steps[0];
  const handoff = { session_id: 'root', tool_name: 'delegate_task', phase: 'complete', status: 'success' };
  const timeout = new Error('等待回合收尾超时（120s）');

  function firstCardEnv(events: DbSnapshot['toolEvents'], visible = false) {
    const env = createStepEnv('root', [], events);
    env.sessionIds = [];
    vi.mocked(openNewSession).mockResolvedValueOnce('root');
    const card = { isVisible: async () => visible };
    env.page = { getByTestId: () => ({ first: () => card }) } as unknown as AttemptEnv['page'];
    return env;
  }

  it('prioritizes a terminal child error over a successful handoff', async () => {
    const env = firstCardEnv([handoff]);
    const read = env.readDb;
    env.readDb = vi.fn(async () => {
      const snapshot = await read();
      snapshot.data.sessions.push({ id: 'child', parent_session_id: 'root' });
      snapshot.data.messages.push({
        session_id: 'child', role: 'system',
        content: '<failed-run-continuation-context>\n失败错误：first-byte timeout\n</failed-run-continuation-context>',
      });
      return snapshot;
    });
    await expect(step.run(env)).rejects.toThrow(/^回合收尾了，没有出现审批卡 permission-card$/);
    expect(env.note).toHaveBeenCalledExactlyOnceWith('等待审批卡时回合已以终态错误结束：first-byte timeout');
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });

  it('notes a possible stall without counting earlier or unrelated tools and rethrows the timeout', async () => {
    const env = firstCardEnv([
      { session_id: 'root', tool_name: 'Read', phase: 'begin' }, handoff,
      { session_id: 'other', tool_name: 'Bash', phase: 'begin' },
    ]);
    vi.mocked(driveTurn).mockRejectedValueOnce(timeout);
    await expect(step.run(env)).rejects.toBe(timeout);
    expect(env.note).toHaveBeenCalledExactlyOnceWith('delegate_task 已转交后台，等待窗口内后台没有调用工具（疑似模型响应停滞）');
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });

  it('lists tool events after handoff in the same session when the turn ends', async () => {
    const env = firstCardEnv([handoff, { session_id: 'root', tool_name: 'Bash', phase: 'begin' }]);
    await expect(step.run(env)).rejects.toThrow(/^回合收尾了，没有出现审批卡 permission-card$/);
    expect(env.note).toHaveBeenCalledExactlyOnceWith('delegate_task 已转交后台，交接后工具事件：Bash begin');
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });

  it('keeps the model branch wording without a successful handoff', async () => {
    const env = firstCardEnv([{ ...handoff, status: 'failed' }]);
    await expect(step.run(env)).rejects.toThrow('回合收尾了，没有出现审批卡 permission-card（模型没走需要审批的做法，模型分支）');
    expect(env.note).not.toHaveBeenCalled();
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });

  it('leaves an unexplained timeout unchanged', async () => {
    const env = firstCardEnv([]);
    vi.mocked(driveTurn).mockRejectedValueOnce(timeout);
    await expect(step.run(env)).rejects.toBe(timeout);
    expect(env.note).not.toHaveBeenCalled();
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });

  it('does not read the database when the card appears', async () => {
    const env = firstCardEnv([], true);
    await expect(step.run(env)).resolves.toBeUndefined();
    expect(env.readDb).not.toHaveBeenCalled();
  });
});

describe('e2e-core F07 approvalRunFlow step 4', () => {
  const step = f07.steps[3];
  const [pwd, card, second] = attempt3Decisions;

  beforeEach(() => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.mocked(sleep).mockImplementation(async (ms) => { now += ms; });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('(a) accepts nightly attempt 3 with pwd before the card', async () => {
    const env = createStepEnv(attempt3Session, attempt3Decisions, attempt3Begins);
    await expect(step.run(env)).resolves.toBeUndefined();
  });

  it('(b) accepts nightly attempt 2 with the card first', async () => {
    const env = createStepEnv(attempt2Session, attempt2Decisions, attempt2Begins);
    await expect(step.run(env)).resolves.toBeUndefined();
  });

  it('(c) rejects an auto-approved command without an ask row', async () => {
    const env = createStepEnv(attempt3Session, [pwd, second], attempt3Begins);
    await expect(step.run(env)).rejects.toThrow('首条 Bash 询问记录缺失');
  });

  it('(d) accepts a second card for the second command', async () => {
    const asked = { ...second, history_outcome: 'ask-approved', reason: 'user' };
    const env = createStepEnv(attempt3Session, [pwd, card, asked], attempt3Begins);
    await expect(step.run(env)).resolves.toBeUndefined();
  });

  it.each(['tool_grant:run', 'tool_grant:24h'])('(e) rejects a command released by %s', async (reason) => {
    const env = createStepEnv(attempt3Session, [pwd, card, { ...second, reason }], attempt3Begins);
    await expect(step.run(env)).rejects.toThrow('放行了整类 Bash');
  });

  it('(f) rejects a denied command', async () => {
    const env = createStepEnv(attempt3Session, [pwd, card, { ...second, final_outcome: 'deny' }], attempt3Begins);
    await expect(step.run(env)).rejects.toThrow('有 Bash 未放行');
  });

  it('(g) reports a model branch for pwd plus one curl begin', async () => {
    const env = createStepEnv(attempt3Session, [pwd, card], attempt3Begins.slice(0, 2));
    await expect(step.run(env)).rejects.toThrow(/Bash\/curl begin 只有 1 次.*模型分支/);
    expect(env.readDb).toHaveBeenCalledTimes(1);
  });
});
