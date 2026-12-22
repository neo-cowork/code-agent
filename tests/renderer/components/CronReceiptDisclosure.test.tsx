// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn() },
}));

afterEach(cleanup);

it('keeps the folded record intact and only reveals cleaned receipt fields on each expansion', async () => {
  const result = {
    agentType: 'default', urgency: 'fyi',
    digest: { summary: 'urgency: fyi\nReady.', artifacts: [] },
    alertReason: 'Review. Urgency: must_today.',
  };
  const raw = JSON.stringify(result, null, 2);
  render(<CronExecutionDetail execution={{
    id: 'receipt', jobId: 'weekly', status: 'completed', scheduledAt: 1_800_000_000_000, retryAttempt: 0, result,
  }} />);
  const details = screen.getByTestId('cron-result-technical');
  const pre = details.querySelector('pre')!;
  const summary = details.querySelector('summary')!;
  for (let i = 0; i < 2; i++) {
    await waitFor(() => expect(pre.textContent).toBe(raw));
    expect(pre.hidden).toBe(true);
    fireEvent.click(summary);
    await waitFor(() => expect(pre.hidden).toBe(false));
    expect(JSON.parse(pre.textContent!)).toEqual({
      ...result, digest: { summary: 'Ready.', artifacts: [] }, alertReason: 'Review.',
    });
    fireEvent.click(summary);
  }
  expect(JSON.stringify(result, null, 2)).toBe(raw);
});
