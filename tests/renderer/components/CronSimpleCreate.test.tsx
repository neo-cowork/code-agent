// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';

const createJob = vi.fn();

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    createJob: (input: unknown) => createJob(input),
  },
}));

vi.mock('../../../src/renderer/services/rolesClient', () => ({
  listRoles: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/renderer/services/projectClient', () => ({
  listProjects: vi.fn().mockResolvedValue([]),
}));

import {
  CronSimpleCreate,
  buildSimpleDraft,
  compileSimpleSchedule,
} from '../../../src/renderer/components/features/cron/CronSimpleCreate';
import { buildCronJobInput, buildDraftFromJob } from '../../../src/renderer/components/features/cron/types';
import { suggestCronStaggerMinute } from '../../../src/shared/cronStagger';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

// 与 timeInput24.test.tsx 同款：把区域钉成 en-US 十二小时制，验证 24 小时下拉不出现 AM/PM。
function stubTwelveHourLocale(): void {
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    locale: 'en-US',
    calendar: 'gregory',
    numberingSystem: 'latn',
    timeZone: 'America/Los_Angeles',
    hourCycle: 'h12',
    hour12: true,
  });
}

afterEach(() => {
  useCronStore.getState().closeEditor();
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState({ language: 'zh' });
});

describe('compileSimpleSchedule', () => {
  it('每天 08:30 → cron 30 8 * * *', () => {
    expect(compileSimpleSchedule({ freq: 'daily', time: '08:30', weekday: '1', intervalHours: '1', onceAt: '' }))
      .toEqual({ scheduleType: 'cron', cronExpression: '30 8 * * *' });
  });

  it('工作日 → 1-5', () => {
    expect(compileSimpleSchedule({ freq: 'weekdays', time: '18:00', weekday: '1', intervalHours: '1', onceAt: '' }))
      .toEqual({ scheduleType: 'cron', cronExpression: '0 18 * * 1-5' });
  });

  it('每周三 → day-of-week 3', () => {
    expect(compileSimpleSchedule({ freq: 'weekly', time: '10:15', weekday: '3', intervalHours: '1', onceAt: '' }))
      .toEqual({ scheduleType: 'cron', cronExpression: '15 10 * * 3' });
  });

  it('每隔 4 小时 → every/hours', () => {
    expect(compileSimpleSchedule({ freq: 'hourly', time: '09:00', weekday: '1', intervalHours: '4', onceAt: '' }))
      .toEqual({ scheduleType: 'every', everyInterval: '4', everyUnit: 'hours' });
  });

  it('只跑一次 → at + datetime', () => {
    expect(compileSimpleSchedule({ freq: 'once', time: '09:00', weekday: '1', intervalHours: '1', onceAt: '2026-08-01T09:00' }))
      .toEqual({ scheduleType: 'at', atDatetime: '2026-08-01T09:00' });
  });
});

describe('buildSimpleDraft', () => {
  it('组装 agent action，空名称最多保留目标前 48 字', () => {
    const goal = '每天读一遍我关注的竞品动态，整理成一份简报发给我过目';
    const draft = buildSimpleDraft(goal, '', { scheduleType: 'cron', cronExpression: '30 8 * * *' });
    expect(draft.actionType).toBe('agent');
    expect(draft.agentType).toBe('default');
    expect(draft.agentPrompt).toBe(goal);
    expect(draft.name).toBe(goal.slice(0, 48));
    // 全链路：draft 能通过 buildCronJobInput 校验并产出 agent action
    const input = buildCronJobInput(draft);
    expect(input.action).toEqual({ type: 'agent', agentType: 'default', prompt: goal, context: {} });
    expect(input.schedule).toEqual({ type: 'cron', expression: '30 8 * * *', timezone: undefined });
  });

  it('保留可选角色和归档项目，缺省为空串', () => {
    const schedule = { scheduleType: 'cron' as const, cronExpression: '0 9 * * *' };
    expect(buildSimpleDraft('整理简报', '简报', schedule, 'muzhi', 'proj_1')).toMatchObject({
      agentRoleId: 'muzhi',
      agentLibraryProjectId: 'proj_1',
    });
    expect(buildSimpleDraft('整理简报', '简报', schedule)).toMatchObject({
      agentRoleId: '',
      agentLibraryProjectId: '',
    });
  });
});

