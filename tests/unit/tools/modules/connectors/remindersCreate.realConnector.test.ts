import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';

interface StoredReminder {
  id: string;
  list: string;
  title: string;
  completed: boolean;
  notes: string;
  remindAtIso: string;
}

const state = vi.hoisted(() => {
  const scripts: string[] = [];
  const store: StoredReminder[] = [];
  let language: 'zh' | 'en' = 'zh';
  let onCreate: ((script: string) => Promise<string>) | undefined;
  let pendingLateCommit: (() => void) | undefined;

  const formatListRow = (item: StoredReminder) =>
    `${item.id}|${item.list}|${item.title}|${item.completed}|${item.notes}|${item.remindAtIso}`;

  const runAppleScript = vi.fn(async (lines: string[]): Promise<string> => {
    const script = lines.join('\n');
    scripts.push(script);

    if (script.includes('repeat with reminderList in every list')) {
      return 'Work\nReminders';
    }
    if (script.includes('make new reminder')) {
      if (!onCreate) throw new Error('onCreate handler not configured');
      return onCreate(script);
    }
    if (script.includes('reminderIds')) {
      return store.map(formatListRow).join('\n');
    }

    throw new Error(`Unexpected fake AppleScript: ${script}`);
  });

  return {
    scripts,
    store,
    getLanguage: () => language,
    setLanguage: (next: 'zh' | 'en') => { language = next; },
    setOnCreate: (fn: ((script: string) => Promise<string>) | undefined) => { onCreate = fn; },
    setPendingLateCommit: (fn: (() => void) | undefined) => { pendingLateCommit = fn; },
    flushLateCommit: () => {
      const fn = pendingLateCommit;
      pendingLateCommit = undefined;
      fn?.();
    },
    runAppleScript,
  };
});

vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: state.getLanguage() } }),
  }),
}));

vi.mock('../../../../../src/host/connectors/native/osascript', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/connectors/native/osascript')>();
  return { ...actual, runAppleScript: state.runAppleScript };
});

vi.mock('../../../../../src/host/connectors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/connectors')>();
  const registry = new actual.ConnectorRegistry('darwin');
  registry.configure(['reminders']);
  return { ...actual, getConnectorRegistry: () => registry };
});

import { getConnectorRegistry } from '../../../../../src/host/connectors';
import { remindersCreateModule } from '../../../../../src/host/tools/modules/connectors/remindersCreate';

const allowAll: CanUseToolFn = async () => ({ allow: true });

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(): ToolContext {
  return {
    sessionId: 'real-connector-test',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => undefined,
  } as ToolContext;
}

