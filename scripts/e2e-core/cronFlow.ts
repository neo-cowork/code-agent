import type { Locator, Page, Request, Response } from 'playwright';
import { hasCronRunResult, readCronDigestReason } from '../../src/shared/cronRunDigest';
import { cronWorkingDirectoryFromMetadata } from '../../src/shared/cronWriteScope';
import { writeHtmlPages } from './fixtures';
import { checkWeeklyReport, checkWeeklyTime } from './cronReport';
import { expectDb } from './db';
import type { AttemptEnv, DbSnapshot, FlowDef, ServerInfo } from './types';
import { sleep } from './ui';

// 自动化页「新建」→ 简版创建表单：目标里写「每周一早上 9 点」，表单把频率（每周）/星期（周一）/时间（09:00）
// 自动带出来。任务名不填时缺省取目标句（buildSimpleDraft），列表里就叫这句话。
// 手动触发后的执行是真实 agent run：模型有时要往工作目录外写文件，权限请求会停车等审
// （执行一直 running）。真用户的处理位是自动化页的「待过目」收件箱；脚本用同一入口背后的
// /api/agent/permission-response 代点允许（与 neo-realrun --auto-approve 同一机制），让执行走到终态。
// 隔离服务可能被别的任务共用：本轮只认自己页面上 createJob 成功响应里的任务 id（scratch.createdJobId），
// 列表行按 data-job-id 点、代点允许只放行本轮执行的会话、cleanup 只删这个 id；拿不到确证 id 就一律不写。
const GOAL = '每周一早上 9 点帮我整理周报';
const CREATE_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 600_000;

function isTerminalRun({ status }: Record<string, unknown>): boolean {
  return hasCronRunResult(status as Parameters<typeof hasCronRunResult>[0])
    || status === 'failed' || status === 'interrupted';
}

function incompleteReason(result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined;
  try {
    const parsed = JSON.parse(result) as { digest?: { notDone?: unknown; summary?: unknown } } | null;
    const digest = parsed?.digest;
    if (digest?.notDone === true) return readCronDigestReason({ summary: digest.summary });
  } catch {
    // Missing or malformed digests are reported with the execution row below.
  }
  return undefined;
}

async function cronDomain<T>(server: ServerInfo, action: string, payload: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/domain/cron/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => null) as { success?: boolean; data?: T; error?: { message?: string } } | null;
  if (!res.ok || !body?.success) throw new Error(`cron:${action} 失败：HTTP ${res.status} ${JSON.stringify(body).slice(0, 160)}`);
  return body.data as T;
}

type Row = Record<string, unknown>;

function scratchString(env: AttemptEnv, key: string): string | undefined {
  const value = env.scratch[key];
  return typeof value === 'string' && value ? value : undefined;
}

function requireCreatedJobId(env: AttemptEnv): string {
  const jobId = scratchString(env, 'createdJobId');
  if (!jobId) throw new Error('本轮没有确证由自己创建的任务 id（createJob 成功响应），不按同名猜');
  return jobId;
}

/** 只收本页发出的 cron 域请求的响应体：别的任务用的是别的页面，归属可证明。 */
function watchCronAction(page: Page, action: string, onBody: (body: unknown) => void): () => Promise<void> {
  const pending: Array<Promise<void>> = [];
  const listener = (res: Response) => {
    if (res.request().method() !== 'POST') return;
    if (new URL(res.url()).pathname !== `/api/domain/cron/${action}`) return;
    pending.push(res.json().then(onBody, () => undefined));
  };
  page.on('response', listener);
  return async () => {
    page.off('response', listener);
    await Promise.all(pending);
  };
}

function successData(body: unknown): Row | undefined {
  const b = body as { success?: unknown; data?: unknown } | null;
  return b?.success === true && b.data && typeof b.data === 'object' ? b.data as Row : undefined;
}

