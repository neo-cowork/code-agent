// @vitest-environment jsdom
// ============================================================================
// 保存后复述视图的入口测试（N-ROLE-ROUTINE-RESTATE）：
// CronSimpleCreate / CronJobEditor（create + update）保存角色绑定任务后切换到
// 只读「已保存」视图，三行取自保存返回的记录而非表单状态；Done 才关闭；
// 非角色任务照旧立即关闭。
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract';
import { UNSORTED_PROJECT_ID, UNSORTED_PROJECT_NAME } from '../../../src/shared/contract/project';

const mocks = vi.hoisted(() => ({
  listJobs: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  listRoles: vi.fn(),
  listProjects: vi.fn(),
}));

// 传输层 mock、store 动作走真实现：createJob/updateJob 成功后是否误关编辑器
// （isEditorOpen）是本单踩过的真集成坑，必须在入口测试里被钉住。
vi.mock('../../../src/renderer/services/cronClient', () => {
  const transport = {
    listJobs: mocks.listJobs,
    createJob: mocks.createJob,
    updateJob: mocks.updateJob,
    deleteJob: vi.fn().mockResolvedValue(true),
    triggerJob: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getRecentExecutions: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    generateFromPrompt: vi.fn(),
    getGroupListenCheck: vi.fn(),
    startGroupListenCheck: vi.fn(),
    grantLoginPassThrough: vi.fn(),
  };
  return { cronClient: transport, default: transport };
});
vi.mock('../../../src/renderer/services/rolesClient', () => ({
  listRoles: mocks.listRoles,
}));
vi.mock('../../../src/renderer/services/projectClient', () => ({
  listProjects: mocks.listProjects,
}));
vi.mock('../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => [],
}));
vi.mock('../../../src/renderer/components/features/cron/useChannelCatalog', () => ({
  useChannelCatalog: () => ({
    accounts: [{ id: 'acc-1', type: 'feishu', name: '工作飞书' }],
    accountsLoading: false,
    conversationsByAccount: {
      'acc-1': { supported: true, conversations: [{ id: 'chat-1', name: '项目群' }], loading: false },
    },
  }),
  useEventScheduleNames: () => () => ({}),
}));

import { CronSimpleCreate } from '../../../src/renderer/components/features/cron/CronSimpleCreate';
import { CronJobEditor } from '../../../src/renderer/components/features/cron/CronJobEditor';
import { PendingRoutineRestate } from '../../../src/renderer/components/features/cron/PendingRoutineRestate';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput } from '../../../src/renderer/components/features/cron/types';
import { SavedRoutineRestate } from '../../../src/renderer/components/features/cron/SavedRoutineRestate';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

