// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CronPreapprovalReview,
  useCronPreapprovalReview,
} from '../../../src/renderer/components/features/cron/CronPreapprovalReview';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { CronPreapprovalPreview } from '../../../src/shared/cronPreapproval';

const { getSchedulePreapproval } = vi.hoisted(() => ({
  getSchedulePreapproval: vi.fn(),
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: { getSchedulePreapproval },
}));

const bash = { rule: 'Bash(date*)', phrases: ['check time'] };
const read = { rule: 'Read(notes.md)', phrases: ['read notes'] };
const action = { type: 'agent', agentType: 'default', prompt: 'check time and read notes' } as const;
const originalLanguage = useAppStore.getState().language;

function Review() {
  const review = useCronPreapprovalReview(action);
  return <CronPreapprovalReview review={review} disabled={false} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getSchedulePreapproval.mockReset();
  useAppStore.setState({ language: originalLanguage });
});

describe.each(['zh', 'en'] as const)('CronPreapprovalReview (%s)', (language) => {
  const copy = language === 'zh' ? {
    originalIntro: '任务提示词含有以下约定短语。勾选后，此任务每次运行时都可按对应规则直接执行。',
    originalLine: '允许此任务按这条规则执行，无需再问我',
    bashIntro: '任务提示词含有以下约定短语。请逐条确认，每条的实际效果写在下面。',
    bashHint: '定时运行时，终端命令仍会先停下来问你，说了约定的话也一样',
  } : {
    originalIntro: 'The task prompt contains these trigger phrases. Checking a rule lets the task use it on every run.',
    originalLine: 'Let this task use this rule without asking me',
    bashIntro: 'The task prompt contains these trigger phrases. Review what each rule does below and confirm each one.',
    bashHint: 'On scheduled runs, terminal commands still stop and ask you, even with the phrase.',
  };

  it('retains the exact trigger phrase for inspection without exposing credentials', async () => {
    vi.stubGlobal('domainAPI', {});
    useAppStore.setState({ language });
    const phrase = 'Run mcp__acme-crm__close_deal';
    const secret = 'sk-example-rehearsal-value-not-a-credential';
    getSchedulePreapproval.mockResolvedValue({
      confirmation: 'review-token',
      rules: [{ rule: `Bash(curl -H "Authorization: Bearer ${secret}" https://example.test)`, phrases: [phrase] }],
    } satisfies CronPreapprovalPreview);
    const view = render(<Review />);
    await screen.findByRole('checkbox');
    const details = view.container.querySelector('details');
    expect(details?.open).toBe(false);
    expect(details?.querySelector('code')?.textContent).toContain(phrase);
    expect(details?.querySelector('code')?.textContent).toContain('***REDACTED***');
    expect(view.container.textContent).not.toContain(secret);
    const chrome = view.container.cloneNode(true) as HTMLElement;
    chrome.querySelector('details')?.remove();
    expect(chrome.textContent).not.toContain('mcp__');
  });

  it.each([
    { name: 'Bash only', rules: [bash] },
    { name: 'non-Bash only', rules: [read] },
    { name: 'mixed', rules: [read, bash] },
  ])('shows the applicable copy for $name', async ({ rules }) => {
    vi.stubGlobal('domainAPI', {});
    useAppStore.setState({ language });
    getSchedulePreapproval.mockResolvedValue({
      confirmation: 'review-token',
      rules,
    } satisfies CronPreapprovalPreview);

    render(<Review />);

    const intro = rules.includes(bash) ? copy.bashIntro : copy.originalIntro;
    const group = await screen.findByRole('group', { name: intro });
    expect(group.getAttribute('aria-label')).toBe(intro);
    expect(within(group).getByText(intro).textContent).toBe(intro);

    const rows = within(group).getAllByRole('checkbox');
    expect(rows).toHaveLength(rules.length);
    rules.forEach((rule, index) => {
      const row = within(rows[index].closest('label')!);
      const [expected, excluded] = rule === bash
        ? [copy.bashHint, copy.originalLine]
        : [copy.originalLine, copy.bashHint];
      expect(row.getByText(expected).textContent).toBe(expected);
      expect(row.queryByText(excluded)).toBeNull();
      const details = rows[index].closest('label')?.parentElement?.querySelector('details');
      expect(details?.open).toBe(false);
      expect(details?.querySelector('code')?.textContent).toBe(rule.rule);
    });
  });
});