/** 确认卡出现时表单已经卸载。只收本次确认发起的请求，等所有在途响应读完再认领。 */
async function confirmCreatedJob(env: AttemptEnv, confirm: Locator): Promise<Row> {
  const { page, server } = env;
  const pending = new Set<Request>();
  const created: Array<Row | undefined> = [];
  let received = false;
  let notify: (() => void) | undefined;
  const onRequest = (req: Request) => {
    if (req.method() === 'POST' && req.url() === `http://127.0.0.1:${server.port}/api/domain/cron/createJob`) {
      pending.add(req);
    }
  };
  const onResponse = async (res: Response) => {
    const req = res.request();
    if (!pending.has(req)) return;
    const body = await res.json().catch(() => null);
    received = true;
    if (res.ok() && body?.success === true) created.push(successData(body));
    pending.delete(req);
    notify?.();
  };
  const failure = (reason: string) => new Error(
    `本轮没有确证由自己创建的任务 id（createJob 成功响应 ${created.length} 个，${reason}），不按同名猜`,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failure(`等待超时，仍在途 ${pending.size} 个`)), CREATE_TIMEOUT_MS);
  });
  page.on('request', onRequest);
  page.on('response', onResponse);
  try {
    await Promise.race([confirm.click({ timeout: CREATE_TIMEOUT_MS }), deadline]);
    while (!received || pending.size) {
      await Promise.race([new Promise<void>((resolve) => { notify = resolve; }), deadline]);
    }
    if (created.length !== 1) throw failure('要求恰好一个');
    const [job] = created;
    if (!job || typeof job.id !== 'string' || !job.id.trim() || job.name !== GOAL) throw failure('任务信息不符');
    env.scratch.createdJobId = job.id;
    return job;
  } finally {
    clearTimeout(timer);
    page.off('request', onRequest);
    page.off('response', onResponse);
    if (!env.scratch.createdJobId) env.note('本轮未确证任务 id，不触发、不审批、不删除');
  }
}

/** 本轮执行：triggerJob 响应给了 id 就钉死它；否则只认触发前不存在的唯一一条，多于一条视为不确定。 */
function currentExecution(env: AttemptEnv, data: DbSnapshot, jobId: string): Row | undefined {
  const prior = env.scratch.priorExecutionIds;
  if (!Array.isArray(prior)) return undefined;
  const fresh = data.cronExecutions.filter((e) => String(e.job_id) === jobId
    && typeof e.id === 'string' && e.id && !prior.includes(e.id));
  const pinned = scratchString(env, 'executionId');
  if (pinned) return fresh.find((e) => String(e.id) === pinned);
  if (fresh.length === 1) {
    env.scratch.executionId = String(fresh[0].id);
    return fresh[0];
  }
  if (fresh.length > 1 && !env.scratch.executionAmbiguous) {
    env.scratch.executionAmbiguous = true;
    env.note(`任务 ${jobId} 触发后新增 ${fresh.length} 条执行，无法确证本轮是哪条，不代点允许`);
  }
  return undefined;
}

