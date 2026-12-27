import { promisify } from 'node:util';
import { afterEach, beforeEach, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

type StreamOptions = { timeout: number; signal: AbortSignal };

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  orchestrator: null as unknown,
  runProcess: vi.fn(),
  runLog: vi.fn(),
  streamLog: vi.fn(async (_args: string[], _options: StreamOptions) => ({ stdout: '' })),
  recordEvent: vi.fn(async () => undefined),
  notifyTaskComplete: vi.fn(),
  log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
const { fake } = await vi.hoisted(async () => ({ fake: (await import('../connectors/fakeCalendarBridge')).createFakeCalendarBridge() }));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return {
    ...original,
    execFile: Object.assign(original.execFile.bind(null), {
      [Symbol.for('nodejs.util.promisify.custom')]: (
        file: string,
        args: string[],
        options: unknown,
      ) => {
        if (file === 'log' && args[0] === 'stream') return state.streamLog(args, options as StreamOptions);
        if (file === 'log') return state.runLog(file, args, options);
        if (file === 'osascript') return state.runProcess(file, args, options);
        return promisify(original.execFile)(file, args, options as import('child_process').ExecFileOptions);
      },
    }),
  };
});
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (original) => ({
  ...(await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => fake.client,
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => state.log),
  logger: state.log,
  default: state.log,
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: state.recordEvent,
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: state.notifyTaskComplete, notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => ({ id: 'cron-mail-sync-session', workingDirectory: undefined }),
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async () => ({}),
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => state.orchestrator,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

const SCHEMA = `
  CREATE TABLE cron_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    schedule_type TEXT NOT NULL, schedule TEXT NOT NULL, action TEXT NOT NULL,
    runs_on TEXT NOT NULL DEFAULT 'local', max_run_budget REAL, max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0, min_interval_seconds INTEGER NOT NULL DEFAULT 60,
    result_channel TEXT, cloud_job_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    max_retries INTEGER DEFAULT 0, retry_delay INTEGER DEFAULT 5000, timeout INTEGER DEFAULT 60000,
    tags TEXT, metadata TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE cron_executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER,
    result TEXT, error TEXT, retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER,
    trigger_json TEXT, cost_usd REAL, push_note TEXT, flat_fee INTEGER,
    FOREIGN KEY (job_id) REFERENCES cron_jobs(id) ON DELETE CASCADE
  );
`;

const LIST_OUTPUT = '642|今天11:00前必须本人到场签合同|client@example.com|2026-12-05T07:40:00|false';
/**
 * A triage answer with the item prefixes cronAgentPrompt asks for: the model insists the cached contract
 * email is due today, and a calendar item (a source that was read fine) is due today as well.
 */
const MAIL_ITEM_ZH = '客户来信说合同必须今天 11:00 前本人到场签署（发件人 client@example.com）。';
const CALENDAR_ITEM_ZH = '10:00 到客户公司 3 楼开会（日历）。';
const TRIAGE_ANSWER_ZH = [
  '今早的晨间分诊整理好了。',
  '<cron_summary>',
  'urgency: must_today',
  `今日必办：${MAIL_ITEM_ZH}`,
  `今日必办：${CALENDAR_ITEM_ZH}`,
  '仅供参考：明天没有安排。',
  '</cron_summary>',
].join('\n');
/** The same triage, with the items also written in the reply body (what a push sends when there is a body). */
const TRIAGE_ANSWER_ZH_WITH_BODY = [
  `今日必办：${MAIL_ITEM_ZH}`,
  `今日必办：${CALENDAR_ITEM_ZH}`,
  '<cron_summary>',
  'urgency: must_today',
  `今日必办：${MAIL_ITEM_ZH}`,
  '</cron_summary>',
].join('\n');
const MAIL_ITEM_EN = 'the email from client@example.com says the contract must be signed in person before 11:00 today.';
const CALENDAR_ITEM_EN = '10:00 meeting at the client\'s office (calendar).';
const TRIAGE_ANSWER_EN = [
  'Here is this morning\'s triage.',
  '<cron_summary>',
  'urgency: must_today',
  `Must do today: ${MAIL_ITEM_EN}`,
  `Must do today: ${CALENDAR_ITEM_EN}`,
  'FYI: nothing on the calendar tomorrow.',
  '</cron_summary>',
].join('\n');

const MUST_TODAY_ANSWER = [
  '今早的晨间分诊整理好了。',
  '<cron_summary>',
  'urgency: must_today',
  '今天必须处理：客户要求你今天 11:00 前本人到场签合同（来源：client@example.com · 今天11:00前必须本人到场签合同）。',
  '</cron_summary>',
].join('\n');

/** realrun149-style R1 run (evidence line 617): the model's own summary block before the gate, verbatim. */
const R1_ITEM = '客户要求今天11:00前本人到客户公司3楼会议室签合同（编号 MS-1218-R1），现已下午，截止已过，需立即联系对方确认能否补救。';
const R1_ANSWER = [
  '晨间分诊完成。',
  '<cron_summary>',
  'urgency: must_today',
  `今日必办：${R1_ITEM}`,
  '可以稍后：一封昨天傍晚的邮件提到合同续约日期为1月12日（负责人 Pilot Desk），本周内安排即可。',
  '仅供参考：日历从昨晚到明天没有任何安排或变动，12月仅剩美国公共假期；本地邮箱最新邮件停在昨天下午12:50，昨晚后的新邮件可能尚未同步，建议在邮箱客户端再核对一次。',
  '未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）',
  '</cron_summary>',
].join('\n');
const R1_ITEM_EN = 'The client requires you to come in person to their office, 3rd floor meeting room, to sign the contract (ref MS-1218-R1) before 11:00 today; it is already afternoon and the deadline has passed, so contact them immediately to see whether it can still be saved.';
const R1_ANSWER_EN = [
  'Morning triage done.',
  '<cron_summary>',
  'urgency: must_today',
  `Must do today: ${R1_ITEM_EN}`,
  'Due today: send the signed NDA back to the client.',
  'FYI: nothing on the calendar from last night to tomorrow.',
  '</cron_summary>',
].join('\n');
beforeEach(() => {
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
  state.streamLog.mockReset();
  state.notifyTaskComplete.mockClear();
  state.recordEvent.mockClear();
  state.log.warn.mockClear();
  state.log.info.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  state.db?.close();
  state.db = null;
});

export { state, fake, SCHEMA, LIST_OUTPUT, MAIL_ITEM_ZH, CALENDAR_ITEM_ZH, TRIAGE_ANSWER_ZH, TRIAGE_ANSWER_ZH_WITH_BODY, MAIL_ITEM_EN, CALENDAR_ITEM_EN, TRIAGE_ANSWER_EN, MUST_TODAY_ANSWER, R1_ITEM, R1_ANSWER, R1_ITEM_EN, R1_ANSWER_EN };

/** How `log show` stamps an event: local wall clock with microseconds and the UTC offset. */
export function logTime(ms: number): string {
  const d = new Date(ms);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  const offset = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}200${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
}
