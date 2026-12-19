// ============================================================================
// Morning triage that read Mac Mail without a confirmed refresh (N-FIX-CRON-MORNING-TRIAGE-MAIL-STALE-CACHE-NOTICE).
// Real CronService.triggerJob → executeCronAgentAction → completion notice gate, real SQLite (:memory:),
// real mail tool through the real tool resolver, real Mail connector and runAppleScript; where a run reads
// the calendar, the real calendar tool and connector over a fake native bridge. Scripted: the model step
// (it calls the tools, then answers), the osascript and `log show` processes.
// ============================================================================
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type { Message, ToolCall } from '../../../src/shared/contract';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  orchestrator: null as unknown,
  runProcess: vi.fn(),
  runLog: vi.fn(),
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

import { sanitizeToolResultsForHistoryWithCalls } from '../../../src/host/agent/messageHandling/converter';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { calendarConnector, resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import {
  CRON_MAIL_SYNC_CAPPED_HEADING,
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX,
  CRON_MAIL_SYNC_FAILED_NOTICE,
  CRON_MAIL_SYNC_FAILED_NOTICE_EN,
  CRON_MAIL_SYNC_STALE_NOTICE,
  CRON_MAIL_SYNC_STALE_NOTICE_EN,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN,
} from '../../../src/host/cron/cronAgentPrompt';
import { executeCronAgentAction, type CronAgentActionHost } from '../../../src/host/cron/cronAgentAction';
import { loadRecentCronExecutions } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { remindersSchema } from '../../../src/host/tools/modules/connectors/reminders.schema';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput } from '../../../src/renderer/components/features/cron/types';
import { MAIL_APP_SYNC } from '../../../src/shared/constants';
import { readableCronRunText } from '../../../src/shared/cronRunMessage';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';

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
/** Today 10:00 on this machine's clock: inside the calendar tool's default window. */
const todayAt10 = () => new Date(new Date().setHours(10, 0, 0, 0)).getTime();

interface ScriptedRun {
  /** Mail lists the model makes, in order; each gets the next sync reply for its account. */
  lists: Array<{ account: string; mailbox: string }>;
  syncReplies: string[];
  /** How long ago each account's inbox on this Mac last received a message, per inbox check (default: an hour). */
  inboxAgesMs?: number[];
  /** Raw answers to the inbox checks, in order (used before inboxAgesMs), e.g. an error inside the script. */
  inboxLines?: string[];
  /**
   * What Mail's sync log shows for each inbox after the commands (default: fetched from the server).
   * 'fetched_before_start': the only fetch was logged 500 ms before this refresh started.
   */
  inboxSyncLog?: 'offline' | 'not_fetched' | 'fetched_before_start';
  /** Before the mail lists, the model reads Reminders (real reminders tool) and it holds these open reminders. */
  reminderTitles?: readonly string[];
  /** Before the mail lists, the model reads the calendar (real calendar tool) and it holds these events. */
  calendarEvents?: ReadonlyArray<{ readonly title: string; readonly startMs: number }>;
  /** What Mail's list returns (default: the cached contract mail). */
  listOutput?: string;
  answer: string;
}

const HOUR_MS = 60 * 60 * 1000;
const TWO_DAYS_MS = 48 * HOUR_MS;

/** How `log show` stamps an event: local wall clock with microseconds and the UTC offset. */
function logTime(ms: number): string {
  const d = new Date(ms);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  const offset = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}200${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
}