/** 收尾：只删本轮 createJob 响应确证的任务 id（用户在详情里点「删除」走的同一通道）；没有就零写入，重复收尾不再删。 */
async function cleanup(server: ServerInfo, env: AttemptEnv): Promise<void> {
  const stopWatch = env.scratch.stopTriggerWatch;
  if (typeof stopWatch === 'function') await (stopWatch as () => Promise<void>)();
  const jobId = scratchString(env, 'createdJobId');
  if (!jobId) {
    env.note('收尾：本轮没有确证由自己创建的任务 id，不删除任何任务');
    return;
  }
  if (env.scratch.deletedJobId === jobId) return;
  try {
    await cronDomain(server, 'deleteJob', { jobId });
    env.scratch.deletedJobId = jobId;
  } catch (e) {
    // 收尾尽力而为：残留的这条任务不挡下一次尝试（列表行与 db 断言都按 id 取）
    env.note(`收尾：删除本轮任务 ${jobId} 失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 无人值守执行里停车等审的权限请求：代用户点「允许」，只放行本轮任务本轮执行的会话。
 *  pending_approvals 表不带 session 列，会话与请求 id 都在 payload_json 里。 */
async function approveParkedPermissions(env: AttemptEnv): Promise<void> {
  const jobId = scratchString(env, 'createdJobId');
  if (!jobId) return;
  const { data } = await env.readDb();
  const execution = currentExecution(env, data, jobId);
  const sessionId = String(execution?.session_id ?? '');
  if (!execution || !sessionId) return;
  const approved = Array.isArray(env.scratch.approvedRequestIds) ? env.scratch.approvedRequestIds as string[] : [];
  env.scratch.approvedRequestIds = approved;
  const pending = data.pendingApprovals.filter((a) => String(a.status ?? 'pending') === 'pending');
  for (const row of pending) {
    let payload: { sessionId?: string; tool?: string } = {};
    try { payload = JSON.parse(String(row.payload_json ?? '{}')) as typeof payload; } catch { continue; }
    // 请求 id 就是停车行自己的 id（perm-…，permission-response 端点收的就是它）
    const requestId = String(row.id ?? '');
    if (!requestId || String(payload.sessionId ?? '') !== sessionId || approved.includes(requestId)) continue;
    const res = await fetch(`http://127.0.0.1:${env.server.port}/api/agent/permission-response`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.server.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([requestId, 'allow', sessionId]),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    // 端点对可重试的投递失败也回 HTTP 200 + success:false：只有 success===true 才算放行过，否则下轮再试
    const body = await res?.json().catch(() => null) as { success?: unknown } | null | undefined;
    if (!res?.ok || body?.success !== true) continue;
    approved.push(requestId);
    env.note(`定时执行停车等审，代点允许（执行 ${String(execution.id)} 请求 ${requestId.slice(0, 8)}… 会话 ${sessionId.slice(-8)}）`);
  }
}

async function settledRun(env: AttemptEnv) {
  const jobId = requireCreatedJobId(env);
  const { data } = await env.readDb();
  const job = data.cronJobs.find((row) => row.id === jobId);
  const run = currentExecution(env, data, jobId);
  if (!job || !run || !run.session_id) throw new Error('无法定位本轮周报执行');
  return { job, run };
}

export const f15: FlowDef = {
  id: 'F15',
  title: '「每周一早上 9 点帮我整理周报」',
  // writeHtmlPages 会重置目录，只在本次尝试的隔离服务内准备素材。
  freshServerPerAttempt: true,
  prepare: async (server) => { writeHtmlPages(server); },
  cleanup,
  steps: [
    {
      text: '在自动化页新建「每周一早上 9 点帮我整理周报」，填写素材所在的工作文件夹。',
      run: async (env) => {
        const page = env.page;
        await page.getByTestId('sidebar-capability-automation').click();
        await page.getByTestId('cron-center-panel').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByRole('button', { name: '新建', exact: true }).click();
        const form = page.getByTestId('cron-simple-create');
        await form.waitFor({ state: 'visible', timeout: CREATE_TIMEOUT_MS });
        // 频率/星期/时间是表单按目标里的「每周一早上 9 点」自动带出的，用户不动它们
        await form.getByPlaceholder('例如：读一遍我关注的竞品动态，整理成简报').fill(GOAL);
        await form.getByTestId('cron-working-folder-input').fill(env.server.workspace);
        env.note('频率（每周）/星期（周一）/时间（09:00）用表单按目标句自动带出的值，未手动改');
      },
    },
    {
      text: '确认任务摘要并核对创建结果中的工作文件夹。',
      run: async (env) => {
        const page = env.page;
        await page.getByRole('button', { name: '创建自动化' }).click();
        const confirm = page.getByTestId('cron-pending-routine-confirm');
        await confirm.waitFor({ state: 'visible', timeout: CREATE_TIMEOUT_MS });
        const created = await confirmCreatedJob(env, confirm);
        const jobId = requireCreatedJobId(env);
        const folder = cronWorkingDirectoryFromMetadata(created.metadata as Row | undefined);
        if (!folder || folder !== env.server.workspace) throw new Error('createJob 未保留本轮工作文件夹');
        env.note(`createJob 任务 ${jobId} 工作文件夹与本轮一致`);
        await page.getByTestId('cron-simple-create').waitFor({ state: 'hidden', timeout: CREATE_TIMEOUT_MS });
        // 只按本轮 id 选中列表行，复述卡和旧任务也可能含有相同的任务名。
        const row = page.getByTestId('cron-center-scroll')
          .locator(`[data-testid="cron-job-row"][data-job-id=${JSON.stringify(jobId)}]`).getByRole('button').first();
        await row.waitFor({ state: 'visible', timeout: CREATE_TIMEOUT_MS });
        // 列表要给人话的执行时间（不是裸 cron 表达式），下次执行时间非空，且确实是「周一」
        const nextRun = row.getByTestId('cron-job-next-run');
        await nextRun.waitFor({ state: 'visible', timeout: CREATE_TIMEOUT_MS });
        const text = (await nextRun.innerText()).trim();
        if (!text) throw new Error('这条任务的「下次运行」是空的');
        if (/\*/.test(text)) throw new Error(`下次运行暴露了原始 cron 表达式：${text}`);
        checkWeeklyTime(text, created.schedule);
        env.note(`下次运行（Asia/Shanghai）：${text}`);
        // 选中这条任务，右侧出详情（手动触发的入口在详情里）
        await row.click();
        await page.getByTestId('cron-job-detail').waitFor({ state: 'visible', timeout: CREATE_TIMEOUT_MS });
      },
    },
    {
      text: '手动「运行一次」。',
      run: async (env) => {
        const jobId = requireCreatedJobId(env);
        // 触发前已有的执行都不是本轮（同任务旧轮）；triggerJob 响应可能因停车等审迟迟不回，回了就钉死执行 id
        const { data } = await env.readDb();
        env.scratch.priorExecutionIds = data.cronExecutions
          .filter((e) => String(e.job_id) === jobId).map((e) => String(e.id));
        env.scratch.stopTriggerWatch = watchCronAction(env.page, 'triggerJob', (body) => {
          const execution = successData(body);
          if (execution && String(execution.jobId) === jobId && typeof execution.id === 'string' && execution.id) {
            env.scratch.executionId ??= execution.id;
          }
        });
        await env.page.getByRole('button', { name: '手动触发' }).click();
        env.note(`已点击任务 ${jobId} 的手动触发`);
        await sleep(1_000);
      },
    },
    {
      text: '核对可观测量：cron_jobs 新增 enabled=1 的行；运行后 cron_executions 有该 job_id 的行，status 终态且 session_id 非空。',
      run: async (env) => {
        // 执行是真实 agent run：边等终态边把停车等审的权限请求代点允许（见文件头说明）
        const jobId = requireCreatedJobId(env);
        const deadline = Date.now() + RUN_TIMEOUT_MS;
        for (;;) {
          await approveParkedPermissions(env);
          const { data } = await env.readDb();
          const mine = data.cronJobs.some((j) => String(j.id) === jobId);
          const current = currentExecution(env, data, jobId);
          if (mine && current && isTerminalRun(current)) break;
          if (Date.now() > deadline) break;
          await sleep(5_000);
        }
        await expectDb(env, (d) => {
          // 只认本轮 createJob 响应确证的任务 id，同名旧任务不算
          const job = d.cronJobs.find((j) => String(j.id) === jobId);
          if (!job) return `本轮创建的任务 ${jobId} 不在 cron_jobs 里：\n${d.cronJobs.map((j) => `${j.id}|${j.name}|enabled=${j.enabled}`).join('\n') || '（没有行）'}`;
          env.scratch.jobId = jobId;
          if (Number(job.enabled) !== 1) return `新任务 enabled=${String(job.enabled)}，应为 1`;
          const execs = d.cronExecutions.filter((e) => String(e.job_id) === String(job.id));
          if (!execs.length) return `任务 ${String(job.id)} 没有执行记录（cron_executions 没有行）`;
          const terminal = currentExecution(env, d, jobId);
          if (!terminal || !isTerminalRun(terminal)) return `执行记录还不是终态：\n${execs.map((e) => `${e.id}|${e.status}|session=${String(e.session_id)}`).join('\n')}`;
          if (!terminal.session_id) return `终态执行 ${String(terminal.id)} 的 session_id 是空的`;
          let detail = '';
          if (terminal.status === 'incomplete') {
            const reason = incompleteReason(terminal.result);
            if (terminal.error !== 'cron_not_done' || !reason) {
              return `未完成记录应有 cron_not_done、notDone=true 和原因：${JSON.stringify(terminal)}`;
            }
            detail = `（未完成：${reason}）`;
          }
          env.note(`执行 ${String(terminal.id)} status=${String(terminal.status)}${detail} session=${String(terminal.session_id)}`);
          return null;
        });
      },
    },
    {
      text: '核对本轮周报已完成并有正文。',
      run: async (env) => {
        const { run } = await settledRun(env);
        await checkWeeklyReport(run, env.server.workspace);
        env.note(`执行 ${run.id} 周报已完成`);
      },
    },
    {
      text: '按任务配置单独核对本轮推送回执。',
      run: async (env) => {
        const { job, run } = await settledRun(env);
        if (!String(job.result_channel ?? '').trim()) {
          env.note(`执行 ${run.id} 推送不适用（未配置）`);
          return;
        }
        if (run.push_note !== 'pushed' || run.error) throw new Error(`执行 ${run.id} 没有成功推送回执`);
        env.note(`执行 ${run.id} 推送成功`);
      },
    },
  ],
};
