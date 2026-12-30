// 真机第三轮：create 回的 uid 模型拿不到 → 照别的日程拼了假 uid；删除走了红色通用卡、删了收不回。
// 这里用真工具模块 + 真日历连接器 + 假原生桥（照 Rust 路由行为），锁住：
//   ① create 输出里的 uid 原样可用于 update / delete，list 给的是同一种形式；
//   ② 删除批准时卡片拿到的是要删那条的标题/时间/日历，删除请求本身不带这些；
//   ③ 删后「撤销」按会话 + 工具调用 id 用宿主自存的快照重建，重复点击不会建两条。
// Evidence class: hermetic-protocol.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';
import type { Message } from '../../../../../src/shared/contract';

const { fake } = await vi.hoisted(async () => ({ fake: (await import('../../../connectors/fakeCalendarBridge')).createFakeCalendarBridge() }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<object>()), resolveShellBridgeClientFromEnv: () => fake.client,
}));
vi.mock('../../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn() }));
const store = vi.hoisted(() => ({ messages: [] as Message[], updates: [] as Array<{ id: string; updates: Partial<Message> }> }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => store.messages.map((m) => structuredClone(m)),
    updateMessage: async (id: string, updates: Partial<Message>) => {
      store.updates.push({ id, updates });
      const m = store.messages.find((x) => x.id === id);
      if (m) Object.assign(m, updates);
    },
  }),
}));
vi.mock('../../../../../src/host/connectors', async (orig) => {
  const { calendarConnector } = await import('../../../../../src/host/connectors/native/calendar');
  return { ...(await orig<object>()), getConnectorRegistry: () => ({ get: (id: string) => (id === 'calendar' ? calendarConnector : undefined) }) };
});

import { getHostUiLocale } from '../../../../../src/host/config/hostUiLocale';
import { calendarConnector, resetCalendarConnectorReadiness } from '../../../../../src/host/connectors/native/calendar';
import { calendarCreateEventModule } from '../../../../../src/host/tools/modules/connectors/calendarCreateEvent';
import { calendarUpdateEventModule } from '../../../../../src/host/tools/modules/connectors/calendarUpdateEvent';
import { calendarDeleteEventModule } from '../../../../../src/host/tools/modules/connectors/calendarDeleteEvent';
import { calendarModule } from '../../../../../src/host/tools/modules/connectors/calendar';
import { undoCalendarDelete } from '../../../../../src/host/tools/modules/connectors/calendarUndo';
import { calendarApprovalDetails } from '../../../../../src/host/tools/modules/connectors/calendarApprovalDetails';
import { decorateApprovalRequest } from '../../../../../src/host/tools/approvalRequestDetails';
import { getConfirmationGate } from '../../../../../src/host/agent/confirmationGate';
import { useDarwinPlatform } from '../../../connectors/fakeCalendarBridge';

useDarwinPlatform();
const HOUR = 3_600_000;
const ctx = () => ({
  sessionId: 's', workingDir: process.cwd(), abortSignal: new AbortController().signal, emit: () => undefined,
  logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as Logger,
}) as unknown as ToolContext;
const allow: CanUseToolFn = async () => ({ allow: true });
const run = async (mod: { createHandler(): unknown }, args: Record<string, unknown>, can: CanUseToolFn = allow) =>
  (await (mod.createHandler() as { execute: (...a: unknown[]) => Promise<{ ok: boolean; output?: string; meta?: Record<string, unknown>; error?: string }> }).execute(args, ctx(), can));
const uidIn = (output: string | undefined) => /uid: (\S+)/.exec(output ?? '')?.[1];

beforeEach(() => {
  vi.mocked(getHostUiLocale).mockReturnValue('zh');
  fake.reset();
  fake.state.calendars = [{ id: 'cal-id-8012', title: '日历', writable: true, isDefault: true }];
  resetCalendarConnectorReadiness();
  store.messages.length = 0;
  store.updates.length = 0;
});