/** The local wall-clock text Mail's isoDateText handler prints for an instant. */
function localIso(ms: number): string {
  const d = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let toolOutputs: string[] = [];

function scriptOf(args: string[]): string[] {
  return args.filter((_, index) => index % 2 === 1);
}

/** The model step: list mail through the real tool resolver, store results the way the agent loop does, then answer. */
function scriptRun(run: ScriptedRun): void {
  const syncReplies = [...run.syncReplies];
  const inboxAges = [...(run.inboxAgesMs ?? [])];
  const inboxLines = [...(run.inboxLines ?? [])];
  let lastSynced = '';
  // Mail's answer to the inbox check also names every enabled account; its sync log then shows each inbox.
  let lastInboxAccounts: string[] = [];
  const withAccounts = (reply: string) => {
    lastInboxAccounts = reply.split('\n').map((line) => line.split('|')[0]).filter(Boolean);
    return [reply, ...lastInboxAccounts.map((name) => `#account|${name}`)].join('\n');
  };
  let syncAt = 0;
  state.runLog.mockReset();
  state.runLog.mockImplementation(async () => {
    const text = run.inboxSyncLog === 'offline' ? 'Stopping because account went offline'
      : run.inboxSyncLog === 'not_fetched' ? 'Created mailbox sync task forcing full sync with progress 0x1'
        : 'Sync UIDs operation finished; fetched message numbers (37): 1:37; fetched UIDs (37)';
    const at = run.inboxSyncLog === 'fetched_before_start' ? syncAt - 500 : Date.now();
    const lines = lastInboxAccounts.map((name) => JSON.stringify({
      category: 'IMAPSyncActivity', timestamp: logTime(at), eventMessage: `["${name.slice(0, 2)}..."<${name.length} chars, hash=9d61> - Inbox] <Sync> ${text}`,
    }));
    return { stdout: [...lines, JSON.stringify({ count: lines.length, finished: 1 })].join('\n'), stderr: '' };
  });
  fake.reset();
  for (const [index, event] of (run.calendarEvents ?? []).entries()) {
    fake.state.items.push({ id: `ev-${index}`, calendarId: 'c-work', calendar: 'Work', title: event.title, startMs: event.startMs, endMs: event.startMs + HOUR_MS });
  }
  state.runProcess.mockReset();
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    const script = scriptOf(args);
    if (script.includes('synchronize with acc')) {
      syncAt = Date.now();
      const reply = syncReplies.shift() ?? '';
      lastSynced = reply.split('|')[0];
      return { stdout: reply, stderr: '' };
    }
    if (script.includes('set inboxRef to mailbox "INBOX" of acc')) {
      const line = inboxLines.shift();
      return { stdout: withAccounts(line ?? `${lastSynced}|${localIso(Date.now() - (inboxAges.shift() ?? HOUR_MS))}`), stderr: '' };
    }
    if (script.includes('set msgRefs to messages of targetMailbox')) return { stdout: run.listOutput ?? LIST_OUTPUT, stderr: '' };
    if (script.includes('tell application "Reminders"')) {
      // The list read answers "id|list|title|completed|notes|remind date"; the access probe answers list names.
      const listsReminders = script.some((line) => line.includes('every reminder of reminderList'));
      return { stdout: listsReminders ? (run.reminderTitles ?? []).map((title, index) => `r${index}|Work|${title}|false||`).join('\n') : 'Work', stderr: '' };
    }
    throw new Error(`unexpected osascript: ${script.join(' / ')}`);
  });
  let messages: Message[] = [];
  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    getMessages: () => messages,
    sendMessage: async () => {
      messages = [{ id: 'u1', role: 'user', content: 'morning triage', timestamp: 1 }];
      if (run.calendarEvents) {
        // The calendar connector only looks for the native bridge on macOS (CI runs on Linux).
        const platform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        resetCalendarConnectorReadiness();
        try {
          const call: ToolCall = { id: 'call-calendar', name: calendarSchema.name, arguments: { action: 'list_events' } };
          const result = await getToolResolver().execute(calendarSchema.name, call.arguments, {
            workingDirectory: process.cwd(),
            currentToolCallId: call.id,
            abortSignal: new AbortController().signal,
            requestPermission: async () => true,
          } as never);
          expect(result.success).toBe(true);
          messages.push(
            { id: 'a-calendar', role: 'assistant', content: '', toolCalls: [call], timestamp: 2 },
            { id: 't-calendar', role: 'tool', content: result.output ?? '', timestamp: 3, toolResults: sanitizeToolResultsForHistoryWithCalls([{ toolCallId: call.id, ...result }], [call]) },
          );
        } finally {
          if (platform) Object.defineProperty(process, 'platform', platform);
          resetCalendarConnectorReadiness();
        }
      }
      if (run.reminderTitles) {
        // Reminders is only scripted on macOS (CI runs on Linux).
        const platform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        resetRemindersConnectorReadiness();
        try {
          const call: ToolCall = { id: 'call-reminders', name: remindersSchema.name, arguments: { action: 'list_reminders' } };
          const result = await getToolResolver().execute(remindersSchema.name, call.arguments, {
            workingDirectory: process.cwd(),
            currentToolCallId: call.id,
            abortSignal: new AbortController().signal,
            requestPermission: async () => true,
          } as never);
          expect(result.success).toBe(true);
          messages.push(
            { id: 'a-reminders', role: 'assistant', content: '', toolCalls: [call], timestamp: 2 },
            { id: 't-reminders', role: 'tool', content: result.output ?? '', timestamp: 3, toolResults: sanitizeToolResultsForHistoryWithCalls([{ toolCallId: call.id, ...result }], [call]) },
          );
        } finally {
          if (platform) Object.defineProperty(process, 'platform', platform);
          resetRemindersConnectorReadiness();
        }
      }
      for (const [index, list] of run.lists.entries()) {
        const call: ToolCall = {
          id: `call-list-${index}`,
          name: mailSchema.name,
          arguments: { action: 'list_messages', account: list.account, mailbox: list.mailbox, limit: 25 },
        };
        const result = await getToolResolver().execute(mailSchema.name, call.arguments, {
          workingDirectory: process.cwd(),
          currentToolCallId: call.id,
          abortSignal: new AbortController().signal,
          requestPermission: async () => true,
        } as never);
        toolOutputs.push(result.output ?? '');
        messages.push(
          { id: `a${index}`, role: 'assistant', content: '', toolCalls: [call], timestamp: 2 },
          { id: `t${index}`, role: 'tool', content: result.output ?? '', timestamp: 3, toolResults: sanitizeToolResultsForHistoryWithCalls([{ toolCallId: call.id, ...result }], [call]) },
        );
      }
      messages.push({ id: 'final', role: 'assistant', content: run.answer, timestamp: 4 });
    },
  };
}

function morningTriageInput(language: 'zh' | 'en') {
  const template = CRON_TEMPLATES.find((item) => item.id === 'morning-triage');
  if (!template) throw new Error('morning-triage template not found');
  return buildCronJobInput(template.generate({}, language));
}

/** Manual "Run now" through the real service; lets each Mail refresh wait elapse. */
async function runNow(input: ReturnType<typeof morningTriageInput>, refreshes: number) {
  const service = getCronService();
  const job = await service.createJob(input);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settled = service.triggerJob(job.id);
  for (let index = 0; index < refreshes; index += 1) await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
  vi.useRealTimers();
  const execution = await settled;
  const row = loadRecentCronExecutions(5).find((item) => item.id === execution?.id);
  return { job, execution, result: row?.result as Record<string, unknown> & { digest: { summary: string } } };
}

const gateWarnings = () => state.log.warn.mock.calls.filter(([message]) => String(message).startsWith('Cron run read Mail without a confirmed sync'));
const syncWarnings = () => state.log.warn.mock.calls.filter(([message]) => message === 'Mail sync before read');

const registry = getProtocolRegistry();
const mailToolRegistered = registry.has(mailSchema.name);
const calendarToolRegistered = registry.has(calendarSchema.name);
const remindersToolRegistered = registry.has(remindersSchema.name);

beforeAll(() => {
  getConnectorRegistry().register(mailConnector);
  getConnectorRegistry().register(calendarConnector);
  getConnectorRegistry().register(remindersConnector);
  if (!remindersToolRegistered) {
    registry.register(remindersSchema, async () => (await import('../../../src/host/tools/modules/connectors/reminders')).remindersModule);
  }
  if (!mailToolRegistered) {
    registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
  }
  if (!calendarToolRegistered) {
    registry.register(calendarSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendar')).calendarModule);
  }
});

afterAll(() => {
  getConnectorRegistry().unregister(mailConnector.id);
  getConnectorRegistry().unregister(calendarConnector.id);
  getConnectorRegistry().unregister(remindersConnector.id);
  if (!remindersToolRegistered) registry.unregister(remindersSchema.name);
  if (!mailToolRegistered) registry.unregister(mailSchema.name);
  if (!calendarToolRegistered) registry.unregister(calendarSchema.name);
});

beforeEach(() => {
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
  state.notifyTaskComplete.mockClear();
  state.recordEvent.mockClear();
  state.log.warn.mockClear();
  state.log.info.mockClear();
  toolOutputs = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  state.db?.close();
  state.db = null;
});

describe('morning triage: the mailbox sync failed', () => {
  it('stores can_wait + mailSyncFailed, opens the summary with the warning, and sends no completion notice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163', mailbox: 'INBOX' }], syncReplies: ['163|disabled'], answer: MUST_TODAY_ANSWER });
    const { job, execution, result } = await runNow(morningTriageInput('zh'), 0);

    expect(execution?.status).toBe('completed');
    expect(toolOutputs[0].split('\n')[0]).toContain('Mail could not refresh the account "163" from the server');
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, failures: [{ account: '163', reason: 'disabled' }],
    })]]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncFailed).toBe(true);
    expect(result.notifySuppressed).toBe(true);
    expect(result.digest.summary.split('\n').slice(0, 2)).toEqual(['urgency: can_wait', CRON_MAIL_SYNC_FAILED_NOTICE]);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE);
    expect(readableCronRunText(result.digest.summary)).toContain('客户要求你今天 11:00 前本人到场签合同');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);
    expect(gateWarnings()).toEqual([[expect.any(String), { jobId: job.id, mailSync: 'failed', urgency: 'must_today' }]]);
    expect(result).not.toHaveProperty('mailSyncStale');
  });

  it('the English template gets the English warning', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-en', mailbox: 'INBOX' }], syncReplies: ['163-en|disabled'], answer: MUST_TODAY_ANSWER });
    const { result } = await runNow(morningTriageInput('en'), 0);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE_EN);
    expect(result.urgency).toBe('can_wait');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });
});

