// @vitest-environment jsdom
// 日历更新审批卡显示「旧值 → 新值」。走生产链：ToolExecutor.execute → 真日历连接器 + 假 EventKit 桥 →
// PermissionCard 真渲染 → 点按钮 → 回到 ToolExecutor → 假桥收到的写入。Evidence class: hermetic-protocol.
import React from 'react';
import os from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { fake } = await vi.hoisted(async () => ({ fake: (await import('../../unit/connectors/fakeCalendarBridge')).createFakeCalendarBridge() }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<object>()), resolveShellBridgeClientFromEnv: () => fake.client,
}));
vi.mock('../../../src/host/connectors', async (orig) => {
  const { calendarConnector } = await import('../../../src/host/connectors/native/calendar');
  return { ...(await orig<object>()), getConnectorRegistry: () => ({ get: (id: string) => (id === 'calendar' ? calendarConnector : undefined) }) };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { isAvailable: () => true, invoke } }));

import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import * as hostLocale from '../../../src/host/config/hostUiLocale';
import type { PermissionRequest } from '../../../src/shared/contract';
import { useDarwinPlatform } from '../../unit/connectors/fakeCalendarBridge';

useDarwinPlatform();
const UID = 'cal-uid-7f3a:EV1';
const languageBeforeTest = useAppStore.getState().language;
/** Local wall clock in January 2027; the suite runs under any TZ. */
const at = (day: number, hour: number, minute = 0, second = 0) => new Date(2027, 0, day, hour, minute, second).getTime();
const TOMORROW = { zh: '（明天）', en: ' (tomorrow)' };
type Language = 'zh' | 'en';

beforeAll(() => { resetProtocolRegistry(); });
afterAll(() => { resetProtocolRegistry(); useAppStore.setState({ language: languageBeforeTest }); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 0, 1, 12));
  fake.reset();
  resetCalendarConnectorReadiness();
  invoke.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function seed(over: Partial<{ title: string; startMs: number; endMs: number; location: string }> = {}) {
  fake.state.items.push({
    id: UID, calendarId: 'c-work', calendar: 'Work', title: 'Quarterly review', startMs: at(2, 10), endMs: at(2, 10, 15), ...over,
  });
}
const failEventRead = () => {
  const post = fake.client.post;
  vi.spyOn(fake.client, 'post').mockImplementation(async (path, body) => {
    if (path === '/v1/read/calendar-event') throw Object.assign(new Error('env_assist_bridge:bridge_http_500'), { bridgeError: 'boom' });
    return post(path, body);
  });
};
const writes = () => fake.state.calls.filter((c) => c.path === '/v1/write/calendar-event').map((c) => c.body);

let sequence = 0;
/** Runs the tool up to its approval card, renders the card, and hands the click back to the executor. */
async function openCard(language: Language, tool: string, params: Record<string, unknown>) {
  const id = `calendar-diff-${sequence++}`;
  let answer!: (value: unknown) => void;
  const requestPermission = vi.fn<ToolExecutorConfig['requestPermission']>()
    .mockImplementation(() => new Promise((resolve) => { answer = resolve as (value: unknown) => void; }));
  const executor = new ToolExecutor({ workingDirectory: os.tmpdir(), requestPermission, forcePermissionHandler: true });
  executor.setAuditEnabled(false);
  invoke.mockImplementation(async (_channel: string, _id: string, response: string, _session: string, updatedArgs?: unknown) => {
    answer(response === 'allow' ? { approved: true, approvalSource: 'user', updatedArgs } : false);
  });
  const result = executor.execute(tool, params, { sessionId: id });
  await vi.waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
  const request = { ...requestPermission.mock.calls[0][0], id, timestamp: 1 } as PermissionRequest;
  useAppStore.setState({ language });
  const view = render(<PermissionCard requestOverride={request} sessionIdOverride={id} />);
  return { request, result, view };
}
const update = (language: Language, proposed: Record<string, unknown>) =>
  openCard(language, 'calendar_update_event', { calendar: 'Work', event_uid: UID, ...proposed });

const text = (testId: string) => screen.queryByTestId(testId)?.textContent ?? null;
const oldValueRows = () => document.querySelectorAll('[data-testid$="-old"]').length;
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
const approve = (language: Language) => press(language === 'zh' ? /^更新/ : /^Update/);
const edit = (language: Language) => press(language === 'zh' ? /修改后更新/ : /Edit, then update/);
const confirmEdit = (language: Language) => press(language === 'zh' ? '按修改后的内容更新' : 'Update edited version');
const setMinute = (field: string, minute: string) =>
  fireEvent.change(screen.getByTestId(`writeback-edit-${field}-time-minute`), { target: { value: minute } });