describe('calendar write round trip (EventKit)', () => {
  it('① the uid create prints is the uid list prints, and works as-is for update and delete', async () => {
    const created = await run(calendarCreateEventModule, { title: 'F 真机测试', start_ms: HOUR, end_ms: 2 * HOUR, location: '三楼' });
    expect(created.ok).toBe(true);
    const uid = uidIn(created.output);
    expect(uid).toBeTruthy();
    expect(uid).not.toContain('@'); // a one-off event never gets the occurrence suffix

    const listed = await run(calendarModule, { action: 'list_events', from_ms: 0, to_ms: 3 * HOUR });
    expect(uidIn(listed.output)).toBe(uid);

    const updated = await run(calendarUpdateEventModule, { calendar: '日历', event_uid: uid, location: '五楼会议室' });
    expect(updated.ok).toBe(true);
    expect(uidIn(updated.output)).toBe(uid);
    expect(fake.state.items[0].location).toBe('五楼会议室');

    const deleted = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: uid });
    expect(deleted.ok).toBe(true);
    expect(fake.state.items).toEqual([]);
  });

  it('keeps pre-write errors actionable without claiming that Calendar might have saved the event', async () => {
    vi.mocked(getHostUiLocale).mockReturnValue('en');
    fake.state.calendars = [{ id: 'cal-work', title: 'Work', writable: true }];
    const handler = await calendarCreateEventModule.createHandler();

    const missing = await handler.execute({ calendar: 'Personal', title: 'Review', start_ms: HOUR }, ctx(), allow);
    expect(missing).toMatchObject({
      ok: false,
      error: 'Calendar create failed: No calendar named "Personal". Available calendars: Work. Omit calendar to use the first writable calendar.',
      userMessage: 'The specified calendar could not be found. Available calendars: Work',
    });

    const inverted = await handler.execute({ title: 'Review', start_ms: 2 * HOUR, end_ms: HOUR }, ctx(), allow);
    expect(inverted).toMatchObject({
      ok: false,
      error: 'Calendar create failed: end_ms must be greater than or equal to start_ms',
      userMessage: 'The end time cannot be earlier than the start time.',
    });
    expect(fake.state.calls.some(({ path }) => path === '/v1/write/calendar-event')).toBe(false);
  });

  it('② one approval only: the card details come from the pre-execution approval; the handler asks with the exact model args (so the top-level grant short-circuits)', async () => {
    fake.state.items.push({ id: 'cal-id-8012:EV1', calendarId: 'cal-id-8012', calendar: '日历', title: '评审', startMs: HOUR, endMs: 2 * HOUR, location: '三楼', notes: '带材料' });
    // What the single top-level approval card shows (merged into its details by toolExecutor).
    expect(await calendarApprovalDetails('calendar_delete_event', { calendar: '日历', event_uid: 'cal-id-8012:EV1' }))
      .toEqual({ calendar: '日历', title: '评审', start_ms: HOUR, end_ms: 2 * HOUR, location: '三楼' });
    expect(await calendarApprovalDetails('calendar_create_event', { title: 'x', start_ms: 1 })).toEqual({ calendar: '日历' });
    expect(await calendarApprovalDetails('calendar_create_event', { title: 'x', start_ms: 1, calendar: 'Work' })).toEqual({});
    expect(await calendarApprovalDetails('calendar_update_event', { calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 3 * HOUR }))
      .toEqual({ title: '评审', location: '三楼', calendarApprovalSnapshotFields: ['title', 'location'] });
    // 11-16 real run: a handler asking with different args than the approved ones raised a second card.
    const toolSource = readFileSync('src/host/tools/toolExecutor.ts', 'utf8');
    const detailsSource = readFileSync('src/host/tools/approvalRequestDetails.ts', 'utf8');
    expect(detailsSource.indexOf('await calendarApprovalDetails(executionToolName, params)')).toBeGreaterThan(0);
    const decorated = toolSource.indexOf('await decorateApprovalRequest(permissionRequest,');
    expect(decorated).toBeGreaterThan(0);
    expect(decorated).toBeLessThan(toolSource.indexOf('getDenialRegistry().observeApproval'));
    const asked: Array<Record<string, unknown>> = [];
    const askSpy: CanUseToolFn = async (_t, args) => { asked.push(args as Record<string, unknown>); return { allow: true }; };
    await run(calendarCreateEventModule, { title: '新会', start_ms: HOUR }, askSpy);
    const result = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: 'cal-id-8012:EV1' }, askSpy);
    expect(result.ok).toBe(true);
    expect(asked).toEqual([{ title: '新会', start_ms: HOUR }, { calendar: '日历', event_uid: 'cal-id-8012:EV1' }]);
    expect(fake.state.calls.filter((c) => c.path === '/v1/write/calendar-event').at(-1)?.body).toEqual({ op: 'delete', eventId: 'cal-id-8012:EV1' });
    expect(result.meta).toMatchObject({ undoable: true, before: { title: '评审', notes: '带材料', calendar: '日历' } });
  });

  it('update enrichment fills only missing keys, including the authoritative calendar, without mutating model args', async () => {
    fake.state.items.push({ id: 'cal-id-8012:EV1', calendarId: 'cal-id-8012', calendar: '日历', title: '评审', startMs: HOUR, endMs: 2 * HOUR, location: '三楼' });
    const args = Object.freeze({ calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 3 * HOUR });
    expect(await calendarApprovalDetails('calendar_update_event', args))
      .toEqual({ title: '评审', location: '三楼', calendarApprovalSnapshotFields: ['title', 'location'] });
    expect(args).toEqual({ calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 3 * HOUR });
    const explicit = { ...args, calendar: '日历', title: '新标题', end_ms: 4 * HOUR, location: '' };
    expect(await calendarApprovalDetails('calendar_update_event', explicit)).toEqual({});
    expect(fake.state.calls.at(-1)).toMatchObject({ path: '/v1/read/calendar-event', body: { eventId: args.event_uid } });
  });

  it('start-only updates never project the old end (the end moves with the start), whether the start moves earlier or later', async () => {
    fake.state.items.push({ id: 'cal-id-8012:EV1', calendarId: 'cal-id-8012', calendar: '日历', title: '评审', startMs: HOUR, endMs: 2 * HOUR, location: '三楼' });
    const earlier = Object.freeze({ calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 0 });
    expect(await calendarApprovalDetails('calendar_update_event', earlier)).toEqual({
      title: '评审', location: '三楼', calendarApprovalSnapshotFields: ['title', 'location'],
    });
    const later = Object.freeze({ ...earlier, start_ms: 3 * HOUR });
    expect(await calendarApprovalDetails('calendar_update_event', later)).toEqual({
      title: '评审', location: '三楼', calendarApprovalSnapshotFields: ['title', 'location'],
    });
    expect(earlier).toEqual({ calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 0 });
    expect(later).toEqual({ calendar: '日历', event_uid: 'cal-id-8012:EV1', start_ms: 3 * HOUR });
  });

  it.each([0, 3 * HOUR])('end-only updates do not imply a snapshot start; the native connector requires an explicit start (%s)', async (end) => {
    fake.state.items.push({ id: 'cal-id-8012:EV1', calendarId: 'cal-id-8012', calendar: '日历', title: '评审', startMs: HOUR, endMs: 2 * HOUR });
    const args = Object.freeze({ calendar: '日历', event_uid: 'cal-id-8012:EV1', end_ms: end });
    expect(await calendarApprovalDetails('calendar_update_event', args)).toEqual({
      title: '评审', calendarApprovalSnapshotFields: ['title'],
    });
    const result = await run(calendarUpdateEventModule, args);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('start_ms is required when end_ms is provided');
    expect(fake.state.calls.filter((c) => c.path === '/v1/write/calendar-event')).toEqual([]);
    expect(args).toEqual({ calendar: '日历', event_uid: 'cal-id-8012:EV1', end_ms: end });
  });

  it('update projects the get_event calendar name when the model did not supply a calendar', async () => {
    const execute = vi.spyOn(calendarConnector, 'execute').mockResolvedValue({ data: {
      calendar: 'Work', title: 'Quarterly review', startAtMs: HOUR, endAtMs: 2 * HOUR, location: '',
    } });
    try {
      expect(await calendarApprovalDetails('calendar_update_event', { event_uid: 'event-1' }))
        .toEqual({ calendar: 'Work', title: 'Quarterly review', start_ms: HOUR, end_ms: 2 * HOUR,
          calendarApprovalSnapshotFields: ['calendar', 'title', 'start_ms', 'end_ms'] });
      // Even an incorrect calendar stays model-supplied; enrichment must not redirect a write.
      expect(await calendarApprovalDetails('calendar_update_event', { event_uid: 'event-1', calendar: 'Quarterly review' }))
        .toEqual({ title: 'Quarterly review', start_ms: HOUR, end_ms: 2 * HOUR,
          calendarApprovalSnapshotFields: ['title', 'start_ms', 'end_ms'] });
    } finally {
      execute.mockRestore();
    }
  });

  it('a not_found get_event propagates (no card); not_authorized still leaves approval usable and requests no native permission', async () => {
    const args = Object.freeze({ calendar: '日历', event_uid: 'missing', start_ms: 3 * HOUR });
    await expect(calendarApprovalDetails('calendar_update_event', args)).rejects.toMatchObject({ code: 'not_found' });
    await expect(calendarApprovalDetails('calendar_delete_event', args)).rejects.toMatchObject({ code: 'not_found' });
    fake.state.status = 2;
    expect(await calendarApprovalDetails('calendar_update_event', args)).toEqual({});
    expect(args).toEqual({ calendar: '日历', event_uid: 'missing', start_ms: 3 * HOUR });
    expect(fake.state.grants).toBe(0);
  });

  it('③ undo rebuilds the deleted event from the host-side snapshot once; a second click does not create another', async () => {
    fake.state.items.push({ id: 'cal-id-8012:EV1', calendarId: 'cal-id-8012', calendar: '日历', title: '评审', startMs: HOUR, endMs: 2 * HOUR, location: '三楼', notes: '带材料' });
    const result = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: 'cal-id-8012:EV1' });
    // Storage shape seen in the Dev DB: the call lives on the assistant message, the result on a separate role=tool message.
    store.messages.push(
      { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'tc-del', name: 'calendar_delete_event', arguments: {} }] } as Message,
      { id: 'm2', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'tc-del', success: true, output: result.output, metadata: result.meta }] } as Message,
    );
    expect(fake.state.items).toEqual([]);

    const first = await undoCalendarDelete('s', 'tc-del');
    expect(first).toMatchObject({ ok: true });
    expect(fake.state.items).toHaveLength(1);
    expect(fake.state.calls.at(-1)?.body).toMatchObject({ op: 'create', title: '评审', startMs: HOUR, endMs: 2 * HOUR, location: '三楼', notes: '带材料', calendarId: 'cal-id-8012' });
    expect(store.updates[0]).toMatchObject({ id: 'm2' });
    expect(store.updates[0].updates.toolResults?.[0].metadata).toMatchObject({ undoneUid: expect.any(String) });

    expect(await undoCalendarDelete('s', 'tc-del')).toEqual({ ok: false, reason: 'already_undone' });
    expect(fake.state.items).toHaveLength(1);
    expect(await undoCalendarDelete('s', 'unknown')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('④ a meeting invite with very long notes still restores (notes capped under the bridge body limit, marked as truncated)', async () => {
    const longNotes = '拨入号码与多语言说明。'.repeat(3_000); // 30k chars ≈ 90 KB UTF-8, over the 64 KiB bridge limit
    fake.state.items.push({ id: 'cal-id-8012:EV2', calendarId: 'cal-id-8012', calendar: '日历', title: '周会', startMs: HOUR, endMs: 2 * HOUR, notes: longNotes });
    const result = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: 'cal-id-8012:EV2' });
    store.messages.push(
      { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'tc-long', name: 'calendar_delete_event', arguments: {} }] } as Message,
      { id: 'm2', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'tc-long', success: true, output: result.output, metadata: result.meta }] } as Message,
    );
    expect(await undoCalendarDelete('s', 'tc-long')).toMatchObject({ ok: true });
    const body = fake.state.calls.at(-1)?.body as { notes: string };
    expect(Buffer.byteLength(JSON.stringify(body), 'utf8')).toBeLessThan(64 * 1024);
    expect(body.notes.endsWith('（备注过长，撤销时已截断）')).toBe(true);
    expect(body.notes.startsWith('拨入号码与多语言说明。')).toBe(true);
  });

  it('⑤ the cut never splits an emoji (a lone surrogate would make the native JSON parser reject the restore)', async () => {
    const notes = `${'a'.repeat(15_999)}😀${'b'.repeat(100)}`; // the emoji straddles the 16000-unit cut
    fake.state.items.push({ id: 'cal-id-8012:EV3', calendarId: 'cal-id-8012', calendar: '日历', title: '表情', startMs: HOUR, endMs: 2 * HOUR, notes });
    const result = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: 'cal-id-8012:EV3' });
    store.messages.push(
      { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'tc-emoji', name: 'calendar_delete_event', arguments: {} }] } as Message,
      { id: 'm2', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'tc-emoji', success: true, output: result.output, metadata: result.meta }] } as Message,
    );
    expect(await undoCalendarDelete('s', 'tc-emoji')).toMatchObject({ ok: true });
    const restored = (fake.state.calls.at(-1)?.body as { notes: string }).notes;
    expect(restored.isWellFormed()).toBe(true);
  });

  it('⑥ notes full of control characters (6-byte JSON escapes) still fit the bridge body limit', async () => {
    const notes = '\u0001'.repeat(15_000);
    fake.state.items.push({ id: 'cal-id-8012:EV4', calendarId: 'cal-id-8012', calendar: '日历', title: '控制字符', startMs: HOUR, endMs: 2 * HOUR, notes });
    const result = await run(calendarDeleteEventModule, { calendar: '日历', event_uid: 'cal-id-8012:EV4' });
    store.messages.push(
      { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'tc-ctl', name: 'calendar_delete_event', arguments: {} }] } as Message,
      { id: 'm2', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'tc-ctl', success: true, output: result.output, metadata: result.meta }] } as Message,
    );
    expect(await undoCalendarDelete('s', 'tc-ctl')).toMatchObject({ ok: true });
    expect(Buffer.byteLength(JSON.stringify(fake.state.calls.at(-1)?.body), 'utf8')).toBeLessThan(64 * 1024);
  });

  it('⑦ rebuilds calendar_delete_event details.preview in real production order (no pre-attached preview before decorateApprovalRequest), leaving zero UID/Event ID', async () => {
    fake.state.items.push({ id: 'cal-id-8012:EV9', calendarId: 'cal-id-8012', calendar: '工作', title: '年度复盘', startMs: HOUR, endMs: 2 * HOUR, location: '三楼' });
    const params = { calendar: '工作', event_uid: 'cal-id-8012:EV9' };
    // Verify toolExecutor attaches/clears host preview BEFORE decorateApprovalRequest so model args.preview can never spoof or crash,
    // and calendarApprovalDetails enrichment overwrites the host preview cleanly.
    const toolExecutorSrc = readFileSync('src/host/tools/toolExecutor.ts', 'utf8');
    const previewAttachIdx = toolExecutorSrc.indexOf('delete permissionRequest.details.preview;');
    const decorateIdx = toolExecutorSrc.indexOf('const decorated = await decorateApprovalRequest(permissionRequest,');
    expect(previewAttachIdx).toBeGreaterThan(0);
    expect(decorateIdx).toBeGreaterThan(previewAttachIdx);

    for (const loc of ['zh', 'en'] as const) {
      vi.mocked(getHostUiLocale).mockReturnValue(loc);
      const preEnrichHostPreview = getConfirmationGate().buildPreview('calendar_delete_event', params);
      expect(preEnrichHostPreview?.diff).toContain('cal-id-8012:EV9');
      // 真实生产顺序：toolExecutor 在 decorateApprovalRequest 前挂上宿主预览，随后 decorateApprovalRequest 补题并重建覆写
      const decorated = await decorateApprovalRequest(
        {
          type: 'file_write',
          tool: 'calendar_delete_event',
          details: { ...params, preview: preEnrichHostPreview },
        },
        {
          params,
          executionToolName: 'calendar_delete_event',
          policyToolName: 'calendar_delete_event',
          requestedToolName: 'calendar_delete_event',
          commandValidation: undefined,
          scheduleWriteGrantRequired: false,
          scheduledWrite: null,
          pluginOrigin: undefined,
          pluginId: undefined,
          outboundMask: { redacted: false, params, hits: [] } as never,
          deterministicAskReason: undefined,
          bashWorkingDirectory: process.cwd(),
          effectiveSessionId: 's',
          effectiveRunId: undefined,
          approvalQuoteMessageId: undefined,
          options: { currentToolCallId: undefined, sourceMessageId: undefined, abortSignal: new AbortController().signal },
          cuaSensitiveStep: null,
          exactCommandTarget: undefined,
          folderGrant: undefined,
          standingGrantTarget: null,
          preAskBlocked: false,
          computerApp: null,
          browserSessionGrant: undefined,
          context: { requiresOsWriteFence: false },
          executionCwd: () => process.cwd(),
          runContext: undefined,
        },
      );
      expect(decorated.kind).toBe('request');
      if (decorated.kind !== 'request') continue;
      const diff = (decorated.request.details.preview as { diff?: string } | undefined)?.diff ?? '';
      expect(diff).toContain(loc === 'zh' ? '标题: 年度复盘' : 'Title: 年度复盘');
      expect(diff).not.toContain('cal-id-8012:EV9');
      expect(diff).not.toMatch(/UID:|Event ID:|日程编号:/);
    }
  });
});
