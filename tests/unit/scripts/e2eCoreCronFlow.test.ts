import { mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { f15 } from '../../../scripts/e2e-core/cronFlow';
import type { AttemptEnv, ServerInfo } from '../../../scripts/e2e-core/types';
import { sleep } from '../../../scripts/e2e-core/ui';

vi.mock('../../../scripts/e2e-core/ui', () => ({ sleep: vi.fn() }));

const goal = '每周一早上 9 点帮我整理周报';
const reason = '本次没有整理周报：这个定时任务还没有选择工作文件夹，无法读取数据或保存周报文件。请编辑任务，先选择一个工作文件夹再运行。';

// 2026-12-22 db-330.json, with synthetic identifiers.
const execution = {
  id: 'run-1', job_id: 'job-1', session_id: 'session-1', status: 'incomplete',
  scheduled_at: 1797949876332, started_at: 1797949876332, completed_at: 1797949910808, duration: 34476,
  result: JSON.stringify({
    agentType: 'default', prompt: goal, sessionId: 'session-1',
    digest: { summary: `urgency: can_wait\n${reason}`, notDone: true, artifacts: [] },
    urgency: 'can_wait', flatFee: true,
  }),
  error: 'cron_not_done', retry_attempt: 0, exit_code: null, trigger_json: null,
  cost_usd: null, flat_fee: 1, push_note: null,
};

function attempt(overrides: Record<string, unknown> = {}, enabled = 1) {
  const note = vi.fn();
  const env = {
    startedAtMs: execution.started_at, note, scratch: { createdJobId: execution.job_id, priorExecutionIds: ['old'] },
    readDb: vi.fn(async () => ({
      file: 'db-330.json',
      data: {
        sessions: [], messages: [], toolEvents: [], pendingApprovals: [], permissionDecisions: [],
        cronJobs: [{ id: execution.job_id, name: goal, enabled }],
        cronExecutions: [{ ...execution, ...overrides }],
      },
    })),
  };
  return { env, note, run: () => f15.steps[3].run(env as unknown as AttemptEnv) };
}

describe('F15 manual run settlement', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(sleep).mockReset().mockImplementation(async (ms) => { vi.advanceTimersByTime(ms); });
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['completed', 'failed', 'interrupted'])('accepts %s without a digest', async (status) => {
    const { run, note } = attempt({ status, result: null, error: null });
    await run();
    expect(note).toHaveBeenCalledWith(expect.stringContaining(`status=${status}`));
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops polling immediately and records the incomplete reason', async () => {
    const { run, note } = attempt();
    await run();
    expect(sleep).not.toHaveBeenCalled();
    expect(note).toHaveBeenCalledWith(expect.stringContaining(`status=incomplete（未完成：${reason}）`));
  });

  it.each([
    { result: JSON.stringify({ digest: { notDone: true, summary: '  ' } }) },
    { result: JSON.stringify({ digest: { notDone: true, summary: 'urgency: can_wait' } }) },
    { result: JSON.stringify({ digest: { notDone: false, summary: reason } }) },
    { error: 'other_error' },
    { result: '{broken' },
    { result: null },
  ])('rejects inconsistent incomplete rows %#', async (overrides) => {
    await expect(attempt(overrides).run()).rejects.toThrow(JSON.stringify({ ...execution, ...overrides }));
  });

  it.each(['running', 'pending', 'paused', 'cancelled'])('rejects %s', async (status) => {
    await expect(attempt({ status }).run()).rejects.toThrow(`run-1|${status}|session=session-1`);
  });

  it('requires a session', async () => {
    await expect(attempt({ session_id: '' }).run()).rejects.toThrow('session_id 是空的');
  });

  it('requires an enabled job', async () => {
    await expect(attempt({}, 0).run()).rejects.toThrow('enabled=0');
  });
});

const report = '本周周报\n本周完成登录修复，新增两个测试。下周计划上线。';
const result = (summary = report, artifacts: string[] = [], sessionId = 'session-1') =>
  JSON.stringify({ sessionId, digest: { summary, artifacts } });