describe('morning triage: Mail took the sync, but its inbox has had nothing new for over a day (sync not confirmed)', () => {
  it('stores can_wait + mailSyncFailed + mailSyncStale, opens the summary with the "may not have synced" sentence, and sends no completion notice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-stale', mailbox: 'INBOX' }], syncReplies: ['163-stale|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: MUST_TODAY_ANSWER });
    const { job, execution, result } = await runNow(morningTriageInput('zh'), 1);

    expect(execution?.status).toBe('completed');
    expect(toolOutputs[0].split('\n')[0]).toMatch(/^The newest message in the inbox of the account "163-stale" on this Mac arrived at .+, over a day ago, so Mail may not have synced with the server/);
    expect(toolOutputs[0]).toContain('今天11:00前必须本人到场签合同');
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, accounts: [], failures: [{ account: '163-stale', reason: 'stale', inboxNewestAt: expect.any(String) }],
    })]]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncFailed).toBe(true);
    expect(result.mailSyncStale).toBe(true);
    expect(result.notifySuppressed).toBe(true);
    expect(result.digest.summary.split('\n').slice(0, 2)).toEqual(['urgency: can_wait', CRON_MAIL_SYNC_STALE_NOTICE]);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_STALE_NOTICE);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);
    expect(gateWarnings()).toEqual([[expect.any(String), { jobId: job.id, mailSync: 'stale', urgency: 'must_today' }]]);
  });

  it('the English template gets the English "may not have synced" sentence', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-stale-en', mailbox: 'INBOX' }], syncReplies: ['163-stale-en|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: MUST_TODAY_ANSWER });
    const { result } = await runNow(morningTriageInput('en'), 1);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_STALE_NOTICE_EN);
    expect(result.urgency).toBe('can_wait');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('a failed sync of one mailbox outranks a stale one: the run says it could not sync', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({
      lists: [{ account: '163-mixed', mailbox: 'INBOX' }, { account: 'Work-mixed', mailbox: 'INBOX' }],
      syncReplies: ['163-mixed|ok', 'Work-mixed|disabled'],
      inboxAgesMs: [TWO_DAYS_MS],
      answer: MUST_TODAY_ANSWER,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE);
    expect(result.mailSyncFailed).toBe(true);
    expect(result).not.toHaveProperty('mailSyncStale');
    expect(result.urgency).toBe('can_wait');
  });
});

describe('morning triage: Mail took the sync but the inbox on this Mac could not be read', () => {
  it('is not counted as synced: warning, can_wait, no completion notice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-unread', mailbox: 'INBOX' }], syncReplies: ['163-unread|ok'], inboxLines: ['163-unread|error -1728'], answer: MUST_TODAY_ANSWER });
    const { job, result } = await runNow(morningTriageInput('zh'), 1);

    expect(toolOutputs[0].split('\n')[0]).toContain('Mail could not refresh the account "163-unread" from the server');
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, accounts: [], failures: [{ account: '163-unread', reason: 'script_error' }],
    })]]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncFailed).toBe(true);
    expect(result).not.toHaveProperty('mailSyncStale');
    expect(result.notifySuppressed).toBe(true);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);
  });

  it('a retry of the same mailbox whose inbox then reads current counts as refreshed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({
      lists: [{ account: '163-unread-retry', mailbox: 'INBOX' }, { account: '163-unread-retry', mailbox: 'INBOX' }],
      syncReplies: ['163-unread-retry|ok', '163-unread-retry|ok'],
      inboxLines: ['163-unread-retry|error -1728'],
      answer: MUST_TODAY_ANSWER,
    });
    const { result } = await runNow(morningTriageInput('zh'), 2);
    expect(toolOutputs.map((output) => output.startsWith('Mail could not refresh'))).toEqual([true, false]);
    expect(result.urgency).toBe('must_today');
    expect(result).not.toHaveProperty('mailSyncFailed');
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });
});

describe('morning triage: items the model marked due today follow the cap', () => {
  it('stale (zh): a 今日必办 item about mail is relabelled and quoted, to check before anything is due; a calendar item from a calendar read this run keeps its tier', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({
      lists: [{ account: '163-items', mailbox: 'INBOX' }], syncReplies: ['163-items|ok'], inboxAgesMs: [TWO_DAYS_MS],
      calendarEvents: [{ title: '客户公司 3 楼开会', startMs: todayAt10() }], answer: TRIAGE_ANSWER_ZH,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    const expected = [
      'urgency: can_wait',
      CRON_MAIL_SYNC_STALE_NOTICE,
      `可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「${MAIL_ITEM_ZH}」`,
      `今日必办：${CALENDAR_ITEM_ZH}`,
      '仅供参考：明天没有安排。',
    ];
    expect(result.digest.summary.split('\n')).toEqual(expected);
    const full = (result.digest as { fullSummary?: string }).fullSummary;
    if (full !== undefined) expect(full.split('\n')).toEqual(expected);
    expect(fake.paths()).toContain('/v1/read/calendar-items');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('failed (en): a "Must do today" item about mail becomes "Can wait", quoted as what was written; the calendar item from a calendar read keeps its tier', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({
      lists: [{ account: '163-items-en', mailbox: 'INBOX' }], syncReplies: ['163-items-en|disabled'],
      calendarEvents: [{ title: 'Meeting at the client\'s office', startMs: todayAt10() }], answer: TRIAGE_ANSWER_EN,
    });
    const { result } = await runNow(morningTriageInput('en'), 0);
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      CRON_MAIL_SYNC_FAILED_NOTICE_EN,
      `Can wait: (your mailbox is not confirmed in sync, so this may come from an email that is no longer in your inbox; check your inbox before deciding whether anything is due today) Originally written as: "${MAIL_ITEM_EN}"`,
      `Must do today: ${CALENDAR_ITEM_EN}`,
      'FYI: nothing on the calendar tomorrow.',
    ]);
  });

  it('no calendar was read this run: an item that only says "calendar" is not confirmed, so it is handled like the mail items', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-items-nocal', mailbox: 'INBOX' }], syncReplies: ['163-items-nocal|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: TRIAGE_ANSWER_ZH });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.digest.summary.split('\n').slice(2, 4)).toEqual([
      `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}「${MAIL_ITEM_ZH}」`,
      `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}「${CALENDAR_ITEM_ZH}」`,
    ]);
  });

  it('a confirmed sync leaves the model\'s 今日必办 items as they are', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-items-ok', mailbox: 'INBOX' }], syncReplies: ['163-items-ok|ok'], answer: TRIAGE_ANSWER_ZH });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('must_today');
    expect(result.digest.summary.split('\n').slice(0, 3)).toEqual(['urgency: must_today', `今日必办：${MAIL_ITEM_ZH}`, `今日必办：${CALENDAR_ITEM_ZH}`]);
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });
});

