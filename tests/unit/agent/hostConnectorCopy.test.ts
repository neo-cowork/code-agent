import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmationGate } from '../../../src/host/agent/confirmationGate';
import { toolBatchLabel } from '../../../src/host/agent/toolExecution/parallelStrategy';
import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { CalendarFailure } from '../../../src/host/connectors/native/calendar';
import type { ToolContext } from '../../../src/host/protocol/tools';
import { calendarCreateEventModule } from '../../../src/host/tools/modules/connectors/calendarCreateEvent';
import { calendarDeleteEventModule } from '../../../src/host/tools/modules/connectors/calendarDeleteEvent';
import { calendarUpdateEventModule } from '../../../src/host/tools/modules/connectors/calendarUpdateEvent';
import { formatConnectorTime } from '../../../src/host/tools/modules/connectors/connectorTime';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { cleanToolResultDisplayText } from '../../../src/renderer/utils/toolResultDisplayText';
import type { ToolArtifact } from '../../../src/shared/contract/artifactBlob';
import { toolProgressLabel } from '../../../src/shared/utils/toolProgressLabel';

import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { withConnectorReconnectGuidance } from '../../../src/host/tools/dispatch/connectorReconnectGuidance';
import { calendarModule } from '../../../src/host/tools/modules/connectors/calendar';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import { mailDraftModule } from '../../../src/host/tools/modules/connectors/mailDraft';
import { remindersModule } from '../../../src/host/tools/modules/connectors/reminders';
import { remindersCreateModule } from '../../../src/host/tools/modules/connectors/remindersCreate';
import { remindersUpdateModule } from '../../../src/host/tools/modules/connectors/remindersUpdate';
import { remindersDeleteModule } from '../../../src/host/tools/modules/connectors/remindersDelete';

const execute = vi.fn();
vi.mock('../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    get: () => ({ execute }),
  }),
}));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn() }));

const args = {
  calendar: 'Work',
  title: 'Project Review',
  event_uid: 'opaque-event-42',
  start_ms: 1_700_000_000_000,
  end_ms: 1_700_001_800_000,
  location: 'Meeting Room',
  notes: 'Bring the quarterly report',
};
const event = {
  uid: args.event_uid,
  calendar: args.calendar,
  title: args.title,
  startAtMs: args.start_ms,
  endAtMs: args.end_ms,
  location: args.location,
  notes: args.notes,
};
const ctx: ToolContext = {
  sessionId: 'test-session',
  workingDir: process.cwd(),
  abortSignal: new AbortController().signal,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  emit: vi.fn(),
};

function expectEnglishDisplay(value: unknown): void {
  expect(value).toEqual(expect.any(String));
  expect(value).not.toMatch(/\p{Script=Han}|\buid\b|opaque-event-42|opaque-reminder-42/iu);
}

beforeEach(() => {
  vi.mocked(getHostUiLocale).mockReturnValue('en');
  execute.mockReset().mockResolvedValue({ data: event });
});