describe('buildCronJobInput agent options', () => {
  it('保留账号和会话组成的完整结果推送目标', () => {
    const draft = buildSimpleDraft(
      '整理简报',
      '简报',
      { scheduleType: 'cron', cronExpression: '0 9 * * *' },
      undefined,
      undefined,
      'local',
      '工作飞书:oc_group',
    );
    expect(buildCronJobInput(draft).resultChannel).toBe('工作飞书:oc_group');
  });

  it('传递角色与归档项目', () => {
    const draft = buildSimpleDraft('整理简报', '简报', { scheduleType: 'cron', cronExpression: '0 9 * * *' }, 'muzhi', 'proj_1');
    const action = buildCronJobInput(draft).action;
    expect(action.type).toBe('agent');
    if (action.type === 'agent') {
      expect(action.roleId).toBe('muzhi');
      expect(action.libraryProjectId).toBe('proj_1');
    }
  });

  it('空选项保持 undefined，保持既有运行语义', () => {
    const draft = buildSimpleDraft('整理简报', '简报', { scheduleType: 'cron', cronExpression: '0 9 * * *' });
    const action = buildCronJobInput(draft).action;
    expect(action.type).toBe('agent');
    if (action.type === 'agent') {
      expect(action.roleId).toBeUndefined();
      expect(action.libraryProjectId).toBeUndefined();
    }
  });
});

