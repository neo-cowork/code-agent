// N-FIX-CRON-HANDOFF-COPY-RAW-MARKERS-DB-REALRUN ①②（④ = 对本文件 ① 段的反向变异）：
// 「绑定专家角色（action.roleId）+ 设置 notifyWhen」同一个本地 agent 任务的完成通知，从公共入口
// 一路走生产完成路径（hermetic integration，不弹真横幅）：
//   CronService.createJob → triggerJob → executeJob → executeAction(agent) → executeCronAgentAction
//   → buildCronAgentRunOptions（真：roles/<roleId>/ 夹具角色）→ orchestrator.sendMessage（只有模型回合脚本化）
//   → cronAgentRunHasAlert / cronNotifyQuietRound / buildCronAgentActionResult → saveCronExecution（真 SQLite）
//   → notifyCronAgentExecution → NotificationService.notifyTaskComplete → broadcastToRenderer(NOTIFICATION_SHOW)。
// 归档真机 Run A/B（2026-11-29）的任务只设了 notifyWhen、没有 roleId——界面上建不出两者同设的任务；
// 本文件补的就是那份联合输入。脚本化的只有模型回合、会话存储与专家线程收据的会话读写。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type { CronJobAction, CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';

// 角色夹具、通知暂存文件都挂在数据目录下：在任何模块加载前就把数据目录指到一次性临时目录。
// 手工记旧值、afterAll 还原——vi.stubEnv 会在每条用例之间自动还原，撑不过第二条用例。
const boot = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dataDir = mkdtempSync(join(tmpdir(), 'cron-role-notify-when-'));
  const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  process.env.CODE_AGENT_DATA_DIR = dataDir;
  return {
    dataDir,
    restoreDataDir: () => {
      if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
      else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    },
  };
});