describe('host connector copy', () => {
  const approvals = [
    ['mail_send', { to: ['teammate@example.com'], subject: 'Schedule' }, 'Send email: Schedule'],
    ['mail_draft', { to: ['teammate@example.com'] }, 'Create email draft: (no subject)'],
    ['calendar_create_event', args, 'Create calendar event'],
    ['calendar_update_event', args, 'Update calendar event'],
    ['calendar_delete_event', args, 'Delete calendar event'],
    ['reminders_create', { title: 'Follow up', remind_at_ms: args.start_ms }, 'Create reminder'],
    ['reminders_update', { title: 'Follow up', completed: true }, 'Update reminder'],
    ['reminders_delete', { list: 'Work', reminder_id: 'opaque-reminder-42' }, 'Delete reminder'],
  ] as const;

  it.each(approvals)('%s emits English approval and step copy', (tool, params, summary) => {
    const preview = new ConfirmationGate().buildPreview(tool, { ...params });
    expect(preview?.summary).toBe(summary);
    expectEnglishDisplay(preview?.summary);
    expectEnglishDisplay(preview?.diff);
    const locale = getHostUiLocale();
    const progress = toolBatchLabel(tool, 1, false, locale);
    expect(progress).toBe(toolProgressLabel(tool, locale));
    expectEnglishDisplay(progress);
    expect(progress).not.toContain(tool);
  });

  it('uses English for calendar read progress', () => {
    expect(toolBatchLabel('calendar', 1, false, getHostUiLocale())).toBe('Checking Calendar');
  });

  const calendarWrites = [
    [calendarCreateEventModule, 'Calendar event created', 'Could not create calendar event', '已创建日历事件'],
    [calendarUpdateEventModule, 'Calendar event updated', 'Could not update calendar event', '已更新日历事件'],
    [calendarDeleteEventModule, 'Calendar event deleted', 'Could not delete calendar event', '已删除日历事件'],
  ] as const;

  it.each(calendarWrites)('localizes %s receipts while retaining the model identifier', async (tool, heading, failureName) => {
    const handler = await tool.createHandler();
    const result = await handler.execute(args, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.output).toContain(`${heading}:\n- [Work] Project Review\n- uid: ${event.uid}`);
    expect(result.meta?.uid).toBe(event.uid);
    const artifact = result.meta?.artifact as ToolArtifact | undefined;
    expect(artifact).toMatchObject({ name: expect.stringContaining(heading) });
    expectEnglishDisplay(artifact?.name);
    expectEnglishDisplay(artifact?.preview);

    if (tool === calendarCreateEventModule) {
      const preview = result.meta?.previewItem;
      expect(preview).toMatchObject({
        title: args.title,
        subtitle: args.calendar,
        content: {
          text: expect.stringContaining(`Start: ${formatConnectorTime(event.startAtMs)}`),
          summary: expect.any(String),
        },
      });
      expectEnglishDisplay(JSON.stringify(preview));
    }

    const displayed = cleanToolResultDisplayText(tool.schema.name, result.output, en.rendererHumanPipe.toolDetails);
    expect(displayed).toContain('[Work] Project Review');
    expectEnglishDisplay(displayed);

    // Update and delete capture the pre-write event first.
    if (tool !== calendarCreateEventModule) execute.mockResolvedValueOnce({ data: event });
    execute.mockRejectedValueOnce(new CalendarFailure('unavailable'));
    const failure = await handler.execute(args, ctx, async () => ({ allow: true }));
    expect(failure).toMatchObject({
      ok: false,
      code: 'unavailable',
      error: expect.stringContaining('（日历只能在 macOS'),
      userMessage: 'Calendar is available in the Neo desktop app on macOS.',
    });
    const failureArtifact = failure.meta?.artifact as ToolArtifact | undefined;
    expect(failureArtifact).toMatchObject({ name: `${failureName}: Project Review` });
    expectEnglishDisplay(failureArtifact?.name);
    expectEnglishDisplay(failureArtifact?.preview);
  });

  it.each(calendarWrites)('preserves the exact Chinese model output for %s', async (tool, _heading, _failureName, zhHeading) => {
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    const handler = await tool.createHandler();
    const result = await handler.execute(args, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);

    const lines = [`${zhHeading}：`, '- [Work] Project Review', `- uid: ${event.uid}`];
    if (tool !== calendarDeleteEventModule) {
      lines.push(`- 开始：${formatConnectorTime(event.startAtMs)}`, `- 结束：${formatConnectorTime(event.endAtMs)}`, '- 地点：Meeting Room');
    }
    if (tool === calendarCreateEventModule) lines.push('- 备注：Bring the quarterly report');
    expect(result.output).toBe(lines.join('\n'));
    expect(new ConfirmationGate().buildPreview('calendar_create_event', args)?.summary).toBe('创建日历事件');
    expect(toolBatchLabel('calendar_create_event', 1, false, getHostUiLocale())).toBe('正在创建日程');
  });

  it('localizes the fallback for a missing event time', async () => {
    execute.mockResolvedValue({ data: { ...event, startAtMs: null, endAtMs: null } });
    const handler = await calendarCreateEventModule.createHandler();
    const result = await handler.execute(args, ctx, async () => ({ allow: true }));
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('Start: Unknown\n- End: Unknown') });
  });
});

