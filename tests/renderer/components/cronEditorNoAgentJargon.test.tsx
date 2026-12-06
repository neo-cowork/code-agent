// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { CRON_AGENT_TYPES } from '../../../src/shared/constants';
import { cronCenterEn, cronCenterZh } from '../../../src/renderer/i18n/cronCenter';
import { cronEditorChromeEn, cronEditorChromeZh } from '../../../src/renderer/i18n/cronEditorChrome';
import { buildCronJobInput, createDefaultCronJobDraft } from '../../../src/renderer/components/features/cron/types';

vi.mock('../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => [],
}));

import { CronJobEditor } from '../../../src/renderer/components/features/cron/CronJobEditor';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

const BARE_AGENT_JARGON_RE = /\bagent\b(?! neo)/i;

function makeEveryAgentJob(): CronJobDefinition {
  return {
    id: 'job-every-agent',
    name: '每天早上整理收件箱',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'days' },
    action: { type: 'agent', agentType: 'default', prompt: '整理昨天的未读邮件摘要' },
    runsOn: 'local',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeEventJob(): CronJobDefinition {
  return {
    id: 'job-event-agent',
    name: '群消息摘要提醒',
    scheduleType: 'event',
    schedule: { type: 'event', source: 'channel', accountId: 'account-feishu', eventName: 'message' },
    action: { type: 'agent', agentType: 'default', prompt: '提炼群内关键进展' },
    runsOn: 'local',
    maxRunBudget: 0.5,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
  useCronStore.setState({
    jobs: [],
    stats: null,
    latestExecutions: {},
    executionsByJobId: {},
    selectedJobId: null,
    isLoading: false,
    isEditorOpen: false,
    editingJobId: null,
    error: null,
    createJob: vi.fn(),
    updateJob: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CronJobEditor plain-language Neo task copy (no bare Agent jargon)', () => {
  it.each([
    ['zh', '执行方式', 'Neo 自动执行任务', cronCenterZh.cronCenter] as const,
    ['en', 'Task type', 'Neo runs the task', cronCenterEn.cronCenter] as const,
  ])('renders every-schedule agent job Action tab in %s with no bare Agent word', (language, expectedLabel, expectedOption, copy) => {
    useAppStore.setState({ language });
    render(<CronJobEditor isOpen job={makeEveryAgentJob()} onClose={() => undefined} />);
    fireEvent.click(screen.getByText(copy.editorChrome.tabs.action));

    const dialogText = screen.getByRole('dialog').textContent ?? '';
    expect(dialogText).not.toMatch(BARE_AGENT_JARGON_RE);
    expect(screen.getByText(expectedLabel)).toBeTruthy();
    expect(screen.getByText(expectedOption)).toBeTruthy();
  });

  it.each([
    ['zh', '执行方式', 'Neo 自动执行任务', cronCenterZh.cronCenter] as const,
    ['en', 'Task type', 'Neo runs the task', cronCenterEn.cronCenter] as const,
  ])('renders event-schedule job in %s with no bare Agent word on Basic and Action tabs', (language, expectedLabel, expectedOption, copy) => {
    useAppStore.setState({ language });
    render(<CronJobEditor isOpen job={makeEventJob()} onClose={() => undefined} />);

    const basicDialogText = screen.getByRole('dialog').textContent ?? '';
    expect(basicDialogText).not.toMatch(BARE_AGENT_JARGON_RE);
    expect(screen.getByText(copy.eventConstraintsHint)).toBeTruthy();

    fireEvent.click(screen.getByText(copy.editorChrome.tabs.action));
    const actionDialogText = screen.getByRole('dialog').textContent ?? '';
    expect(actionDialogText).not.toMatch(BARE_AGENT_JARGON_RE);
    expect(screen.getByText(expectedLabel)).toBeTruthy();
    expect(screen.getByText(expectedOption)).toBeTruthy();

    expect(copy.webhook.budgetRequired).not.toMatch(BARE_AGENT_JARGON_RE);
    expect(copy.eventValidation['agent-only']).not.toMatch(BARE_AGENT_JARGON_RE);
  });

  it('lists display names (no raw ids) in unknown-type errors and keeps agentTypeNames as prefixes of manualEditor names', () => {
    const makeDraft = (agentType: string) => {
      const draft = createDefaultCronJobDraft();
      draft.name = '每天早上整理收件箱';
      draft.actionType = 'agent';
      draft.agentType = agentType;
      draft.agentPrompt = '整理收件箱';
      return draft;
    };

    const zhValidation = cronEditorChromeZh.editorChrome.validation;
    const enValidation = cronEditorChromeEn.editorChrome.validation;

    expect(() => buildCronJobInput(makeDraft(''), zhValidation)).toThrow('请选择执行方式');
    expect(() => buildCronJobInput(makeDraft(''), enValidation)).toThrow('Choose a task type.');

    let zhError = '';
    try {
      buildCronJobInput(makeDraft('abc'), zhValidation);
    } catch (error) {
      zhError = (error as Error).message;
    }
    expect(zhError).toBe('执行方式“abc”已不可用，请从这几种里选：通用助手、定时巡检、记忆整理、经验提炼。');
    expect(zhError).not.toMatch(BARE_AGENT_JARGON_RE);

    let enError = '';
    try {
      buildCronJobInput(makeDraft('abc'), enValidation);
    } catch (error) {
      enError = (error as Error).message;
    }
    expect(enError).toBe('Task type “abc” is unavailable. Choose one of: General assistant, Scheduled check, Memory review, Experience distillation.');
    expect(enError).not.toMatch(BARE_AGENT_JARGON_RE);

    for (const rawId of CRON_AGENT_TYPES) {
      const rawIdWordRe = new RegExp(`\\b${rawId}\\b`, 'i');
      expect(zhError).not.toMatch(rawIdWordRe);
      expect(enError).not.toMatch(rawIdWordRe);
      expect(
        cronCenterZh.cronCenter.manualEditor.agentTypes[rawId].name.startsWith(zhValidation.agentTypeNames[rawId]),
      ).toBe(true);
      expect(
        cronCenterEn.cronCenter.manualEditor.agentTypes[rawId].name.startsWith(enValidation.agentTypeNames[rawId]),
      ).toBe(true);
    }
  });
});
