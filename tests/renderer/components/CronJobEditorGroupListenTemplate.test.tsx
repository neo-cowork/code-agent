// @vitest-environment jsdom
// ============================================================================
// 群监听模板的填参步骤（N-CRON-EVENT-CREATE-CHAT 验收 ②）：
// Automations → 新建 → 从模板创建 → 群监听卡 → 填参步骤只有「要做什么」一句话 +
// CronEventScheduleFields（触发账号/群/预算预填 0.5）—— 不出现 Agent 类型、
// Context(JSON)、调度类型、运行位置这些专家字段；填完创建的 createJob 载荷是
// event 调度 + agent 动作（prompt = 那句话）+ 本机 + 预算 0.5。
// ============================================================================
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelAccount } from '../../../src/shared/contract/channel';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { cronCenterZh } from '../../../src/renderer/i18n/cronCenter';

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(() => () => undefined),
}));

const cronStore = vi.hoisted(() => ({
  createJob: vi.fn(),
  updateJob: vi.fn(),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({ default: ipc }));
vi.mock('../../../src/renderer/stores/cronStore', () => ({
  useCronStore: () => cronStore,
}));
vi.mock('../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => [],
}));

import { CronJobEditor } from '../../../src/renderer/components/features/cron/CronJobEditor';

const feishuAccount: ChannelAccount = {
  id: 'account-feishu',
  name: '工作飞书',
  type: 'feishu',
  config: { type: 'feishu', appId: 'app-id', appSecret: 'app-secret' },
  status: 'connected',
  enabled: true,
  createdAt: 1,
};

const createdJob = {
  id: 'job-group-listen',
  name: '群监听',
  createdAt: 1,
  updatedAt: 1,
} as unknown as CronJobDefinition;

/** 模板字段的 FormField 没挂 htmlFor，按「标签文本 → 同级控件」取输入元素（同 CronEventEditor 测试）。 */
function controlForLabel(label: string | RegExp): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const labelEl = screen.getByText(label);
  const control = labelEl.parentElement?.querySelector('input, textarea, select');
  if (!control) throw new Error(`no control found for label ${label}`);
  return control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}

async function openGroupListenFillStep(): Promise<void> {
  render(<CronJobEditor isOpen job={null} onClose={() => undefined} />);
  fireEvent.click(screen.getByText('从模板创建'));
  fireEvent.click(await screen.findByText('群监听'));
  // 填参步骤渲染出来：一句话字段在场。
  expect(await waitFor(() => controlForLabel(/^要做什么/))).toBeTruthy();
}

