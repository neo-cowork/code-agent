// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CronService } from '../../../src/host/cron/cronService';
import { useChatInputSubmit } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import type { cronClient } from '../../../src/renderer/services/cronClient';
import type { AgentAction } from '@shared/contract/cron';
import type { CronPreapprovalPreview } from '@shared/cronPreapproval';
import {
  cronRunPreapproval,
  getCronPreapprovalReview,
} from '../../../src/host/cron/cronPreapproval';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { useScheduleDraft, type PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { PendingRoutineRestate } from '../../../src/renderer/components/features/cron/PendingRoutineRestate';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const mocks = vi.hoisted(() => ({
  createJob: vi.fn<typeof cronClient.createJob>(),
  getSchedulePreapproval: vi.fn(),
  getRecentExecutions: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    createJob: mocks.createJob,
    getSchedulePreapproval: mocks.getSchedulePreapproval,
    getRecentExecutions: mocks.getRecentExecutions,
  },
}));

vi.mock('../../../src/renderer/hooks/useChannelCatalog', () => ({
  useChannelCatalog: () => ({ accounts: [], conversationsByAccount: {} }),
}));

vi.mock('../../../src/renderer/components/features/cron/useArchiveProjectName', () => ({
  useArchiveProjectName: () => null,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => ({ prepare: () => ({ run: vi.fn() }) }) }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ recordCreated: vi.fn() }),
}));

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const PHRASE = '整理周报';
const ACTION: AgentAction = {
  type: 'agent',
  agentType: 'default',
  prompt: `每周一按约定${PHRASE}并写入归档`,
};

const READ_RULE = { behavior: 'preapprove' as const, rule: 'Read(reports/*.md)', phrases: [PHRASE] };
const WRITE_RULE = { behavior: 'preapprove' as const, rule: 'Write(reports/*.md)', phrases: [PHRASE] };

function makeDraft(overrides: Partial<PendingScheduleDraft> = {}): PendingScheduleDraft {
  return {
    draftId: 1,
    description: '每周一整理周报',
    sourceSessionId: null,
    input: {
      name: '每周一整理周报',
      description: '每周一整理周报',
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * 1' },
      action: ACTION,
      runsOn: 'local',
    },
    restatement: {
      what: '读取上周记录并整理周报',
      notifyWhen: '整理完成后通知我',
    },
    ...overrides,
  };
}

const originalLanguage = useAppStore.getState().language;

beforeEach(() => {
  vi.stubGlobal('domainAPI', {});
  resetPolicyEngine();
  mocks.getSchedulePreapproval.mockReset();
  mocks.getRecentExecutions.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetPolicyEngine();
  useAppStore.setState({ language: originalLanguage });
});

