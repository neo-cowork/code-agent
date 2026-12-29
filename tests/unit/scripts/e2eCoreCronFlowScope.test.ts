import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { f15 } from '../../../scripts/e2e-core/cronFlow';
import { pinSuiteTimeZone } from '../../../scripts/e2e-core/server';
import type { AttemptEnv, DbSnapshot, ServerInfo } from '../../../scripts/e2e-core/types';
import { sleep } from '../../../scripts/e2e-core/ui';

vi.mock('../../../scripts/e2e-core/ui', () => ({ sleep: vi.fn() }));

// 共用隔离服务的模拟：网络换成记录器，数据库快照由同一份内存状态生成。
// 场景里有两条既有同名任务、别的任务正在运行并停车等审、近期他任务、本任务旧轮和本轮执行。
const GOAL = '每周一早上 9 点帮我整理周报';
const T0 = 1_800_000_000_000;
const PORT = 18_015;
type Row = Record<string, unknown>;
type Create = 'ok' | 'fail' | 'none' | 'double' | 'delayed' | 'stalledBody' | 'lateDuplicate' | 'clickFails';
interface Options {
  dropFolder?: boolean;
  nextRun?: string;
  timezone?: string;
  create?: Create;
  /** 本任务在本轮触发前已经有一轮在跑（同任务旧轮）。 */
  priorRound?: boolean;
  /** triggerJob 响应回不回（停车等审时可能一直挂着）。 */
  triggerResponds?: boolean;
  /** 触发后本任务冒出两条新执行。 */
  extraFresh?: boolean;
  /** 创建成功后表单没收起，步骤中途失败。 */
  hideFails?: boolean;
  /** 本页先收到另一任务的 triggerJob 成功响应，再收到本轮的。 */
  foreignTriggerFirst?: boolean;
  /** 放行成功后，快照里 perm-cur 还要再等这么多次 readDb 才落盘为已处理。 */
  lagPolls?: number;
  /** 第一次放行 perm-cur 时端点回 HTTP 200 + success:false（可重试的投递失败）。 */
  firstAllowFails?: boolean;
}
interface Call { path: string; body: unknown }

const approval = (id: string, sessionId: string): Row => ({
  id, status: 'pending', payload_json: JSON.stringify({ sessionId, tool: 'Write' }),
});

