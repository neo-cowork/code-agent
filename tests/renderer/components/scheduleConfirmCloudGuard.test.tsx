// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import type { PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { CronRunsOnSelector } from '../../../src/renderer/components/features/cron/CronRunsOnSelector';
import { useAppStore } from '../../../src/renderer/stores/appStore';

function makeDraft(runsOn: 'local' | 'cloud'): PendingScheduleDraft {
  return {
    sourceSessionId: 'session-1',
    description: 'Daily tech digest',
    handoffPrompt: 'Summarize daily tech headlines',
    input: {
      name: 'Daily tech digest',
      enabled: true,
      runsOn,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 8 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Summarize daily tech headlines.' },
    },
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('Cloud cron interim guard UI copy', () => {
  it.each([
    [
      'zh',
      '不能做需要你确认的事（比如写文件、运行命令），需要的话改在本机运行',
    ],
    [
      'en',
      "Can't do anything that needs your approval (like writing files or running commands) — run it locally if it needs that",
    ],
  ] as const)('shows the cloud guard hint under the Select in ScheduleConfirmCard (%s)', (language, expectedHint) => {
    useAppStore.setState({ language });
    render(
      <ScheduleConfirmCard
        draft={makeDraft('cloud')}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
        onDraftChange={vi.fn()}
      />,
    );

    const hint = screen.getByTestId('schedule-confirm-cloud-guard-hint');
    expect(hint.textContent).toBe(expectedHint);
  });

  it('hides the cloud guard hint when ScheduleConfirmCard is set to local', () => {
    useAppStore.setState({ language: 'zh' });
    render(
      <ScheduleConfirmCard
        draft={makeDraft('local')}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
        onDraftChange={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('schedule-confirm-cloud-guard-hint')).toBeNull();
  });

  it.each([
    [
      'zh',
      '不能做需要你确认的事（比如写文件、运行命令），需要的话改在本机运行',
      '无（不做要确认的事）',
      '有什么不同?',
    ],
    [
      'en',
      "Can't do anything that needs your approval (like writing files or running commands) — run it locally if it needs that",
      'No (skips anything that needs approval)',
      "What's different?",
    ],
  ] as const)('shows updated cloud limitation copy in CronRunsOnSelector (%s)', (language, cardPoint, compareCell, toggleLabel) => {
    useAppStore.setState({ language });
    render(<CronRunsOnSelector value="cloud" onChange={vi.fn()} />);

    expect(screen.getByText(new RegExp(cardPoint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy();
    fireEvent.click(screen.getByText(toggleLabel));
    expect(screen.getByText(compareCell)).toBeTruthy();
  });
});

describe('CronRunsOnSelector run-location copy', () => {
  it.each([
    ['zh', '有什么不同?', '需要应用保持开启', '应用关闭时也能继续执行', '需要应用开着'],
    ['en', "What's different?", 'The app must stay open', 'Keeps running while the app is closed', 'App must stay open'],
  ] as const)('shows localized app requirements in both cards and the comparison (%s)', (language, toggleLabel, localPoint, cloudPoint, comparisonLabel) => {
    useAppStore.setState({ language });
    render(<CronRunsOnSelector value="local" onChange={vi.fn()} />);

    const selector = screen.getByTestId('cron-runs-on-selector');
    const controls = within(selector);
    const toggle = controls.getByRole('button', { name: toggleLabel });
    expect(controls.queryByTestId('cron-location-comparison')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    const local = within(controls.getByTestId('cron-runs-on-local'));
    const cloud = within(controls.getByTestId('cron-runs-on-cloud'));
    const comparison = within(controls.getByTestId('cron-location-comparison'));

    expect.soft(local.getAllByRole('listitem').map((item) => item.textContent)).toContain(`· ${localPoint}`);
    expect.soft(cloud.getAllByRole('listitem').map((item) => item.textContent)).toContain(`· ${cloudPoint}`);
    expect.soft(comparison.getAllByRole('cell').map((cell) => cell.textContent)).toContain(comparisonLabel);
    if (language === 'zh') {
      expect.soft(selector.textContent).not.toMatch(/\bapp\b/i);
    }
  });
});