describe('morning triage: a newer failed check of an account cancels its earlier success', () => {
  it('named success → every-account check finds it stale → a separate named run inside MIN_INTERVAL_MS syncs again, warns, caps, no alert; the fresh account is still reused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 1. A named read of the account succeeds (and would be reused for MIN_INTERVAL_MS).
    scriptRun({ lists: [{ account: '163-super', mailbox: 'INBOX' }], syncReplies: ['163-super|ok'], answer: MUST_TODAY_ANSWER });
    const first = await runNow(morningTriageInput('zh'), 1);
    expect(first.result.urgency).toBe('must_today');
    // 2. A read of every account finds that account's inbox stale (another account is fresh).
    scriptRun({
      lists: [{ account: '', mailbox: 'INBOX' }],
      syncReplies: ['163-super|ok\nWork-super|ok'],
      inboxLines: [`163-super|${localIso(Date.now() - TWO_DAYS_MS)}\nWork-super|${localIso(Date.now() - HOUR_MS)}`],
      answer: MUST_TODAY_ANSWER,
    });
    const every = await runNow(morningTriageInput('zh'), 1);
    expect(every.result.mailSyncStale).toBe(true);
    state.notifyTaskComplete.mockClear();
    state.log.warn.mockClear();
    // 3. A separate named run of that account, still inside MIN_INTERVAL_MS and still stale: Mail is asked again.
    scriptRun({ lists: [{ account: '163-super', mailbox: 'INBOX' }, { account: 'Work-super', mailbox: 'INBOX' }], syncReplies: ['163-super|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: MUST_TODAY_ANSWER });
    const { job, result } = await runNow(morningTriageInput('zh'), 1);
    const scripts = state.runProcess.mock.calls.map(([, args]) => scriptOf(args as string[]));
    expect(scripts.filter((script) => script.includes('synchronize with acc'))).toHaveLength(1);
    expect(scripts.filter((script) => script.includes('set targetAccounts to {account "163-super"}') && script.includes('synchronize with acc'))).toHaveLength(1);
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({ account: '163-super', reused: false, failures: [expect.objectContaining({ reason: 'stale' })] })]]);
    expect(state.log.info.mock.calls.filter(([message]) => message === 'Mail sync before read').at(-1)).toEqual(['Mail sync before read', expect.objectContaining({ account: 'Work-super', ok: true, reused: true })]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncStale).toBe(true);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);
  });
});

describe('morning triage: the mailbox sync is confirmed', () => {
  it('keeps must_today and sends the urgent completion notice, unchanged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-ok', mailbox: 'INBOX' }], syncReplies: ['163-ok|ok'], answer: MUST_TODAY_ANSWER });
    const { execution, result } = await runNow(morningTriageInput('zh'), 1);

    expect(execution?.status).toBe('completed');
    expect(toolOutputs[0].startsWith('邮件列表 (1)：')).toBe(true);
    expect(state.log.info.mock.calls.filter(([message]) => message === 'Mail sync before read')).toEqual([['Mail sync before read', expect.objectContaining({
      ok: true, accounts: ['163-ok'], inboxNewestAt: { '163-ok': expect.any(String) },
    })]]);
    expect(result.urgency).toBe('must_today');
    expect(result).not.toHaveProperty('mailSyncFailed');
    expect(result).not.toHaveProperty('notifySuppressed');
    expect(result.digest.summary.startsWith('urgency: must_today\n今天必须处理')).toBe(true);
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(state.notifyTaskComplete.mock.calls[0]?.[1]).toEqual({ force: true, urgent: true });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('notify suppressed'));
    expect(gateWarnings()).toEqual([]);
  });

  it('a mailbox listed again after its refresh came through counts as refreshed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({
      lists: [{ account: '163-retry', mailbox: 'INBOX' }, { account: '163-retry', mailbox: 'INBOX' }],
      syncReplies: ['163-retry|error|-10000|AppleEvent handler failed.', '163-retry|ok'],
      answer: MUST_TODAY_ANSWER,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(toolOutputs.map((output) => output.startsWith('Mail could not refresh'))).toEqual([true, false]);
    expect(result.urgency).toBe('must_today');
    expect(result).not.toHaveProperty('mailSyncFailed');
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });
});

