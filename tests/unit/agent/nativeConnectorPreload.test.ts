import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  remindersDataStatus: 3,
  warn: vi.fn(),
  enabledNative: [] as string[],
  runAppleScript: vi.fn(async () => 'Work\nPersonal'),
}));
const { fake } = await vi.hoisted(async () => ({ fake: (await import('../connectors/fakeCalendarBridge')).createFakeCalendarBridge() }));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<object>()),
  resolveShellBridgeClientFromEnv: () => ({
    async post<T>(path: string, body?: Record<string, unknown>): Promise<T> {
      if (path === '/v1/passive/automation'
        && (body?.targetBundleId === AUTOMATION_BUNDLE_IDS.mail
          || body?.targetBundleId === AUTOMATION_BUNDLE_IDS.reminders)) {
        return { code: 0 } as T;
      }
      if (path === '/v1/passive/reminders') return { status: mocks.remindersDataStatus } as T;
      return fake.client.post<T>(path, body);
    },
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() }),
  logger: { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ connectors: { enabledNative: mocks.enabledNative } }) }),
}));

// 只在 osascript / 原生桥边界替身：连接器对象、registry、tool-search 都是真实的。
vi.mock('../../../src/host/connectors/native/osascript', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors/native/osascript')>(),
  runAppleScript: mocks.runAppleScript,
  escapeAppleScriptString: (value: string) => value,
  parseAppleScriptDate: () => null,
  buildAppleScriptDateVar: () => [],
  sharedAppleScriptHandlers: () => [],
}));

