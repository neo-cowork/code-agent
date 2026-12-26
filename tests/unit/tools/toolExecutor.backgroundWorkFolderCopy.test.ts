import { beforeEach, describe, expect, it, vi } from 'vitest';

const logInfo = vi.hoisted(() => vi.fn());
const autoApprovalLogs = () =>
  logInfo.mock.calls.filter(([message]) => message === 'Permission auto-approved');

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  createLogger: () => ({
    debug: vi.fn(),
    info: logInfo,
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { isOsWriteFenceAvailable } from '../../../src/host/sandbox/writeFence';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';

const BASH_TOOL_DEF = {
  name: 'Bash',
  description: 'bash test tool',
  inputSchema: { type: 'object', properties: {}, required: [] },
  requiresPermission: true,
  permissionLevel: 'execute' as const,
};

describe('default tier background work-folder copy', () => {
  const workingDirectory = '/tmp/workbench';
  const appendPermissionDecision = vi.fn();

  function buildSubagentRuntime(
    sessionId: string,
    requestPermission: ToolExecutorConfig['requestPermission'],
  ) {
    return createSubagentToolRuntime({
      sessionId,
      effectiveMode: 'default',
      context: {
        sessionId,
        cwd: workingDirectory,
        workspace: workingDirectory,
        runId: 'helper-run',
        executionTopology: 'async_agent',
        resolver: { getDefinition: resolverState.getDefinition },
        permission: { request: requestPermission },
        events: { emit: vi.fn(), detached: true },
        modelConfig: { provider: 'mock', model: 'mock-model' },
        abortSignal: new AbortController().signal,
      },
      identity: { agentId: 'helper', runId: 'helper-run' },
      allowedToolNames: new Set(['Bash']),
      checkToolExecution: () => true,
    });
  }

  beforeEach(() => {
    const previous = getToolLedgerSink();
    setToolLedgerSink({
      appendPermissionDecision,
      appendToolExecutionBegin: vi.fn(),
      appendToolExecutionComplete: vi.fn(),
    });
    vi.clearAllMocks();
    resetDecisionHistory();
    resolverState.getDefinition.mockImplementation((toolName: string) => {
      if (toolName === 'Bash' || toolName === 'bash') return BASH_TOOL_DEF;
      return undefined;
    });
    resolverState.execute.mockResolvedValue({ success: true, result: 'ok' });
    return () => setToolLedgerSink(previous);
  });

  it.each(['desktop', 'subagent'] as const)(
    'uses the same default tier for a work-folder copy from %s',
    async (origin) => {
      const sessionId = 'local-copy';
      const requestPermission = vi.fn().mockResolvedValue(false);
      const helper = origin === 'subagent' ? buildSubagentRuntime(sessionId, requestPermission) : undefined;
      const executor = helper?.executor ?? new ToolExecutor({
        workingDirectory,
        requestPermission,
        permissionModeOverride: 'default',
      });

      const result = await executor.execute(
        'Bash',
        { command: 'cp summary.md local-copy.md' },
        helper ? { sessionId, agentId: 'helper', subagentPolicy: helper.policy } : { sessionId },
      );

      // Only macOS currently supports the confined command path in commandFolder.
      if (process.platform !== 'darwin' || !isOsWriteFenceAvailable()) {
        expect(requestPermission).toHaveBeenCalledOnce();
        expect(result.success).toBe(false);
        expect(resolverState.execute).not.toHaveBeenCalled();
        expect(autoApprovalLogs()).toEqual([]);
        return;
      }

      expect(requestPermission).not.toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(resolverState.execute).toHaveBeenCalledOnce();
      expect(resolverState.execute.mock.calls[0][2].requiresOsSandbox).toBe(true);
      expect(logInfo).toHaveBeenCalledWith('Permission auto-approved', {
        tool: 'Bash', rule: 'sandboxed_command', sessionId,
      });
      expect(appendPermissionDecision).toHaveBeenCalledWith(expect.objectContaining({
        sessionId, origin, toolName: 'Bash', historyOutcome: 'auto-approve',
        trace: expect.objectContaining({
          steps: expect.arrayContaining([
            expect.objectContaining({ rule: 'sandboxed_command', result: 'allow' }),
          ]),
        }),
      }));
    },
  );

  it.each([
    ['outside', 'cp summary.md /tmp/neo-fu1fix-helper-copy.md'],
    ['delete', 'rm summary.md'],
    ['unattended', 'cp summary.md local-copy.md'],
    ['user ask', 'cp summary.md local-copy.md'],
    ['network', 'curl https://example.org -o local-copy.md'],
    ['escape', 'cp summary.md ../local-copy.md'],
  ])('asks before helper execution for %s', async (scenario, command) => {
    const sessionId = `helper-${scenario}`;
    if (scenario === 'unattended') getPermissionModeManager().markUnattendedSession(sessionId);
    if (scenario === 'user ask') getPolicyEngine().loadUserRules({ ask: ['Bash(cp *)'] });
    try {
      const requestPermission = vi.fn().mockResolvedValue(false);
      const { executor, policy } = buildSubagentRuntime(sessionId, requestPermission);
      const result = await executor.execute(
        'Bash', { command }, { sessionId, agentId: 'helper', subagentPolicy: policy },
      );

      expect(requestPermission).toHaveBeenCalledOnce();
      expect(requestPermission.mock.calls[0][0].details.folderGrant).toBeUndefined();
      expect(result.success).toBe(false);
      expect(resolverState.execute).not.toHaveBeenCalled();
      expect(autoApprovalLogs()).toEqual([]);
      expect(appendPermissionDecision).toHaveBeenCalledWith(expect.objectContaining({
        sessionId, origin: 'subagent', toolName: 'Bash', historyOutcome: 'ask-denied',
      }));
    } finally {
      if (scenario === 'unattended') resetPermissionModeManager();
      if (scenario === 'user ask') getPolicyEngine().loadUserRules({});
    }
  });
});
