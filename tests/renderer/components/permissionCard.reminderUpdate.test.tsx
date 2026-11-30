// @vitest-environment jsdom
import React from 'react';
import os from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { render, within } from '@testing-library/react';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';

const oldTime = Date.UTC(2026, 10, 1, 19);
const newTime = Date.UTC(2099, 10, 1, 20);
const executeConnector = vi.fn();

vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({
    get: (name: string) => name === 'reminders' ? { execute: executeConnector } : undefined,
  }),
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const languageBeforeTest = useAppStore.getState().language;
beforeAll(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  resetProtocolRegistry();
});
afterAll(() => {
  Object.defineProperty(process, 'platform', platform);
  resetProtocolRegistry();
  useAppStore.setState({ language: languageBeforeTest });
});

it.each([
  ['zh', '提醒时间', { completed: true }, false],
  ['en', 'Reminder time', { completed: true }, false],
  ['zh', '提醒时间', { remind_at_ms: newTime }, true],
  ['en', 'Reminder time', { remind_at_ms: newTime }, true],
] as const)('renders the production reminder card in %s with %j for %j (shows time: %s)',
  async (language, timeLabel, update, showsTime) => {
    const reminder = {
      id: 'x-apple-reminder://pay-rent',
      list: language === 'zh' ? '个人' : 'Personal',
      title: language === 'zh' ? '交房租' : 'Pay rent',
      remindAtMs: oldTime,
    };
    executeConnector.mockReset();
    executeConnector.mockResolvedValue({ data: reminder });
    const requestPermission = vi.fn<ToolExecutorConfig['requestPermission']>().mockResolvedValue(false);
    const executor = new ToolExecutor({
      workingDirectory: os.tmpdir(), requestPermission, forcePermissionHandler: true,
    });
    executor.setAuditEnabled(false);
    const sessionId = `reminder-card-${language}-${showsTime}`;
    await executor.execute('reminders_update', { list: reminder.list, reminder_id: reminder.id, ...update }, { sessionId });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(executeConnector).toHaveBeenCalledWith('get_reminder', { list: reminder.list, reminder_id: reminder.id, ...update });
    const [request] = requestPermission.mock.calls[0]!;
    expect(request.details).toMatchObject({
      title: reminder.title,
      remind_at_ms: showsTime ? newTime : reminder.remindAtMs,
      calendarApprovalSnapshotFields: showsTime ? ['title'] : ['title', 'remind_at_ms'],
    });

    useAppStore.setState({ language });
    const cardRequest = { ...request, id: sessionId, timestamp: 1 };
    const { container, getByTestId } = render(<PermissionCard requestOverride={cardRequest} sessionIdOverride={sessionId} />);
    const fields = within(getByTestId('writeback-fields-view'));
    expect(fields.getByTestId('writeback-view-list').textContent).toBe(reminder.list);
    expect(fields.getByTestId('writeback-view-title').textContent).toBe(reminder.title);
    if (showsTime) {
      expect(fields.getByText(timeLabel).textContent).toBe(timeLabel);
      expect(fields.getByTestId('writeback-view-remind_at_ms').textContent).toBe(formatDateTime(new Date(newTime), language));
    } else {
      expect(fields.queryByText(timeLabel)).toBeNull();
      expect(fields.queryByTestId('writeback-view-remind_at_ms')).toBeNull();
    }
    expect(fields.queryByText(formatDateTime(new Date(reminder.remindAtMs), language))).toBeNull();
    if (process.env.NEO_DUMP_REMINDER_CARD === '1') {
      const label = `reminder-card-${language}-${showsTime ? 'new-time' : 'complete-only'}`;
      process.stdout.write(`${label}-request: ${JSON.stringify(cardRequest)}\n${label}-dom: ${container.innerHTML}\n`);
    }
  });