/** 保存返回的角色绑定记录：字段刻意与表单会产生的值不同（行跟记录不跟表单）。 */
function savedRoleJob(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
  return {
    id: 'job-saved',
    runsOn: 'local',
    name: '记录里的任务名',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'agent', agentType: 'default', prompt: '记录里的目标', roleId: 'role-x' },
    resultChannel: '工作飞书:chat-1',
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function existingRoleJob(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
  return savedRoleJob({
    id: 'job-edit',
    name: '编辑前的旧名字',
    resultChannel: undefined,
    ...overrides,
  });
}

function rowValue(key: string): string {
  const root = screen.getByTestId('cron-saved-routine-restate');
  return root.querySelector(`[data-saved-routine-value="${key}"]`)?.textContent ?? '';
}

function rowCount(): number {
  return screen.getByTestId('cron-saved-routine-restate')
    .querySelectorAll('[data-saved-routine-row]').length;
}

beforeEach(() => {
  mocks.listJobs.mockResolvedValue([]);
  mocks.listRoles.mockResolvedValue([{ roleId: 'role-x', displayName: '小星' }]);
  mocks.listProjects.mockResolvedValue([]);
  // store 动作保持真实现（createJob/updateJob 走上面的传输层 mock），
  // 只复位数据字段；isEditorOpen 由用例显式摆位后断言 store 的开合。
  useCronStore.setState({
    jobs: [],
    stats: null,
    latestExecutions: {},
    executionsByJobId: {},
    recentExecutions: [],
    selectedJobId: null,
    filterMode: 'all',
    searchQuery: '',
    isLoading: false,
    isEditorOpen: false,
    editingJobId: null,
    copyingJobId: null,
    error: null,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
});

describe('CronSimpleCreate 保存后复述', () => {
  it.each([
    { language: 'en', projectId: UNSORTED_PROJECT_ID, label: 'Unsorted' },
    { language: 'zh', projectId: UNSORTED_PROJECT_ID, label: '未分类' },
    { language: 'en', projectId: 'custom-project', label: UNSORTED_PROJECT_NAME },
  ] as const)('$language saved archive shows $label for $projectId', async ({ language, projectId, label }) => {
    useAppStore.setState({ language });
    mocks.listProjects.mockResolvedValue([{ id: projectId, name: UNSORTED_PROJECT_NAME }]);
    mocks.createJob.mockImplementation(async (input: Pick<CronJobDefinition, 'action'>) => (
      savedRoleJob({ action: input.action })
    ));
    const onDone = vi.fn();
    render(<CronSimpleCreate onDone={onDone} />);

    const option = await screen.findByRole('option', { name: label });
    fireEvent.change(option.closest('select')!, { target: { value: projectId } });
    const expert = await screen.findByRole('option', { name: '小星' });
    fireEvent.change(expert.closest('select')!, { target: { value: 'role-x' } });
    fireEvent.change(screen.getByPlaceholderText(/Read competitor updates|竞品动态/), {
      target: { value: 'Tidy my downloads folder every night' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^(Create automation|创建自动化)$/ }));

    await waitFor(() => expect(rowValue('archive')).toBe(label));
    expect(mocks.createJob).toHaveBeenCalledWith(expect.objectContaining({
      action: expect.objectContaining({ roleId: 'role-x', libraryProjectId: projectId }),
    }));
    expect(screen.queryByTestId('cron-pending-routine-restate')).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('角色绑定任务保存后：三行跟保存返回的记录（不是表单值），Done 才关闭', async () => {
    mocks.createJob.mockResolvedValue(savedRoleJob());
    const onDone = vi.fn();
    useCronStore.setState({ isEditorOpen: true });
    render(<CronSimpleCreate onDone={onDone} />);

    // 表单里填的是另一套值；createJob 返回的记录与之不同。
    fireEvent.change(screen.getByPlaceholderText('例如：读一遍我关注的竞品动态，整理成简报'), {
      target: { value: '表单里填的目标' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建自动化' }));

    // 表单没选角色 = 无角色输入：先过保存前确认卡，确认后才落库
    //（N-CRON-MORNING-TRIAGE-REST1）。
    fireEvent.click(await screen.findByTestId('cron-pending-routine-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    });
    expect(onDone).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });
    expect(rowValue('what')).not.toContain('表单里填的目标');
    expect(rowValue('when')).toBe('每天 09:00');
    expect(rowValue('result')).toBe('工作飞书 · 项目群');
    // 真集成钉子：store 不得把编辑器关掉（否则 Modal 连带复述视图卸载）。
    expect(useCronStore.getState().isEditorOpen).toBe(true);

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('非角色任务：先出保存前确认卡，确认后才 createJob 并关闭（不出复述视图）', async () => {
    mocks.createJob.mockResolvedValue(savedRoleJob({
      action: { type: 'agent', agentType: 'default', prompt: '记录里的目标' },
      resultChannel: undefined,
    }));
    const onDone = vi.fn();
    useCronStore.setState({ isEditorOpen: true });
    render(<CronSimpleCreate onDone={onDone} />);

    fireEvent.change(screen.getByPlaceholderText('例如：读一遍我关注的竞品动态，整理成简报'), {
      target: { value: '普通目标' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建自动化' }));

    // 无角色输入先挂起：createJob 零调用，保存后复述视图不出现（那张卡只给角色绑定）。
    await waitFor(() => {
      expect(screen.getByTestId('cron-pending-routine-restate')).toBeTruthy();
    });
    expect(mocks.createJob).not.toHaveBeenCalled();
    expect(screen.queryByTestId('cron-saved-routine-restate')).toBeNull();

    fireEvent.click(screen.getByTestId('cron-pending-routine-confirm'));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledTimes(1);
    });
    expect(mocks.createJob).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('cron-saved-routine-restate')).toBeNull();
    // 非角色任务：store 照旧关掉编辑器。
    await waitFor(() => {
      expect(useCronStore.getState().isEditorOpen).toBe(false);
    });
  });
});

/** 与 CronCenterPanel 同形的最小挂载：job/copySource 从 store 的 jobs 派生。
 * 静态字面量 props 测不出「保存后 refresh() 用 IPC 新对象换掉 prop 身份」的形状
 * （r2 返修根因），必须走真 store 订阅让身份抖动真实传进编辑器。 */
function EditorFromStore() {
  const isEditorOpen = useCronStore((s) => s.isEditorOpen);
  const jobs = useCronStore((s) => s.jobs);
  const editingJobId = useCronStore((s) => s.editingJobId);
  const copyingJobId = useCronStore((s) => s.copyingJobId);
  const closeEditor = useCronStore((s) => s.closeEditor);
  const editingJob = React.useMemo(
    () => jobs.find((j) => j.id === editingJobId) || null,
    [jobs, editingJobId],
  );
  const copyingJob = React.useMemo(
    () => jobs.find((j) => j.id === copyingJobId) || null,
    [jobs, copyingJobId],
  );
  return (
    <CronJobEditor
      isOpen={isEditorOpen}
      job={editingJob}
      copySource={copyingJob}
      onClose={closeEditor}
    />
  );
}

describe('CronJobEditor 保存后复述', () => {
  it('update 路径：保存角色绑定任务后切换复述视图，行跟 updateJob 返回的记录', async () => {
    mocks.updateJob.mockResolvedValue(savedRoleJob({ id: 'job-edit' }));
    const onClose = vi.fn();
    useCronStore.setState({ isEditorOpen: true });
    render(<CronJobEditor isOpen job={existingRoleJob()} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });
    expect(rowValue('when')).toBe('每天 09:00');
    expect(rowValue('result')).toBe('工作飞书 · 项目群');
    expect(useCronStore.getState().isEditorOpen).toBe(true);

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('create 路径（复制角色绑定任务）：createJob 返回角色绑定时切换复述视图', async () => {
    mocks.createJob.mockResolvedValue(savedRoleJob());
    const onClose = vi.fn();
    useCronStore.setState({ isEditorOpen: true });
    render(<CronJobEditor isOpen job={null} copySource={existingRoleJob({ runsOn: 'cloud' })} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('非角色任务的 update：先出保存前确认卡，确认后才 updateJob 并关闭', async () => {
    mocks.updateJob.mockResolvedValue(savedRoleJob({
      id: 'job-edit',
      action: { type: 'agent', agentType: 'default', prompt: '记录里的目标' },
    }));
    const onClose = vi.fn();
    useCronStore.setState({ isEditorOpen: true });
    render(
      <CronJobEditor
        isOpen
        job={savedRoleJob({
          id: 'job-edit',
          name: '无角色任务',
          action: { type: 'agent', agentType: 'default', prompt: '无角色 prompt' },
        })}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    // 无角色输入先挂起：updateJob 零调用。
    await waitFor(() => {
      expect(screen.getByTestId('cron-pending-routine-restate')).toBeTruthy();
    });
    expect(mocks.updateJob).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cron-pending-routine-confirm'));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(mocks.updateJob).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('cron-saved-routine-restate')).toBeNull();
    await waitFor(() => {
      expect(useCronStore.getState().isEditorOpen).toBe(false);
    });
  });
});

// N-ROLE-ROUTINE-RESTATE-FU1-FU1：既有停用云端副本的复述视图保留第四行「状态」；
// 新角色副本已不能再存到云端，这里直接输入 legacy 记录，不绕过新保存护栏。
describe('SavedRoutineRestate · 既有停用云端副本的第四行「状态」', () => {
  it('legacy 停用云端副本：四行，status 行告诉用户当前停用', async () => {
    const onClose = vi.fn();
    render(<SavedRoutineRestate job={savedRoleJob({ runsOn: 'cloud', enabled: false })} onDone={onClose} />);

    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });
    expect(rowCount()).toBe(4);
    expect(
      screen.getByTestId('cron-saved-routine-restate')
        .querySelector('[data-saved-routine-row="status"]'),
    ).toBeTruthy();
    expect(rowValue('status')).toBe('当前已停用，点启用后才会按时跑');

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('启用记录不出现第四行（仍恰好三行）', async () => {
    const onClose = vi.fn();
    render(<SavedRoutineRestate job={savedRoleJob({ runsOn: 'cloud', enabled: true })} onDone={onClose} />);

    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });
    expect(rowCount()).toBe(3);
    expect(
      screen.getByTestId('cron-saved-routine-restate')
        .querySelector('[data-saved-routine-row="status"]'),
    ).toBeNull();

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('en 语言档：停用副本的 status 行是英文停用提示', async () => {
    useAppStore.setState({ language: 'en' });
    const onClose = vi.fn();
    render(<SavedRoutineRestate job={savedRoleJob({ runsOn: 'cloud', enabled: false })} onDone={onClose} />);

    expect(rowCount()).toBe(4);
    await waitFor(() => {
      expect(rowValue('status')).toBe('Currently paused — it will only run on schedule after you turn it on.');
    });

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CronJobEditor 保存后复述 · refresh 换 prop 身份（r2 回归）', () => {
  it('update 路径：保存后 jobs 被新对象替换（prop 换身份），复述视图不被重置', async () => {
    // listJobs 每次调用都返回全新对象（模拟 IPC 往返），每次 refresh prop 身份必换。
    const updatedFromServer = () => savedRoleJob({ id: 'job-edit', name: '更新后的任务名' });
    mocks.updateJob.mockImplementation(async () => updatedFromServer());
    mocks.listJobs.mockImplementation(async () => [updatedFromServer()]);
    const initialJob = existingRoleJob();
    useCronStore.setState({ jobs: [initialJob], isEditorOpen: true, editingJobId: 'job-edit' });
    render(<EditorFromStore />);

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    });
    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });

    // 复述视图在场时再触发一次 store refresh（编辑器开着时面板级刷新/挂载刷新
    // 都会换掉 jobs 身份）：reset effect 因 job prop 换身份重跑，旧实现无条件
    // setSavedJob(null) 会把视图重置回编辑表单——此处即 r2 红点。
    const jobWhileViewShown = useCronStore.getState().jobs[0];
    await act(async () => {
      await useCronStore.getState().refresh();
    });
    expect(useCronStore.getState().jobs[0]).not.toBe(jobWhileViewShown);
    await act(async () => {});
    expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    expect(useCronStore.getState().isEditorOpen).toBe(true);

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    await waitFor(() => {
      expect(useCronStore.getState().isEditorOpen).toBe(false);
    });
  });

  it('copy 路径：保存后 jobs 被新对象替换（copySource 换身份），复述视图不被重置', async () => {
    const createdFromServer = () => savedRoleJob();
    mocks.createJob.mockImplementation(async () => createdFromServer());
    mocks.listJobs.mockImplementation(async () => [existingRoleJob({ runsOn: 'cloud' }), createdFromServer()]);
    const initialSource = existingRoleJob({ runsOn: 'cloud' });
    useCronStore.setState({ jobs: [initialSource], isEditorOpen: true, copyingJobId: 'job-edit' });
    render(<EditorFromStore />);

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    });
    await waitFor(() => {
      expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');
    });

    const sourceWhileViewShown = useCronStore.getState().jobs[0];
    await act(async () => {
      await useCronStore.getState().refresh();
    });
    expect(useCronStore.getState().jobs[0]).not.toBe(sourceWhileViewShown);
    await act(async () => {});
    expect(screen.getByTestId('cron-saved-routine-restate')).toBeTruthy();
    expect(rowValue('what')).toBe('由 小星 执行：记录里的目标');

    fireEvent.click(screen.getByTestId('cron-saved-routine-done'));
    await waitFor(() => {
      expect(useCronStore.getState().isEditorOpen).toBe(false);
    });
  });
});

describe('SavedRoutineRestate · 归档项目行', () => {
  const archived = (id: string) => savedRoleJob({
    action: { type: 'agent', agentType: 'default', prompt: '记录里的目标', roleId: 'role-x', libraryProjectId: id },
  });

  it('zh：archive 行显示项目名，不透出 id', async () => {
    mocks.listProjects.mockResolvedValue([{ id: 'proj-abc', name: '季度复盘' }]);
    render(<SavedRoutineRestate job={archived('proj-abc')} onDone={vi.fn()} />);
    await waitFor(() => expect(rowValue('archive')).toBe('季度复盘'));
    expect(screen.getByTestId('cron-saved-routine-restate').textContent).toContain('产出归档到');
    expect(screen.getByTestId('cron-saved-routine-restate').textContent).not.toContain('proj-abc');
    expect(rowCount()).toBe(4);
  });

  it('en：标签与兜底都是英文；项目已删时落兜底而非 id', async () => {
    useAppStore.setState({ language: 'en' });
    mocks.listProjects.mockResolvedValue([]);
    render(<SavedRoutineRestate job={archived('proj-gone')} onDone={vi.fn()} />);
    await waitFor(() => expect(rowValue('archive')).toBe('The project you picked (name unavailable)'));
    expect(screen.getByTestId('cron-saved-routine-restate').textContent).toContain('Archive output to');
    expect(screen.getByTestId('cron-saved-routine-restate').textContent).not.toContain('proj-gone');
  });

  it('listProjects 失败：兜底文案，不抛', async () => {
    mocks.listProjects.mockRejectedValue(new Error('boom'));
    render(<SavedRoutineRestate job={archived('proj-abc')} onDone={vi.fn()} />);
    await waitFor(() => expect(rowValue('archive')).toBe('所选项目（名称暂时读不到）'));
  });

  it('无归档项目：不出 archive 行（三行不变）', async () => {
    render(<SavedRoutineRestate job={savedRoleJob()} onDone={vi.fn()} />);
    await waitFor(() => expect(rowValue('what')).toBe('由 小星 执行：记录里的目标'));
    expect(rowCount()).toBe(3);
  });
});

describe('morning-triage restate cards', () => {
  it.each([
    ['zh', '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。'],
    ['en', 'Review unread emails, chat messages, and calendar changes since last night, then group them by urgency.'],
  ] as const)('shows plain-language intent before and after saving (%s)', (language, summary) => {
    useAppStore.setState({ language });
    const template = CRON_TEMPLATES.find(({ id }) => id === 'morning-triage')!;
    const draft = template.generate({}, language);
    const input = buildCronJobInput(draft);
    expect(input.action).toMatchObject({ prompt: draft.agentPrompt });

    const view = render(<PendingRoutineRestate input={input} confirming={false} onConfirm={vi.fn()} onBack={vi.fn()} />);
    const pending = screen.getByTestId('cron-pending-routine-restate');
    expect(pending.querySelector('[data-pending-routine-value="what"]')?.textContent).toBe(summary);
    expect(pending.textContent).not.toMatch(/\bIM\b|<[^>]+>/);

    view.rerender(<SavedRoutineRestate job={{ ...savedRoleJob(), ...input }} onDone={vi.fn()} />);
    expect(rowValue('what')).toBe(summary);
    expect(screen.getByTestId('cron-saved-routine-restate').textContent).not.toMatch(/\bIM\b|<[^>]+>/);
  });
});