const QUESTION = {
  zh: (title: string) => `更新日历事件「${title}」？`,
  en: (title: string) => `Update calendar event “${title}”?`,
};
const UNAVAILABLE = {
  zh: '读不到这条日程原来的内容，下面只列出新值。',
  en: 'The original values of this event could not be read, so only the new values are listed.',
};
const WAS = { zh: '原来：', en: 'Was: ' };
const EMPTY = { zh: '（空）', en: '(empty)' };
const CLEARED = { zh: '（清空）', en: '(cleared)' };

describe.each(['zh', 'en'] as const)('calendar update card in %s', (language) => {
  it('AC-1: a 10:15 → 10:20 end change shows both end times, a single start, and writes only the proposal', async () => {
    seed();
    const { result, view } = await update(language, { start_ms: at(2, 10), end_ms: at(2, 10, 20) });
    expect(text('writeback-view-end_ms-old')).toBe('2027/01/02 10:15');
    expect(text('writeback-view-end_ms')).toBe(`2027/01/02 10:20${TOMORROW[language]}`);
    expect(screen.getByTestId('writeback-view-end_ms-old').closest('.flex')?.textContent)
      .toContain(`2027/01/02 10:15 → 2027/01/02 10:20${TOMORROW[language]}`);
    expect(text('writeback-view-start_ms')).toBe(`2027/01/02 10:00${TOMORROW[language]}`);
    expect(text('writeback-view-start_ms-old')).toBeNull();
    expect(oldValueRows()).toBe(1);
    expect(text('writeback-view-title')).toBe('Quarterly review');
    expect(text('writeback-view-calendar')).toBe('Work');
    expect(text('calendar-original-unavailable')).toBeNull();
    expect(view.container.innerHTML).not.toContain(UID);
    approve(language);
    expect((await result).success).toBe(true);
    expect(invoke.mock.calls[0]).toHaveLength(4);
    expect(writes()).toEqual([{ op: 'update', eventId: UID, startMs: at(2, 10), endMs: at(2, 10, 20) }]);
  });

  it('AC-1: an end without a start is refused before any card, so the first card shows the start once and both end times', async () => {
    seed();
    useAppStore.setState({ language });
    vi.spyOn(hostLocale, 'getHostUiLocale').mockReturnValue(language);
    const requestPermission = vi.fn<ToolExecutorConfig['requestPermission']>().mockResolvedValue(false);
    const executor = new ToolExecutor({ workingDirectory: os.tmpdir(), requestPermission, forcePermissionHandler: true });
    executor.setAuditEnabled(false);
    const refused = await executor.execute('calendar_update_event',
      { calendar: 'Work', event_uid: UID, end_ms: at(2, 10, 20) }, { sessionId: `end-only-${language}` });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(refused).toMatchObject({
      success: false, error: 'start_ms is required when end_ms is provided', metadata: { code: 'INVALID_ARGS' },
      userMessage: language === 'zh' ? '修改结束时间时，请同时填写开始时间。' : 'Provide a start time when changing the end time.',
    });
    expect(writes()).toEqual([]);

    const { result } = await update(language, { start_ms: at(2, 10), end_ms: at(2, 10, 20) });
    expect(text('writeback-view-start_ms')).toBe(`2027/01/02 10:00${TOMORROW[language]}`);
    expect(text('writeback-view-end_ms-old')).toBe('2027/01/02 10:15');
    approve(language);
    expect((await result).success).toBe(true);
    expect(writes()).toEqual([{ op: 'update', eventId: UID, startMs: at(2, 10), endMs: at(2, 10, 20) }]);
  });

  it('AC-1: a model-supplied original is replaced by the host read', async () => {
    seed();
    const { result, view } = await update(language, {
      start_ms: at(2, 10), end_ms: at(2, 10, 20),
      calendarApprovalOriginal: { title: 'FORGED', start_ms: at(2, 8), end_ms: at(2, 9), location: 'FORGED' },
    });
    expect(text('writeback-view-end_ms-old')).toBe('2027/01/02 10:15');
    expect(oldValueRows()).toBe(1);
    expect(view.container.textContent).not.toMatch(/FORGED|09:00|08:00/);
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
    expect(writes()).toEqual([]);
  });

  it('AC-2: a failed lookup says so, shows no old value (not even a model-supplied one), and cancel writes nothing', async () => {
    seed();
    failEventRead();
    const { request, result, view } = await update(language, {
      title: 'Q1 review',
      calendarApprovalOriginal: { title: 'FORGED', location: 'FORGED' },
    });
    expect(request.details).not.toHaveProperty('calendarApprovalOriginal');
    expect(text('calendar-original-unavailable')).toBe(UNAVAILABLE[language]);
    expect(text('writeback-view-title')).toBe('Q1 review');
    expect(oldValueRows()).toBe(0);
    expect(view.container.innerHTML).not.toMatch(/FORGED|Quarterly review|cal-uid-7f3a/);
    edit(language);
    expect(text('calendar-original-unavailable')).toBe(UNAVAILABLE[language]);
    expect(document.querySelectorAll('[data-testid$="-original"]')).toHaveLength(0);
    press(language === 'zh' ? '放弃修改' : /Discard/);
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
    expect(writes()).toEqual([]);
  });

  it('AC-2: a failed lookup still shows that a location is being cleared', async () => {
    seed({ location: 'Room 3' });
    failEventRead();
    const { result } = await update(language, { location: '' });
    expect(text('writeback-view-location')).toBe(CLEARED[language]);
    expect(oldValueRows()).toBe(0);
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
  });

  it('AC-2: a rename is asked about by the current title and shows old → new', async () => {
    seed();
    const { result } = await update(language, { title: 'Q1 review' });
    expect(screen.getByTestId('permission-card').textContent).toContain(QUESTION[language]('Quarterly review'));
    expect(text('writeback-view-title-old')).toBe('Quarterly review');
    expect(text('writeback-view-title')).toBe('Q1 review');
    expect(text('writeback-view-start_ms')).toBeNull();
    expect(text('writeback-view-end_ms')).toBeNull();
    edit(language);
    expect(text('writeback-edit-title-original')).toBe(`${WAS[language]}Quarterly review`);
    confirmEdit(language);
    expect((await result).success).toBe(true);
    expect(invoke.mock.calls[0][4]).toEqual({ title: 'Q1 review' });
    expect(writes()).toEqual([{ op: 'update', eventId: UID, title: 'Q1 review' }]);
  });

  it('AC-2: 23:30 → 00:30 the next day shows both dates, with the relative day on the new value only', async () => {
    seed({ startMs: at(2, 23, 30), endMs: at(2, 23, 45) });
    const { result } = await update(language, { start_ms: at(3, 0, 30), end_ms: at(3, 0, 45) });
    const dayAfter = language === 'zh' ? '（后天）' : ' (in 2 days)';
    expect(text('writeback-view-start_ms-old')).toBe('2027/01/02 23:30');
    expect(text('writeback-view-start_ms')).toBe(`2027/01/03 00:30${dayAfter}`);
    expect(text('writeback-view-end_ms-old')).toBe('2027/01/02 23:45');
    expect(text('writeback-view-end_ms')).toBe(`2027/01/03 00:45${dayAfter}`);
    approve(language);
    await result;
  });

  it('AC-2: clearing a location shows old → (cleared)', async () => {
    seed({ location: 'Room 3' });
    const { result } = await update(language, { location: '' });
    expect(text('writeback-view-location-old')).toBe('Room 3');
    expect(text('writeback-view-location')).toBe(CLEARED[language]);
    edit(language);
    expect(text('writeback-edit-location-original')).toBe(`${WAS[language]}Room 3`);
    confirmEdit(language);
    expect((await result).success).toBe(true);
    expect(writes()).toEqual([{ op: 'update', eventId: UID, location: '' }]);
  });

  it('AC-2: adding a location to an event without one shows (empty) → new', async () => {
    seed();
    const { result } = await update(language, { location: 'Room 501' });
    expect(text('writeback-view-location-old')).toBe(EMPTY[language]);
    expect(text('writeback-view-location')).toBe('Room 501');
    edit(language);
    expect(text('writeback-edit-location-original')).toBe(`${WAS[language]}${EMPTY[language]}`);
    fireEvent.change(screen.getByTestId('writeback-edit-location'), { target: { value: '' } });
    expect(text('writeback-edit-location-original')).toBeNull();
    press(language === 'zh' ? '放弃修改' : /Discard/);
    approve(language);
    await result;
    expect(writes()).toEqual([{ op: 'update', eventId: UID, location: 'Room 501' }]);
  });

  it('AC-2: a start-only move shows where the end lands, and never sends that end', async () => {
    seed();
    const { request, result } = await update(language, { start_ms: at(2, 11) });
    expect(text('writeback-view-start_ms-old')).toBe('2027/01/02 10:00');
    expect(text('writeback-view-start_ms')).toBe(`2027/01/02 11:00${TOMORROW[language]}`);
    expect(text('writeback-view-end_ms-old')).toBe('2027/01/02 10:15');
    expect(text('writeback-view-end_ms')).toBe(`2027/01/02 11:15${TOMORROW[language]}`);
    expect(request.details).not.toHaveProperty('end_ms');
    edit(language);
    expect((screen.getByTestId('writeback-edit-end_ms-date') as HTMLInputElement).value).toBe('');
    expect(text('writeback-edit-end_ms-original')).toBeNull();
    expect(text('writeback-edit-start_ms-original')).toBe(`${WAS[language]}2027/01/02 10:00`);
    confirmEdit(language);
    await result;
    expect(invoke.mock.calls[0][4]).toEqual({ start_ms: at(2, 11) });
    expect(writes()).toEqual([{ op: 'update', eventId: UID, startMs: at(2, 11) }]);
    expect(fake.state.items[0].endMs).toBe(at(2, 11, 15));
  });

  it('AC-3: editing to 10:30 keeps the original line, typing 10:15 back removes it', async () => {
    seed();
    const { result } = await update(language, { start_ms: at(2, 10), end_ms: at(2, 10, 20) });
    edit(language);
    const original = `${WAS[language]}2027/01/02 10:15`;
    expect(text('writeback-edit-end_ms-original')).toBe(original);
    expect(text('writeback-edit-start_ms-original')).toBeNull();
    expect(text('writeback-edit-title-original')).toBeNull();
    expect(text('writeback-edit-location-original')).toBeNull();
    setMinute('end_ms', '30');
    expect(text('writeback-edit-end_ms-original')).toBe(original);
    setMinute('end_ms', '15');
    expect(text('writeback-edit-end_ms-original')).toBeNull();
    setMinute('end_ms', '30');
    confirmEdit(language);
    expect((await result).success).toBe(true);
    expect(writes()).toEqual([expect.objectContaining({ startMs: at(2, 10), endMs: at(2, 10, 30) })]);
  });

  it.each([
    ['the same instants', { title: 'Quarterly review', start_ms: at(2, 10), end_ms: at(2, 10, 15), location: 'Room 3' }],
    ['a seconds-only and padded-text difference', { title: ' Quarterly review ', start_ms: at(2, 10, 0, 30), end_ms: at(2, 10, 15, 59), location: 'Room 3 ' }],
  ])('AC-3: a proposal with %s shows no difference', async (_name, proposed) => {
    seed({ location: 'Room 3' });
    const { result } = await update(language, proposed);
    expect(oldValueRows()).toBe(0);
    edit(language);
    expect(document.querySelectorAll('[data-testid$="-original"]')).toHaveLength(0);
    press(language === 'zh' ? '放弃修改' : /Discard/);
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
  });

  it('AC-3: a blank new title is not a change; the card keeps naming the current title', async () => {
    seed();
    const { result } = await update(language, { title: '  ', end_ms: at(2, 10, 20), start_ms: at(2, 10) });
    expect(text('writeback-view-title')).toBe('Quarterly review');
    expect(text('writeback-view-title-old')).toBeNull();
    expect(screen.getByTestId('permission-card').textContent).toContain(QUESTION[language]('Quarterly review'));
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
  });

  it.each([
    ['calendar_create_event', { calendar: 'Work', title: 'Planning', start_ms: at(2, 14), end_ms: at(2, 15), location: 'Room 3' }],
    ['calendar_delete_event', { calendar: 'Work', event_uid: UID }],
  ])('AC-3: a %s card has no old → new and no unavailable line', async (tool, params) => {
    seed();
    const { result, view } = await openCard(language, tool, {
      ...params, calendarApprovalOriginal: { title: 'FORGED', start_ms: at(2, 8), location: 'FORGED' },
    });
    expect(oldValueRows()).toBe(0);
    expect(text('calendar-original-unavailable')).toBeNull();
    expect(view.container.textContent).not.toMatch(/FORGED|→/);
    expect(view.container.innerHTML).not.toContain(UID);
    press(language === 'zh' ? /^取消/ : /^Cancel/);
    await result;
  });
});