describe('ScheduleConfirmCard preapproval partial / zero-grant flow', () => {
  let service: CronService;

  beforeEach(() => {
    service = new CronService();
    mocks.createJob.mockReset().mockImplementation((input, _request, confirmation) =>
      service.createJob(input, confirmation));
  });

  afterEach(async () => {
    await service.shutdown();
  });

  function ScheduleCreation() {
    const scheduleDraft = useScheduleDraft(null);
    const { pendingScheduleDraft: draft, storePendingScheduleDraft } = scheduleDraft;
    React.useEffect(() => {
      storePendingScheduleDraft(makeDraft());
    }, [storePendingScheduleDraft]);
    const { confirmScheduleCreation } = useChatInputSubmit({
      value: '', attachments: [], voiceInputContext: null, pendingAppshot: null,
      pendingPromptCommand: null, pendingAgentSelection: null, currentSessionId: null,
      isUploading: false, onSend: vi.fn(), agentEntries: [], buildEnvelope: vi.fn(),
      openAgentCommand: vi.fn(), addToInputHistory: vi.fn(), clearAppshot: vi.fn(),
      inputAreaRef: { current: null }, setValue: vi.fn(), setAttachments: vi.fn(),
      setVoiceInputContext: vi.fn(), setPendingPromptCommand: vi.fn(), setPendingAgentSelection: vi.fn(),
      setScheduleComposerOpen: scheduleDraft.setScheduleComposerOpen, openGoalConfirm: vi.fn(), closeGoalConfirm: vi.fn(),
      openSeedComposer: vi.fn(), setActiveAgentId: vi.fn(),
      scheduleDraft,
    });
    return draft && (
      <ScheduleConfirmCard
        draft={draft}
        confirming={scheduleDraft.creatingSchedule}
        onConfirm={confirmScheduleCreation}
        onDismiss={scheduleDraft.discardPendingScheduleDraft}
        onDraftChange={storePendingScheduleDraft}
      />
    );
  }

  async function confirmAndReadJob(button: HTMLButtonElement, confirmation: string) {
    expect(mocks.getSchedulePreapproval).toHaveBeenCalledWith(ACTION.prompt, undefined, undefined);
    expect(mocks.createJob).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(mocks.createJob).toHaveBeenCalledTimes(1));
    expect(mocks.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ action: expect.objectContaining(ACTION) }), undefined, confirmation,
    );
    await waitFor(() => expect(button.isConnected).toBe(false));
    const jobs = service.listJobs();
    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect(job.action).toMatchObject(ACTION);
    if (job.action.type !== 'agent') throw new Error('Expected a scheduled agent action');
    return { metadata: job.metadata, run: cronRunPreapproval(job.action, job.metadata) };
  }

  it.each(['zh', 'en'] as const)('allows confirming with zero checked rules in %s UI and records no consent', async (language) => {
    useAppStore.setState({ language });
    getPolicyEngine().loadUserRules({ nlRules: [READ_RULE, WRITE_RULE] });
    const { preview } = getCronPreapprovalReview(ACTION);
    expect(preview.rules).toHaveLength(2);
    mocks.getSchedulePreapproval.mockResolvedValue(preview);

    render(<ScheduleCreation />);

    const group = await screen.findByRole('group', { name: /任务提示词含有以下约定短语|The task prompt contains these trigger phrases/ });
    const checkboxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((box) => !box.checked)).toBe(true);

    const confirmButton = document.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmButton).not.toBeNull();
    expect(confirmButton.disabled).toBe(false);

    const { metadata, run } = await confirmAndReadJob(confirmButton, `${preview.confirmation}:`);

    const reviewedRuleIds = getPolicyEngine().getRules()
      .filter((item) => item.userNlRule?.behavior === 'preapprove')
      .map((item) => item.id)
      .sort();
    expect(metadata?.preapprovedPrompt).toEqual({
      fingerprint: expect.any(String),
      rules: [],
      reviewedRuleIds,
    });
    expect(run).toEqual({
      cronPreapprovedRuleIds: [],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: null,
    });
  });

  it('checking one rule grants only that rule and leaves the unchecked rule ungranted', async () => {
    useAppStore.setState({ language: 'zh' });
    getPolicyEngine().loadUserRules({ nlRules: [READ_RULE, WRITE_RULE] });
    const { preview } = getCronPreapprovalReview(ACTION);
    const readIndex = preview.rules.findIndex((item) => item.rule === READ_RULE.rule);
    expect(readIndex).toBeGreaterThanOrEqual(0);
    mocks.getSchedulePreapproval.mockResolvedValue(preview);

    render(<ScheduleCreation />);

    const group = await screen.findByRole('group', { name: /任务提示词含有以下约定短语|The task prompt contains these trigger phrases/ });
    const checkboxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[readIndex]);
    expect(checkboxes[readIndex].checked).toBe(true);
    expect(checkboxes[1 - readIndex].checked).toBe(false);

    const confirmButton = document.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(false);
    const { metadata, run: runPreapproval } = await confirmAndReadJob(confirmButton, `${preview.confirmation}:${readIndex}`);
    const readRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === READ_RULE.rule)?.id;
    const writeRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === WRITE_RULE.rule)?.id;
    expect(readRuleId).toBeDefined();
    expect(writeRuleId).toBeDefined();

    expect(metadata?.preapprovedPrompt).toMatchObject({
      rules: [{ id: readRuleId, phrases: [PHRASE] }],
    });
    expect(runPreapproval.initiatingUserText).toBe(ACTION.prompt);
    expect(runPreapproval.cronPreapprovedRuleIds).toEqual([readRuleId]);
    expect(runPreapproval.cronPreapprovedRuleIds).not.toContain(writeRuleId);
  });

  it('keeps Confirm disabled while preapproval preview is loading or failed', async () => {
    let rejectPreview!: (reason?: unknown) => void;
    mocks.getSchedulePreapproval.mockImplementationOnce(
      () => new Promise<CronPreapprovalPreview | null>((_resolve, reject) => { rejectPreview = reject; }),
    );

    const onConfirm = vi.fn();
    render(
      <ScheduleConfirmCard
        draft={makeDraft()}
        confirming={false}
        onConfirm={onConfirm}
        onDismiss={vi.fn()}
      />,
    );

    const confirmButton = document.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    rejectPreview(new Error('lookup failed'));
    await screen.findByRole('button', { name: /重试核对|Check again/ });
    expect(confirmButton.disabled).toBe(true);
    fireEvent.click(confirmButton);
    expect(onConfirm).not.toHaveBeenCalled();

    mocks.getSchedulePreapproval.mockResolvedValueOnce({
      confirmation: 'retry-hash',
      rules: [
        { rule: READ_RULE.rule, phrases: [PHRASE] },
        { rule: WRITE_RULE.rule, phrases: [PHRASE] },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /重试核对|Check again/ }));
    await waitFor(() => expect(confirmButton.disabled).toBe(false));
  });
});

describe('PendingRoutineRestate preapproval pre-populated edit flow', () => {
  it('pre-populates previously checked rule indices on unchanged-prompt edits and allows partial or zero confirmation', async () => {
    mocks.getSchedulePreapproval.mockResolvedValue({
      confirmation: 'edit-hash',
      rules: [
        { rule: READ_RULE.rule, phrases: [PHRASE] },
        { rule: WRITE_RULE.rule, phrases: [PHRASE] },
      ],
      checked: [0],
    } satisfies CronPreapprovalPreview);

    const onConfirm = vi.fn();
    render(
      <PendingRoutineRestate
        input={{
          name: '每周一整理周报',
          description: '每周一整理周报',
          enabled: true,
          scheduleType: 'cron',
          schedule: { type: 'cron', expression: '0 9 * * 1' },
          action: ACTION,
          runsOn: 'local',
        }}
        mode="update"
        jobId="job-edit-1"
        confirming={false}
        onConfirm={onConfirm}
        onBack={vi.fn()}
      />,
    );

    const group = await screen.findByRole('group', { name: /任务提示词含有以下约定短语|The task prompt contains these trigger phrases/ });
    const checkboxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);

    const confirmButton = screen.getByTestId('cron-pending-routine-confirm') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenLastCalledWith('edit-hash:0');

    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0].checked).toBe(false);
    fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenLastCalledWith('edit-hash:');
  });
});