describe('group-listen template fill step', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipc.invoke.mockImplementation(async (channel: string, accountId?: string) => {
      if (channel === IPC_CHANNELS.CHANNEL_LIST_ACCOUNTS) return [feishuAccount];
      if (channel === IPC_CHANNELS.CHANNEL_LIST_CONVERSATIONS && accountId === feishuAccount.id) {
        return { supported: true, conversations: [{ id: 'oc_release', name: '发布群' }] };
      }
      return undefined;
    });
    cronStore.createJob.mockResolvedValue(createdJob);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('opens the group listen fill step with budget 0.5 directly from Add automation', async () => {
    render(<CronJobEditor isOpen job={null} onClose={() => undefined} />);
    expect(screen.getByText('有事发生时运行：')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '👂 群监听' }));
    expect(await waitFor(() => controlForLabel(/^要做什么/))).toBeTruthy();
    expect((screen.getByLabelText(/^单次预算上限/) as HTMLInputElement).value).toBe('0.5');
  });

  it('shows account/group/budget and the one-liner only — no expert fields', async () => {
    await openGroupListenFillStep();

    expect(await screen.findByLabelText(/^触发账号/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '创建任务' }).disabled).toBe(true);
    expect(screen.getByTestId('cron-event-validation').textContent)
      .toBe(cronCenterZh.cronCenter.eventValidation['invalid-schedule']);
    expect(cronStore.createJob).not.toHaveBeenCalled();

    // 预算预填 0.5。
    const budget = screen.getByLabelText(/^单次预算上限/) as HTMLInputElement;
    expect(budget.value).toBe('0.5');

    // 专家字段一律不出现：调度类型 / Agent 类型 / Context(JSON) / 运行位置选择器。
    expect(screen.queryByText('调度类型')).toBeNull();
    expect(screen.queryByText('执行方式')).toBeNull();
    expect(screen.queryByText('Context')).toBeNull();
    expect(screen.queryByTestId('cron-runs-on-selector')).toBeNull();
  });

  it('blocks creation until a group is picked, then creates the event job payload', async () => {
    await openGroupListenFillStep();

    fireEvent.change(controlForLabel(/^要做什么/), { target: { value: '有人提到发布就总结给我' } });
    const create = screen.getByRole<HTMLButtonElement>('button', { name: '创建任务' });
    fireEvent.change(await screen.findByLabelText(/^触发账号/), { target: { value: feishuAccount.id } });
    const chatSelect = await screen.findByLabelText<HTMLSelectElement>('要监听的群');
    expect(create.disabled).toBe(true);
    expect(screen.getByTestId('cron-event-chat-required').textContent).toContain('请先选择要监听的群');
    expect(chatSelect.selectedOptions[0]).toMatchObject({ disabled: true, text: '要监听的群' });
    fireEvent.click(create);
    expect(cronStore.createJob).not.toHaveBeenCalled();

    fireEvent.change(chatSelect, { target: { value: 'oc_release' } });
    expect(chatSelect.value).toBe('oc_release');
    expect(create.disabled).toBe(false);

    fireEvent.click(screen.getByText('创建任务'));
    // 无角色（模板没选角色）先过保存前确认卡（N-CRON-MORNING-TRIAGE-REST1），确认才落库。
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(cronStore.createJob).toHaveBeenCalledTimes(1));
    const payload = cronStore.createJob.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.schedule).toEqual({
      type: 'event', source: 'channel', eventName: 'message', accountId: 'account-feishu', chatId: 'oc_release',
    });
    expect(payload.scheduleType).toBe('event');
    expect(payload.runsOn).toBe('local');
    expect(payload.maxRunBudget).toBe(0.5);
    expect((payload.action as Record<string, unknown>).prompt).toBe('有人提到发布就总结给我');
    expect((payload.action as Record<string, unknown>).type).toBe('agent');
  });

  it('saves all chats only after an explicit choice and resets that choice when the scope changes', async () => {
    const secondAccount = { ...feishuAccount, id: 'account-other', name: '另一个账号' };
    ipc.invoke.mockImplementation(async (channel: string, accountId?: string) => {
      if (channel === IPC_CHANNELS.CHANNEL_LIST_ACCOUNTS) return [feishuAccount, secondAccount];
      if (channel === IPC_CHANNELS.CHANNEL_LIST_CONVERSATIONS) {
        return accountId === feishuAccount.id
          ? { supported: true, conversations: [{ id: 'oc_release', name: '发布群' }] }
          : { supported: false, conversations: [] };
      }
      return undefined;
    });
    await openGroupListenFillStep();
    fireEvent.change(controlForLabel(/^要做什么/), { target: { value: '总结发布消息' } });
    const account = await screen.findByLabelText(/^触发账号/);
    const create = screen.getByRole<HTMLButtonElement>('button', { name: '创建任务' });
    fireEvent.change(account, { target: { value: feishuAccount.id } });
    fireEvent.click(await screen.findByTestId('cron-event-chat-choose-any'));
    expect(screen.getByTestId('cron-event-chat-any-chosen').textContent).toContain('包括私聊');
    expect(create.disabled).toBe(false);

    fireEvent.change(account, { target: { value: secondAccount.id } });
    const chatInput = await screen.findByLabelText('要监听的群 ID');
    expect(screen.queryByTestId('cron-event-chat-any-chosen')).toBeNull();
    expect(create.disabled).toBe(true);
    fireEvent.change(chatInput, { target: { value: '   ' } });
    expect(create.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('cron-event-chat-choose-any'));
    expect(screen.getByTestId('cron-event-chat-any-chosen').textContent).toContain('包括私聊');
    expect(create.disabled).toBe(false);
    fireEvent.change(chatInput, { target: { value: 'oc_release' } });
    fireEvent.change(chatInput, { target: { value: '' } });
    expect(create.disabled).toBe(true);

    fireEvent.change(account, { target: { value: feishuAccount.id } });
    fireEvent.click(await screen.findByTestId('cron-event-chat-choose-any'));
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(cronStore.createJob).toHaveBeenCalledTimes(1));
    expect(cronStore.createJob.mock.calls[0]?.[0].schedule).toEqual({
      type: 'event', source: 'channel', eventName: 'message', accountId: feishuAccount.id,
    });
  });

  it('limit boxes in the fill step flow into the createJob payload', async () => {
    await openGroupListenFillStep();
    fireEvent.change(controlForLabel(/^要做什么/), { target: { value: '总结催款' } });
    fireEvent.change(await screen.findByLabelText(/^触发账号/), { target: { value: feishuAccount.id } });
    fireEvent.change(await screen.findByLabelText('要监听的群'), { target: { value: 'oc_release' } });
    fireEvent.change(screen.getByTestId('cron-event-prefilter-input'), { target: { value: '只处理催款的消息' } });
    fireEvent.change(screen.getByTestId('cron-event-max-runs-input'), { target: { value: '10' } });
    fireEvent.click(screen.getByText('创建任务'));
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    await waitFor(() => expect(cronStore.createJob).toHaveBeenCalledTimes(1));
    const payload = cronStore.createJob.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.schedule).toEqual({
      type: 'event', source: 'channel', eventName: 'message', accountId: 'account-feishu', chatId: 'oc_release',
      prefilter: '只处理催款的消息', maxRunsPerHour: 10,
    });
  });

  it('clears the required-fields banner as the last missing field is filled', async () => {
    render(<CronJobEditor isOpen job={null} onClose={() => undefined} />);
    fireEvent.click(screen.getByText('从模板创建'));
    fireEvent.click(await screen.findByText('飞书表格行变更监听'));

    fireEvent.click(screen.getByText('创建任务'));
    expect(await screen.findByText('请填写：Base App Token、数据表 ID')).toBeTruthy();

    fireEvent.change(controlForLabel('Base App Token'), { target: { value: 'app_token' } });
    await waitFor(() => expect(screen.getByText('请填写：数据表 ID')).toBeTruthy());
    fireEvent.change(controlForLabel('数据表 ID'), { target: { value: 'tbl_123' } });
    await waitFor(() => expect(screen.queryByText('请填写：数据表 ID')).toBeNull());
  });

  it('keeps a save error visible while editing a valid template field', async () => {
    cronStore.createJob.mockRejectedValueOnce(new Error('保存失败'));
    render(<CronJobEditor isOpen job={null} onClose={() => undefined} />);
    fireEvent.click(screen.getByText('从模板创建'));
    fireEvent.click(await screen.findByText('网页更新提醒'));

    const url = controlForLabel('网页地址');
    fireEvent.change(url, { target: { value: 'https://example.com' } });
    fireEvent.click(screen.getByText('创建任务'));
    expect(cronStore.createJob).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));
    expect(await screen.findByText('保存失败')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cron-pending-routine-back'));

    fireEvent.change(controlForLabel('网页地址'), { target: { value: 'https://example.org' } });
    expect(screen.getByText('保存失败')).toBeTruthy();
  });
});
