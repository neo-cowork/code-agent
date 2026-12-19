// ============================================================================
// Morning triage that read Mac Mail without a confirmed refresh (N-FIX-CRON-MORNING-TRIAGE-MAIL-STALE-CACHE-NOTICE).
// Real CronService.triggerJob → executeCronAgentAction → completion notice gate, real SQLite (:memory:),
// real mail tool through the real tool resolver, real Mail connector and runAppleScript. Scripted: the
// model step (it calls the mail tool, then answers) and the osascript process.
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
  notifyTaskComplete: vi.fn(),
  log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return {
    ...original,
    execFile: Object.assign(original.execFile.bind(null), {
      [Symbol.for('nodejs.util.promisify.custom')]: (
        file: string,
        args: string[],
        options: unknown,
      ) => file === 'osascript'
        ? state.runProcess(file, args, options)
        : promisify(original.execFile)(file, args, options as import('child_process').ExecFileOptions),
    }),
  };
});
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
    recordEvent: vi.fn(async () => undefined),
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
import { mailConnector } from '../../../src/host/connectors/native/mail';
import {
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX,
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN,
  CRON_MAIL_SYNC_FAILED_NOTICE,
  CRON_MAIL_SYNC_FAILED_NOTICE_EN,
  CRON_MAIL_SYNC_STALE_NOTICE,
  CRON_MAIL_SYNC_STALE_NOTICE_EN,
} from '../../../src/host/cron/cronAgentPrompt';
import { executeCronAgentAction, type CronAgentActionHost } from '../../../src/host/cron/cronAgentAction';
import { loadRecentCronExecutions } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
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

interface ScriptedRun {
  /** Mail lists the model makes, in order; each gets the next sync reply for its account. */
  lists: Array<{ account: string; mailbox: string }>;
  syncReplies: string[];
  /** How long ago each account's inbox on this Mac last received a message, per inbox check (default: an hour). */
  inboxAgesMs?: number[];
  /** Raw answers to the inbox checks, in order (used before inboxAgesMs), e.g. an error inside the script. */
  inboxLines?: string[];
  answer: string;
}

const HOUR_MS = 60 * 60 * 1000;
const TWO_DAYS_MS = 48 * HOUR_MS;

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
  state.runProcess.mockReset();
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    const script = scriptOf(args);
    if (script.includes('synchronize with acc')) {
      const reply = syncReplies.shift() ?? '';
      lastSynced = reply.split('|')[0];
      return { stdout: reply, stderr: '' };
    }
    if (script.includes('set inboxRef to mailbox "INBOX" of acc')) {
      const line = inboxLines.shift();
      return { stdout: line ?? `${lastSynced}|${localIso(Date.now() - (inboxAges.shift() ?? HOUR_MS))}`, stderr: '' };
    }
    if (script.includes('set msgRefs to messages of targetMailbox')) return { stdout: LIST_OUTPUT, stderr: '' };
    throw new Error(`unexpected osascript: ${script.join(' / ')}`);
  });
  let messages: Message[] = [];
  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    getMessages: () => messages,
    sendMessage: async () => {
      messages = [{ id: 'u1', role: 'user', content: 'morning triage', timestamp: 1 }];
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

beforeAll(() => {
  getConnectorRegistry().register(mailConnector);
  if (!mailToolRegistered) {
    registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
  }
});

afterAll(() => {
  getConnectorRegistry().unregister(mailConnector.id);
  if (!mailToolRegistered) registry.unregister(mailSchema.name);
});

beforeEach(() => {
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
  state.notifyTaskComplete.mockClear();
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
  it('stale (zh): a 今日必办 item about mail becomes what the email says, to check before anything is due; a calendar item keeps its tier', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-items', mailbox: 'INBOX' }], syncReplies: ['163-items|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: TRIAGE_ANSWER_ZH });
    const { result } = await runNow(morningTriageInput('zh'), 1);
    const expected = [
      'urgency: can_wait',
      CRON_MAIL_SYNC_STALE_NOTICE,
      `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}${MAIL_ITEM_ZH}`,
      `今日必办：${CALENDAR_ITEM_ZH}`,
      '仅供参考：明天没有安排。',
    ];
    expect(result.digest.summary.split('\n')).toEqual(expected);
    const full = (result.digest as { fullSummary?: string }).fullSummary;
    if (full !== undefined) expect(full.split('\n')).toEqual(expected);
    expect(CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX).toBe('可以稍后：（邮箱没确认同步，以下是这封邮件里的说法，先到邮箱核对它还在，再决定今天要不要处理）');
    expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('failed (en): a "Must do today" item about mail becomes "Can wait" framed as the email\'s claim; the calendar item keeps its tier', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scriptRun({ lists: [{ account: '163-items-en', mailbox: 'INBOX' }], syncReplies: ['163-items-en|disabled'], answer: TRIAGE_ANSWER_EN });
    const { result } = await runNow(morningTriageInput('en'), 0);
    expect(result.digest.summary.split('\n')).toEqual([
      'urgency: can_wait',
      CRON_MAIL_SYNC_FAILED_NOTICE_EN,
      `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN}${MAIL_ITEM_EN}`,
      `Must do today: ${CALENDAR_ITEM_EN}`,
      'FYI: nothing on the calendar tomorrow.',
    ]);
    expect(CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN).toBe('Can wait: (your mailbox is not confirmed in sync; this is what the email says, so check it is still in your inbox before deciding whether anything is due today) ');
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
    scriptRun({ lists: [{ account: '163-push-stale', mailbox: 'INBOX' }], syncReplies: ['163-push-stale|ok'], inboxAgesMs: [TWO_DAYS_MS], answer: TRIAGE_ANSWER_ZH_WITH_BODY });
    const { result, pushed } = await runPushTask('163-push-stale');

    expect(pushed.split('\n\n')[0]).toBe(CRON_MAIL_SYNC_STALE_NOTICE);
    expect(pushed.split('\n\n')[1].split('\n')).toEqual([`${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}${MAIL_ITEM_ZH}`, `今日必办：${CALENDAR_ITEM_ZH}`]);
    expect(result.urgency).toBe('can_wait');
    expect(result.mailSyncStale).toBe(true);
  });
});