type ScriptedMessage = { role: 'user' | 'assistant'; content: string };
type ModelTurn = {
  prompt: string;
  options: { agentOverrideId?: string; turnSystemContext?: string[] } & Record<string, unknown>;
};
type RawRow = Record<string, unknown>;
type SessionFactory = (definition: CronJobDefinition, action: CronJobAction, executionId?: string) => Promise<{ id: string; workingDirectory?: string }>;

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  language: 'zh' as 'zh' | 'en',
  /** broadcastToRenderer：真 NotificationService 派发到 renderer 的出口，只记录不替换。 */
  broadcast: vi.fn(),
  log: [] as Array<{ level: string; context: string; args: unknown[] }>,
  consoleWarn: [] as unknown[][],
  nextReply: '',
  modelCalls: [] as ModelTurn[],
  orchestrators: new Map<string, unknown>(),
  sessionFactory: undefined as SessionFactory | undefined,
  sessionManager: { resolveExpertHome: vi.fn(), addMessageToSession: vi.fn() },
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: state.broadcast,
  ipcHost: { handle: vi.fn() },
  // 通知预算暂存（held）的落盘与补发走这里：指到一次性数据目录，不碰真实的 held-notifications.json。
  getUserDataPath: () => boot.dataDir,
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const recorder = (context: string) => ({
    debug: (message: string, ...args: unknown[]) => { state.log.push({ level: 'debug', context, args: [message, ...args] }); },
    info: (message: string, ...args: unknown[]) => { state.log.push({ level: 'info', context, args: [message, ...args] }); },
    warn: (message: string, ...args: unknown[]) => { state.log.push({ level: 'warn', context, args: [message, ...args] }); },
    error: (message: string, ...args: unknown[]) => { state.log.push({ level: 'error', context, args: [message, ...args] }); },
  });
  const anyContext = recorder('*');
  return { createLogger: (context: string) => recorder(context), logger: anyContext, default: anyContext };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: state.language } }),
    onSettingsUpdated: vi.fn(),
  }),
}));
vi.mock('../../../src/host/services/daemon/quitIntent', () => ({ getDaemonQuitIntent: () => 'none' }));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => true),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));
vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => ({ onJobCompleted: vi.fn(async () => undefined), onEvent: vi.fn(async () => undefined) }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => state.sessionManager,
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: (definition: CronJobDefinition, action: CronJobAction, executionId?: string) =>
    state.sessionFactory!(definition, action, executionId),
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: (sessionId: string) => state.orchestrators.get(sessionId) ?? null,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { CronService } from '../../../src/host/cron/cronService';
import { loadCronExecutionById } from '../../../src/host/cron/cronPersistence';
import { formatCronAgentSessionTitle } from '../../../src/host/cron/cronNormalizers';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { AppWindow } from '../../../src/host/platform/windowBridge';
import { isPersistentRole } from '../../../src/host/services/roleAssets/roleAssetService';

// ---------------------------------------------------------------------------
// 夹具：真实用户的本地账单复查任务（同归档 Run A/B），两份合成账单
// ---------------------------------------------------------------------------

const ROLE_ID = '账单审计员';
const EXPERT_THREAD_ID = 'expert-thread-of-the-fixture-role';
const ROLE_MEMORY_LINE = '单笔超过 1000 元才算大额支出';
const ROLE_DIR = path.join(boot.dataDir, 'roles', ROLE_ID);
const JOB_NAME = '每日检查本月账单大额支出';
const PROMPT = '查看 ~/记账/本月账单.csv 这份记账表：如果有单笔超过 1000 元的支出，就提醒我具体是哪一笔；'
  + '如果没有单笔超过 1000 元的支出，就简单告诉我本月一共花了多少。';
const NOTIFY_WHEN = '只有出现单笔超过 1000 元的支出时才通知我';
const NOTIFY_WHEN_PROMPT_RULE = `打扰规则（用户设定）：本次运行只有当结果满足「${NOTIFY_WHEN}」时`;
const LARGE_EXPENSE_LINE = '2026-11-28,数码,电脑城,1280.00';
const ALERT_REASON = '本月账单中出现了单笔超过 1000 元的支出（11 月 28 日电脑城数码消费 1280 元），满足你设定的通知条件。';
/** 用户可见正文里不许出现的四个内部标记：摘要标签、告警标签、紧急档位行、会话号。 */
const INTERNAL_MARKERS = ['<cron_summary>', '<cron_alert>', 'urgency:', 'session_'];
/** 归档 Run B：手动触发于 2026-11-29T17:53:39Z（宿主日志时间戳），跑 18 秒；两轮各推进各自的时长，正文里的「耗时」才是确定的。 */
const RUN_STARTED_AT = new Date('2026-11-29T17:53:39.027Z');
const QUIET_RUN_MS = 60_000;
const ALERT_RUN_MS = 18_268;

interface StatementScenario {
  /** 对应验收条目编号，也是证据行的标签。 */
  id: '①' | '②';
  label: string;
  statement: string;
  /** 模型回合耗时（毫秒）：脚本化的模型在这段时间后交出最终回复。 */
  elapsedMs: number;
  reply: (statement: { count: number; total: string; largest: string }) => string;
}

const STATEMENT_HEADER = '日期,分类,商户,金额';
const EVERYDAY_STATEMENT = [
  STATEMENT_HEADER,
  '2026-11-01,餐饮,楼下面馆,82.00',
  '2026-11-03,交通,地铁,18.00',
  '2026-11-05,日用品,超市,86.40',
  '2026-11-08,日用品,超市,186.50',
  '2026-11-12,餐饮,公司食堂,45.90',
  '2026-11-15,娱乐,电影院,69.90',
  '2026-11-20,通讯,话费充值,50.00',
  '2026-11-25,餐饮,咖啡店,39.60',
].join('\n');

/** ① 账单里没有大额：can_wait + 摘要，没有 <cron_alert>。 */
const CAN_WAIT: StatementScenario = {
  id: '①',
  label: '账单无大额支出（8 笔，合计 578.30 元）',
  statement: EVERYDAY_STATEMENT,
  elapsedMs: QUIET_RUN_MS,
  reply: ({ count, total, largest }) => [
    `本月没有单笔超过 1000 元的支出，最大的一笔是 ${largest}。整个 11 月一共花了 ${total} 元，共 ${count} 笔。`,
    '',
    '<cron_summary>',
    'urgency: can_wait',
    `本月账单里没有单笔超过 1000 元的支出，所以按你的要求不作提醒，只报个总数：11 月一共花了 ${total} 元（${count} 笔），最大一笔是 ${largest}。本次没有创建或修改任何文件。`,
    '</cron_summary>',
  ].join('\n'),
};

/** ② 账单多了一笔 1280 元：带标签的摘要 + 一句人话告警原因（形状同归档 Run B）。 */
const ALERT: StatementScenario = {
  id: '②',
  label: '账单新增 11 月 28 日电脑城 1280 元一笔（9 笔，合计 1858.30 元）',
  statement: [EVERYDAY_STATEMENT, LARGE_EXPENSE_LINE].join('\n'),
  elapsedMs: ALERT_RUN_MS,
  reply: ({ count, total }) => [
    '本月有一笔支出超过 1000 元：**11 月 28 日在电脑城的数码消费，1280 元**，是本月最大的一笔。',
    '',
    `本月 ${count} 笔支出合计 ${total} 元，其余都在 200 元以内。`,
    '',
    '<cron_summary>',
    'urgency: fyi',
    `查看了你 11 月的记账表，发现有一笔支出超过了 1000 元：11 月 28 日在电脑城的数码消费，1280 元。本月 ${count} 笔支出合计 ${total} 元。本次只做了查看，没有创建或修改任何文件。`,
    '</cron_summary>',
    '',
    `<cron_alert>${ALERT_REASON}</cron_alert>`,
  ].join('\n'),
};

function summarizeStatement(csv: string): { count: number; total: string; largest: string } {
  const rows = csv.split('\n').slice(1).map((line) => {
    const [date, , merchant, amount] = line.split(',');
    return { date, merchant, amount: Number(amount) };
  });
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const largestRow = rows.reduce((max, row) => (row.amount > max.amount ? row : max));
  const [, month, day] = largestRow.date.split('-');
  const largest = `${Number(month)} 月 ${Number(day)} 日${largestRow.merchant}的 ${largestRow.amount} 元`;
  return { count: rows.length, total: total.toFixed(2), largest };
}

// ---------------------------------------------------------------------------
// 脚本化边界：模型回合（orchestrator）与会话存储
// ---------------------------------------------------------------------------

let sessionSeq = 0;
let scenarioClockAdvanceMs = 0;

/** 会话存储：按生产 createCronAgentSession 的入参落一条真 sessions 行（标题用生产格式化函数）。 */
const sessionFactory: SessionFactory = async (definition, action, executionId) => {
  sessionSeq += 1;
  // 与真实会话号同形：session_<13 位毫秒>_<8 位十六进制>
  const id = `session_${String(RUN_STARTED_AT.getTime() + sessionSeq).padStart(13, '0')}_${sessionSeq.toString(16).padStart(8, '0')}`;
  const now = Date.now();
  state.db!.prepare(`INSERT INTO sessions
    (id, title, model_provider, model_name, session_type, origin, source_run_id, read_only, created_at, updated_at)
    VALUES (?, ?, 'scripted', 'scripted', 'schedule', ?, ?, 1, ?, ?)`).run(
    id,
    formatCronAgentSessionTitle(definition, 'schedule'),
    JSON.stringify({
      kind: 'cron', id: definition.id, name: definition.name,
      metadata: { scheduleType: definition.scheduleType, actionType: action.type },
    }),
    executionId ?? null,
    now,
    now,
  );
  const messages: ScriptedMessage[] = [];
  state.orchestrators.set(id, {
    setExecutionTopology: vi.fn(),
    cancel: vi.fn(async () => undefined),
    // 模型回合：交出注入的最终 assistant 正文，并把时钟推过这段「思考」时间。
    sendMessage: vi.fn(async (prompt: string, _attachment: unknown, options: ModelTurn['options']) => {
      state.modelCalls.push({ prompt, options });
      messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: state.nextReply });
      vi.setSystemTime(Date.now() + scenarioClockAdvanceMs);
    }),
    getMessages: () => [...messages],
  });
  return { id, workingDirectory: undefined };
};
state.sessionFactory = sessionFactory;

