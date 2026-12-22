// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '@shared/contract/cron';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { buildScheduleConfirmRows } from '../../../src/renderer/components/features/chat/ChatInput/scheduleConfirm';
import type { PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { CronScheduleFields } from '../../../src/renderer/components/features/cron/CronScheduleFields';
import { createDefaultCronJobDraft, type CronJobDraft } from '../../../src/renderer/components/features/cron/types';
import { PendingRoutineRestate } from '../../../src/renderer/components/features/cron/PendingRoutineRestate';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const { getRecentExecutions } = vi.hoisted(() => ({ getRecentExecutions: vi.fn() }));
vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: { getRecentExecutions } }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: en, language: 'en' }) };
});
vi.mock('../../../src/renderer/components/features/cron/useChannelCatalog', () => ({
  useChannelCatalog: () => ({ accounts: [], conversationsByAccount: {} }),
}));

const twoMinutes = { type: 'every', interval: 2, unit: 'minutes' } as const;
const twoMinuteCron = { type: 'cron', expression: '*/2 * * * *' } as const;
const hourly = { type: 'every', interval: 1, unit: 'hours' } as const;
const daily = { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' } as const;
const irregular = { type: 'cron', expression: '0,5 9 * * *' } as const;
const shell = { type: 'shell', command: 'backup.sh' } as const;
const event = { type: 'event', source: 'channel', eventName: 'message', accountId: 'acct' } as const;
const at = { type: 'at', datetime: '2030-01-01T09:00:00Z' } as const;
const noop = () => undefined;

function draft(
  schedule: CronJobDefinition['schedule'],
  options: Partial<PendingScheduleDraft['input']> = {},
): PendingScheduleDraft {
  return {
    description: 'Check whether the page changed',
    sourceSessionId: 'session',
    input: {
      name: 'Watch page',
      enabled: true,
      scheduleType: schedule.type,
      schedule,
      action: { type: 'agent', agentType: 'default', prompt: 'Check whether the page changed' },
      ...options,
    },
  };
}

function execution(id: string, overrides: Partial<CronJobExecution>): CronJobExecution {
  return { id, jobId: 'job', sessionId: 'run', status: 'completed', scheduledAt: 0, retryAttempt: 0, ...overrides };
}

const paidHistory = [
  execution('high', { cost: 0.4 }),
  execution('low', { cost: 0.1 }),
  execution('mid', { cost: 0.2, runsOn: 'local' }),
  execution('cloud', { cost: 4, runsOn: 'cloud' }),
  execution('no-session', { cost: 5, sessionId: undefined }),
  execution('zero', { cost: 0 }),
  execution('flat-fee', { flatFee: true }),
];
const flatFeeHistory = [execution('flat-fee', { flatFee: true })];
const partialHistory = [
  execution('running', { status: 'running', cost: 0.01 }),
  execution('interrupted', { status: 'interrupted', cost: 0.02 }),
];
const settledFailureHistory = [
  execution('failed', { status: 'failed', cost: 0.5 }),
  execution('cancelled', { status: 'cancelled', cost: 0.7 }),
];

const cases = [
  { name: 'highlights 720 local runs and explains usage-based billing without history', draft: draft(twoMinutes), history: [], value: 'About 720 runs/day · cost cannot be estimated up front. Any charges are based on actual usage', highlight: true },
  { name: 'highlights 720 local runs from a custom cron expression', draft: draft(twoMinuteCron), history: [], value: 'About 720 runs/day · cost cannot be estimated up front. Any charges are based on actual usage', highlight: true },
  { name: 'uses the median positive local session cost', draft: draft(twoMinutes), history: paidHistory, value: 'About 720 runs/day · about $144.0000/day', highlight: true },
  { name: 'keeps cost unknown with only partial runs', draft: draft(twoMinutes), history: partialHistory, value: 'About 720 runs/day · cost cannot be estimated up front. Any charges are based on actual usage', highlight: true },
  { name: 'excludes partial runs from the cost median', draft: draft(twoMinutes), history: [...partialHistory, ...paidHistory], value: 'About 720 runs/day · about $144.0000/day', highlight: true },
  { name: 'counts failed and cancelled runs that persisted a cost over completed flat-fee history', draft: draft(twoMinutes), history: [...settledFailureHistory, ...flatFeeHistory], value: 'About 720 runs/day · about $432.0000/day', highlight: true },
  { name: 'uses failed run cost when there is no completed run', draft: draft(twoMinutes), history: [settledFailureHistory[0]], value: 'About 720 runs/day · about $360.0000/day', highlight: true },
  { name: 'keeps completed flat-fee history with partial costs', draft: draft(twoMinutes), history: [...partialHistory, ...flatFeeHistory], value: 'About 720 runs/day · not billed in USD', highlight: true },
  { name: 'shows a flat-fee history without a dollar figure', draft: draft(twoMinutes), history: flatFeeHistory, value: 'About 720 runs/day · not billed in USD', highlight: true },
  { name: 'shows about one run per day for regular daily cron', draft: draft(daily), history: [], value: 'About 1 run/day · cost cannot be estimated up front. Any charges are based on actual usage' },
  { name: 'shows less than one run per day for weekly cron', draft: draft({ type: 'cron', expression: '0 9 * * 1', timezone: 'UTC' }), history: [], value: 'Less than one run/day · cost cannot be estimated up front. Any charges are based on actual usage' },
  { name: 'shows less than one run per day for monthly cron', draft: draft({ type: 'cron', expression: '0 9 1 * *', timezone: 'UTC' }), history: [], value: 'Less than one run/day, based on the shortest gap between runs · cost cannot be estimated up front. Any charges are based on actual usage' },
  { name: 'keeps a nonzero daily cost for every three days', draft: draft({ type: 'every', interval: 3, unit: 'days' }), history: [execution('paid', { cost: 0.3 })], value: 'Less than one run/day · about $0.1000/day' },
  { name: 'leaves hourly jobs unhighlighted', draft: draft(hourly), history: [], value: 'About 24 runs/day · cost cannot be estimated up front. Any charges are based on actual usage' },
  { name: 'explains the shortest interval of an irregular schedule', draft: draft(irregular), history: [], value: 'At most about 288 runs/day, based on the shortest gap between runs · cost cannot be estimated up front. Any charges are based on actual usage', highlight: true },
  { name: 'omits money and highlight for cloud jobs', draft: draft(twoMinutes, { runsOn: 'cloud' }), history: paidHistory, value: 'About 720 runs/day' },
  { name: 'omits money for shell actions', draft: draft(hourly, { action: shell }), history: paidHistory, value: 'About 24 runs/day' },
  { name: 'omits the row for a one-time job', draft: draft(at), history: paidHistory },
  { name: 'omits the row for an event job', draft: draft(event), history: paidHistory },
];

afterEach(() => {
  cleanup();
  getRecentExecutions.mockReset();
  vi.useRealTimers();
});

function EditableChatCard({ initialDraft }: { initialDraft: PendingScheduleDraft }) {
  const [pending, setPending] = useState(initialDraft);
  return <ScheduleConfirmCard draft={pending} confirming={false} onConfirm={noop} onDismiss={noop} onDraftChange={setPending} />;
}

describe('buildScheduleConfirmRows schedule estimate', () => {
  it.each(cases)('$name', ({ draft: pending, history, value, highlight }) => {
    const estimate = buildScheduleConfirmRows(pending, en.scheduleConfirm, 'en', undefined, history)
      .find((row) => row.key === 'estimate');
    expect(estimate?.value).toBe(value);
    expect(estimate?.hint).toBe(highlight ? 'Each run calls your model and uses your model quota. Shorter intervals use it faster.' : undefined);
  });

  it('uses Chinese copy and averages the two middle positive costs for a role wake', () => {
    const pending = draft(hourly, { action: { type: 'role-wake', roleId: 'role' } });
    const rows = buildScheduleConfirmRows(pending, zh.scheduleConfirm, 'zh', undefined, [
      execution('a', { cost: 0.125 }),
      execution('b', { cost: 0.25 }),
    ]);
    expect(rows.find((row) => row.key === 'estimate')?.value).toBe('每天约 24 次 · 每天约 $4.5000');
  });
});

describe.each([
  { path: 'chat confirmation', attr: 'data-schedule-row', card: (pending: PendingScheduleDraft) =>
    <ScheduleConfirmCard draft={pending} confirming={false} onConfirm={noop} onDismiss={noop} /> },
  { path: 'form confirmation', attr: 'data-pending-routine-row', card: (pending: PendingScheduleDraft) =>
    <PendingRoutineRestate input={{ ...pending.input, runsOn: pending.input.runsOn ?? 'local' }} confirming={false} onConfirm={noop} onBack={noop} /> },
])('$path', ({ attr, card }) => {
  it.each(cases)('$name', async ({ draft: pending, history, value, highlight }) => {
    getRecentExecutions.mockResolvedValue(history);
    const view = render(card(pending));
    // Flush the mocked history before checking copy that can also appear on the initial render.
    await act(async () => {});
    const row = view.container.querySelector<HTMLElement>(`[${attr}="estimate"]`);
    if (value === undefined) {
      expect(row).toBeNull();
      expect(getRecentExecutions).not.toHaveBeenCalled();
      return;
    }
    expect(row).not.toBeNull();
    const content = within(row!);
    expect(await content.findByText(value)).toBeTruthy();
    expect(row!.classList.contains('bg-amber-500/10')).toBe(Boolean(highlight));
    expect(Boolean(content.queryByText('Each run calls your model and uses your model quota. Shorter intervals use it faster.'))).toBe(Boolean(highlight));
    if (pending.input.runsOn === 'cloud' || pending.input.action.type === 'shell') {
      expect(getRecentExecutions).not.toHaveBeenCalled();
    }
  });
});

it('updates the estimate when the chat time edit is applied without refetching history', async () => {
  getRecentExecutions.mockResolvedValue([]);
  const view = render(<EditableChatCard initialDraft={draft(twoMinutes)} />);
  const row = view.container.querySelector('[data-schedule-row="estimate"]');
  expect(row?.classList.contains('bg-amber-500/10')).toBe(true);
  fireEvent.click(view.container.querySelector('[data-schedule-edit="when"]')!);
  const editor = view.container.querySelector<HTMLElement>('[data-schedule-when-editor]')!;
  fireEvent.change(within(editor).getByRole('combobox'), { target: { value: 'hourly' } });
  fireEvent.click(editor.querySelector('[data-schedule-when-apply]')!);
  expect(await view.findByText('About 24 runs/day · cost cannot be estimated up front. Any charges are based on actual usage')).toBeTruthy();
  expect(row?.classList.contains('bg-amber-500/10')).toBe(false);
  expect(getRecentExecutions).toHaveBeenCalledTimes(1);
});

function EditableCronFields({ runsOn, initial }: { runsOn: CronJobDraft['runsOn']; initial?: Partial<CronJobDraft> }) {
  const [fields, setFields] = useState<CronJobDraft>({
    ...createDefaultCronJobDraft(),
    scheduleType: 'cron',
    cronExpression: twoMinuteCron.expression,
    cronTimezone: 'UTC',
    runsOn,
    actionType: 'agent',
    ...initial,
  });
  const setField = <K extends keyof CronJobDraft,>(key: K, value: CronJobDraft[K]) => {
    setFields((current) => ({ ...current, [key]: value }));
  };
  return <CronScheduleFields draft={fields} setField={setField} errors={{}} />;
}

it.each(['local', 'cloud'] as const)('updates the custom cron preview while typing on %s', (runsOn) => {
  const view = render(<EditableCronFields runsOn={runsOn} />);
  const expression = view.getByDisplayValue(twoMinuteCron.expression);
  const preview = view.getByTestId('cron-custom-preview');
  expect(within(preview).getByText('About 720 runs/day')).toBeTruthy();

  fireEvent.change(expression, { target: { value: daily.expression } });
  expect(within(preview).getByText('About 1 run/day')).toBeTruthy();

  fireEvent.change(expression, { target: { value: 'invalid' } });
  expect(within(preview).queryByText(/runs?\/day/)).toBeNull();
});

it('preserves the high-frequency highlight for shell actions without claiming model usage', () => {
  const pending = draft(twoMinuteCron, { action: shell });
  const rows = buildScheduleConfirmRows(pending, en.scheduleConfirm, 'en', undefined, []);
  expect(rows.find((row) => row.key === 'estimate')).toEqual({
    key: 'estimate',
    label: 'Run estimate',
    value: 'About 720 runs/day',
    hint: 'Shorter intervals make this task run more often.',
  });
});

// Daylight saving: croner enumerates real run times, so in a zone that changes its clocks the gaps
// around the change differ by an hour. The estimate must describe the wall-clock pattern instead.
const LOS_ANGELES = 'America/Los_Angeles';
const UNKNOWN_COST = 'cost cannot be estimated up front. Any charges are based on actual usage';
const SHORTEST_GAP_NOTE = 'based on the shortest gap between runs';
const losAngeles = (expression: string) => ({ type: 'cron', expression, timezone: LOS_ANGELES }) as const;

const daylightSavingCases = [
  { name: 'weekly Monday 09:00 before the spring change', now: '2026-12-22T12:00:00Z', expression: '0 9 * * 1', history: [], value: `Less than one run/day · ${UNKNOWN_COST}` },
  { name: 'daily 09:00 across the spring change', now: '2027-03-10T12:00:00Z', expression: '0 9 * * *', history: [], value: `About 1 run/day · ${UNKNOWN_COST}` },
  { name: 'daily 09:00 across the autumn change', now: '2027-11-03T12:00:00Z', expression: '0 9 * * *', history: [], value: `About 1 run/day · ${UNKNOWN_COST}` },
  { name: 'twice daily across the spring change', now: '2027-03-10T12:00:00Z', expression: '0 9,21 * * *', history: [], value: `About 2 runs/day · ${UNKNOWN_COST}` },
  { name: 'every four hours across the spring change', now: '2027-03-13T12:00:00Z', expression: '0 */4 * * *', history: [], value: `About 6 runs/day · ${UNKNOWN_COST}` },
  { name: 'every six hours across the spring change', now: '2027-03-13T12:00:00Z', expression: '0 */6 * * *', history: [], value: `About 4 runs/day · ${UNKNOWN_COST}` },
  // paidHistory's median run cost is $0.20, so six runs a day cost $1.20.
  { name: 'every four hours costs six times the median run cost', now: '2027-03-13T12:00:00Z', expression: '0 */4 * * *', history: paidHistory, value: 'About 6 runs/day · about $1.2000/day' },
  { name: 'every five hours keeps the note because its gaps really alternate', now: '2027-03-13T12:00:00Z', expression: '0 */5 * * *', history: [], value: `At most about 6 runs/day, ${SHORTEST_GAP_NOTE} · ${UNKNOWN_COST}` },
  { name: 'weekdays keep the note because the weekend gap is longer', now: '2026-12-22T12:00:00Z', expression: '0 9 * * 1-5', history: [], value: `At most about 1 run/day, ${SHORTEST_GAP_NOTE} · ${UNKNOWN_COST}` },
  { name: 'monthly keeps the note because months differ in length', now: '2026-12-22T12:00:00Z', expression: '0 9 1 * *', history: [], value: `Less than one run/day, ${SHORTEST_GAP_NOTE} · ${UNKNOWN_COST}` },
];

const confirmationCards = [
  { path: 'chat confirmation', attr: 'data-schedule-row', card: (pending: PendingScheduleDraft) =>
    <ScheduleConfirmCard draft={pending} confirming={false} onConfirm={noop} onDismiss={noop} /> },
  { path: 'form confirmation', attr: 'data-pending-routine-row', card: (pending: PendingScheduleDraft) =>
    <PendingRoutineRestate input={{ ...pending.input, runsOn: pending.input.runsOn ?? 'local' }} confirming={false} onConfirm={noop} onBack={noop} /> },
];

function pinClock(now: string) {
  // Only Date is faked, so React's scheduler and testing-library polling keep running.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
}

describe('schedule estimate in a daylight-saving time zone', () => {
  it.each(daylightSavingCases)('confirmation rows: $name', ({ now, expression, history, value }) => {
    pinClock(now);
    const estimate = buildScheduleConfirmRows(draft(losAngeles(expression)), en.scheduleConfirm, 'en', undefined, history)
      .find((row) => row.key === 'estimate');
    expect(estimate?.value).toBe(value);
    expect(estimate?.hint).toBeUndefined();
  });

  it('confirmation rows: Chinese copy for weekly Monday 09:00 carries no shortest-gap note', () => {
    pinClock('2026-12-22T12:00:00Z');
    const estimate = buildScheduleConfirmRows(draft(losAngeles('0 9 * * 1')), zh.scheduleConfirm, 'zh', undefined, [])
      .find((row) => row.key === 'estimate');
    expect(estimate?.value).toBe('不到每天一次 · 无法提前估算费用，如需付费则按实际用量计');
  });

  it.each(confirmationCards.flatMap((entry) => daylightSavingCases.map((scenario) => ({ ...entry, ...scenario }))))(
    '$path: $name', async ({ attr, card, now, expression, history, value }) => {
      pinClock(now);
      getRecentExecutions.mockResolvedValue(history);
      const view = render(card(draft(losAngeles(expression))));
      await act(async () => {});
      const row = view.container.querySelector<HTMLElement>(`[${attr}="estimate"]`);
      expect(row).not.toBeNull();
      expect(await within(row!).findByText(value)).toBeTruthy();
      expect(row!.classList.contains('bg-amber-500/10')).toBe(false);
    },
  );

  it.each(confirmationCards)('$path: an unknown time zone shows no estimate and does not throw', async ({ attr, card }) => {
    pinClock('2026-12-22T12:00:00Z');
    getRecentExecutions.mockResolvedValue(paidHistory);
    const pending = draft({ type: 'cron', expression: '0 9 * * 1', timezone: 'Nope/Zone' });
    expect(buildScheduleConfirmRows(pending, en.scheduleConfirm, 'en', undefined, paidHistory)
      .find((row) => row.key === 'estimate')).toBeUndefined();
    const view = render(card(pending));
    await act(async () => {});
    expect(view.container.querySelector(`[${attr}="estimate"]`)).toBeNull();
  });

  it('custom cron preview: weekly has no note, monthly keeps it, an unknown time zone shows no estimate', () => {
    pinClock('2026-12-22T12:00:00Z');
    const view = render(<EditableCronFields runsOn="local" initial={{ cronExpression: '0 9 * * 1', cronTimezone: LOS_ANGELES }} />);
    fireEvent.click(view.getByTestId('cron-use-custom'));
    const preview = view.getByTestId('cron-custom-preview');
    expect(within(preview).getByText('Less than one run/day')).toBeTruthy();
    expect(preview.textContent).not.toContain(SHORTEST_GAP_NOTE);

    fireEvent.change(view.getByDisplayValue('0 9 * * 1'), { target: { value: '0 9 1 * *' } });
    expect(within(preview).getByText(`Less than one run/day, ${SHORTEST_GAP_NOTE}`)).toBeTruthy();

    fireEvent.change(view.getByDisplayValue('0 9 1 * *'), { target: { value: '0 */4 * * *' } });
    expect(within(preview).getByText('About 6 runs/day')).toBeTruthy();

    fireEvent.change(view.getByDisplayValue(LOS_ANGELES), { target: { value: 'Nope/Zone' } });
    expect(view.getByTestId('cron-custom-preview').textContent).not.toMatch(/runs?\/day/);
  });
});
