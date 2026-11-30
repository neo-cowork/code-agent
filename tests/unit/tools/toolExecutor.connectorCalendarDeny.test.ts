import os from 'node:os';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { AgentFailureCode, HostReasonCode, type SessionOrigin, type ToolDefinition } from '../../../src/shared/contract';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';

vi.unmock('better-sqlite3');

const resolver = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({ getToolResolver: () => resolver }));

const database = vi.hoisted(() => ({ getSession: vi.fn(), getRecentMessages: vi.fn(), getDb: vi.fn() }));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => database }));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

const tool = 'mcp__lark__calendar_v4_calendarEvent_create';
const taskName = '工作日飞书晨会';
const definition: ToolDefinition = {
  name: tool,
  description: 'Create a Feishu calendar event',
  inputSchema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
  outputSchema: { type: 'string' },
  requiresPermission: true,
  permissionLevel: 'write',
};

describe('Feishu calendar write through ToolExecutor and OrchestratorPermissionIsland', () => {
  const origins: SessionOrigin[] = [
    { kind: 'manual' },
    { kind: 'cron', id: 'weekday-job', name: taskName },
  ];

  it.each(origins)('$kind session: user denial returns PermissionDenied and calls the calendar tool handler 0 times', async (origin) => {
    const sessionId = `calendar-deny-${origin.kind}`;
    const db = new Database(':memory:');
    applyTestSessionSchema(db);
    bindToolGrantDatabase(db);
    database.getDb.mockReturnValue(db);
    database.getSession.mockImplementation((id: string) => id === sessionId ? { origin } : undefined);
    database.getRecentMessages.mockReturnValue([]);
    resolver.getDefinition.mockImplementation((name: string) => name === tool ? definition : undefined);
    resolver.execute.mockReset().mockResolvedValue({ success: true, output: 'created' });

    resetPermissionModeManager();
    const unattended = origin.kind === 'cron';
    if (unattended) getPermissionModeManager().markUnattendedSession(sessionId);
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({ ...DEFAULT_SETTINGS, permissions: {
        ...DEFAULT_SETTINGS.permissions,
        autoApprove: { read: false, write: false, execute: false, network: false },
      } }),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => unattended ? 'async_agent' : 'main',
      hasApprovalUi: () => !unattended,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
    });
    const executor = new ToolExecutor({
      requestPermission: (request) => island.requestPermission(request),
      workingDirectory: os.tmpdir(),
    });
    executor.setAuditEnabled(false);

    const run = executor.execute(tool, { summary: 'Weekly meeting' }, { sessionId, currentToolCallId: 'calendar-call-1' });
    try {
      await vi.waitFor(() => expect(island.listPendingRequests()).toHaveLength(1));
      const [request] = island.listPendingRequests();
      expect(request).toMatchObject({
        sessionId,
        tool,
        type: 'mcp',
        details: { connectorAccess: { connectorId: 'lark', access: 'write' } },
      });
      expect(request.details.scheduledTaskName).toBe(unattended ? taskName : undefined);

      expect(island.handlePermissionResponse(request.id, 'deny')).toBe('delivered');
      await expect(run).resolves.toMatchObject({
        success: false,
        metadata: {
          failureCode: AgentFailureCode.PermissionDenied,
          hostReason: { code: HostReasonCode.PermissionDeniedByUser },
        },
      });
      expect(resolver.execute).toHaveBeenCalledTimes(0);
    } finally {
      island.drainPendingPermissions();
      bindToolGrantDatabase(null);
      db.close();
      resetPermissionModeManager();
    }
  });
});