function world(opts: Options) {
  const workspace = '/tmp/f15-workspace';
  const fill = vi.fn();
  const jobs: Row[] = [
    { id: 'job-old', name: GOAL, enabled: 1, created_at: T0 - 86_400_000 },
    { id: 'job-twin', name: GOAL, enabled: 1, created_at: T0 - 1_000 },
    { id: 'job-other', name: '别的任务', enabled: 1, created_at: T0 - 5_000 },
  ];
  const execs: Row[] = [
    { id: 'run-ext', job_id: 'job-other', session_id: 'sess-ext', status: 'running', started_at: T0 - 60_000 },
    { id: 'run-recent', job_id: 'job-other', session_id: 'sess-recent', status: 'completed', started_at: T0 - 30_000 },
    { id: 'run-oldname', job_id: 'job-old', session_id: 'sess-oldname', status: 'running', started_at: T0 - 20_000 },
    { id: 'run-twin', job_id: 'job-twin', session_id: 'sess-twin', status: 'running', started_at: T0 - 500 },
  ];
  const approvals: Row[] = [
    approval('perm-ext', 'sess-ext'), approval('perm-recent', 'sess-recent'),
    approval('perm-oldname', 'sess-oldname'), approval('perm-twin', 'sess-twin'),
  ];
  const calls: Call[] = [];
  const triggers: string[] = [];
  let selectedJobId: string | undefined;
  let snapshots = 0;
  let lag = 0;
  let failedOnce = false;
  const settleCur = () => {
    const row = approvals.find((a) => a.id === 'perm-cur');
    if (row) row.status = 'resolved';
    const run = execs.find((e) => e.id === 'run-cur')!;
    run.status = 'completed';
    run.result = JSON.stringify({
      sessionId: run.session_id, digest: { summary: '本周周报：完成登录修复，下周计划发布。', artifacts: [] },
    });
  };
  const listeners = new Set<(res: unknown) => void>();
  const requests = new Set<(req: unknown) => void>();
  const emit = (action: string, body: unknown, responseDelay = 0, bodyDelay = 0) => {
    const url = () => `http://127.0.0.1:${PORT}/api/domain/cron/${action}`;
    const req = { method: () => 'POST', url };
    for (const listener of requests) listener(req);
    const res = {
      url, request: () => req, ok: () => true,
      json: async () => {
        if (bodyDelay) await new Promise(resolve => setTimeout(resolve, bodyDelay));
        return body;
      },
    };
    const respond = () => { for (const listener of [...listeners]) listener(res); };
    if (responseDelay) setTimeout(respond, responseDelay);
    else respond();
  };
  const addJob = (id: string) => {
    jobs.push({ id, name: GOAL, enabled: 1, created_at: T0 + 1_000 });
    if (opts.priorRound && id === 'job-new') {
      execs.push({ id: 'run-prev', job_id: id, session_id: 'sess-prev', status: 'running', started_at: T0 + 1_500 });
      approvals.push(approval('perm-prev', 'sess-prev'));
    }
    return { success: true, data: { id, name: GOAL, enabled: true,
      metadata: opts.dropFolder ? {} : { workingDirectory: workspace },
      schedule: { type: 'cron', expression: '0 9 * * 1', ...(opts.timezone === undefined ? {} : { timezone: opts.timezone }) } } };
  };
  const onClick = (label: string) => {
    if (label.includes('创建自动化')) {
      emit('createJob', { success: false, error: { code: 'PREAPPROVAL_REQUIRED' } });
      // 确认前就发出的同名任务请求，响应却在本轮确认后才到。
      if (opts.create === 'delayed') emit('createJob', { success: true, data: jobs[0] }, 25);
    }
    if (label.includes('cron-pending-routine-confirm')) {
      const create = opts.create ?? 'ok';
      if (create === 'clickFails') throw new Error('confirm click failed');
      if (create === 'delayed') emit('createJob', addJob('job-new'), 50, 50);
      if (create === 'stalledBody') emit('createJob', addJob('job-new'), 0, 61_000);
      if (create === 'lateDuplicate') {
        emit('createJob', addJob('job-new'));
        emit('createJob', addJob('job-new2'), 50, 50);
      }
      if (create === 'ok') emit('createJob', addJob('job-new'));
      if (create === 'fail') emit('createJob', { success: false, error: { code: 'CRON_CREATE_FAILED' } });
      if (create === 'double') { emit('createJob', addJob('job-new')); emit('createJob', addJob('job-new2')); }
    }
    if (label.includes('cron-job-row')) {
      const id = /\[data-job-id="([^"]+)"\]/.exec(label)?.[1];
      // 没有限定 ID 时，.first() 会选中最前面的同名旧任务。
      const row = jobs.find((job) => id === undefined ? job.name === GOAL : job.id === id);
      if (!row) throw new Error(`找不到任务行 ${label}`);
      selectedJobId = String(row.id);
    }
    if (label.includes('手动触发')) {
      if (!selectedJobId) throw new Error('手动触发前未选中任务行');
      triggers.push(selectedJobId);
      execs.push({ id: 'run-cur', job_id: selectedJobId, session_id: 'sess-cur', status: 'running', started_at: T0 + 2_000 });
      approvals.push(approval('perm-cur', 'sess-cur'));
      if (opts.extraFresh) {
        execs.push({ id: 'run-dup', job_id: selectedJobId, session_id: 'sess-dup', status: 'running', started_at: T0 + 2_100 });
        approvals.push(approval('perm-dup', 'sess-dup'));
      }
      if (opts.foreignTriggerFirst) emit('triggerJob', { success: true, data: { id: 'run-twin', jobId: 'job-twin', status: 'running' } });
      if (opts.triggerResponds || opts.foreignTriggerFirst) emit('triggerJob', { success: true, data: { id: 'run-cur', jobId: selectedJobId, status: 'running' } });
    }
  };
  const locator = (path: string[]): unknown => new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'waitFor') {
        return async (o?: { state?: string }) => {
          if (opts.hideFails && o?.state === 'hidden' && path.join(' ').includes('cron-simple-create')) {
            throw new Error('Timeout 60000ms exceeded waiting for cron-simple-create hidden');
          }
        };
      }
      if (prop === 'fill') return (value: string) => fill(path.at(-1), value);
      if (prop === 'innerText') return async () => opts.nextRun ?? '2027/1/4 09:00';
      if (prop === 'locator') return (selector: string) => locator([...path, selector]);
      if (prop === 'click') return async () => onClick(path.join(' > '));
      return (...args: unknown[]) => locator([...path, `${String(prop)}(${JSON.stringify(args)})`]);
    },
  });
  const page = new Proxy({
    on: (event: string, fn: (res: unknown) => void) => { (event === 'request' ? requests : listeners).add(fn); },
    off: (event: string, fn: (res: unknown) => void) => { (event === 'request' ? requests : listeners).delete(fn); },
  } as Record<string, unknown>, {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      return (...args: unknown[]) => locator([`${String(prop)}(${JSON.stringify(args)})`]);
    },
  });
  const fetchRecorder = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const raw = JSON.parse(String(init?.body ?? 'null')) as unknown;
    calls.push({ path, body: raw });
    if (path === '/api/agent/permission-response') {
      const [requestId, , sessionId] = raw as [string, string, string];
      if (requestId === 'perm-cur' && opts.firstAllowFails && !failedOnce) {
        failedOnce = true;
        return Response.json({ success: false, error: { code: 'storage_unavailable', message: 'WAKE_OWNER_RETRY' } });
      }
      if (requestId === 'perm-cur' && opts.lagPolls) lag = opts.lagPolls;
      else if (requestId === 'perm-cur') settleCur();
      else {
        const row = approvals.find((a) => a.id === requestId);
        if (row) row.status = 'resolved';
      }
      return Response.json({ success: true, data: { requestId, sessionId, source: 'task-manager' } });
    }
    const payload = (raw as { payload?: { jobId?: string } }).payload;
    if (path === '/api/domain/cron/listJobs') return Response.json({ success: true, data: jobs });
    if (path === '/api/domain/cron/deleteJob') {
      const at = jobs.findIndex((j) => j.id === payload?.jobId);
      if (at >= 0) jobs.splice(at, 1);
      return Response.json({ success: true, data: at >= 0 });
    }
    return Response.json({ success: false }, { status: 404 });
  });
  const note = vi.fn();
  const env = {
    page, sessionIds: [], startedAtMs: T0, sseFile: 'sse.txt', note, scratch: {},
    server: { workspace, port: PORT, token: 'test-token' } as ServerInfo,
    readDb: vi.fn(async () => {
      if (lag > 0 && --lag === 0) settleCur();
      return {
      file: `db-${++snapshots}.json`,
      data: structuredClone({
        sessions: [], messages: [], toolEvents: [], permissionDecisions: [],
        pendingApprovals: approvals, cronJobs: jobs, cronExecutions: execs,
      }) as DbSnapshot,
      };
    }),
  } as unknown as AttemptEnv;
  const writes = () => calls.map((c) => `${c.path} ${JSON.stringify(c.body)}`);
  const trace = (name: string) => {
    if (!process.env.F15_SCOPE_TRACE) return;
    process.stdout.write(`\n[F15 trace] ${name}\n  triggers: ${JSON.stringify(triggers)}\n  calls: ${JSON.stringify(writes(), null, 0)}\n  notes: ${
      JSON.stringify(note.mock.calls.map((c) => c[0]))}\n  jobs left: ${jobs.map((j) => j.id).join(',')}\n`);
  };
  return { env, fill, note, calls, triggers, jobs, writes, trace, fetchRecorder, listeners, requests };
}