describe('a mail task without urgency criteria that pushes its result', () => {
  async function runPushTask(account: string) {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '看看我的收件箱，告诉我今天要处理什么。' };
    const definition = {
      id: `job-${account}`, name: 'Inbox check', runsOn: 'local', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' }, action, enabled: true, createdAt: 1, updatedAt: 1,
    } as CronJobDefinition;
    const deliverCronResult = vi.fn<CronAgentActionHost['deliverCronResult']>(async () => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = executeCronAgentAction({
      loadJob: () => definition,
      updateJob: vi.fn(async () => undefined),
      deliverCronResult,
      recordSessionId: vi.fn(async () => undefined),
    }, definition, action, `exec-${account}`);
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    vi.useRealTimers();
    const result = await pending as Record<string, unknown> & { digest: { summary: string } };
    expect(deliverCronResult).toHaveBeenCalledTimes(1);
    return { result, pushed: deliverCronResult.mock.calls[0]?.[1] as string };
  }

  it('still notifies, but the pushed text and the summary open with the warning and must_today is capped', async () => {
    scriptRun({ lists: [{ account: '163-push', mailbox: 'INBOX' }], syncReplies: ['163-push|disabled'], answer: MUST_TODAY_ANSWER });
    const { result, pushed } = await runPushTask('163-push');

    expect(pushed.split('\n\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE);
    expect(pushed).toContain('今早的晨间分诊整理好了。');
    expect(pushed).not.toMatch(/<cron_summary>|urgency:/);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncFailed).toBe(true);
    expect(result).not.toHaveProperty('notifySuppressed');
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe(CRON_MAIL_SYNC_FAILED_NOTICE);
  });

  it('a stale inbox puts the "may not have synced" sentence first in the pushed text, and due-today items follow the cap', async () => {
    scriptRun({
      lists: [{ account: '163-push-stale', mailbox: 'INBOX' }], syncReplies: ['163-push-stale|ok'], inboxAgesMs: [TWO_DAYS_MS],
      calendarEvents: [{ title: '客户公司 3 楼开会', startMs: todayAt10() }], answer: TRIAGE_ANSWER_ZH_WITH_BODY,
    });
    const { result, pushed } = await runPushTask('163-push-stale');

    expect(pushed.split('\n\n')[0]).toBe(CRON_MAIL_SYNC_STALE_NOTICE);
    expect(pushed.split('\n\n')[1].split('\n')).toEqual([`${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}「${MAIL_ITEM_ZH}」`, `今日必办：${CALENDAR_ITEM_ZH}`]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncStale).toBe(true);
  });
});

/** The review card (待过目) the run leaves: the pending-review digest recorded for the automation. */
function reviewCard(): { summaryText?: string; summaryLine?: string; triage?: { items: Array<{ urgency: string; text: string }> } } | undefined {
  const call = state.recordEvent.mock.calls.at(-1) as unknown as [{ configPatch?: { pendingReview?: { digest?: unknown } } }] | undefined;
  return call?.[0].configPatch?.pendingReview?.digest as ReturnType<typeof reviewCard>;
}

describe('morning triage: Mail took the sync and the inbox has last night\'s mail, but Mail did not fetch the inbox from the server', () => {
  it('realrun149 run 3: Mail has the account offline, the moved contract is still in the copy on this Mac → "may not have synced", can_wait, no notice; then a genuinely synced run alerts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-cut', mailbox: 'INBOX' }], syncReplies: ['163-cut|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', answer: MUST_TODAY_ANSWER });
    const { job, execution, result } = await runNow(morningTriageInput('zh'), 1);

    expect(execution?.status).toBe('completed');
    expect(toolOutputs[0].split('\n')[0]).toMatch(/^Mail took the refresh request for the account "163-cut", but did not confirm that it compared the inbox with the mail server while this read waited/);
    expect(toolOutputs[0]).toContain('今天11:00前必须本人到场签合同');
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, accounts: [], failures: [{ account: '163-cut', reason: 'offline' }], settleMs: MAIL_APP_SYNC.SETTLE_MS,
    })]]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncFailed).toBe(true);
    expect(result.mailSyncUnconfirmed).toBe(true);
    expect(result).not.toHaveProperty('mailSyncStale');
    expect(result.notifySuppressed).toBe(true);
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      '邮箱可能没有同步：这次没能确认这台电脑上的“邮件”连上了邮件服务器，下面的邮件来自本机的副本，可能已经不在收件箱里了。',
      '可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「客户要求你今天 11:00 前本人到场签合同（来源：client@example.com · 今天11:00前必须本人到场签合同）。」',
    ]);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);
    expect(gateWarnings()).toEqual([[expect.any(String), { jobId: job.id, mailSync: 'unconfirmed', urgency: 'must_today' }]]);

    // The control: same account, Mail's sync log shows the inbox fetched from the server → unchanged, urgent notice.
    state.log.warn.mockClear();
    scriptRun({ lists: [{ account: '163-cut', mailbox: 'INBOX' }], syncReplies: ['163-cut|ok'], inboxAgesMs: [10 * HOUR_MS], answer: MUST_TODAY_ANSWER });
    const control = await runNow(morningTriageInput('zh'), 1);
    expect(state.log.info.mock.calls.filter(([message]) => message === 'Mail sync before read').at(-1)).toEqual(['Mail sync before read', expect.objectContaining({
      account: '163-cut', ok: true, accounts: ['163-cut'], reused: false,
    })]);
    expect(control.result.urgency).toBe('must_today');
    expect(control.result).not.toHaveProperty('mailSyncFailed');
    expect(control.result.digest.summary.split('\n')[1]).toBe('今天必须处理：客户要求你今天 11:00 前本人到场签合同（来源：client@example.com · 今天11:00前必须本人到场签合同）。');
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(state.notifyTaskComplete.mock.calls[0]?.[1]).toEqual({ force: true, urgent: true });
    expect(gateWarnings()).toEqual([]);
  });

  it('the English template gets the English "may not have synced" sentence', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-cut-en', mailbox: 'INBOX' }], syncReplies: ['163-cut-en|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', answer: R1_ANSWER_EN });
    const { result } = await runNow(morningTriageInput('en'), 1);
    expect(readableCronRunText(result.digest.summary).split('\n')[0]).toBe('Your mailbox may not have synced: this run couldn\'t confirm that Mail on this Mac reached your mail server, so the emails below come from the copy on this Mac and may no longer be in your inbox.');
    expect(result.urgency).toBe('can_wait');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });
});

