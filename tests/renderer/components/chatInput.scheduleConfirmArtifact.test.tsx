// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createJob: vi.fn(),
  getRecentExecutions: vi.fn().mockResolvedValue([]),
  language: 'zh' as 'zh' | 'en',
  toast: { show: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/renderer/services/cronClient', async (importOriginal) => ({
  // runScheduleCreation 用 instanceof CronHookError 分辨失败原因：错误类必须是真的。
  CronHookError: (await importOriginal<typeof import('../../../src/renderer/services/cronClient')>()).CronHookError,
  cronClient: {
    createJob: mocks.createJob,
    getRecentExecutions: mocks.getRecentExecutions,
  },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: mocks.toast }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: mocks.language === 'en' ? en : zh, language: mocks.language }) };
});

import {
  useChatInputSubmit,
  type UseChatInputSubmitParams,
} from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { getArtifactRefreshMetadata, findStandingRefreshJob } from '@shared/artifactStandingRefresh';
import { buildPendingScheduleDraft, useScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';

const generatedDraft = {
  name: '每日邮件巡检',
  description: '每天查看邮件并汇总重点',
  enabled: true,
  scheduleType: 'every',
  schedule: { type: 'every', interval: 1, unit: 'days' },
  action: { type: 'agent', agentType: 'default', prompt: '查看邮件并汇总重点' },
  restatement: { what: '检查新邮件和需要跟进的事项', notifyWhen: '发现高优先级或需要回复的邮件' },
};

const createdJob = {
  ...generatedDraft,
  id: 'job-1',
  createdAt: 1,
  updatedAt: 1,
  nextRunAt: 2,
};

function makeParams(overrides: Partial<UseChatInputSubmitParams> = {}): UseChatInputSubmitParams {
  return {
    value: '',
    attachments: [],
    voiceInputContext: null,
    pendingAppshot: null,
    pendingPromptCommand: null,
    pendingAgentSelection: null,
    currentSessionId: 'session-1',
    isProcessing: false,
    disabled: false,
    isUploading: false,
    onSend: vi.fn().mockResolvedValue(true),
    agentEntries: [],
    buildEnvelope: vi.fn((content: string) => ({ content })) as never,
    openAgentCommand: vi.fn(),
    addToInputHistory: vi.fn(),
    clearAppshot: vi.fn(),
    inputAreaRef: { current: { focus: vi.fn() } } as React.RefObject<any>,
    setValue: vi.fn(),
    setAttachments: vi.fn(),
    setVoiceInputContext: vi.fn(),
    setPendingPromptCommand: vi.fn(),
    setPendingAgentSelection: vi.fn(),
    setScheduleComposerOpen: vi.fn(),
    openGoalConfirm: vi.fn(),
    closeGoalConfirm: vi.fn(),
    openSeedComposer: vi.fn(),
    setActiveAgentId: vi.fn(),
    ...overrides,
  };
}

function useScheduleSubmitHarness() {
  const schedule = useScheduleDraft('session-1');
  const submit = useChatInputSubmit(makeParams({ scheduleDraft: schedule }));
  return { ...schedule, ...submit };
}

describe('standing artifact refresh confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.language = 'zh';
    mocks.createJob.mockResolvedValue(createdJob);
  });

  it.each([
    ['zh', '每天早上 08:00 更新 reports/tracker.md', '更新文件'],
    ['en', 'Update reports/tracker.md every morning at 08:00', 'File to update'],
  ] as const)('names the target in %s and persists standing refresh on confirmation', async (language, description, label) => {
    mocks.language = language;
    const target = '/workspace/reports/tracker.md';
    const schedule = { type: 'cron', expression: '0 8 * * *' };
    const draft = buildPendingScheduleDraft({
      ...generatedDraft, schedule, scheduleType: 'cron',
    }, description, 'session-1', undefined, undefined, target);
    expect(draft).not.toBeNull();
    const { result } = renderHook(() => useScheduleSubmitHarness());
    act(() => { result.current.storePendingScheduleDraft({ ...draft!, requestId: 'request-1' }); });
    const { container } = render(<ScheduleConfirmCard draft={result.current.pendingScheduleDraft!}
      confirming={false} onConfirm={result.current.confirmScheduleCreation} onDismiss={vi.fn()} />);
    const row = container.querySelector('[data-schedule-row="targetArtifact"]');
    expect(row?.textContent).toContain(label);
    expect(row?.textContent).toContain(target);
    expect(mocks.createJob).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(container.querySelector('[data-schedule-confirm-submit]')!); });
    const [saved, request] = mocks.createJob.mock.calls[0];
    expect(request).toEqual({ sessionId: 'session-1', requestId: 'request-1' });
    expect(saved).toMatchObject({ schedule, runsOn: 'local', action: { prompt: expect.stringContaining(target) } });
    expect(getArtifactRefreshMetadata(saved.metadata)).toEqual({ path: target, instruction: description, cadence: 'daily' });
    expect(findStandingRefreshJob([{ ...createdJob, ...saved }], target)?.job.id).toBe(createdJob.id);
  });

  it('hides the home folder name, offers no run location and saves the exact path', async () => {
    const target = '/Users/example/reports/tracker.md';
    const draft = buildPendingScheduleDraft(generatedDraft, '每天更新 tracker.md', 'session-1', undefined, undefined, target);
    const { result } = renderHook(() => useScheduleSubmitHarness());
    act(() => { result.current.storePendingScheduleDraft({ ...draft!, requestId: 'request-1' }); });
    const { container } = render(<ScheduleConfirmCard draft={result.current.pendingScheduleDraft!}
      confirming={false} onConfirm={result.current.confirmScheduleCreation} onDismiss={vi.fn()} onDraftChange={vi.fn()} />);
    expect(container.querySelector('[data-schedule-row="targetArtifact"]')?.textContent).toContain('~/reports/tracker.md');
    expect(container.textContent).not.toContain('/Users/example');
    expect(container.querySelector('[data-schedule-confirm-body] select')).toBeNull();
    // 内部刷新步骤里的 "Write the updated result" 不是用户说的「保存笔记」。
    expect(container.querySelector('[data-schedule-action]')).toBeNull();
    await act(async () => { fireEvent.click(container.querySelector('[data-schedule-confirm-submit]')!); });
    expect(mocks.createJob.mock.calls[0][0].metadata).not.toHaveProperty('plannedActionIds');
    expect(getArtifactRefreshMetadata(mocks.createJob.mock.calls[0][0].metadata)?.path).toBe(target);
  });

  it('still lists the connector work the user asked for on a bound file', () => {
    const draft = buildPendingScheduleDraft(generatedDraft, '每天早上读取我的日历并更新 tracker.md', 'session-1',
      undefined, undefined, '/workspace/reports/tracker.md');
    const { container } = render(<ScheduleConfirmCard draft={draft!} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />);
    expect([...container.querySelectorAll('[data-schedule-action]')].map((item) => item.getAttribute('data-schedule-action')))
      .toEqual(['calendar.read']);
  });

  it.each([
    ['0 0 8 * * *', 'daily'],
    ['0 0 8 * * 1', 'weekly'],
    ['0 0 * * * *', 'hourly'],
    ['0 8 * * *', 'daily'],
    ['0 8 * * 1', 'weekly'],
    ['0 * * * *', 'hourly'],
  ] as const)('stores the real frequency of cron %s as %s', (expression, cadence) => {
    const draft = buildPendingScheduleDraft({
      ...generatedDraft, schedule: { type: 'cron', expression }, scheduleType: 'cron',
    }, '定期更新 tracker.md', 'session-1', undefined, undefined, '/workspace/reports/tracker.md');
    expect(getArtifactRefreshMetadata(draft!.input.metadata)?.cadence).toBe(cadence);
  });

  it.each(['zh', 'en'] as const)('confirms an ordinary reminder without artifact metadata in %s', async (language) => {
    mocks.language = language;
    const description = language === 'zh' ? '每天提醒我喝水' : 'Remind me to drink water every day';
    const draft = buildPendingScheduleDraft({
      ...generatedDraft,
      action: { ...generatedDraft.action, prompt: description },
      metadata: { artifactRefresh: { path: '/workspace/unrequested.md', instruction: description, cadence: 'daily' } },
    }, description, 'session-1');
    const { result } = renderHook(() => useScheduleSubmitHarness());
    act(() => { result.current.storePendingScheduleDraft({ ...draft!, requestId: 'request-1' }); });
    const { container } = render(<ScheduleConfirmCard draft={result.current.pendingScheduleDraft!}
      confirming={false} onConfirm={result.current.confirmScheduleCreation} onDismiss={vi.fn()} />);
    expect(container.querySelector('[data-schedule-row="targetArtifact"]')).toBeNull();
    await act(async () => { fireEvent.click(container.querySelector('[data-schedule-confirm-submit]')!); });
    expect(mocks.createJob.mock.calls[0][0].metadata).not.toHaveProperty('artifactRefresh');
    expect(mocks.createJob.mock.calls[0][0].action.prompt).toBe(description);
  });

});
