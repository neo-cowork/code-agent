// @vitest-environment jsdom
// Evidence class: hermetic-protocol
import React from 'react';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { remindersConnector } from '../../../src/host/connectors/native/reminders';
import { runAppleScript } from '../../../src/host/connectors/native/osascript';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';
import type { PermissionRequest, PermissionResponse } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/connectors/native/osascript', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors/native/osascript')>(),
  runAppleScript: vi.fn(),
}));
vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({
    get: (name: string) => name === 'reminders' ? remindersConnector : undefined,
  }),
}));

it('approves reminder completion from a list-and-title card and preserves the reminder time', async () => {
  const list = 'neo-test';
  const reminder_id = 'x-apple-reminder://pay-rent';
  const title = '交房租';
  // The native connector receives a local wall-clock time from AppleScript.
  const remindAt = '2026-11-01T19:00:00';
  const remindAtMs = new Date(remindAt).getTime();
  const target = { list, reminder_id };
  let completed = false;
  const scripts = vi.mocked(runAppleScript);
  scripts.mockImplementation(async (lines) => {
    expect(lines).toContain('tell application "Reminders"');
    expect(lines).toContain(`tell list "${list}"`);
    expect(lines).toContain(`set targetReminder to first reminder whose id is "${reminder_id}"`);
    if (lines.includes('set rawRemindDate to remind me date of targetReminder')) {
      return [reminder_id, list, title, completed, '', remindAt].join('|');
    }
    for (const line of lines) {
      if (line === 'set completed of targetReminder to true') completed = true;
      if (line === 'set completed of targetReminder to false') completed = false;
    }
    return [reminder_id, list, title, completed].join('|');
  });

  const sessionId = 'reminder-completion-session';
  const currentToolCallId = 'reminder-completion-tool-call';
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const language = useAppStore.getState().language;
  const db = new Database(':memory:');
  try {
    applyTestSessionSchema(db);
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    resetProtocolRegistry();
    useAppStore.setState({ language: 'zh' });

    const raised = Promise.withResolvers<PermissionRequest>();
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({
        ...DEFAULT_SETTINGS,
        permissions: {
          ...DEFAULT_SETTINGS.permissions,
          autoApprove: { read: false, write: false, execute: false, network: false },
        },
      }),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => {
        if (event.type === 'permission_request' && !event.data.resolved) raised.resolve(event.data);
      },
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
    });
    const invoke = vi.fn(async (
      channel: string, id: string, response: PermissionResponse, requestSessionId: string,
      updatedArgs?: Record<string, unknown>,
    ) => {
      expect(channel).toBe(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE);
      expect(requestSessionId).toBe(sessionId);
      return island.handlePermissionResponse(id, response, updatedArgs);
    });
    vi.stubGlobal('codeAgentAPI', { invoke });
    const executor = new ToolExecutor({
      workingDirectory: tmpdir(),
      requestPermission: island.requestPermission.bind(island),
    });
    executor.setAuditEnabled(false);
    const execution = executor.execute('reminders_update', { ...target, completed: true }, {
      sessionId, currentToolCallId,
    });
    try {
      const request = await Promise.race([
        raised.promise,
        execution.then((result) => { throw new Error(`Tool finished before asking: ${result.error ?? result.output}`); }),
      ]);
      const selectApproval = db.prepare('SELECT id, status FROM pending_approvals WHERE id = ?');
      expect(selectApproval.get(request.id)).toEqual({ id: request.id, status: 'pending' });
      expect(request.parentToolUseId).toBe(currentToolCallId);
      expect(request.details).toMatchObject({
        title, remind_at_ms: remindAtMs, calendarApprovalSnapshotFields: ['title', 'remind_at_ms'],
      });
      expect(completed).toBe(false);
      expect(scripts).toHaveBeenCalledTimes(1);

      const { container, getByTestId, getByRole } = render(
        <PermissionCard requestOverride={request} sessionIdOverride={sessionId} />,
      );
      const rows = Array.from(
        getByTestId('writeback-fields-view').querySelectorAll('[data-testid^="writeback-view-"]'),
        (row) => [row.getAttribute('data-testid'), row.textContent],
      );
      expect(rows.sort()).toEqual([['writeback-view-list', list], ['writeback-view-title', title]]);
      expect(container.textContent).not.toContain('提醒时间');
      expect(container.textContent).not.toContain(formatDateTime(new Date(remindAtMs), 'zh'));

      await act(async () => {
        fireEvent.click(getByRole('button', { name: /^更新/ }));
      });
      expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, request.id, 'allow', sessionId);
      expect(await invoke.mock.results[0]?.value).toBe('delivered');
      const result = await execution;
      const row = selectApproval.get(request.id);
      expect(row).toEqual({ id: request.id, status: 'approved' });
      const update = scripts.mock.calls[2]?.[0];
      expect(scripts).toHaveBeenCalledTimes(3);
      expect(update?.filter((line) => /^set .+ of targetReminder to /.test(line)))
        .toEqual(['set completed of targetReminder to true']);
      expect(update?.join('\n')).not.toMatch(/remind me date|due date/i);
      expect(result).toMatchObject({
        success: true,
        metadata: { userApproved: true, completed: true, before: { completed: false, remindAtMs } },
      });
      const readback = await remindersConnector.execute('get_reminder', target);
      expect(readback.data).toMatchObject({ id: reminder_id, list, title, completed: true, remindAtMs });

      if (process.env.NEO_DUMP_REMINDER_CARD === '1') {
        process.stdout.write(`permission_request details: ${JSON.stringify(request.details)}\n`);
        process.stdout.write(`writeback rows: ${JSON.stringify(rows)}\n`);
        process.stdout.write(`pending_approvals SELECT: ${JSON.stringify(row)}\n`);
        process.stdout.write(`execute result: ${JSON.stringify({
          success: result.success,
          userApproved: result.metadata?.userApproved,
          completed: result.metadata?.completed,
          before: result.metadata?.before,
        })}\n`);
        process.stdout.write(`update_reminder AppleScript:\n${update?.join('\n')}\n`);
        process.stdout.write(`get_reminder after update: ${JSON.stringify(readback.data)}\n`);
      }
    } finally {
      cleanup();
      island.drainPendingPermissions();
      await execution;
    }
  } finally {
    vi.unstubAllGlobals();
    db.close();
    useAppStore.setState({ language });
    Object.defineProperty(process, 'platform', platform);
    resetProtocolRegistry();
  }
});