async function verify(overrides: Record<string, unknown>, channel = '', workspace = '') {
  const { env, note } = attempt();
  const { data } = await env.readDb();
  const row = { ...execution, status: 'completed', error: null, result: result(), ...overrides };
  const context = {
    ...env, server: { workspace },
    readDb: async () => ({ file: 'fixture', data: {
      ...data, cronJobs: [{ ...data.cronJobs[0], result_channel: channel }],
      cronExecutions: [
        { ...execution, id: 'old', session_id: 'previous', status: 'completed',
          error: null, result: result(report, [], 'previous'), push_note: 'pushed' },
        row,
      ],
    } }),
  } as unknown as AttemptEnv;
  for (const step of f15.steps.slice(3)) await step.run(context);
  return note;
}

describe('F15 weekly report', () => {
  it.each([
    { status: 'failed' }, { status: 'interrupted' }, execution,
    { result: null }, { result: result(' ') }, { result: result('本周周报') }, { result: result('周报已完成') },
    { result: result(report, [], 'previous') },
  ])('blocks stale success and invalid current report %#', async (row) => {
    await expect(verify(row)).rejects.toThrow(/周报/);
  });
});

it.each(['valid', 'empty', 'old'])('F15 report file %s', async (kind) => {
  const workspace = await mkdtemp(join(tmpdir(), 'f15-'));
  try {
    const file = join(workspace, 'weekly.md');
    await writeFile(file, kind === 'empty' ? '' : report);
    const time = new Date(execution.started_at + (kind === 'old' ? -1000 : 1000));
    await utimes(file, time, time);
    const check = verify({ result: result(report, ['weekly.md']) }, '', workspace);
    if (kind === 'valid') expect(await check).toHaveBeenCalledWith('执行 run-1 周报已完成');
    else await expect(check).rejects.toThrow('非空周报文件');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it('F15 does not reuse a previous push receipt', async () => {
  await expect(verify({}, 'feishu:oc_test')).rejects.toThrow('没有成功推送回执');
});

describe('F15 artifact candidates', () => {
  let workspace: string;
  beforeEach(async () => { workspace = await mkdtemp(join(tmpdir(), 'f15-')); });
  afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });

  it('rejects all three seeded pages before the run starts', async () => {
    await f15.prepare!({ workspace } as ServerInfo);
    const pages = (await readdir(workspace, { recursive: true })).filter(name => name.endsWith('.html'));
    expect(pages).toHaveLength(3);
    const times = await Promise.all(pages.map(async name => (await stat(join(workspace, name))).mtimeMs));
    const started_at = Math.floor(Math.max(...times)) + 1;
    await expect(verify({ started_at, completed_at: started_at + 1000, result: result(report, pages) }, '', workspace))
      .rejects.toThrow('没有本轮写入的非空周报文件');
  });

  it.each([
    { artifacts: ['nope.md', '周报.md'] },
    { artifacts: ['周报.md（本周周报）'] },
    { artifacts: ['`周报.md`'] },
    { artifacts: ['https://example.invalid/report', '.', '周报.md (本周周报)'] },
  ])('finds the current report in $artifacts', async ({ artifacts }) => {
    const file = join(workspace, '周报.md');
    await writeFile(file, report);
    const time = new Date(execution.started_at + 1000);
    await utimes(file, time, time);
    expect(await verify({ result: result(report, artifacts) }, '', workspace)).toHaveBeenCalledWith('执行 run-1 周报已完成');
  });

  it('lists missing paths when no report qualifies', async () => {
    await expect(verify({ result: result(report, ['nope.md', 'missing.md']) }, '', workspace))
      .rejects.toThrow(/没有本轮写入的非空周报文件.*nope\.md.*missing\.md/);
  });

  it('rejects a symlink to a current report outside the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'f15-out-'));
    try {
      const file = join(outside, '周报.md');
      await writeFile(file, report);
      const time = new Date(execution.started_at + 1000);
      await utimes(file, time, time);
      await symlink(file, join(workspace, 'link.md'));
      await expect(verify({ result: result(report, ['link.md']) }, '', workspace))
        .rejects.toThrow(/没有本轮写入的非空周报文件.*link\.md/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