const evidence = (label: string, value: unknown): void => {
  process.stdout.write(`[${label}] ${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
};

const rawRow = (sql: string, ...params: unknown[]): RawRow => state.db!.prepare(sql).get(...params) as RawRow;

/** 真 NotificationService 派发给 renderer 的 NOTIFICATION_SHOW 载荷（横幅/通知中心拿到的就是它）。 */
interface NotificationShowPayload { id: string; title: string; body: string; sessionId: string; jobId?: string }

const notificationShowPayloads = (): NotificationShowPayload[] => state.broadcast.mock.calls
  .filter(([channel]) => channel === IPC_CHANNELS.NOTIFICATION_SHOW)
  .map(([, payload]) => payload as NotificationShowPayload);

const dispatchLogLines = () => state.log
  .filter((entry) => entry.context === 'NotificationService' && entry.args[0] === 'Notification dispatched to renderer')
  .map((entry) => entry.args[1]);

const suppressionLines = () => state.consoleWarn
  .map((args) => String(args[0]))
  .filter((line) => line.includes('[CronService] notify suppressed:'));

/** 手动触发一轮：把场景的最终 assistant 正文注入到模型回合，证据行里带上输入与执行号。 */
async function runScheduled(service: CronService, jobId: string, scenario: StatementScenario): Promise<{ execution: CronJobExecution; reply: string }> {
  const reply = scenario.reply(summarizeStatement(scenario.statement));
  state.nextReply = reply;
  scenarioClockAdvanceMs = scenario.elapsedMs;
  const execution = await service.triggerJob(jobId);
  if (!execution) throw new Error(`triggerJob returned no execution for job ${jobId}`);
  evidence(`INPUT ${scenario.id}`, {
    scenario: scenario.label, statement: scenario.statement, injectedAssistantReply: reply,
    executionId: execution.id, sessionId: execution.sessionId,
  });
  return { execution, reply };
}

/** 两套语言的用例都跑完才清：挂在 describe.each 里面会在第一组之后就把数据目录删掉。 */
afterAll(() => {
  rmSync(boot.dataDir, { recursive: true, force: true });
  boot.restoreDataDir();
});

describe.each([
  ['zh', '任务完成 - [定时]', '耗时: 18 秒'],
  ['en', 'Task completed - [Schedule]', 'Duration: 18 sec'],
] as const)('角色 + notifyWhen 同设的定时任务：完成通知（ui.language=%s）', (language, titlePrefix, alertDurationLine) => {
  let window: AppWindow | undefined;
  let service: CronService;
  let job: CronJobDefinition;

  beforeEach(async () => {
    state.language = language;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(RUN_STARTED_AT);
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { state.consoleWarn.push(args); });
    // 全新角色夹具 / 任务库 / 通知状态：上一轮（别的用例或上一条断言）留下的东西不参与本次断言。
    rmSync(ROLE_DIR, { recursive: true, force: true });
    mkdirSync(ROLE_DIR, { recursive: true });
    writeFileSync(path.join(ROLE_DIR, 'MEMORY.md'), `# 记忆索引\n\n- [大额口径](memories/large-expense-rule.md) ${ROLE_MEMORY_LINE}\n`);
    state.db = new Database(':memory:');
    state.db.pragma('foreign_keys = ON');
    applySchema(state.db, createLogger('CronRoleNotifyWhenCompletionTest'));
    state.log.length = 0;
    state.consoleWarn.length = 0;
    state.modelCalls.length = 0;
    state.orchestrators.clear();
    state.broadcast.mockClear();
    state.sessionManager.resolveExpertHome.mockReset().mockResolvedValue({ kind: 'home', sessionId: EXPERT_THREAD_ID });
    state.sessionManager.addMessageToSession.mockReset().mockResolvedValue(undefined);
    notificationService.clearRecentNotifications();
    // 有一个交互窗口：派发走 renderer（归档 Run B 的桌面路径），而不是无窗口的原生兜底。
    window = new AppWindow();
    service = new CronService();
    await service.initialize();
    job = await service.createJob({
      name: JOB_NAME,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: PROMPT, roleId: ROLE_ID, notifyWhen: NOTIFY_WHEN },
      enabled: true,
    });
  });

  afterEach(async () => {
    await service?.shutdown();
    window?.destroy();
    window = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    notificationService.clearRecentNotifications();
    state.db?.close();
    state.db = null;
  });

  it('未满足判据的安静轮不打扰；满足判据的下一轮只发一条干净、落回本轮会话的通知', async () => {
    evidence('PATH', 'CronService.createJob → triggerJob → executeJob → executeAction(agent) → executeCronAgentAction → '
      + 'buildCronAgentRunOptions(roleId) → orchestrator.sendMessage[scripted model turn] → cronAgentRunHasAlert → '
      + 'cronNotifyQuietRound → buildCronAgentActionResult → saveCronExecution → notifyCronAgentExecution → '
      + 'NotificationService.notifyTaskComplete → broadcastToRenderer(NOTIFICATION_SHOW)');

    // 同一个任务同时带 roleId 与 notifyWhen（归档真机建不出这份联合配置）。
    const definitionRow = rawRow('SELECT * FROM cron_jobs WHERE id = ?', job.id);
    expect(JSON.parse(definitionRow.action as string)).toMatchObject({ type: 'agent', roleId: ROLE_ID, notifyWhen: NOTIFY_WHEN });
    expect(await isPersistentRole(ROLE_ID)).toBe(true);
    evidence('JOB', definitionRow);

    // ---- ① can_wait + 摘要、无告警 ----
    const { execution: quiet, reply: quietReply } = await runScheduled(service, job.id, CAN_WAIT);
    // 注入的是一条成功回复：<cron_summary> 里写着 urgency: can_wait，没有 <cron_alert>。
    expect(quietReply).toMatch(/<cron_summary>\nurgency: can_wait\n/);
    expect(quietReply).not.toContain('<cron_alert>');
    const quietTurn = state.modelCalls.at(-1)!;
    // 角色真的绑定进了这一轮；notifyWhen 判据真的进了模型提示词。
    expect(quietTurn.options).toMatchObject({
      agentOverrideId: ROLE_ID,
      turnSystemContext: [expect.stringContaining(`<role_assets role="${ROLE_ID}">`)],
    });
    expect(quietTurn.options.turnSystemContext?.[0]).toContain(ROLE_MEMORY_LINE);
    expect(quietTurn.prompt).toContain(NOTIFY_WHEN_PROMPT_RULE);
    evidence('MODEL TURN ①', {
      agentOverrideId: quietTurn.options.agentOverrideId,
      turnSystemContext: quietTurn.options.turnSystemContext,
      promptHasNotifyWhenRule: quietTurn.prompt.includes(NOTIFY_WHEN_PROMPT_RULE),
    });

    expect(quiet.status).toBe('completed');
    expect(quiet.pushNote).toBeUndefined();
    expect(quiet.result).toMatchObject({ sessionId: quiet.sessionId, urgency: 'can_wait', notifySuppressed: true });
    expect(quiet.result).not.toHaveProperty('alertReason');
    expect(state.sessionManager.addMessageToSession).toHaveBeenCalledExactlyOnceWith(
      EXPERT_THREAD_ID,
      expect.objectContaining({ metadata: expect.objectContaining({ automation: expect.objectContaining({ resultSessionId: quiet.sessionId, title: JOB_NAME }) }) }),
    );

    const quietRow = rawRow('SELECT * FROM cron_executions WHERE id = ?', quiet.id);
    evidence('ROW ①', quietRow);
    expect(quietRow).toMatchObject({ id: quiet.id, job_id: job.id, session_id: quiet.sessionId, status: 'completed', error: null });
    expect(JSON.parse(quietRow.result as string)).toMatchObject({ sessionId: quiet.sessionId, urgency: 'can_wait', notifySuppressed: true });

    evidence('SUPPRESSION ①', suppressionLines());
    expect(state.consoleWarn).toContainEqual([`[CronService] notify suppressed: notifyWhen not met job=${job.id}`]);
    expect(notificationShowPayloads()).toEqual([]);
    expect(notificationService.getRecentNotifications()).toEqual([]);

    // ---- ② 同一配置新一轮：带标签的摘要 + 人话告警原因 ----
    const { execution: alerted, reply: alertedReply } = await runScheduled(service, job.id, ALERT);
    expect(alertedReply).toContain('</cron_summary>');
    expect(alertedReply).toContain(`<cron_alert>${ALERT_REASON}</cron_alert>`);
    expect(alerted.status).toBe('completed');
    expect(alerted.sessionId).not.toBe(quiet.sessionId);
    expect(alerted.result).toMatchObject({ sessionId: alerted.sessionId, alertReason: ALERT_REASON });
    expect(alerted.result).not.toHaveProperty('notifySuppressed');
    expect(state.modelCalls.at(-1)?.options).toMatchObject({ agentOverrideId: ROLE_ID });

    const alertedRow = rawRow('SELECT * FROM cron_executions WHERE id = ?', alerted.id);
    evidence('ROW ②', alertedRow);
    evidence('PAYLOAD ②', notificationShowPayloads());
    evidence('DISPATCH LOG ②', dispatchLogLines());
    const [payload] = notificationShowPayloads();
    expect(notificationShowPayloads()).toHaveLength(1);
    // 正文 = 模型的告警原因 + 耗时；横幅只渲染纯文本，清洗会把换行压成空格（与归档横幅逐字一致）。
    expect(payload).toMatchObject({
      title: `${titlePrefix} ${JOB_NAME}`,
      body: `${ALERT_REASON} ${alertDurationLine}`,
      sessionId: alerted.sessionId,
      jobId: job.id,
    });
    // 正文点名实际异常（哪一天、哪家、多少钱），且四个内部标记一个不露。
    const visible = `${payload?.title}\n${payload?.body}`;
    for (const marker of INTERNAL_MARKERS) expect(visible, marker).not.toContain(marker);
    // 目的地独立核对：载荷的会话号 = 本轮执行记录的会话号 = 库里这条运行会话（点击落回的就是它）。
    expect(alertedRow).toMatchObject({ id: alerted.id, job_id: job.id, session_id: payload?.sessionId, status: 'completed', error: null });
    expect(alertedRow.push_note).toBe('no_delivery_channel');
    expect(alerted.pushNote).toBe('no_delivery_channel');
    expect(loadCronExecutionById(alerted.id)?.pushNote).toBe('no_delivery_channel');
    expect(state.modelCalls.at(-1)?.prompt).toContain('摘要和没有完成的原因都用中文写。');
    expect(JSON.parse(alertedRow.result as string)).toMatchObject({ sessionId: payload?.sessionId, alertReason: ALERT_REASON });
    const runSession = rawRow('SELECT id, title, session_type, origin, source_run_id FROM sessions WHERE id = ?', payload?.sessionId);
    evidence('RUN SESSION ②', runSession);
    expect(runSession).toMatchObject({ id: payload?.sessionId, session_type: 'schedule', source_run_id: alerted.id });
    expect(JSON.parse(runSession.origin as string)).toMatchObject({ kind: 'cron', id: job.id, name: JOB_NAME });
    expect(dispatchLogLines()).toEqual([
      expect.objectContaining({ notificationId: payload?.id, sessionId: alerted.sessionId, title: `${titlePrefix} ${JOB_NAME}`, intent: 'task_complete', via: 'immediate' }),
    ]);
  });
});
