import { expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../src/shared/contract';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { remindersCreateModule } from '../../../src/host/tools/modules/connectors/remindersCreate';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';

const { connectorExecute } = vi.hoisted(() => ({ connectorExecute: vi.fn() }));

// Keep execution off the machine's Reminders database even if the permission gate regresses.
vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/connectors')>()),
  getConnectorRegistry: () => ({ get: () => ({ execute: connectorExecute }) }),
}));

it('emits an identity-bearing reminders_create permission request from a background lane', async () => {
  const sessionId = 'reminder-parent-session';
  const identity = { agentId: 'reminder-helper', runId: 'reminder-helper-run', parentToolUseId: 'spawn-reminder-helper' };
  const registry = getProtocolRegistry();
  const { schema } = remindersCreateModule;
  const registered = registry.has(schema.name);
  if (!registered) registry.register(schema, async () => remindersCreateModule);

  const onEvent = vi.fn<(event: AgentEvent) => void>();
  const island = new OrchestratorPermissionIsland({
    getSettings: () => DEFAULT_SETTINGS,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    backgroundTaskLane: true,
    onEvent,
  });
  const { executor, policy } = createSubagentToolRuntime({
    context: {
      sessionId,
      cwd: process.cwd(),
      modelConfig: { provider: 'mock', model: 'mock-model' },
      resolver: getToolResolver(),
      permission: {
        request: (request) => island.requestPermission(request as Parameters<typeof island.requestPermission>[0]),
      },
      events: { emit: vi.fn() },
      abortSignal: new AbortController().signal,
    },
    sessionId,
    effectiveMode: 'default',
    identity,
    allowedToolNames: new Set([schema.name]),
    checkToolExecution: () => true,
  });
  executor.setAuditEnabled(false);
  const execution = executor.execute(schema.name, { title: 'Send the weekly report' }, {
    sessionId,
    currentToolCallId: 'create-reminder',
    subagentPolicy: policy,
  });

  try {
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalled());
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'permission_request',
      data: expect.objectContaining({
        ...identity,
        sessionId,
        tool: 'reminders_create',
        backgroundLane: true,
        details: expect.objectContaining({ title: 'Send the weekly report' }),
      }),
    }));
    const [request] = island.listPendingRequests();
    expect(island.handlePermissionResponse(request.id, 'deny')).toBe('delivered');
    await expect(execution).resolves.toMatchObject({ success: false });
    expect(connectorExecute).not.toHaveBeenCalled();
  } finally {
    island.drainPendingPermissions();
    if (!registered) registry.unregister(schema.name);
  }
});