describe('the exact R1 report (evidence line 617) and other must-today wordings, replayed through the finish path', () => {
  it('zh: the R1 line no longer reads as something to act on now — summary, full report and review card', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-r1', mailbox: 'INBOX' }], syncReplies: ['163-r1|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', answer: R1_ANSWER });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    const relabelled = '可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「客户要求今天11:00前本人到客户公司3楼会议室签合同（编号 MS-1218-R1），现已下午，截止已过，需立即联系对方确认能否补救。」';
    const expected = [
      'urgency: can_wait',
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      relabelled,
      '可以稍后：一封昨天傍晚的邮件提到合同续约日期为1月12日（负责人 Pilot Desk），本周内安排即可。',
      '仅供参考：日历从昨晚到明天没有任何安排或变动，12月仅剩美国公共假期；本地邮箱最新邮件停在昨天下午12:50，昨晚后的新邮件可能尚未同步，建议在邮箱客户端再核对一次。',
      '未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）',
    ];
    expect(result.digest.summary.split('\n')).toEqual(expected);
    const full = (result.digest as { fullSummary?: string }).fullSummary;
    if (full !== undefined) expect(full.split('\n')).toEqual(expected);
    expect(result.digest.summary).not.toMatch(/^今日必办/m);

    const card = reviewCard();
    expect(card?.triage?.items).toEqual([
      { urgency: 'can_wait', text: relabelled.replace(/^可以稍后：/, '') },
      { urgency: 'can_wait', text: '一封昨天傍晚的邮件提到合同续约日期为1月12日（负责人 Pilot Desk），本周内安排即可。' },
      { urgency: 'fyi', text: expect.stringMatching(/^日历从昨晚到明天没有任何安排或变动/) },
    ]);
    expect(card?.summaryLine).toBe(CRON_MAIL_SYNC_UNCONFIRMED_NOTICE);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('zh: the "今天必须处理：" wording is handled the same way', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-wording', mailbox: 'INBOX' }], syncReplies: ['163-wording|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: MUST_TODAY_ANSWER });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.digest.summary.split('\n').slice(1)).toEqual([
      CRON_MAIL_SYNC_STALE_NOTICE,
      '可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「客户要求你今天 11:00 前本人到场签合同（来源：client@example.com · 今天11:00前必须本人到场签合同）。」',
    ]);
  });

  it('en: "Must do today" and "Due today" lines become "Can wait", quoted as what was written', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-r1-en', mailbox: 'INBOX' }], syncReplies: ['163-r1-en|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'not_fetched', answer: R1_ANSWER_EN });
    const { result } = await runNow(morningTriageInput('en'), 1);
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN,
      'Can wait: (your mailbox is not confirmed in sync, so this may come from an email that is no longer in your inbox; check your inbox before deciding whether anything is due today) Originally written as: "The client requires you to come in person to their office, 3rd floor meeting room, to sign the contract (ref MS-1218-R1) before 11:00 today; it is already afternoon and the deadline has passed, so contact them immediately to see whether it can still be saved."',
      'Can wait: (your mailbox is not confirmed in sync, so this may come from an email that is no longer in your inbox; check your inbox before deciding whether anything is due today) Originally written as: "send the signed NDA back to the client."',
      'FYI: nothing on the calendar from last night to tomorrow.',
    ]);
    expect(reviewCard()?.triage?.items.map((item) => item.urgency)).toEqual(['can_wait', 'can_wait', 'fyi']);
  });

  it('push (zh): the R1 line, and a "## 今日必办" heading over it, are relabelled in the pushed text too', async () => {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '看看我的收件箱，告诉我今天要处理什么。' };
    const definition = {
      id: 'job-163-r1-push', name: 'Inbox check', runsOn: 'local', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' }, action, enabled: true, createdAt: 1, updatedAt: 1,
    } as CronJobDefinition;
    const deliverCronResult = vi.fn<CronAgentActionHost['deliverCronResult']>(async () => undefined);
    scriptRun({
      lists: [{ account: '163-r1-push', mailbox: 'INBOX' }], syncReplies: ['163-r1-push|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      answer: ['## 今日必办', `- ${R1_ITEM}`, `今日必办：${R1_ITEM}`, R1_ANSWER.slice(R1_ANSWER.indexOf('<cron_summary>'))].join('\n'),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = executeCronAgentAction({
      loadJob: () => definition, updateJob: vi.fn(async () => undefined), deliverCronResult, recordSessionId: vi.fn(async () => undefined),
    }, definition, action, 'exec-163-r1-push');
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    vi.useRealTimers();
    await pending;
    const pushed = deliverCronResult.mock.calls[0]?.[1] as string;
    expect(pushed.split('\n')).toEqual([
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      '',
      `## ${CRON_MAIL_SYNC_CAPPED_HEADING}`,
      `- ${R1_ITEM}`,
      `可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「${R1_ITEM}」`,
      '未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）',
    ]);
    expect(pushed).not.toMatch(/今日必办/);
  });
});

