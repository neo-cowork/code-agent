import { afterEach, expect, it, vi } from 'vitest';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { notificationService } from '../../../src/host/services/infra/notificationService';

vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  broadcastToRenderer: vi.fn(),
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: () => fake, logger: fake, default: fake };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'en' } }) }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getSession: () => ({ title: '[Schedule] Northwind follow-up' }) }),
}));
vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  resetPermissionModeManager();
  notificationService.clearRecentNotifications();
  vi.unstubAllEnvs();
});

it('parks an unattended English CRM approval with readable sender and recorded copy', async () => {
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  notificationService.clearRecentNotifications();
  resetPermissionModeManager();
  const sessionId = 'scheduled-northwind';
  getPermissionModeManager().markUnattendedSession(sessionId);
  const repo = { insert: vi.fn(), resolve: vi.fn(() => 1) };
  const notify = vi.spyOn(notificationService, 'notifyNeedsInput');
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({
      ...DEFAULT_SETTINGS,
      permissions: {
        ...DEFAULT_SETTINGS.permissions,
        autoApprove: { read: false, write: false, execute: false, network: false },
        blockedCommands: [],
      },
    }),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => false,
    onEvent: vi.fn(),
    isDetachedRun: () => false,
    injectedPendingApprovalRepo: repo as unknown as PendingApprovalRepository,
  });
  const pending = island.requestPermission({
    sessionId, type: 'command', tool: 'mcp__acme-crm__close_deal', details: {},
  });
  try {
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(repo.insert).toHaveBeenCalledOnce();
    const [[payload]] = notify.mock.calls;
    const records = notificationService.getRecentNotifications();
    expect(records).toHaveLength(1);
    const [recorded] = records;
    expect(recorded.type).toBe('needs_input');
    console.log('[approval] inserts', repo.insert.mock.calls.length);
    for (const [source, notice] of Object.entries({ payload, recorded })) {
      const { title, body } = notice;
      console.log('[approval]', source, JSON.stringify({ title, body }));
      expect(notice.sessionId).toBe(sessionId);
      expect(title).toBe('Approval needed: [Schedule] Northwind follow-up');
      expect(body, source).toBe('Needs your approval: Acme Crm · External tool. '
        + 'The task is paused. Open Agent Neo to review the unattended task.');
      expect(`${title} ${body}`).not.toMatch(/mcp__|close_deal/i);
    }
  } finally {
    island.drainPendingPermissions();
    await pending;
  }
});