function makeTimeoutError(): Error & { killed: true; signal: 'SIGTERM' } {
  return Object.assign(
    new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
    { killed: true as const, signal: 'SIGTERM' as const },
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoLocal(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

async function runCreate(args: Record<string, unknown>) {
  const handler = await remindersCreateModule.createHandler();
  return handler.execute(args, makeCtx(), allowAll);
}

const REMIND_AT_MS = new Date(2027, 2, 15, 9, 30, 0).getTime();
const REMIND_AT_ISO = toIsoLocal(REMIND_AT_MS);
const BASE_ARGS = {
  title: 'Submit Q1 report',
  notes: 'attach budget sheet',
  remind_at_ms: REMIND_AT_MS,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 2, 14, 9, 0, 0));
  state.scripts.length = 0;
  state.store.length = 0;
  state.setLanguage('zh');
  state.setOnCreate(undefined);
  state.setPendingLateCommit(undefined);
  state.runAppleScript.mockClear();
  getConnectorRegistry().configure(['reminders']);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('remindersCreateModule with real remindersConnector', () => {
  it('sets name, body, and remind me date atomically in make new reminder with properties', async () => {
    state.setOnCreate(async (script) => {
      expect(script).toContain(
        'set newReminder to make new reminder with properties {name:"Submit Q1 report", body:"attach budget sheet", remind me date:remindDate}',
      );
      expect(script).toContain('if storedBody is missing value or (storedBody as text) is ""');
      expect(script).toContain('if rawRemindDate is missing value then');
      state.store.push({
        id: 'r-atomic',
        list: 'Work',
        title: BASE_ARGS.title,
        completed: false,
        notes: BASE_ARGS.notes,
        remindAtIso: REMIND_AT_ISO,
      });
      return `r-atomic|Work|${BASE_ARGS.title}|false|${REMIND_AT_ISO}`;
    });

    const result = await runCreate({ ...BASE_ARGS, list: 'Work' });
    expect(result.ok).toBe(true);
    // Named list invokes listReminderLists (1) + create_reminder (1)
    expect(state.runAppleScript).toHaveBeenCalledTimes(2);
    expect(state.store).toHaveLength(1);
  });

  it('reconciles a complete reminder after create times out with only two script spawns', async () => {
    state.setOnCreate(async (script) => {
      expect(script).toContain('make new reminder with properties {name:"Submit Q1 report", body:"attach budget sheet", remind me date:remindDate}');
      state.store.push({
        id: 'r-complete',
        list: 'Reminders',
        title: BASE_ARGS.title,
        completed: false,
        notes: BASE_ARGS.notes,
        remindAtIso: REMIND_AT_ISO,
      });
      throw makeTimeoutError();
    });

    const result = await runCreate(BASE_ARGS);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('Submit Q1 report');
      expect(result.output).toMatch(/already exists|not created again/i);
      expect(result.meta).toMatchObject({ id: 'r-complete', remindAtMs: REMIND_AT_MS });
    }
    // Default list: create_reminder (1) + reconcile list_reminders (1)
    expect(state.runAppleScript).toHaveBeenCalledTimes(2);
    expect(state.store).toHaveLength(1);
  });

  it.each([
    ['zh', '创建结果未完全确认', '缺少提醒时间', '缺少备注', '不要重复创建或直接重试', '创建提醒未确认：Submit Q1 report', '创建提醒失败'],
    ['en', 'Creation could not be fully confirmed', 'missing reminder time', 'missing notes', 'do not retry or create a duplicate', 'Reminder creation unconfirmed: Submit Q1 report', 'Could not create reminder'],
  ] as const)('reports a title-only partial reminder after timeout in %s without saying Nothing was created', async (locale, heading, missingTime, missingNotes, noRetry, expectedReceiptName, forbiddenFailurePrefix) => {
    state.setLanguage(locale);
    state.setOnCreate(async () => {
      // Simulate mid-script interruption leaving only a title-only reminder
      state.store.push({
        id: 'r-title-only',
        list: 'Reminders',
        title: BASE_ARGS.title,
        completed: false,
        notes: '',
        remindAtIso: '',
      });
      throw makeTimeoutError();
    });

    const result = await runCreate(BASE_ARGS);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain('Nothing was created');
      expect(result.error).not.toMatch(/at most retry reminders_create once/i);
      expect(result.error).not.toMatch(/Please try again later|请稍后重试/i);
      expect(result.error).toContain(heading);
      expect(result.error).toContain(missingTime);
      expect(result.error).toContain(missingNotes);
      expect(result.error).toContain(noRetry);
      expect(result.userMessage).toContain(heading);
      expect(result.userMessage).toContain(noRetry);
      const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
      expect(artifact?.name).toBe(expectedReceiptName);
      expect(artifact?.name).not.toContain(forbiddenFailurePrefix);
      expect(artifact?.preview).toContain(expectedReceiptName);
      expect(artifact?.preview).toContain(heading);
      expect(artifact?.preview).toContain('Reminders');
      expect(artifact?.preview).toContain(BASE_ARGS.title);
      expect(artifact?.preview).toContain(missingTime);
      expect(artifact?.preview).toContain(missingNotes);
      expect(artifact?.preview).toContain(noRetry);
      expect(artifact?.preview).not.toContain(forbiddenFailurePrefix);
      expect(artifact?.preview).not.toContain('Nothing was created');
      if (locale === 'en') {
        expect(result.error).not.toMatch(/\p{Script=Han}/u);
        expect(result.userMessage).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.name).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.preview).not.toMatch(/\p{Script=Han}/u);
      }
    }
    expect(state.runAppleScript).toHaveBeenCalledTimes(2);
    expect(state.store).toHaveLength(1);
  });

  it.each([
    ['zh', '创建结果尚不确定', '写入可能稍后才生效', '不要盲目重试', '创建提醒结果不确定：Submit Q1 report', '创建提醒失败'],
    ['en', 'Creation outcome is uncertain', 'may still finish late', 'do not retry blindly', 'Reminder creation uncertain: Submit Q1 report', 'Could not create reminder'],
  ] as const)('reports uncertain outcome on empty post-timeout list in %s and late commit yields one reminder', async (locale, heading, lateHint, noRetry, expectedReceiptName, forbiddenFailurePrefix) => {
    state.setLanguage(locale);
    state.setOnCreate(async () => {
      // Write has not materialized when the immediate reconcile lookup runs
      state.setPendingLateCommit(() => {
        state.store.push({
          id: 'r-late',
          list: 'Reminders',
          title: BASE_ARGS.title,
          completed: false,
          notes: BASE_ARGS.notes,
          remindAtIso: REMIND_AT_ISO,
        });
      });
      throw makeTimeoutError();
    });

    const result = await runCreate(BASE_ARGS);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain('Nothing was created');
      expect(result.error).not.toMatch(/at most retry reminders_create once/i);
      expect(result.error).not.toMatch(/Please try again later|请稍后重试/i);
      expect(result.error).toContain(heading);
      expect(result.error).toContain(lateHint);
      expect(result.error).toContain(noRetry);
      expect(result.userMessage).toContain(heading);
      expect(result.userMessage).toContain(noRetry);
      const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
      expect(artifact?.name).toBe(expectedReceiptName);
      expect(artifact?.name).not.toContain(forbiddenFailurePrefix);
      expect(artifact?.preview).toContain(expectedReceiptName);
      expect(artifact?.preview).toContain(heading);
      expect(artifact?.preview).toContain(lateHint);
      expect(artifact?.preview).toContain(noRetry);
      expect(artifact?.preview).not.toContain(forbiddenFailurePrefix);
      expect(artifact?.preview).not.toContain('Nothing was created');
      if (locale === 'en') {
        expect(result.error).not.toMatch(/\p{Script=Han}/u);
        expect(result.userMessage).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.name).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.preview).not.toMatch(/\p{Script=Han}/u);
      }
    }
    expect(state.runAppleScript).toHaveBeenCalledTimes(2);
    expect(state.store).toHaveLength(0);

    // Simulate Reminders persisting the timed-out write late; no retry occurred so only one exists
    state.flushLateCommit();
    expect(state.store).toHaveLength(1);
    expect(state.store[0]).toMatchObject({
      id: 'r-late',
      title: BASE_ARGS.title,
      notes: BASE_ARGS.notes,
      remindAtIso: REMIND_AT_ISO,
    });
  });
});