import {
  getDeferredToolsToPreloadForTurn,
  preloadDeferredToolsForTurn,
} from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getNativeConnectorToolNamesForIntent } from '../../../src/host/connectors/nativeConnectorIntent';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { AwaitingAutomationPermission } from '../../../src/host/connectors/native/appleScriptFailure';
import { resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { resetToolSearchService } from '../../../src/host/services/toolSearch';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolModule } from '../../../src/host/protocol/tools';
import { remindersCreateSchema } from '../../../src/host/tools/modules/connectors/remindersCreate.schema';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { calendarCreateEventSchema } from '../../../src/host/tools/modules/connectors/calendarCreateEvent.schema';
import { AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';

const ALL = ['reminders', 'mail', 'calendar'];
const PROMPT = '帮我加一个明天的提醒，再起草一封邮件草稿，再建一个日历日程';

function turn(content: string, toolScope?: { allowedConnectorIds?: string[] }) {
  return {
    enableToolDeferredLoading: true,
    executionIntent: undefined,
    messages: [{ id: 'm1', role: 'user' as const, content, timestamp: 1 }],
    turn: TurnState.forTest(),
    toolScope,
  };
}

function enable(ids: string[]): void {
  mocks.enabledNative = ids;
  getConnectorRegistry().configure(ids);
}

const darwin = process.platform === 'darwin';

describe.skipIf(!darwin)('native connector preload from enabledNative', () => {
  beforeEach(() => {
    mocks.warn.mockClear();
    fake.reset();
    resetCalendarConnectorReadiness();
    resetProtocolRegistry();
    for (const schema of [remindersCreateSchema, mailDraftSchema, calendarCreateEventSchema]) {
      const module: ToolModule = {
        schema,
        createHandler: () => ({ schema, async execute() { return { ok: true, output: null }; } }),
      };
      getProtocolRegistry().register(schema, async () => module);
    }
    resetToolSearchService();
    enable([]);
  });

  it('exposes both read tools for an inbox reminder with neither connector enabled', () => {
    expect(getNativeConnectorToolNamesForIntent({ userText: '163 收件箱里那封提醒' }))
      .toEqual(['reminders', 'mail']);
  });

  it.each([
    '看下收件箱', '发件箱里那封', '看看信箱', 'check my inbox',
    'check both inboxes', 'check my mailbox', 'check both mailboxes',
    '看看我的邮件', '163 邮箱', '保存草稿',
  ])('exposes the mail read tool for %s', (userText) => {
    expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual(['mail']);
  });

  it.each(['express', 'notes.md', 'inboxer', 'mailboxing', '整理一下这个 express 项目'])(
    'does not expose the mail tool for %s',
    (userText) => {
      expect(getNativeConnectorToolNamesForIntent({ userText })).not.toContain('mail');
    },
  );

  it('routes a personal relative-day agenda question to calendar reads only', async () => {
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    enable(ALL);
    const prompt = '大后天我有什么安排？';
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toEqual(['calendar']);
    expect(getTextForegroundToolNamesForPrompt(prompt)).toContain('calendar');
    expect(getNativeConnectorToolNamesForIntent({
      userText: prompt, signals: { newTopic: true, mail: true, calendar: true },
    })).toEqual(['calendar']);
    expect(getNativeConnectorToolNamesForIntent({ userText: prompt, signals: { calendar: false } })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({ userText: '我后天有哪些安排？' })).toEqual(['calendar']);
    expect(getNativeConnectorToolNamesForIntent({ userText: prompt, allowedConnectorIds: ['mail'] })).toEqual([]);
    for (const userText of ['大后天项目有什么安排？', '帮我安排大后天的工作', '总结文档里大后天我有什么安排？']) {
      expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual([]);
    }
  });

  it('enabled + ready: write tools are preloaded without a composer selection', async () => {
    enable(ALL);
    for (const id of ALL) {
      const result = await getConnectorRegistry().get(id)!.execute('probe_access', {});
      expect(result.data).toMatchObject({ readiness: 'ready' });
    }

    const names = getDeferredToolsToPreloadForTurn(turn(PROMPT));
    expect(names).toEqual(expect.arrayContaining(['reminders_create', 'mail_draft', 'calendar_create_event']));
    expect(mocks.warn).not.toHaveBeenCalled();

    const loaded = preloadDeferredToolsForTurn(turn(PROMPT));
    expect(loaded).toEqual(expect.arrayContaining(['reminders_create', 'mail_draft', 'calendar_create_event']));
  });

  const WRITE_TOOLS = ['reminders_create', 'mail_draft', 'calendar_create_event'];
  const warnReasons = () => mocks.warn.mock.calls.map((call) => String(call[0]));

  it('enabled + unchecked (post-restart): write tools are still preloaded, no warn', () => {
    enable(ALL);
    for (const id of ALL) expect(getConnectorRegistry().get(id)!.getCachedStatus!().readiness).toBe('unchecked');

    expect(getDeferredToolsToPreloadForTurn(turn(PROMPT))).toEqual(expect.arrayContaining(WRITE_TOOLS));
    expect(preloadDeferredToolsForTurn(turn(PROMPT))).toEqual(expect.arrayContaining(WRITE_TOOLS));
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('enabled + failed probe: reminders/mail not preloaded (readiness-failed); unauthorized calendar keeps its tools', async () => {
    enable(ALL);
    mocks.runAppleScript.mockRejectedValueOnce(new Error('not authorized'));
    await expect(getConnectorRegistry().get('reminders')!.execute('probe_access', {})).rejects.toThrow();
    mocks.runAppleScript.mockRejectedValueOnce(new Error('not authorized'));
    await expect(getConnectorRegistry().get('mail')!.execute('probe_access', {})).rejects.toThrow();
    // 日历未授权不算「坏了」：保持 unchecked、工具照常预载，调用时出授权卡（#3483）
    fake.state.status = 2;
    await getConnectorRegistry().get('calendar')!.execute('probe_access', {});
    for (const id of ['reminders', 'mail']) expect(getConnectorRegistry().get(id)!.getCachedStatus!().readiness).toBe('failed');
    expect(getConnectorRegistry().get('calendar')!.getCachedStatus!().readiness).toBe('unchecked');

    const names = getDeferredToolsToPreloadForTurn(turn(PROMPT));
    expect(names).toHaveLength(4);
    expect(names).toEqual(expect.arrayContaining([
      'calendar', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event',
    ]));
    expect(names).toContain('calendar_create_event');
    expect(names).not.toContain('reminders_create');
    expect(names).not.toContain('mail_draft');
    expect(warnReasons().filter((w) => w.includes('reason: readiness-failed'))).toHaveLength(2);
  });

  it.each([
    ['reminders', 'reminders_create', '明天早上九点提醒我发送周报'],
    ['mail', 'mail_draft', '帮我起草一封邮件'],
  ])('allows a repeated write while %s is awaiting permission', async (id, write, prompt) => {
    enable([id]);
    const connector = getConnectorRegistry().get(id)!;
    const waiting = new AwaitingAutomationPermission();
    mocks.runAppleScript.mockRejectedValueOnce(waiting);
    await expect(connector.execute('probe_access', {})).rejects.toBe(waiting);
    const expected = { readiness: 'failed', detailCode: 'awaiting_permission' };
    expect(connector.getCachedStatus?.()).toMatchObject(expected);

    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { isToolDeniedByRunPolicy } = await import('../../../src/host/tools/runToolPolicy');
    function expectRetryAllowed() {
      expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toContain(write);
      const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
      expect(allowedToolNames).toContain(write);
      expect(isToolDeniedByRunPolicy({ allowedToolNames }, write)).toBe(false);
    }
    expectRetryAllowed();

    if (id === 'reminders') {
      // Automation is granted, but the separate Reminders data question is still open.
      mocks.remindersDataStatus = 0;
      try {
        expect(await connector.getStatus()).toMatchObject(expected);
        expect(connector.getCachedStatus?.()).toMatchObject(expected);
        expectRetryAllowed();
      } finally {
        mocks.remindersDataStatus = 3;
      }
    }
  });

  it('keeps only the Mail read tool after a script timeout with automation granted', async () => {
    enable(['mail']);
    const connector = getConnectorRegistry().get('mail')!;
    const timeout = Object.assign(new Error('Command failed: osascript'), { code: 'ETIMEDOUT' });
    mocks.runAppleScript.mockRejectedValueOnce(timeout);
    await expect(connector.execute('probe_access', {})).rejects.toBe(timeout);
    expect(connector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', detailCode: 'timeout' });

    const prompt = '帮我起草一封邮件';
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toEqual(['mail']);
    const foreground = getTextForegroundToolNamesForPrompt(prompt);
    expect(foreground).toContain('mail');
    expect(foreground).not.toContain('mail_draft');
    expect(foreground).not.toContain('mail_send');
  });

  it.each(['probe_access', 'list_reminders'])('keeps the Reminders read on the next turn after -1743 from %s', async (action) => {
    enable(['reminders']);
    const connector = getConnectorRegistry().get('reminders')!;
    if (action === 'list_reminders') await connector.execute('probe_access', {});
    const prompt = 'what reminders do I have today';
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { isToolDeniedByRunPolicy } = await import('../../../src/host/tools/runToolPolicy');
    expect(getTextForegroundToolNamesForPrompt(prompt)).toContain('reminders_create');

    const denied = Object.assign(new Error('Command failed: osascript'), {
      stderr: 'Not authorized to send Apple events to Reminders. (-1743)',
    });
    mocks.runAppleScript.mockRejectedValueOnce(denied);
    await expect(connector.execute(action, {})).rejects.toBe(denied);
    expect(connector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', errorCode: 'not_authorized' });

    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
    expect(isToolDeniedByRunPolicy({ allowedToolNames }, 'reminders')).toBe(false);
    expect(isToolDeniedByRunPolicy({ allowedToolNames }, 'reminders_create')).toBe(true);
    expect(isToolDeniedByRunPolicy({ allowedToolNames, deniedToolNames: ['reminders'] }, 'reminders')).toBe(true);
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toContain('reminders');
    expect(getTextForegroundToolNamesForPrompt(prompt, ['calendar'])).not.toContain('reminders');
  });

  it('keeps the Mail read tool on the next turn after -1743 so get_status can refresh post-grant readiness', async () => {
    enable(['mail']);
    const connector = getConnectorRegistry().get('mail')!;
    const prompt = '帮我确认一下邮件现在的连接状态，然后查一下报销单据邮箱';
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { isToolDeniedByRunPolicy } = await import('../../../src/host/tools/runToolPolicy');

    const denied = Object.assign(new Error('Command failed: osascript'), {
      stderr: 'Not authorized to send Apple events to Mail. (-1743)',
    });
    mocks.runAppleScript.mockRejectedValueOnce(denied);
    await expect(connector.execute('probe_access', {})).rejects.toBe(denied);
    expect(connector.getCachedStatus?.()).toMatchObject({
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });

    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
    expect(isToolDeniedByRunPolicy({ allowedToolNames }, 'mail')).toBe(false);
    expect(isToolDeniedByRunPolicy({ allowedToolNames }, 'mail_draft')).toBe(true);
    expect(isToolDeniedByRunPolicy({ allowedToolNames }, 'mail_send')).toBe(true);
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toContain('mail');
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).not.toContain('mail_send');
  });

  it('enabled but platform unavailable: not preloaded, warns readiness-unavailable', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      enable([]);
      enable(ALL);
      for (const id of ALL) expect(getConnectorRegistry().get(id)!.getCachedStatus!().readiness).toBe('unavailable');

      expect(getDeferredToolsToPreloadForTurn(turn(PROMPT))).toEqual([]);
      expect(warnReasons().filter((w) => w.includes('reason: readiness-unavailable'))).toHaveLength(3);
    } finally {
      Object.defineProperty(process, 'platform', original);
      enable([]);
    }
  });

  it('enabled in config but absent from the registry: exposes only the read tool, warns with not-registered', () => {
    mocks.enabledNative = ['reminders'];
    getConnectorRegistry().configure([]);

    expect(getDeferredToolsToPreloadForTurn(turn('加个提醒'))).toEqual(['reminders']);
    const warns = mocks.warn.mock.calls.map((call) => String(call[0]));
    expect(warns.some((w) => w.includes('reason: not-registered') && w.includes('read tool'))).toBe(true);
  });

  it('registry configured after the first turn: the next turn gets all three connectors write tools', () => {
    mocks.enabledNative = ALL;
    getConnectorRegistry().configure([]);

    expect(getDeferredToolsToPreloadForTurn(turn(PROMPT)).sort()).toEqual(['calendar', 'mail', 'reminders']);
    expect(warnReasons().filter((w) => w.includes('reason: not-registered'))).toHaveLength(3);

    getConnectorRegistry().configure(ALL);
    mocks.warn.mockClear();

    const names = getDeferredToolsToPreloadForTurn(turn(PROMPT));
    expect(names).toEqual(expect.arrayContaining(WRITE_TOOLS));
    expect(preloadDeferredToolsForTurn(turn(PROMPT))).toEqual(expect.arrayContaining(WRITE_TOOLS));
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('not enabled: only the read tool of each matched connector is preloaded, warns not-enabled', () => {
    enable([]);

    const names = getDeferredToolsToPreloadForTurn(turn(PROMPT));
    expect(names.sort()).toEqual(['calendar', 'mail', 'reminders']);
    for (const w of WRITE_TOOLS) expect(names).not.toContain(w);
    expect(warnReasons().filter((w) => w.includes('reason: not-enabled'))).toHaveLength(3);
  });

  it('calendar off + schedule question: calendar read tool reaches both consumers, tool returns the not-connected text', async () => {
    enable([]);
    const prompt = '我今天有什么日程';
    expect(getDeferredToolsToPreloadForTurn(turn(prompt))).toEqual(['calendar']);

    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const foreground = getTextForegroundToolNamesForPrompt(prompt);
    expect(foreground).toContain('calendar');
    expect(foreground).not.toContain('calendar_create_event');
    expect(getTextForegroundToolNamesForPrompt("what's on my calendar today?")).toContain('calendar');

    // 真实 registry 为空 → 真实 calendar 工具走 NOT_INITIALIZED。
    const { calendarModule } = await import('../../../src/host/tools/modules/connectors/calendar');
    const handler = await calendarModule.createHandler();
    const ctx = {
      sessionId: 's', workingDir: process.cwd(), abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: () => undefined,
    } as never;
    const result = await handler.execute({ action: 'list_events' }, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('NOT_INITIALIZED');
      expect(result.error).toContain('Calendar is not connected');
      expect(result.error).toContain('never state that there are no events');
      expect(result.error).toContain('能力中心 > 连接器');
      expect(result.error).not.toContain('设置 > 连接器');
    }
  });

  it('not enabled + composer selected another connector: calendar read tool is not added', () => {
    enable([]);
    expect(getDeferredToolsToPreloadForTurn(turn('我今天有什么日程', { allowedConnectorIds: ['feishu'] }))).not.toContain('calendar');
  });

  it('enabled + ready but the prompt has no reminder/mail/calendar wording: not preloaded', async () => {
    enable(ALL);
    for (const id of ALL) await getConnectorRegistry().get(id)!.execute('probe_access', {});

    expect(getDeferredToolsToPreloadForTurn(turn('帮我重构这个函数'))).toEqual([]);
  });

  it('respects an explicit composer selection of a different connector', async () => {
    enable(ALL);
    for (const id of ALL) await getConnectorRegistry().get(id)!.execute('probe_access', {});

    const names = getDeferredToolsToPreloadForTurn(turn(PROMPT, { allowedConnectorIds: ['feishu'] }));
    expect(names).not.toContain('reminders_create');
  });

  // N-FG-CONNECTOR-TOOLS：文字前台 allowlist 的连接器扩展必须复用本文件的判据真源
  // （connectors/nativeConnectorIntent.ts），不许长出第二份正则副本。两侧输出对不上
  // 即红——「修了预载漏了前台」或反之的复发形态。
  it('文字前台 allowlist 与 deferred 预载共用同一意图判据（单一真源）', async () => {
    enable(ALL);
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { getNativeConnectorToolNamesForIntent } = await import('../../../src/host/connectors/nativeConnectorIntent');
    const { getTextForegroundToolNames } = await import('../../../src/host/tools/protocolRegistry');

    const prompts = [
      PROMPT,
      '加个提醒',
      '给 a@b.c 发封邮件说会议改期',
      '解释一下这个仓库',
      '帮我看看今天有什么安排',
    ];
    for (const prompt of prompts) {
      const intentNames = getNativeConnectorToolNamesForIntent({ userText: prompt });
      const foreground = getTextForegroundToolNamesForPrompt(prompt);
      for (const name of intentNames) {
        expect(foreground).toContain(name);
      }
      if (intentNames.length === 0) {
        expect(foreground).toEqual(getTextForegroundToolNames());
      }
    }
  });
});