describe('CronSimpleCreate', () => {
  it('离开自动化页面后恢复目标、名称和运行预算，关闭创建表单后清空', () => {
    const { openCreateEditor, closeEditor } = useCronStore.getState();
    const form = <React.StrictMode><CronSimpleCreate onDone={closeEditor} /></React.StrictMode>;
    const goal = () => screen.getByPlaceholderText(/竞品动态/);
    const name = () => screen.getByPlaceholderText('不填就用目标开头');
    const budget = () => screen.getByTestId('cron-budget-limit-input');

    openCreateEditor();
    const first = render(form);
    fireEvent.change(goal(), { target: { value: '每晚整理简报' } });
    fireEvent.change(name(), { target: { value: '晚间简报' } });
    fireEvent.change(budget(), { target: { value: '2' } });
    first.unmount();

    const restored = render(form);
    expect(goal()).toHaveProperty('value', '每晚整理简报');
    expect(name()).toHaveProperty('value', '晚间简报');
    expect(budget()).toHaveProperty('value', '2');
    closeEditor();
    restored.unmount();

    openCreateEditor();
    render(form);
    expect(goal()).toHaveProperty('value', '');
    expect(name()).toHaveProperty('value', '');
    expect(budget()).toHaveProperty('value', '');
  });

  it('简单表单已卸载时取消创建也会清空草稿', () => {
    const { openCreateEditor, closeEditor } = useCronStore.getState();
    const form = <CronSimpleCreate onDone={closeEditor} />;
    openCreateEditor();
    const first = render(form);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '整理简报' } });
    first.unmount();

    closeEditor();
    openCreateEditor();
    render(form);
    expect(screen.getByPlaceholderText(/竞品动态/)).toHaveProperty('value', '');
  });


  it.each([
    ['zh', '单次花费上限（美元，可选）', '超过该金额会停止本次运行并停用任务；留空表示不限。', '不限'],
    ['en', 'Per-run spending cap (USD, optional)', 'Over this amount the run stops and the task is switched off; leave empty for no limit.', 'No limit'],
  ] as const)('本地创建表单显示预算字段（%s）', (language, label, hint, placeholder) => {
    useAppStore.setState({ language });
    render(<CronSimpleCreate onDone={() => undefined} />);

    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText(hint)).toBeTruthy();
    expect(screen.getByTestId('cron-budget-limit-input')).toHaveProperty('placeholder', placeholder);
  });

  it('created job carries maxRunBudget typed in the simple form', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'budget-job', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '每个工作日总结 notes.txt' } });
    fireEvent.change(screen.getByTestId('cron-budget-limit-input'), { target: { value: '2' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(createJob.mock.calls[0][0]).toMatchObject({ maxRunBudget: 2 });
  });

  it('面板新建任务选了工作文件夹：createJob 载荷带 metadata.workingDirectory；未选则不带', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'folder-job', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '把这个文件夹里的笔记总结成周报' } });
    fireEvent.change(screen.getByTestId('cron-working-folder-input'), { target: { value: '/Users/me/notes' } });
    fireEvent.click(screen.getByText('创建自动化'));
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(createJob.mock.calls[0][0].metadata).toEqual({ workingDirectory: '/Users/me/notes' });
  });

  it('空预算创建为不限（null）', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'unlimited-job', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '每个工作日总结 notes.txt' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(createJob.mock.calls[0][0]).toMatchObject({ maxRunBudget: null });
  });

  it('切换云端隐藏预算字段并丢弃先前输入', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'cloud-budget-job', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '云端总结简报' } });
    fireEvent.change(screen.getByTestId('cron-budget-limit-input'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('cron-runs-on-cloud'));
    expect(screen.queryByTestId('cron-budget-limit-input')).toBeNull();
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(createJob.mock.calls[0][0]).toMatchObject({ runsOn: 'cloud', maxRunBudget: null });
  });

  it('空目标提交显示校验提示且不调 createJob', async () => {
    render(<CronSimpleCreate onDone={() => undefined} />);
    fireEvent.click(screen.getByText('创建自动化'));
    await waitFor(() => {
      expect(screen.getByText('先告诉我要做什么')).toBeTruthy();
    });
    expect(createJob).not.toHaveBeenCalled();
  });

  it('填目标提交后先出保存前确认卡，确认才走 createJob，产出 agent+cron 任务', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object),
      id: 'new-job',
      createdAt: 1,
      updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), {
      target: { value: '每天帮我盯一下竞品发布' },
    });
    const createButton = screen.getByRole('button', { name: '创建自动化' });
    expect(createButton.parentElement?.className).toContain('sticky');
    expect(createButton.parentElement?.className).toContain('-bottom-4');
    fireEvent.click(createButton);
    // 无角色任务：先复述，createJob 不被调用（N-CRON-MORNING-TRIAGE-REST1）。
    await waitFor(() => {
      expect(screen.getByTestId('cron-pending-routine-restate')).toBeTruthy();
    });
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cron-pending-routine-confirm'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const submitted = createJob.mock.calls[0][0] as CronJobDefinition;
    expect(submitted.action.type).toBe('agent');
    expect(submitted.schedule).toEqual({ type: 'cron', expression: '0 9 * * *', timezone: undefined });
    expect(submitted.enabled).toBe(true);
    expect(submitted.runsOn).toBe('local');
  });

  it('常显冻结说明，并可原地展开五行本地/云端对照后创建云端任务', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object),
      id: 'new-cloud-job',
      createdAt: 1,
      updatedAt: 1,
    } as CronJobDefinition));
    render(<CronSimpleCreate onDone={() => undefined} />);

    expect(screen.getByText('选定后不能改——想换执行位置，需要新建一个任务')).toBeTruthy();
    fireEvent.click(screen.getByText('有什么不同?'));
    const table = screen.getByTestId('cron-location-comparison');
    for (const label of ['需要应用开着', '访问本机文件 / 已登录浏览器', '每次执行环境', '权限提示', '最小触发间隔']) {
      expect(table.textContent).toContain(label);
    }

    fireEvent.click(screen.getByTestId('cron-runs-on-cloud'));
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '整理云端简报' } });
    fireEvent.click(screen.getByText('创建自动化'));
    await waitFor(() => expect(screen.getByTestId('cron-pending-routine-restate')).toBeTruthy());
    fireEvent.click(screen.getByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0][0]).toMatchObject({ runsOn: 'cloud' });
  });

  it('撞整点（默认 09:00）给错峰建议；把分钟错开后建议消失（N-CRON-RESILIENCE ②）', async () => {
    render(<CronSimpleCreate onDone={() => undefined} />);

    // 默认 daily 09:00：分钟=0，给出错峰建议（建议值 1..59 非 0）
    const hint = screen.getByTestId('cron-stagger-hint');
    expect(hint.textContent).toContain('错开到');
    const suggested = Number(hint.textContent!.match(/错开到\s*(\d+)\s*分/)?.[1]);
    expect(suggested).toBeGreaterThanOrEqual(1);
    expect(suggested).toBeLessThanOrEqual(59);

    // 分钟下拉改成 17 → 09:17：不再撞整点，建议消失
    fireEvent.change(screen.getByTestId('cron-simple-time-minute'), { target: { value: '17' } });
    expect(screen.queryByTestId('cron-stagger-hint')).toBeNull();
  });

  it('English data-testid="cron-stagger-hint" shows the suggested minute on the hour and disappears off the hour', () => {
    useAppStore.setState({ language: 'en' });
    render(<CronSimpleCreate onDone={() => undefined} />);

    const hint = screen.getByTestId('cron-stagger-hint');
    expect(hint.textContent).toContain(String(suggestCronStaggerMinute('daily 09:00')));
    expect(hint.textContent).toMatch(/[A-Za-z]/);
    expect(hint.textContent).not.toMatch(/[一-鿿]/);

    fireEvent.change(screen.getByTestId('cron-simple-time-minute'), { target: { value: '17' } });
    expect(screen.queryByTestId('cron-stagger-hint')).toBeNull();
  });

  it('云端+角色被宿主拒绝时显示本地化原因而非英文原句', async () => {
    createJob.mockRejectedValue(new Error('Role-bound agent jobs cannot run on the cloud scheduler'));
    render(<CronSimpleCreate onDone={() => undefined} />);
    fireEvent.click(screen.getByTestId('cron-runs-on-cloud'));
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '整理云端简报' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(await screen.findByText(/只能在本机运行/)).toBeTruthy();
    expect(screen.queryByText(/Role-bound/)).toBeNull();
  });

  it('选 08:30 保存 → cron 表达式 30 8 * * *（小时/分钟下拉驱动）', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object),
      id: 'new-job-830',
      createdAt: 1,
      updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), {
      target: { value: '每天八点半盯竞品' },
    });
    fireEvent.change(screen.getByTestId('cron-simple-time-hour'), { target: { value: '08' } });
    fireEvent.change(screen.getByTestId('cron-simple-time-minute'), { target: { value: '30' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const submitted = createJob.mock.calls[0][0] as CronJobDefinition;
    expect(submitted.schedule).toEqual({ type: 'cron', expression: '30 8 * * *', timezone: undefined });
  });

  it('en-US h12 区域下时间选择器仍是 24 小时双下拉，无 AM/PM、无原生 time 输入', () => {
    stubTwelveHourLocale();
    const { container } = render(<CronSimpleCreate onDone={() => undefined} />);

    expect(container.querySelector('input[type="time"]')).toBeNull();
    const picker = screen.getByTestId('cron-simple-time');
    const selects = picker.querySelectorAll('select');
    expect(selects.length).toBe(2);
    const hour = screen.getByTestId('cron-simple-time-hour') as HTMLSelectElement;
    const minute = screen.getByTestId('cron-simple-time-minute') as HTMLSelectElement;
    expect(hour.value).toBe('09');
    expect(minute.value).toBe('00');
    expect(document.body.textContent).not.toMatch(/AM|PM/);
  });

  it('只跑一次：en-US h12 区域下是日期框 + 24 小时下拉，无 AM/PM、无 datetime-local', () => {
    stubTwelveHourLocale();
    const { container } = render(<CronSimpleCreate onDone={() => undefined} />);
    fireEvent.change(screen.getByDisplayValue('每天'), { target: { value: 'once' } });

    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect((screen.getByTestId('cron-simple-once-date') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('cron-simple-once').querySelectorAll('select').length).toBe(2);
    expect(document.body.textContent).not.toMatch(/AM|PM/);
  });

  it('只跑一次：选日期 + 15 点保存 → at 的 datetime 是所选本地时间', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'once-job', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '提醒我发周报' } });
    fireEvent.change(screen.getByDisplayValue('每天'), { target: { value: 'once' } });
    fireEvent.change(screen.getByTestId('cron-simple-once-date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByTestId('cron-simple-once-time-hour'), { target: { value: '15' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const submitted = createJob.mock.calls[0][0] as CronJobDefinition;
    expect(submitted.schedule).toEqual({ type: 'at', datetime: new Date('2026-11-10T15:00').toISOString() });
    // 存下来的字符串仍是 yyyy-MM-ddTHH:mm 本地时间串（回读编辑器时的契约）
    const loaded = buildDraftFromJob({ ...submitted, id: 'j', createdAt: 1, updatedAt: 1 });
    expect(loaded.atDatetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(loaded.atDatetime).toBe('2026-11-10T15:00');
  });

  it('只跑一次：没选日期提交 → 日期框仍为空且显示“请选择执行时间”，不调 createJob', async () => {
    render(<CronSimpleCreate onDone={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '提醒我发周报' } });
    fireEvent.change(screen.getByDisplayValue('每天'), { target: { value: 'once' } });
    fireEvent.click(screen.getByText('创建自动化'));
    expect(await screen.findByText('请选择执行时间')).toBeTruthy();
    expect((screen.getByTestId('cron-simple-once-date') as HTMLInputElement).value).toBe('');
    expect(createJob).not.toHaveBeenCalled();
  });

  it.each([
    ['zh', '紧急判据（可选）', /老板发来的邮件/, '设置后，非今日必办'],
    ['en', 'Urgency rule (optional)', /only mail from my boss/, 'With a rule set, non-urgent runs'],
  ] as const)('本地模式显示紧急判据字段（%s）', (language, label, placeholder, hint) => {
    useAppStore.setState({ language });
    render(<CronSimpleCreate onDone={() => undefined} />);
    const input = screen.getByTestId('cron-simple-urgency-criteria') as HTMLInputElement;
    expect(screen.getByText(label)).toBeTruthy();
    expect(input.placeholder).toMatch(placeholder);
    expect(document.body.textContent).toContain(hint);
  });

  async function submitWith(goalText: string, urgency?: string, cloudFirst = false) {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'j', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: goalText } });
    if (urgency !== undefined) {
      fireEvent.change(screen.getByTestId('cron-simple-urgency-criteria'), { target: { value: urgency } });
    }
    if (cloudFirst) fireEvent.click(screen.getByTestId('cron-runs-on-cloud'));
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    return createJob.mock.calls[0][0] as CronJobDefinition;
  }

  it('填写判据 → createJob action 带 trim 后的 urgencyCriteria，且能回读到编辑器 draft', async () => {
    const submitted = await submitWith('盯邮件', '  只有老板发来的邮件算今天必须处理  ');
    expect(submitted.action).toMatchObject({ type: 'agent', urgencyCriteria: '只有老板发来的邮件算今天必须处理' });
    const loaded = buildDraftFromJob({ ...submitted, id: 'j', createdAt: 1, updatedAt: 1 });
    expect(loaded.agentUrgencyCriteria).toBe('只有老板发来的邮件算今天必须处理');
  });

  it('留空 → action 没有 urgencyCriteria 键', async () => {
    const submitted = await submitWith('盯邮件');
    expect(submitted.action).toHaveProperty('urgencyCriteria', undefined);
    // 线上序列化后键不存在
    expect(Object.keys(JSON.parse(JSON.stringify(submitted.action)))).not.toContain('urgencyCriteria');
  });

  it('选云端 → 字段隐藏，且先前输入的判据不进 payload', async () => {
    createJob.mockImplementation(async (input) => ({
      ...(input as object), id: 'j', createdAt: 1, updatedAt: 1,
    } as CronJobDefinition));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);
    fireEvent.change(screen.getByPlaceholderText(/竞品动态/), { target: { value: '云端简报' } });
    fireEvent.change(screen.getByTestId('cron-simple-urgency-criteria'), { target: { value: '只看老板' } });
    fireEvent.click(screen.getByTestId('cron-runs-on-cloud'));
    expect(screen.queryByTestId('cron-simple-urgency-criteria')).toBeNull();
    fireEvent.click(screen.getByText('创建自动化'));
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const submitted = createJob.mock.calls[0][0] as CronJobDefinition;
    expect(submitted.runsOn).toBe('cloud');
    expect(submitted.action).toHaveProperty('urgencyCriteria', undefined);
    // 线上序列化后键不存在
    expect(Object.keys(JSON.parse(JSON.stringify(submitted.action)))).not.toContain('urgencyCriteria');
  });
  describe('goal 里的时段词驱动未动过的控件', () => {
    const goalBox = () => screen.getByPlaceholderText(/竞品动态/);
    const hour = () => (screen.getByTestId('cron-simple-time-hour') as HTMLSelectElement).value;

    it('每晚 → 22:00 且出现提示行', () => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '每晚把下载文件夹里的文件按类型整理好' } });
      expect(hour()).toBe('22');
      expect(screen.getByTestId('cron-simple-time-hint').textContent).toContain('22:00');
    });

    it('用户改过时间后，再改目标也不覆盖，提示消失', () => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '每晚整理下载' } });
      fireEvent.change(screen.getByTestId('cron-simple-time-hour'), { target: { value: '21' } });
      expect(screen.queryByTestId('cron-simple-time-hint')).toBeNull();
      fireEvent.change(goalBox(), { target: { value: '每晚整理下载文件' } });
      expect(hour()).toBe('21');
    });

    it('没有时段词 → 09:00 无提示；早上词 → 09:00 无提示', () => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '整理下载' } });
      expect(hour()).toBe('09');
      fireEvent.change(goalBox(), { target: { value: '每天早上整理下载' } });
      expect(hour()).toBe('09');
      expect(screen.queryByTestId('cron-simple-time-hint')).toBeNull();
    });

    it('每周五晚上 → 每周 + 周五 + 22:00；工作日 → 工作日', () => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '每周五晚上写周报' } });
      expect(hour()).toBe('22');
      expect(screen.getByText('周五')).toBeTruthy();
      fireEvent.change(goalBox(), { target: { value: '工作日检查邮件' } });
      expect(screen.queryByText('周五')).toBeNull();
    });

    it('F15 只填目标句，提交周一九点的排程', async () => {
      createJob.mockImplementation(async (input) => ({ ...(input as object), id: 'j', createdAt: 1, updatedAt: 1 } as CronJobDefinition));
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '每周一早上 9 点帮我整理周报' } });
      expect(hour()).toBe('09');
      fireEvent.click(screen.getByText('创建自动化'));
      fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
      await waitFor(() => expect(createJob).toHaveBeenCalled());
      expect(createJob.mock.calls[0][0]).toMatchObject({ schedule: { type: 'cron', expression: '0 9 * * 1' } });
    });

    it('英文 nightly → 22:00；提交后 cron 小时为 22', async () => {
      createJob.mockImplementation(async (input) => ({ ...(input as object), id: 'j', createdAt: 1, updatedAt: 1 } as CronJobDefinition));
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: 'nightly tidy downloads' } });
      expect(hour()).toBe('22');
      fireEvent.click(screen.getByText('创建自动化'));
      fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
      await waitFor(() => expect(createJob).toHaveBeenCalled());
      expect((createJob.mock.calls[0][0] as CronJobDefinition).schedule).toMatchObject({ type: 'cron', expression: '0 22 * * *' });
    });

    it.each([['每天下午3点汇总', '15'], ['每天傍晚6点', '18'], ['每晚12点', '00'], ['每天早上8点整理昨天下午的会议纪要', '08'], ['每天上午5点前，中午汇总', '05']])('%s → 小时 %s', (goal, h) => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: goal } });
      expect(hour()).toBe(h);
    });

    it('English UI copy for the hint', () => {
      useAppStore.setState({ language: 'en' });
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(screen.getByPlaceholderText(/competitor/i), { target: { value: 'nightly tidy downloads' } });
      expect(screen.getByTestId('cron-simple-time-hint').textContent)
        .toBe('Set to 22:00 because your task says “nightly” — change it if you like');
    });

    it('晚上8点 → 20:00（显式钟点胜出）', () => {
      render(<CronSimpleCreate onDone={vi.fn()} />);
      fireEvent.change(goalBox(), { target: { value: '每天晚上8点备份' } });
      expect(hour()).toBe('20');
    });
  });
});
