// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction } from '@shared/contract/cron';
import type { CronPreapprovalPreview } from '@shared/cronPreapproval';
import {
  cronPreapprovalMetadata,
  cronRunPreapproval,
  getCronPreapprovalReview,
} from '../../../src/host/cron/cronPreapproval';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import type { PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { PendingRoutineRestate } from '../../../src/renderer/components/features/cron/PendingRoutineRestate';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const mocks = vi.hoisted(() => ({
  getSchedulePreapproval: vi.fn(),
  getRecentExecutions: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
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
  it.each(['zh', 'en'] as const)('allows confirming with zero checked rules in %s UI and records no consent', async (language) => {
    useAppStore.setState({ language });
    getPolicyEngine().loadUserRules({ nlRules: [READ_RULE, WRITE_RULE] });
    const { preview } = getCronPreapprovalReview(ACTION);
    expect(preview.rules).toHaveLength(2);
    mocks.getSchedulePreapproval.mockResolvedValue(preview);

    const onConfirm = vi.fn();
    render(
      <ScheduleConfirmCard
        draft={makeDraft()}
        confirming={false}
        onConfirm={onConfirm}
        onDismiss={vi.fn()}
      />,
    );

    const group = await screen.findByRole('group');
    const checkboxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((box) => !box.checked)).toBe(true);

    const confirmButton = document.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmButton).not.toBeNull();
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));

    const confirmation = onConfirm.mock.calls[0]?.[0] as string | undefined;
    expect(confirmation).toBe(`${preview.confirmation}:`);

    const reviewedRuleIds = getPolicyEngine().getRules()
      .filter((item) => item.userNlRule?.behavior === 'preapprove')
      .map((item) => item.id)
      .sort();
    const savedMetadata = cronPreapprovalMetadata(ACTION, undefined, undefined, confirmation);
    expect(savedMetadata).toEqual({
      preapprovedPrompt: {
        fingerprint: expect.any(String),
        rules: [],
        reviewedRuleIds,
      },
    });
    expect(cronRunPreapproval(ACTION, savedMetadata)).toEqual({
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

    const onConfirm = vi.fn();
    render(
      <ScheduleConfirmCard
        draft={makeDraft()}
        confirming={false}
        onConfirm={onConfirm}
        onDismiss={vi.fn()}
      />,
    );

    const group = await screen.findByRole('group');
    const checkboxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[readIndex]);
    expect(checkboxes[readIndex].checked).toBe(true);
    expect(checkboxes[1 - readIndex].checked).toBe(false);

    const confirmButton = document.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(false);
    fireEvent.click(confirmButton);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));

    const confirmation = onConfirm.mock.calls[0]?.[0] as string;
    expect(confirmation).toBe(`${preview.confirmation}:${readIndex}`);

    const savedMetadata = cronPreapprovalMetadata(ACTION, undefined, undefined, confirmation);
    const readRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === READ_RULE.rule)?.id;
    const writeRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === WRITE_RULE.rule)?.id;
    expect(readRuleId).toBeDefined();
    expect(writeRuleId).toBeDefined();

    const runPreapproval = cronRunPreapproval(ACTION, savedMetadata);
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

    const group = await screen.findByRole('group');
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
