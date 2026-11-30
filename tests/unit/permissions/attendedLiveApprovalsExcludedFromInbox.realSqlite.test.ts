import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');

const dbState = vi.hoisted(() => ({
  db: null as Database.Database | null,
  sessions: null as SessionRepository | null,
  approvals: null as PendingApprovalRepository | null,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => dbState.db,
    getPendingApprovalRepo: () => dbState.approvals,
    getSession: (id: string) => dbState.sessions?.getSession(id) ?? null,
    getMessages: (id: string) => dbState.sessions?.getMessages(id) ?? [],
  }),
}));
vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { AgentEvent, PermissionRequest } from '../../../src/shared/contract';
import { buildRuleString } from '../../../src/shared/permissionRuleTranslate';

const attendedSessionId = 'attended-chat-session';
const attendedToolCallId = 'attended-tool-call-1';
const attendedCommand = 'rm draft-attended.txt';

const unattendedSessionId = 'unattended-cron-session';
const unattendedToolCallId = 'unattended-tool-call-1';
const unattendedCommand = 'rm draft-unattended.txt';

describe('attended live approvals excluded from automation inbox (real SQLite)', () => {
  let dir: string;
  let db: Database.Database;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let runs: DurableRunRepository;
  let attendedDetached: boolean;
  let attendedHasUi: boolean;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'attended-inbox-filter-')));
    writeFileSync(path.join(dir, 'draft-attended.txt'), 'attended');
    writeFileSync(path.join(dir, 'draft-unattended.txt'), 'unattended');
    db = new Database(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    sessions = new SessionRepository(db);
    approvals = new PendingApprovalRepository(db);
    runs = new DurableRunRepository(db);
    dbState.db = db;
    dbState.sessions = sessions;
    dbState.approvals = approvals;

    const logger = createLogger('AttendedInboxFilterTest');
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    runs.migrate();

    const now = Date.now();
    sessions.createSession({
      id: attendedSessionId,
      title: 'Attended chat cleanup',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: dir,
      createdAt: now,
      updatedAt: now,
    });
    sessions.addMessage(attendedSessionId, {
      id: 'msg-attended',
      role: 'assistant',
      content: '',
      timestamp: now,
      toolCalls: [{ id: attendedToolCallId, name: 'Bash', arguments: { command: attendedCommand } }],
    });

    sessions.createSession({
      id: unattendedSessionId,
      title: 'Scheduled folder sweep',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: dir,
      createdAt: now,
      updatedAt: now,
    });
    sessions.addMessage(unattendedSessionId, {
      id: 'msg-unattended',
      role: 'assistant',
      content: '',
      timestamp: now,
      toolCalls: [{ id: unattendedToolCallId, name: 'Bash', arguments: { command: unattendedCommand } }],
    });

    attendedDetached = false;
    attendedHasUi = true;
    getProtocolRegistry();
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
    getPolicyEngine().loadUserRules({ ask: [buildRuleString({ tool: 'Bash', pattern: 'rm *' })] }, 'user-ui');
  });

  afterEach(() => {
    vi.useRealTimers();
    resetPolicyEngine();
    resetPermissionModeManager();
    db.close();
    dbState.db = null;
    dbState.sessions = null;
    dbState.approvals = null;
    rmSync(dir, { recursive: true, force: true });
  });

  async function raiseThroughIsland(options: {
    sessionId: string;
    toolCallId: string;
    command: string;
    isDetachedRun: () => boolean;
    hasApprovalUi: () => boolean;
    onEventHook?: (event: AgentEvent) => void;
  }) {
    const raised = Promise.withResolvers<PermissionRequest>();
    const island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      isDetachedRun: options.isDetachedRun,
      hasApprovalUi: options.hasApprovalUi,
      onEvent: (event) => {
        options.onEventHook?.(event);
        if (event.type === 'permission_request' && !event.data.resolved) {
          raised.resolve(event.data);
        }
      },
      injectedPendingApprovalRepo: approvals,
    });
    const executor = new ToolExecutor({
      workingDirectory: dir,
      requestPermission: (request) => island.requestPermission(request),
    });
    executor.setAuditEnabled(false);
    const execution = executor.execute('Bash', { command: options.command }, {
      sessionId: options.sessionId,
      currentToolCallId: options.toolCallId,
    });
    const request = await Promise.race([
      raised.promise,
      execution.then((result) => {
        throw new Error(`Tool finished before asking: ${result.error ?? result.output}`);
      }),
    ]);
    return { island, execution, request };
  }

  it('lists and counts only the unattended row when 1 attended live card and 1 unattended row are both pending', async () => {
    getPermissionModeManager().markUnattendedSession(unattendedSessionId);

    const attended = await raiseThroughIsland({
      sessionId: attendedSessionId,
      toolCallId: attendedToolCallId,
      command: attendedCommand,
      isDetachedRun: () => attendedDetached,
      hasApprovalUi: () => attendedHasUi,
    });
    const unattended = await raiseThroughIsland({
      sessionId: unattendedSessionId,
      toolCallId: unattendedToolCallId,
      command: unattendedCommand,
      isDetachedRun: () => false,
      hasApprovalUi: () => false,
    });

    try {
      const dbPending = approvals.listByKindAndStatus('tool_approval', 'pending');
      expect(dbPending.map((row) => row.id).sort()).toEqual([attended.request.id, unattended.request.id].sort());

      const service = new SessionAutomationService();
      const inboxItems = service.listParkedApprovals();
      const pendingCount = inboxItems.filter((item) => item.status === 'pending').length;

      expect(inboxItems).toHaveLength(1);
      expect(pendingCount).toBe(1);
      expect(inboxItems[0]).toMatchObject({
        id: unattended.request.id,
        sessionId: unattendedSessionId,
        status: 'pending',
      });
    } finally {
      attended.island.drainPendingPermissions();
      unattended.island.drainPendingPermissions();
      await Promise.all([attended.execution, unattended.execution]);
    }
  });

  it('lists the attended row in listParkedApprovals once detachment parks the card', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const service = new SessionAutomationService();

    const attended = await raiseThroughIsland({
      sessionId: attendedSessionId,
      toolCallId: attendedToolCallId,
      command: attendedCommand,
      isDetachedRun: () => attendedDetached,
      hasApprovalUi: () => attendedHasUi,
    });

    try {
      expect(approvals.listByKindAndStatus('tool_approval', 'pending')).toHaveLength(1);
      expect(service.listParkedApprovals()).toEqual([]);

      attendedDetached = true;
      await vi.advanceTimersByTimeAsync(15_000);

      const itemsAfterDetach = service.listParkedApprovals();
      expect(itemsAfterDetach).toHaveLength(1);
      expect(itemsAfterDetach[0]).toMatchObject({
        id: attended.request.id,
        sessionId: attendedSessionId,
        status: 'pending',
      });
    } finally {
      attended.island.drainPendingPermissions();
      await attended.execution;
    }
  });

  it.each(['allow', 'deny', 'drain', 'supersede', 'timeout', 'onEvent_throw'] as const)(
    'clears live-card exclusion when attended card stops being live via %s',
    async (exit) => {
      const service = new SessionAutomationService();
      if (exit === 'onEvent_throw') {
        const island = new OrchestratorPermissionIsland({
          getSettings: () => DEFAULT_SETTINGS,
          isDevModeAutoApproveEnabled: () => false,
          getExecutionTopology: () => 'main',
          isDetachedRun: () => false,
          hasApprovalUi: () => true,
          onEvent: (event) => {
            if (event.type === 'permission_request' && !event.data.resolved) {
              throw new Error('SSE stream write failed');
            }
          },
          injectedPendingApprovalRepo: approvals,
        });
        await expect(
          island.requestPermission({
            type: 'command',
            tool: 'Bash',
            details: { command: attendedCommand },
            sessionId: attendedSessionId,
            parentToolUseId: attendedToolCallId,
          }),
        ).rejects.toThrow('SSE stream write failed');

        const rejected = approvals.listByKindAndStatus('tool_approval', 'rejected');
        expect(rejected).toHaveLength(1);
        const thrownId = rejected[0].id;
        // Re-inserting as pending simulates a fresh view of the same id (e.g. post-settlement check)
        // to prove the id is no longer held in the live-attended exclusion set.
        approvals.insert({
          id: thrownId,
          kind: 'tool_approval',
          agentId: null,
          agentName: null,
          coordinatorId: attendedSessionId,
          payload: JSON.parse(rejected[0].payloadJson),
          submittedAt: Date.now(),
        });
        expect(service.listParkedApprovals().map((item) => item.id)).toContain(thrownId);
        return;
      }

      if (exit === 'timeout') {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        attendedHasUi = false;
      }

      const attended = await raiseThroughIsland({
        sessionId: attendedSessionId,
        toolCallId: attendedToolCallId,
        command: attendedCommand,
        isDetachedRun: () => attendedDetached,
        hasApprovalUi: () => attendedHasUi,
      });

      expect(service.listParkedApprovals()).toEqual([]);

      switch (exit) {
        case 'allow':
        case 'deny':
          expect(attended.island.handlePermissionResponse(attended.request.id, exit)).toBe('delivered');
          break;
        case 'drain':
          attended.island.drainPendingPermissions();
          break;
        case 'supersede':
          attended.island.supersedeInteractivePendingApprovals();
          break;
        case 'timeout':
          await vi.advanceTimersByTimeAsync(60_000);
          break;
      }

      await attended.execution;
      expect(service.listParkedApprovals().filter((item) => item.status === 'pending')).toEqual([]);

      const settledRow = approvals.getById(attended.request.id);
      expect(settledRow).not.toBeNull();
      approvals.insert({
        id: attended.request.id,
        kind: 'tool_approval',
        agentId: null,
        agentName: null,
        coordinatorId: attendedSessionId,
        payload: JSON.parse(settledRow!.payloadJson),
        submittedAt: Date.now(),
      });
      expect(service.listParkedApprovals().map((item) => item.id)).toContain(attended.request.id);
    },
  );
});