const step = (env: AttemptEnv, n: number) => f15.steps[n].run(env);
const cleanup = (env: AttemptEnv) => f15.cleanup!(env.server, env);
const permissionCalls = (calls: Call[], requestId: string) => calls.filter((c) =>
  c.path === '/api/agent/permission-response' && (c.body as string[])[0] === requestId).length;
const deleteCalls = (calls: Call[], jobId: string) => calls.filter((c) =>
  c.path === '/api/domain/cron/deleteJob' && (c.body as { payload: { jobId: string } }).payload.jobId === jobId).length;

describe('F15 only approves and cleans up IDs proven to belong to this attempt', () => {
  let w: ReturnType<typeof world>;
  const start = (opts: Options = {}) => {
    w = world(opts);
    vi.stubGlobal('fetch', w.fetchRecorder);
    return w;
  };
  beforeEach(() => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    vi.useFakeTimers();
    vi.mocked(sleep).mockReset().mockImplementation(async (ms) => { vi.advanceTimersByTime(ms); });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('rejects a schedule without timezone on a Los Angeles host', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const { env } = start();
    await expect(step(env, 1)).rejects.toThrow('实际 America/Los_Angeles 0 9 * * 1');
  });

  it('accepts a schedule without timezone after pinning the isolated suite zone', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    pinSuiteTimeZone();
    const { env } = start();
    await expect(step(env, 1)).resolves.toBeUndefined();
  });

  it('fills the goal and working folder without editing the schedule', async () => {
    const { env, fill } = start();
    await step(env, 0);
    expect(fill.mock.calls).toEqual([
      [expect.stringContaining('getByPlaceholder'), GOAL],
      ['getByTestId(["cron-working-folder-input"])', env.server.workspace],
    ]);
  });

  it('rejects missing createJob folder before triggering but keeps the cleanup ID', async () => {
    const { env, calls, triggers } = start({ dropFolder: true });
    await expect(step(env, 1)).rejects.toThrow(/工作文件夹/);
    expect(triggers).toEqual([]);
    await cleanup(env);
    expect(deleteCalls(calls, 'job-new')).toBe(1);
  });

  it('waits for the delayed createJob response and body after the form and card hide, ignoring same-name jobs', async () => {
    const { env, listeners, requests, triggers, writes, trace } = start({ create: 'delayed' });
    await step(env, 0);
    const saved = step(env, 1).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(49);
    expect.soft(listeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(env.scratch.createdJobId).toBeUndefined();
    expect.soft(listeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await saved).toBeUndefined();
    expect(env.scratch.createdJobId).toBe('job-new');
    expect(listeners.size + requests.size).toBe(0);
    await step(env, 2);
    await step(env, 3);
    await cleanup(env);
    trace('delayed response + same-name jobs');
    expect(triggers).toEqual(['job-new']);
    expect(writes()).toEqual([
      '/api/agent/permission-response ["perm-cur","allow","sess-cur"]',
      '/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}',
    ]);
  });

  it.each([
    { nextRun: '2027/1/4 17:30' },
    { nextRun: '2027/1/4 09:01' },
    { nextRun: '2027/1/5 09:00' },
    { timezone: 'UTC' },
  ])('rejects wrong schedule %# %j', async (options) => {
    const { env } = start(options);
    await expect(step(env, 1)).rejects.toThrow();
  });

  it('normal approval: only this run of this job is allowed and only the created job is deleted, once', async () => {
    const { env, calls, triggers, jobs, writes, trace, listeners } = start({ priorRound: true });
    await step(env, 1);
    expect(env.scratch.createdJobId).toBe('job-new');
    await step(env, 2);
    expect(triggers).toEqual(['job-new']);
    expect(env.scratch.priorExecutionIds).toEqual(['run-prev']);
    await step(env, 3);
    await step(env, 4);
    await step(env, 5);
    expect(env.note).toHaveBeenCalledWith('执行 run-cur 周报已完成');
    expect(env.note).toHaveBeenCalledWith('执行 run-cur 推送不适用（未配置）');
    await cleanup(env);
    await cleanup(env);
    trace('normal + external running + recent other job + old round + same-name old jobs + repeated cleanup');
    expect(writes()).toEqual([
      '/api/agent/permission-response ["perm-cur","allow","sess-cur"]',
      '/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}',
    ]);
    for (const other of ['perm-ext', 'perm-recent', 'perm-oldname', 'perm-twin', 'perm-prev']) {
      expect(permissionCalls(calls, other)).toBe(0);
    }
    expect(deleteCalls(calls, 'job-old') + deleteCalls(calls, 'job-twin')).toBe(0);
    expect(calls.some((c) => c.path === '/api/domain/cron/listJobs')).toBe(false);
    expect(jobs.map((j) => j.id)).toEqual(['job-old', 'job-twin', 'job-other']);
    expect(env.scratch.executionId).toBe('run-cur');
    expect(listeners.size).toBe(0);
  });

  it('uses the triggerJob execution id even when the same job has an older running approval first', async () => {
    const { env, calls, triggers, trace } = start({ priorRound: true, triggerResponds: true });
    await step(env, 1);
    await step(env, 2);
    expect(triggers).toEqual(['job-new']);
    expect(env.scratch.executionId).toBe('run-cur');
    try {
      await step(env, 3);
    } finally {
      // 误批旧轮会让本轮超时，仍要报告两条请求各自的实际次数。
      trace('trigger response pins run-cur ahead of run-prev approval');
      expect.soft(permissionCalls(calls, 'perm-prev'), 'perm-prev').toBe(0);
      expect.soft(permissionCalls(calls, 'perm-cur'), 'perm-cur').toBe(1);
    }
  });

  it('pins the execution id from the triggerJob response even when another fresh run appears', async () => {
    const { env, calls, writes, trace } = start({ triggerResponds: true, extraFresh: true });
    await step(env, 1);
    await step(env, 2);
    await step(env, 3);
    await cleanup(env);
    trace('trigger response pins run-cur, run-dup ignored');
    expect(permissionCalls(calls, 'perm-dup')).toBe(0);
    expect(writes()).toEqual([
      '/api/agent/permission-response ["perm-cur","allow","sess-cur"]',
      '/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}',
    ]);
  });

  it('ignores a triggerJob response for another job that arrives first', async () => {
    const { env, calls, writes, trace } = start({ foreignTriggerFirst: true });
    await step(env, 1);
    await step(env, 2);
    await step(env, 3);
    await cleanup(env);
    trace('foreign triggerJob response (run-twin/job-twin) before own');
    expect(env.scratch.executionId).toBe('run-cur');
    expect(permissionCalls(calls, 'perm-twin')).toBe(0);
    expect(writes()).toEqual([
      '/api/agent/permission-response ["perm-cur","allow","sess-cur"]',
      '/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}',
    ]);
  });

  it('does not re-send an allowed request that is still shown as waiting in a later snapshot', async () => {
    const { env, calls, trace } = start({ lagPolls: 3 });
    await step(env, 1);
    await step(env, 2);
    await step(env, 3);
    trace('perm-cur still waiting in the snapshot after a successful allow');
    expect(permissionCalls(calls, 'perm-cur')).toBe(1);
    expect(calls.filter((c) => c.path === '/api/agent/permission-response')).toHaveLength(1);
  });

  it('retries when the endpoint answers HTTP 200 with success:false', async () => {
    const { env, calls, trace } = start({ firstAllowFails: true });
    await step(env, 1);
    await step(env, 2);
    await step(env, 3);
    trace('first allow rejected with success:false, retried on next poll');
    expect(permissionCalls(calls, 'perm-cur')).toBe(2);
    expect(calls.filter((c) => c.path === '/api/agent/permission-response')).toHaveLength(2);
    expect(env.scratch.approvedRequestIds).toEqual(['perm-cur']);
  });

  it('refuses to approve when the run of this attempt cannot be proven', async () => {
    const { env, note, writes, trace } = start({ extraFresh: true });
    await step(env, 1);
    await step(env, 2);
    await expect(step(env, 3)).rejects.toThrow('执行记录还不是终态');
    await cleanup(env);
    trace('two fresh runs without trigger response');
    expect(note).toHaveBeenCalledWith(expect.stringContaining('无法确证本轮是哪条，不代点允许'));
    expect(writes()).toEqual(['/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}']);
  });

  it.each<[string, Create]>([
    ['rejected create', 'fail'], ['no create response', 'none'], ['two create successes', 'double'],
    ['stalled JSON body', 'stalledBody'], ['second response delayed', 'lateDuplicate'],
  ])(
    'creation not proven (%s): step stops and cleanup writes nothing',
    async (name, create) => {
      const { env, note, calls, triggers, writes, trace, listeners, requests } = start({ create });
      const failure = step(env, 1);
      const rejected = expect(failure).rejects.toThrow('本轮没有确证由自己创建的任务 id');
      await vi.advanceTimersByTimeAsync(59_999);
      if (create === 'none' || create === 'stalledBody') expect(listeners.size).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      const count = create === 'double' || create === 'lateDuplicate' ? 2 : 0;
      await expect(failure).rejects.toThrow(`createJob 成功响应 ${count} 个`);
      if (create === 'none' || create === 'stalledBody') await expect(failure).rejects.toThrow('等待超时');
      expect(listeners.size + requests.size).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(step(env, 2)).rejects.toThrow('本轮没有确证由自己创建的任务 id');
      await expect(step(env, 3)).rejects.toThrow('本轮没有确证由自己创建的任务 id');
      await cleanup(env);
      await cleanup(env);
      trace(`creation not proven: ${name}`);
      expect(env.scratch.createdJobId).toBeUndefined();
      expect(triggers).toEqual([]);
      expect(calls).toEqual([]);
      expect(writes()).toEqual([]);
      expect(env.readDb).not.toHaveBeenCalled();
      expect(note).toHaveBeenCalledWith(expect.stringContaining('不触发、不审批、不删除'));
      expect(note).toHaveBeenCalledWith('收尾：本轮没有确证由自己创建的任务 id，不删除任何任务');
    },
  );

  it('removes listeners and the timer if the confirm click fails', async () => {
    const { env, listeners, requests, calls } = start({ create: 'clickFails' });
    await expect(step(env, 1)).rejects.toThrow('confirm click failed');
    expect(listeners.size + requests.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await cleanup(env);
    expect(calls).toEqual([]);
  });

  it('early exit before any step: cleanup writes nothing', async () => {
    const { env, calls, trace } = start();
    await cleanup(env);
    trace('early exit');
    expect(calls).toEqual([]);
  });

  it('failure after a proven create keeps the id, so cleanup deletes exactly that job', async () => {
    const { env, writes, trace } = start({ hideFails: true });
    await expect(step(env, 1)).rejects.toThrow('cron-simple-create hidden');
    expect(env.scratch.createdJobId).toBe('job-new');
    await cleanup(env);
    await cleanup(env);
    trace('interrupted after create');
    expect(writes()).toEqual(['/api/domain/cron/deleteJob {"payload":{"jobId":"job-new"}}']);
  });
});
