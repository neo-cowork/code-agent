// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { TaskWorkspaceOverview } from '../../../src/renderer/components/TaskPanel/TaskWorkspaceOverview';

vi.mock('../../../src/renderer/hooks/useWorkspacePreviewModel', () => ({
  useWorkspacePreviewModelState: () => ({
    items: [], materialItems: [], currentTurnArtifacts: null,
    receiptItems: [{
      id: 'report', kind: 'trace', status: 'ready', title: 'Report', subtitle: 'mail_send', createdAt: 1700000000000,
      source: { kind: 'tool', label: 'mail_send' }, content: { text: 'report.txt' },
      receipt: { status: 'handed_off', connector: 'mail', recipient: { first: 'team@example.com', count: 1 } },
    }],
  }),
}));
afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});
it.each(['zh', 'en'] as const)('③ %s overview preserves the neutral Mail badge and recipient', language => {
  useAppStore.setState({ language });
  render(<TaskWorkspaceOverview />);
  const row = screen.getByTestId('receipt-row');
  expect(row.textContent).toContain(language === 'zh' ? '已交接' : 'Handed off');
  expect(row.textContent).toContain(language === 'zh' ? '收件人：team' : 'Recipient: team');
  expect(row.textContent).not.toMatch(/Sent to|发给/);
  expect(row.querySelector('.text-badge-success')).toBeNull();
  fireEvent.click(screen.getByTestId('overview-receipts-toggle'));
  expect(screen.queryByTestId('receipt-row')).toBeNull();
});
