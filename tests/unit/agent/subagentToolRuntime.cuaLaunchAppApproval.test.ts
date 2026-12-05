import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getSubagentPipeline } from '../../../src/host/agent/subagentPipeline';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { buildForegroundRunEndState } from '../../../src/renderer/stores/permissionDecisionState';
import type { AgentEvent } from '../../../src/shared/contract';

const tool = 'mcp__cua-driver__launch_app';
const args = { name: 'TextEdit' };

describe.each([
  ['A spawn_agent', false],
  ['B delegate_task', true],
] as const)('%s cua-driver launch_app approval', (_lane, backgroundTaskLane) => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { decision: 'allow', label: 'approve and launch TextEdit', success: true },
    { decision: 'deny', label: 'deny without launching TextEdit', success: false },
  ] as const)('$label', async ({ decision, success }) => {
    const sessionId = 'textedit-parent-session';
    const identity = { agentId: 'textedit-agent', runId: 'textedit-run', parentToolUseId: 'start-textedit-agent' };
    const cwd = process.cwd();
    const resolver = getToolResolver();
    const driverExecute = vi.spyOn(resolver, 'execute').mockResolvedValue({ success: true, output: 'Launched TextEdit' });
    const mcpClient = getMCPClient();
    const driverLookup = vi.spyOn(mcpClient, 'callTool').mockImplementation(
      (toolCallId) => Promise.resolve({ toolCallId, success: false, output: '' }),
    );
    const driverRegistry = new MCPToolRegistry();
    const definition = driverRegistry.getAppToolDefinition({
      serverName: 'cua-driver',
      name: 'launch_app',
      description: 'Launch an application',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: [] },
    });
    vi.spyOn(mcpClient, 'getToolDefinitions').mockReturnValue([definition]);

    const onEvent = vi.fn<(event: AgentEvent) => void>();
    const island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      backgroundTaskLane,
      onEvent,
    });
    const pipeline = getSubagentPipeline();
    const pipelineContext = pipeline.createContext({
      name: 'textedit-helper',
      prompt: 'Open TextEdit',
      tools: [tool],
      permissionPreset: 'development',
    }, cwd);
    const { executor, policy } = createSubagentToolRuntime({
      context: {
        sessionId,
        cwd,
        modelConfig: { provider: 'mock', model: 'mock-model' },
        resolver,
        permission: {
          request: (request) => island.requestPermission(request as Parameters<typeof island.requestPermission>[0]),
        },
        events: { emit: vi.fn() },
        abortSignal: new AbortController().signal,
      },
      sessionId,
      effectiveMode: 'default',
      identity,
      allowedToolNames: new Set([tool]),
      policyName: 'development',
      checkToolExecution: (request) => pipeline.checkToolExecution(pipelineContext, request),
    });
    executor.setAuditEnabled(false);

    const execution = executor.execute(tool, args, {
      sessionId,
      currentToolCallId: 'launch-textedit',
      subagentPolicy: policy,
    });
    try {
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
      const [[event]] = onEvent.mock.calls;
      expect(event.type).toBe('permission_request');
      if (event.type !== 'permission_request') throw new Error('Expected permission_request');
      const request = event.data;
      expect(request).toMatchObject({
        id: expect.any(String),
        ...identity,
        sessionId,
        tool,
        details: { targetApp: { name: 'TextEdit' } },
      });
      expect(request.resolved).toBeUndefined();
      if (backgroundTaskLane) {
        expect(request.backgroundLane).toBe(true);
      } else {
        expect(request).not.toHaveProperty('backgroundLane');
      }
      expect(driverExecute).not.toHaveBeenCalled();

      island.drainPendingPermissions('deny', { skipBackgroundLanes: true });
      expect(island.listPendingRequests()).toEqual([request]);
      expect(onEvent).toHaveBeenCalledTimes(1);

      const rendererState = buildForegroundRunEndState({
        pendingPermissionRequest: null,
        pendingPermissionSessionId: null,
        queuedPermissionRequests: { [sessionId]: [request] },
        resolvedPermissionRequests: {},
      }, sessionId, 'global');
      expect(rendererState.queuedPermissionRequests[sessionId]).toEqual([request]);

      expect(island.handlePermissionResponse(request.id, decision)).toBe('delivered');
      await expect(execution).resolves.toMatchObject({ success });
      if (decision === 'allow') {
        expect(driverExecute).toHaveBeenCalledExactlyOnceWith(tool, args, expect.anything());
      } else {
        expect(driverExecute).not.toHaveBeenCalled();
      }
      expect(driverLookup).not.toHaveBeenCalled();
    } finally {
      island.drainPendingPermissions();
      const result = await execution;
      pipeline.completeContext(pipelineContext.agentId, result.success, result.error);
    }
  });
});