describe('mail, reminders and Calendar read receipts', () => {
  const mail = {
    subject: 'Project Review',
    to: ['teammate@example.com'],
    cc: [],
    bcc: [],
    attachments: [],
    sent: false, deliveryState: 'handed_off',
    saved: true,
  };
  // mail_draft 拒收保留域名收件人（RFC 2606），草稿用真实形态的地址。
  const draft = { ...mail, to: ['teammate@acme.com'] };
  const reminder = {
    id: 'opaque-reminder-42',
    title: 'Project Review',
    list: 'Work',
    completed: false,
    remindAtMs: null,
  };
  const reminderArgs = { title: reminder.title, list: reminder.list, reminder_id: reminder.id };
  const writes = [
    [mailSendModule, mail, mail, 'Handed to the Mail app, not yet confirmed as sent', '已交给「邮件」应用，尚未确认发出：Project Review\nTo: teammate@example.com\n请告诉用户：「已交给邮件应用，尚未确认发出。请在应用里查看发件箱和已发送。」不要声称邮件已发出，不要自行查邮箱或重发。'],
    [mailDraftModule, draft, draft, 'Email draft created', '已创建邮件草稿：Project Review\nTo: teammate@acme.com\n状态：已保存到草稿'],
    [remindersCreateModule, reminderArgs, reminder, 'Reminder created', '已创建提醒：\n- [Work] Project Review\n提醒时间：未设置'],
    [remindersUpdateModule, reminderArgs, reminder, 'Reminder updated', '已更新提醒：\n- #opaque-reminder-42 [Work] Project Review'],
    [remindersDeleteModule, reminderArgs, reminder, 'Reminder deleted', '已删除提醒：\n- #opaque-reminder-42 [Work] Project Review'],
  ] as const;

  it.each(writes)('localizes %s and preserves the Chinese model output', async (tool, input, data, english, chinese) => {
    execute.mockResolvedValue({ data });
    const handler = await tool.createHandler();
    const allow = async () => ({ allow: true as const });
    const result = await handler.execute(input, ctx, allow);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.output).toContain(english);
    const shown = cleanToolResultDisplayText(tool.schema.name, result.output, en.rendererHumanPipe.toolDetails);
    expectEnglishDisplay(shown);
    const artifact = result.meta?.artifact as ToolArtifact | undefined;
    expectEnglishDisplay(artifact?.name);
    expectEnglishDisplay(artifact?.preview);
    if (tool === mailDraftModule || tool === remindersCreateModule) {
      expect(result.meta?.previewItem).toBeDefined();
      expectEnglishDisplay(JSON.stringify(result.meta?.previewItem));
    }

    execute.mockImplementation(async (action) => {
      if (action === 'get_reminder') return { data };
      throw new Error('内部诊断 uid: opaque-reminder-42');
    });
    const failure = await handler.execute(input, ctx, allow);
    const failedArtifact = failure.meta?.artifact as ToolArtifact | undefined;
    expect(failure.ok).toBe(false);
    if (failure.ok) throw new Error('Expected a write failure');
    expectEnglishDisplay(failure.userMessage);
    expectEnglishDisplay(failedArtifact?.name);
    expectEnglishDisplay(failedArtifact?.preview);
    expect(failure.error).toContain('内部诊断 uid: opaque-reminder-42');

    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    execute.mockResolvedValue({ data });
    expect(await handler.execute(input, ctx, allow)).toMatchObject({ ok: true, output: chinese });
  });

  it('reports an existing reminder when a timed-out create is reconciled', async () => {
    const handler = await remindersCreateModule.createHandler();
    const run = () => {
      execute.mockRejectedValueOnce(Object.assign(new Error('Write timed out'), { code: 'ETIMEDOUT' }));
      execute.mockResolvedValueOnce({ data: [reminder] });
      return handler.execute(reminderArgs, ctx, async () => ({ allow: true }));
    };
    const result = await run();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const shown = cleanToolResultDisplayText('reminders_create', result.output, en.rendererHumanPipe.toolDetails);
    const artifact = result.meta?.artifact as ToolArtifact | undefined;
    const note = 'A second copy was not created.';
    expectEnglishDisplay(shown);
    expect(shown).toContain('Reminder already exists');
    expect(shown).toContain(note);
    expect(artifact?.name).toBe('Reminder already exists: Project Review');
    expect(artifact?.preview).toContain(note);
    expect(JSON.stringify(result.meta?.previewItem)).toContain(note);
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    expect(await run()).toMatchObject({
      ok: true,
      output: '已创建提醒：\n- [Work] Project Review\n提醒时间：未设置\n'
        + 'Note: the create command reported an error, but the reminder already exists in Reminders and was not created again.',
    });
  });

  it.each([
    ['English request', 'en'],
    ['Chinese request', 'zh'],
    ['no request words (UI fallback)', undefined],
  ] as const)('uses %s for disconnected Calendar guidance with Chinese UI', async (_, requestLanguage) => {
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    try {
      const registry = getProtocolRegistry();
      if (!registry.has(calendarSchema.name)) {
        registry.register(calendarSchema, async () => calendarModule);
      }
      execute.mockResolvedValue({ data: { connected: false, unavailable: true, capabilities: [] } });
      const result = await getToolResolver().execute('calendar', { action: 'get_status' }, {
        workingDirectory: process.cwd(),
        requestPermission: async () => true,
        ...(requestLanguage ? { requestLanguage } : {}),
      });
      const chinese = '日历还没有连接，所以这次看不到你的日程，请在能力中心 > 连接器打开后再试。';
      expect(result.success).toBe(true);
      expect(result.output).toBe(chinese);
      expect(result.metadata?.artifact).toMatchObject({ preview: chinese, contentLength: chinese.length });
      const guidance = result.metadata?.modelGuidance;
      expect(result.metadata?.modelGuidanceReplacesOutput).toBe(true);
      expect(guidance).toContain('never state that there are no events');
      if (requestLanguage === 'en') {
        expect(guidance).toContain('“Calendar is disconnected, so I cannot see your events until you connect it in Capability Hub > Connectors.”');
        expect(guidance).not.toMatch(/\p{Script=Han}/u);
      } else {
        expect(guidance).toContain(chinese);
      }
    } finally {
      platform.mockRestore();
    }
  });

  it('localizes disconnected Calendar status through the dispatch guidance', async () => {
    execute.mockResolvedValue({ data: { connected: false, capabilities: [] } });
    const handler = await calendarModule.createHandler();
    const result = await handler.execute({ action: 'get_status' }, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expectEnglishDisplay(result.output);
    const dispatched = withConnectorReconnectGuidance('calendar', result);
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) throw new Error(dispatched.error);

    expectEnglishDisplay(dispatched.output);
    const artifact = dispatched.meta?.artifact as ToolArtifact | undefined;
    const shown = cleanToolResultDisplayText('calendar', dispatched.output, en.rendererHumanPipe.toolDetails);
    expect(shown).toBe('I could not retrieve the data. Reconnect in Capability Hub > Connectors and try again.');
    expect(artifact?.preview).toBe(shown);
    expect(cleanToolResultDisplayText('calendar', String(dispatched.meta?.modelGuidance), en.rendererHumanPipe.toolDetails))
      .toBe('I could not retrieve the data. Reconnect in Capability Hub > Connectors and try again.');
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    const zhResult = withConnectorReconnectGuidance('calendar', result);
    expect(zhResult.ok).toBe(true);
    if (!zhResult.ok) throw new Error(zhResult.error);
    expect(zhResult.output).toBe('这次还没读到所需数据，请在能力中心 > 连接器重新连接后再试。');
    expect(zhResult.output).not.toMatch(/[a-z]/i);
    expect((zhResult.meta?.artifact as ToolArtifact | undefined)?.preview).toBe(zhResult.output);
  });

  it.each([
    ['en', 'calendar_denied', 'System Settings > Privacy & Security > Calendars'],
    ['zh', 'calendar_denied', '系统设置 > 隐私与安全性 > 日历'],
    ['en', 'calendar_desktop_only', 'desktop app'],
    ['zh', 'calendar_desktop_only', '桌面应用'],
    ['en', 'platform_unsupported', 'Mac'],
    ['en', 'calendar_write_only', 'Full Access'],
    ['en', 'calendar_undecided', 'System Settings > Privacy & Security > Calendars'],
    ['en', 'calendar_restricted', 'restricted by the system'],
  ] as const)('keeps specific %s Calendar status for %s through dispatch', async (locale, detailCode, expected) => {
    vi.mocked(getHostUiLocale).mockReturnValue(locale);
    execute.mockResolvedValue({ data: { connected: false, readiness: 'unchecked', detailCode, capabilities: [] } });
    const handler = await calendarModule.createHandler();
    const result = withConnectorReconnectGuidance('calendar', await handler.execute({ action: 'get_status' }, ctx, async () => ({ allow: true })));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);

    const displayCopy = (locale === 'en' ? en : zh).rendererHumanPipe.toolDetails;
    const shown = cleanToolResultDisplayText('calendar', result.output, displayCopy);
    expect(shown).toContain(expected);
    expect(shown).not.toMatch(/Reconnect in Capability Hub|在能力中心 > 连接器重新连接|runtime|Tell the user|Do not quote/i);
    expect((result.meta?.artifact as ToolArtifact | undefined)?.preview).toBe(shown);
    expect(result.meta?.modelGuidance).not.toMatch(/complete user-facing answer/i);
  });

  const reads = [
    [calendarModule, { action: 'list_calendars' }, ['Work'], 'Available calendars (1)', '可用日历 (1)：\n- Work'],
    [calendarModule, { action: 'list_events', from_ms: args.start_ms, to_ms: args.end_ms }, [event], 'Calendar events (1)', `日历事件 (1)：\n- [Work] Project Review\n  ${formatConnectorTime(event.startAtMs, undefined, 'zh')} -> ${formatConnectorTime(event.endAtMs, undefined, 'zh')} | Meeting Room\n  uid: opaque-event-42`],
    [remindersModule, { action: 'list_lists' }, ['Work'], 'Available reminder lists (1)', '可用提醒列表 (1)：\n- Work'],
    [remindersModule, { action: 'list_reminders' }, [reminder], 'Reminders (1)', '提醒事项 (1)：\n- #opaque-reminder-42 [Work] Project Review | 无提醒时间'],
  ] as const;

  it.each(reads)('localizes %s %j and removes display-only identifiers', async (tool, input, data, english, chinese) => {
    execute.mockResolvedValue({ data });
    const handler = await tool.createHandler();
    const allow = async () => ({ allow: true as const });
    const result = await handler.execute(input, ctx, allow);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.output).toContain(english);
    expect(result.output).not.toMatch(/\p{Script=Han}/u);
    expectEnglishDisplay(cleanToolResultDisplayText(tool.schema.name, result.output, en.rendererHumanPipe.toolDetails));
    const artifact = result.meta?.artifact as ToolArtifact | undefined;
    expectEnglishDisplay(artifact?.name);
    expectEnglishDisplay(artifact?.preview);

    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(args.start_ms);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = `现在：${formatConnectorTime(args.start_ms)}；时区：${zone}。以下时间均按该时区显示。`;
      const expected = 'Work' === data[0] ? chinese : `${now}\n${chinese}`;
      expect(await handler.execute(input, ctx, allow)).toMatchObject({ ok: true, output: expected });
    } finally {
      vi.useRealTimers();
    }
  });
});
