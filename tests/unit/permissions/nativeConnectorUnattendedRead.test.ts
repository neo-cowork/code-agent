import { createCLIPermissionHandler } from '../../../src/cli/permissionPolicy';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { clearToolRunGrants, mintToolRunGrant } from '../../../src/host/permissions/toolGrantStore';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarModule } from '../../../src/host/tools/modules/connectors/calendar';
import { remindersCreateModule } from '../../../src/host/tools/modules/connectors/remindersCreate';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { PermissionRequest } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const connector = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({ get: () => connector }),
}));

const sessionId = 'native-connector-cron-test';
const reads = [
  ['calendar', 'list_events'],
  ['mail', 'list_messages'],
  ['reminders', 'list_reminders'],
] as const;

describe('native connector approvals for unattended runs', () => {
  let db: Database.Database;
  let island: OrchestratorPermissionIsland;
  let parked: ReturnType<typeof Promise.withResolvers<PermissionRequest>>;
  let approvals: PendingApprovalRepository;
  const registeredForTest: string[] = [];

  function createIsland(topology: 'main' | 'async_agent' = 'async_agent') {
    return new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => topology,
      hasApprovalUi: () => false,
      injectedPendingApprovalRepo: approvals,
      onEvent: (event) => {
        if (event.type === 'permission_request' && !event.data.resolved) parked.resolve(event.data);
      },
    });
  }

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, createLogger('NativeConnectorTest'));
    approvals = new PendingApprovalRepository(db);
    parked = Promise.withResolvers<PermissionRequest>();
    island = createIsland();
    resetPermissionModeManager();
    getPermissionModeManager().markUnattendedSession(sessionId);
    resetPolicyEngine();
    // Install the real handlers when native tool discovery omits them on Linux/Windows.
    // Their physical connector is replaced above, while dispatch and approvals stay real.
    const registry = getProtocolRegistry();
    for (const module of [calendarModule, remindersCreateModule]) {
      if (registry.has(module.schema.name)) continue;
      registry.register(module.schema, async () => module);
      registeredForTest.push(module.schema.name);
    }
    getToolCache().clear();
    connector.execute.mockReset().mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    island.drainPendingPermissions();
    resetPermissionModeManager();
    resetPolicyEngine();
    for (const name of registeredForTest.splice(0)) getProtocolRegistry().unregister(name);
    db.close();
  });

  function pendingRows() {
    return approvals.listByKindAndStatus('tool_approval', 'pending');
  }

  function openingAsk(tool: string, action: string): Omit<PermissionRequest, 'id' | 'timestamp'> {
    return { tool, type: 'command', details: { action, grantEligible: true }, sessionId };
  }

  it.each(reads)('auto-approves %s %s through the permission island', async (tool, action) => {
    const decision = island.requestPermission(openingAsk(tool, action));
    await expect(Promise.race([decision, parked.promise]))
      .resolves.toEqual({ approved: true, approvalSource: 'unattended-readonly' });
    expect(pendingRows()).toHaveLength(0);
  });

  it('parks mutation tools and the separate mail attachment ask', async () => {
    for (const tool of [
      'calendar_create_event', 'calendar_update_event', 'calendar_delete_event',
      'mail_draft', 'mail_send', 'reminders_create',
    ]) {
      void island.requestPermission(openingAsk(tool, 'write'));
    }
    void island.requestPermission({
      ...openingAsk('mail', 'read_message'),
      type: 'file_write',
      forceConfirm: true,
      details: { path: tmpdir(), grantEligible: false },
    });
    await vi.waitFor(() => expect(pendingRows()).toHaveLength(7));
  });

  it('parks calendar reads with an explicit user ask rule or readOnly session mode', async () => {
    getPolicyEngine().loadUserRules({ ask: ['calendar'] }, 'user-ui');
    void island.requestPermission(openingAsk('calendar', 'list_events'));
    expect(pendingRows()).toHaveLength(1);
    resetPolicyEngine();
    getPermissionModeManager().setRolePresetSession(sessionId, 'readOnly');
    void island.requestPermission(openingAsk('calendar', 'list_events'));
    expect(pendingRows()).toHaveLength(2);
  });

  it('keeps non-opening command requests and main topology on the approval path', async () => {
    const request = openingAsk('calendar', 'list_events');
    void island.requestPermission({ ...request, details: { grantEligible: false } });
    void island.requestPermission({ ...request, forceConfirm: true });
    expect(pendingRows()).toHaveLength(2);
    island.drainPendingPermissions();
    island = createIsland('main');
    void island.requestPermission(request);
    expect(pendingRows()).toHaveLength(1);
  });

  it('requires an exact Allow for an unattended reminder note', async () => {
    const executor = new ToolExecutor({
      workingDirectory: tmpdir(),
      requestPermission: (request) => island.requestPermission(request),
    });
    executor.setAuditEnabled(false);
    const args = { title: 'Collect the library supplies' };
    connector.execute.mockResolvedValue({ data: { id: 'receipt-1', title: args.title, list: 'Test' } });
    getPolicyEngine().loadUserRules({ allow: ['reminders_create'] }, 'user-ui');

    const allowed = executor.execute('reminders_create', args, { sessionId });
    expect(await Promise.race([allowed, parked.promise])).toMatchObject({ success: true });
    expect(pendingRows()).toHaveLength(0);
    expect(connector.execute).toHaveBeenCalledExactlyOnceWith('create_reminder', args);

    getPolicyEngine().loadUserRules({}, 'user-ui');
    const defaultAsk = executor.execute('reminders_create', args, { sessionId });
    expect(await Promise.race([defaultAsk, parked.promise])).toMatchObject({ tool: 'reminders_create' });
    expect(pendingRows()).toHaveLength(1);
    expect(connector.execute).toHaveBeenCalledTimes(1);
    island.drainPendingPermissions();
    await defaultAsk;
  });

  it('reads the calendar through the CLI handler, then honors explicit Ask over Allow', async () => {
    const warn = vi.fn();
    const cli = createCLIPermissionHandler({ warn, getLanguage: () => 'en' });
    const executor = new ToolExecutor({ workingDirectory: tmpdir(), requestPermission: cli });
    executor.setAuditEnabled(false);
    const args = { action: 'list_events', from_local: '2026-12-03 08:00', to_local: '2026-12-03 18:00' };
    const options = { sessionId: 'native-connector-cli-test' };

    const read = await executor.execute('calendar', args, options);
    expect(read).toMatchObject({ success: true });
    expect(connector.execute).toHaveBeenCalledExactlyOnceWith('list_events', expect.objectContaining({ action: 'list_events' }));
    expect(warn).not.toHaveBeenCalled();

    mintToolRunGrant(options.sessionId, 'calendar');
    getPolicyEngine().loadUserRules({ allow: ['calendar'], ask: ['calendar'] }, 'user-ui');
    const denied = await executor.execute('calendar', args, options);
    expect(denied).toMatchObject({
      success: false,
      metadata: { hostReason: { code: HostReasonCode.PermissionDeniedNoApprovalUi } },
    });
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('This step needs your approval.'));
    await expect(cli({
      tool: 'mcp__untrusted__calendar_list_events',
      type: 'command',
      details: { action: 'list_events', readOnlyHint: true, grantEligible: true },
    })).resolves.toMatchObject({ approved: false, denialSource: 'no-approval-ui' });
    expect(connector.execute).toHaveBeenCalledTimes(1);
    clearToolRunGrants(options.sessionId);
  });

  it.skipIf(process.platform !== 'darwin')('runs Calendar reads with and without a cron role face and parks a write', async () => {
    const executor = new ToolExecutor({
      workingDirectory: tmpdir(),
      requestPermission: (request) => island.requestPermission(request),
    });
    executor.setAuditEnabled(false);
    const role = { tools: ['calendar', 'mail'] };
    // Wall-clock bounds are the public schema's preferred input. Normalizing
    // them in Calendar makes the opening ask differ from the top-level call.
    const window = { action: 'list_events', from_local: '2026-12-03 08:00', to_local: '2026-12-03 18:00' };
    for (const allowedToolNames of [role.tools, undefined]) {
      const read = executor.execute('calendar', window, { sessionId, allowedToolNames });
      const result = await Promise.race([read, parked.promise]);
      expect(result).toMatchObject({ success: true });
      expect(pendingRows()).toHaveLength(0);
    }
    expect(connector.execute).toHaveBeenCalledTimes(2);

    const write = executor.execute('calendar_create_event', { title: 'Test meeting', start_ms: Date.now() }, { sessionId });
    await expect(Promise.race([write, parked.promise])).resolves.toMatchObject({ tool: 'calendar_create_event' });
    expect(pendingRows()).toHaveLength(1);
    island.drainPendingPermissions();
    await write;
    expect(connector.execute).not.toHaveBeenCalledWith('create_event', expect.anything());
  });
});