describe('prereview gaps (2026-12-19): a fetch from before this refresh, and sources that do not confirm anything', () => {
  it('the only inbox fetch was logged 500 ms before this refresh started, the command said ok: warning, can_wait, no notice; an in-window fetch still confirms', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-early', mailbox: 'INBOX' }], syncReplies: ['163-early|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'fetched_before_start', answer: MUST_TODAY_ANSWER });
    const { job, result } = await runNow(morningTriageInput('zh'), 1);
    expect(syncWarnings()).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, failures: [{ account: '163-early', reason: 'not_fetched' }],
    })]]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncUnconfirmed).toBe(true);
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      '可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「客户要求你今天 11:00 前本人到场签合同（来源：client@example.com · 今天11:00前必须本人到场签合同）。」',
    ]);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${job.id}`);

    state.log.warn.mockClear();
    scriptRun({ lists: [{ account: '163-early', mailbox: 'INBOX' }], syncReplies: ['163-early|ok'], inboxAgesMs: [10 * HOUR_MS], answer: MUST_TODAY_ANSWER });
    const control = await runNow(morningTriageInput('zh'), 1);
    expect(control.result.urgency).toBe('must_today');
    expect(control.result).not.toHaveProperty('mailSyncFailed');
    expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });

  const NO_CALENDAR_MATCH = '客户要求今天11点前签合同，日历中没有对应安排';
  const NO_REMINDER_MATCH = '客户要求今天11点前签合同，提醒事项里也没有对应条目';
  const capped = (item: string) => `可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「${item}」`;

  it.each([
    ['an empty calendar read', { calendarEvents: [] }, NO_CALENDAR_MATCH],
    ['a calendar read whose events are not this item', { calendarEvents: [{ title: '季度复盘', startMs: todayAt10() }] }, NO_CALENDAR_MATCH],
    ['an empty reminders read', { reminderTitles: [] }, NO_REMINDER_MATCH],
    ['a reminders read whose reminders are not this item', { reminderTitles: ['交水电费'] }, NO_REMINDER_MATCH],
  ] as const)('%s plus a line that only names that source (negatively) does not confirm it: summary, full report, review card and push stay capped', async (_label, source, item) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['今早的晨间分诊整理好了。', '<cron_summary>', 'urgency: must_today', `今日必办：${item}`, '</cron_summary>'].join('\n');
    scriptRun({ lists: [{ account: '163-neg', mailbox: 'INBOX' }], syncReplies: ['163-neg|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', ...source, answer });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('can_wait');
    expect(result.digest.summary.split('\n')).toEqual(['urgency: can_wait', CRON_MAIL_SYNC_UNCONFIRMED_NOTICE, capped(item)]);
    const full = (result.digest as { fullSummary?: string }).fullSummary;
    if (full !== undefined) expect(full.split('\n')).toEqual(['urgency: can_wait', CRON_MAIL_SYNC_UNCONFIRMED_NOTICE, capped(item)]);
    expect(reviewCard()?.summaryText ?? reviewCard()?.summaryLine).toContain(capped(item).replace(/^可以稍后：/, ''));
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('a reminder actually read this run, named in the item, keeps its tier; the unconfirmed mail item is capped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['<cron_summary>', 'urgency: must_today', '今日必办：今天下班前交水电费（提醒事项）。', `今日必办：${R1_ITEM}`, '</cron_summary>'].join('\n');
    scriptRun({ lists: [{ account: '163-rem', mailbox: 'INBOX' }], syncReplies: ['163-rem|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', reminderTitles: ['交水电费'], answer });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.digest.summary.split('\n').slice(2)).toEqual(['今日必办：今天下班前交水电费（提醒事项）。', capped(R1_ITEM)]);
  });

  it('push: a "## 今日必办" heading over a calendar event read this run keeps its tier, and only the unconfirmed item under it is capped', async () => {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '看看我的收件箱和日历，告诉我今天要处理什么。' };
    const definition = {
      id: 'job-163-heading', name: 'Inbox check', runsOn: 'local', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' }, action, enabled: true, createdAt: 1, updatedAt: 1,
    } as CronJobDefinition;
    const deliverCronResult = vi.fn<CronAgentActionHost['deliverCronResult']>(async () => undefined);
    scriptRun({
      lists: [{ account: '163-heading', mailbox: 'INBOX' }], syncReplies: ['163-heading|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: [{ title: '客户公司 3 楼开会', startMs: todayAt10() }],
      answer: ['## 今日必办', `- ${CALENDAR_ITEM_ZH}`, `- ${R1_ITEM}`, '', '<cron_summary>', 'urgency: must_today', `今日必办：${CALENDAR_ITEM_ZH}`, '</cron_summary>'].join('\n'),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = executeCronAgentAction({
      loadJob: () => definition, updateJob: vi.fn(async () => undefined), deliverCronResult, recordSessionId: vi.fn(async () => undefined),
    }, definition, action, 'exec-163-heading');
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    vi.useRealTimers();
    await pending;
    const pushed = deliverCronResult.mock.calls[0]?.[1] as string;
    expect(pushed.split('\n')).toEqual([
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      '',
      '## 今日必办',
      `- ${CALENDAR_ITEM_ZH}`,
      `- ${capped(R1_ITEM)}`,
    ]);
  });
});

describe('prereview 2 gaps (2026-12-19): counted labels, a place-only calendar title, a blank line under a heading', () => {
  const capped = (item: string) => `可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「${item}」`;
  const R1_SHORT = '客户要求今天11:00前本人到客户公司3楼会议室签合同';
  const PLACE_ONLY_EVENT = [{ title: '客户公司3楼会议室', startMs: todayAt10() }];
  const CALENDAR_AT_10 = '10:00 客户公司3楼会议室开会（日历）。';

  it('「今日必办（1项）：」 and 「## 今日必办（1项）」 are downgraded even when the model\'s header already says can_wait: summary, review card and push', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['<cron_summary>', 'urgency: can_wait', `今日必办（1项）：${R1_SHORT}`, '## 今日必办（1项）', `- ${R1_ITEM}`, '仅供参考：明天没有安排。', '</cron_summary>'].join('\n');
    scriptRun({ lists: [{ account: '163-count', mailbox: 'INBOX' }], syncReplies: ['163-count|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', answer });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('can_wait');
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      capped(R1_SHORT),
      `## ${CRON_MAIL_SYNC_CAPPED_HEADING}`,
      `- ${R1_ITEM}`,
      '仅供参考：明天没有安排。',
    ]);
    expect(reviewCard()?.triage?.items).toEqual([
      { urgency: 'can_wait', text: capped(R1_SHORT).replace(/^可以稍后：/, '') },
      { urgency: 'fyi', text: '明天没有安排。' },
    ]);
    expect(result.digest.summary).not.toMatch(/今日必办（1项）/);
  });

  it('push: a counted English label is downgraded too', async () => {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: 'Check my inbox and tell me what is due today.' };
    const definition = {
      id: 'job-163-count-en', name: 'Inbox check', runsOn: 'local', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' }, action, enabled: true, createdAt: 1, updatedAt: 1,
    } as CronJobDefinition;
    const deliverCronResult = vi.fn<CronAgentActionHost['deliverCronResult']>(async () => undefined);
    scriptRun({
      lists: [{ account: '163-count-en', mailbox: 'INBOX' }], syncReplies: ['163-count-en|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      answer: [`Must do today (1): ${R1_ITEM_EN}`, '', '<cron_summary>', 'urgency: must_today', '</cron_summary>'].join('\n'),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = executeCronAgentAction({
      loadJob: () => definition, updateJob: vi.fn(async () => undefined), deliverCronResult, recordSessionId: vi.fn(async () => undefined),
    }, definition, action, 'exec-163-count-en');
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    vi.useRealTimers();
    await pending;
    const pushed = deliverCronResult.mock.calls[0]?.[1] as string;
    expect(pushed.split('\n')).toEqual([
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN,
      '',
      `Can wait: (your mailbox is not confirmed in sync, so this may come from an email that is no longer in your inbox; check your inbox before deciding whether anything is due today) Originally written as: "${R1_ITEM_EN}"`,
    ]);
  });

  it.each([
    ['the R1 line (11:00) against a 10:00 event titled only with the place', R1_ITEM],
    ['the same contract with no time: its other words come from the unconfirmed mail', '客户要求今天到客户公司3楼会议室签合同'],
  ])('a place-only calendar title does not confirm %s; the 10:00 calendar meeting keeps its tier', async (_label, item) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['<cron_summary>', 'urgency: must_today', `今日必办：${CALENDAR_AT_10}`, `今日必办：${item}`, '</cron_summary>'].join('\n');
    scriptRun({ lists: [{ account: '163-place', mailbox: 'INBOX' }], syncReplies: ['163-place|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline', calendarEvents: PLACE_ONLY_EVENT, answer });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('can_wait');
    expect(result.digest.summary.split('\n').slice(2)).toEqual([`今日必办：${CALENDAR_AT_10}`, capped(item)]);
    expect(reviewCard()?.triage?.items).toEqual([
      { urgency: 'must_today', text: CALENDAR_AT_10 },
      { urgency: 'can_wait', text: capped(item).replace(/^可以稍后：/, '') },
    ]);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('the 10:00 meeting (until 11:00) does not confirm the R1 line at 11:00 even when the listed mail shares no words with it: only the start time counts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['<cron_summary>', 'urgency: must_today', '## 今日必办（2项）', `- ${CALENDAR_AT_10}`, `- ${R1_ITEM}`, '</cron_summary>'].join('\n');
    scriptRun({
      lists: [{ account: '163-end', mailbox: 'INBOX' }], syncReplies: ['163-end|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: PLACE_ONLY_EVENT, listOutput: '700|本周周报|pm@example.com|2026-12-05T07:40:00|false', answer,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('can_wait');
    const lines = result.digest.summary.split('\n').slice(2);
    expect(lines[2]).toBe(`- ${capped(R1_ITEM)}`);
    // The heading keeps its tier (the 10:00 meeting is confirmed); its count no longer holds and is dropped.
    expect(lines).toEqual(['## 今日必办', `- ${CALENDAR_AT_10}`, `- ${capped(R1_ITEM)}`]);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('push: a blank line between "## 今日必办" and its list still counts the confirmed calendar item under it', async () => {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '看看我的收件箱和日历，告诉我今天要处理什么。' };
    const definition = {
      id: 'job-163-blank', name: 'Inbox check', runsOn: 'local', scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' }, action, enabled: true, createdAt: 1, updatedAt: 1,
    } as CronJobDefinition;
    const deliverCronResult = vi.fn<CronAgentActionHost['deliverCronResult']>(async () => undefined);
    scriptRun({
      lists: [{ account: '163-blank', mailbox: 'INBOX' }], syncReplies: ['163-blank|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: PLACE_ONLY_EVENT,
      answer: ['## 今日必办', '', `- ${CALENDAR_AT_10}`, `- ${R1_ITEM}`, '', '仅供参考：明天没有安排。', '<cron_summary>', 'urgency: must_today', '</cron_summary>'].join('\n'),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = executeCronAgentAction({
      loadJob: () => definition, updateJob: vi.fn(async () => undefined), deliverCronResult, recordSessionId: vi.fn(async () => undefined),
    }, definition, action, 'exec-163-blank');
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    vi.useRealTimers();
    await pending;
    const pushed = deliverCronResult.mock.calls[0]?.[1] as string;
    expect(pushed.split('\n')).toEqual([
      CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
      '',
      '## 今日必办',
      '',
      `- ${CALENDAR_AT_10}`,
      `- ${capped(R1_ITEM)}`,
      '',
      '仅供参考：明天没有安排。',
    ]);
  });
});

describe('prereview 3 (2026-12-19): a calendar entry confirms an item only when it supports the action itself', () => {
  const capped = (item: string) => `可以稍后：（邮箱没能确认已同步，这一条可能出自已经不在收件箱里的邮件，先到邮箱核对，再决定今天要不要处理）原来写的是：「${item}」`;
  const PLACE_ONLY_EVENT = [{ title: '客户公司3楼会议室', startMs: todayAt10() }];
  /** The cached mail is listed under another wording, so it shares no three characters with the item. */
  const CACHED_CONTRACT = '701|合同签署安排|client@example.com|2026-12-05T07:40:00|false';
  const CONTRACT_NO_TIME = '客户要求今天到客户公司3楼会议室签合同';
  const CALENDAR_AT_10 = '10:00 客户公司3楼会议室开会（日历）。';

  it('inline and list forms: the place-only title does not confirm signing the contract there, even with no time and no shared words; the 10:00 meeting keeps its tier', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = ['<cron_summary>', 'urgency: must_today', `今日必办：${CONTRACT_NO_TIME}`, '## 今日必办', `- ${CALENDAR_AT_10}`, `- ${CONTRACT_NO_TIME}`, '</cron_summary>'].join('\n');
    scriptRun({
      lists: [{ account: '163-action', mailbox: 'INBOX' }], syncReplies: ['163-action|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: PLACE_ONLY_EVENT, listOutput: CACHED_CONTRACT, answer,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.urgency).toBe('can_wait');
    const lines = result.digest.summary.split('\n').slice(2);
    expect(lines[0]).toBe(capped(CONTRACT_NO_TIME));
    expect(lines.slice(1)).toEqual(['## 今日必办', `- ${CALENDAR_AT_10}`, `- ${capped(CONTRACT_NO_TIME)}`]);
    // The review card files both contract lines under can wait; nothing about the contract is left at must-do-today.
    const checkFirst = { urgency: 'can_wait', text: capped(CONTRACT_NO_TIME).replace(/^可以稍后：/, '') };
    expect(reviewCard()?.triage?.items).toEqual([checkFirst, checkFirst]);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('an item that gives only the end time of the 10:00-11:00 event (11:00) is not confirmed by it, even with nothing else to say', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const atEnd = '11:00 到客户公司3楼会议室。';
    const answer = ['<cron_summary>', 'urgency: must_today', `今日必办：${CALENDAR_AT_10}`, `今日必办：${atEnd}`, '</cron_summary>'].join('\n');
    scriptRun({
      lists: [{ account: '163-end-only', mailbox: 'INBOX' }], syncReplies: ['163-end-only|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: PLACE_ONLY_EVENT, listOutput: CACHED_CONTRACT, answer,
    });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    expect(result.digest.summary.split('\n').slice(2)).toEqual([`今日必办：${CALENDAR_AT_10}`, capped(atEnd)]);
  });

  it('an English item that only adds everyday words to a calendar title read this run keeps its tier, whatever the listed mail is called', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const item = 'Board meeting at 10:00 today (calendar), about 2 hours from now.';
    const answer = ['<cron_summary>', 'urgency: must_today', `Must do today: ${item}`, 'FYI: nothing on the calendar tomorrow.', '</cron_summary>'].join('\n');
    scriptRun({
      lists: [{ account: '163-board', mailbox: 'INBOX' }], syncReplies: ['163-board|ok'], inboxAgesMs: [10 * HOUR_MS], inboxSyncLog: 'offline',
      calendarEvents: [{ title: 'Board meeting', startMs: todayAt10() }], listOutput: '702|Today\'s newsletter|news@example.com|2026-12-05T07:40:00|false', answer,
    });
    const { result } = await runNow(morningTriageInput('en'), 1);
    expect(result.urgency).toBe('can_wait');
    expect(result.digest.summary.split('\n').slice(2)).toEqual([`Must do today: ${item}`, 'FYI: nothing on the calendar tomorrow.']);
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });
});
