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

import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { spawnAgentSchema } from '../../../src/host/tools/modules/multiagent/spawnAgent.schema';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';

const WRITE_TOOL_DEF = {
  name: 'Write',
  description: 'write test tool',
  inputSchema: { type: 'object', properties: {}, required: [] },
  requiresPermission: true,
  permissionLevel: 'write' as const,
};

const BASH_TOOL_DEF = {
  name: 'Bash',
  description: 'bash test tool',
  inputSchema: { type: 'object', properties: {}, required: [] },
  requiresPermission: true,
  permissionLevel: 'execute' as const,
};

describe('default permission tier approval and subagent shell Parity', () => {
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
        resolver: { getDefinition: resolverState.getDefinition },
        permission: { request: requestPermission },
        events: { emit: vi.fn(), detached: true },
        modelConfig: { provider: 'mock', model: 'mock-model' },
        abortSignal: new AbortController().signal,
      },
      identity: { agentId: 'helper', runId: 'helper-run' },
      allowedToolNames: new Set(['Bash', 'Write']),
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
      if (toolName === 'Write') return WRITE_TOOL_DEF;
      if (toolName === 'Bash' || toolName === 'bash') return BASH_TOOL_DEF;
      return undefined;
    });
    resolverState.execute.mockResolvedValue({ success: true, result: 'ok' });
    return () => setToolLedgerSink(previous);
  });

  it('logs the classifier code for detached delegation without exposing the display reason as a rule', async () => {
    const sessionId = 'default-delegation';
    resolverState.getDefinition.mockReturnValue({ ...spawnAgentSchema, requiresPermission: true });
    const requestPermission = vi.fn().mockResolvedValue(false);
    const executor = new ToolExecutor({ workingDirectory, permissionModeOverride: 'default', requestPermission });

    const result = await executor.execute(
      'spawn_agent', { task: 'Count lines in the meeting notes', run_in_background: true }, { sessionId },
    );

    expect(result.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).toHaveBeenCalledOnce();
    expect(autoApprovalLogs()).toEqual([
      ['Permission auto-approved', { tool: 'spawn_agent', rule: 'PERMISSION_CLASSIFIER_ALLOWED', sessionId }],
    ]);
    expect(appendPermissionDecision).toHaveBeenCalledWith(expect.objectContaining({
      sessionId, origin: 'desktop', toolName: 'spawn_agent', historyOutcome: 'auto-approve',
      reason: expect.stringMatching(/.+/),
    }));
  });

  it('preserves a single helper name for a user request outside the foreground tool face', async () => {
    const locale = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
    resolverState.getDefinition.mockReturnValue({ ...spawnAgentSchema, requiresPermission: true });
    const executor = new ToolExecutor({ workingDirectory, permissionModeOverride: 'default', requestPermission: vi.fn() });
    const args = { role: 'explore', name: '费用核算', task: 'Review the costs', run_in_background: true };
    try {
      const result = await executor.execute('spawn_agent', args, {
        sessionId: 'non-foreground-spawn', spawnNamingUserPrompt: '/review 请让费用核算核对出行费用。',
      });
      expect(result.success).toBe(true);
      expect(resolverState.execute.mock.calls[0]?.slice(0, 2)).toEqual(['spawn_agent', args]);
    } finally {
      locale.mockRestore();
    }
  });

  it('requests approval once for an outside-folder Write and executes only after approval', async () => {
    const sessionId = 'outside-write-approved';
    const requestPermission = vi.fn(async () => {
      expect(resolverState.execute).not.toHaveBeenCalled();
      return true;
    });
    const executor = new ToolExecutor({
      workingDirectory,
      requestPermission,
      permissionModeOverride: 'default',
    });

    const result = await executor.execute(
      'Write',
      {
        file_path: '/tmp/workbench-outside-nonexistent/approved-summary.md',
        content: 'summary',
      },
      { sessionId },
    );

    expect(result.success).toBe(true);
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(resolverState.execute).toHaveBeenCalledOnce();
    expect(requestPermission.mock.invocationCallOrder[0]).toBeLessThan(
      resolverState.execute.mock.invocationCallOrder[0],
    );
    expect(appendPermissionDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: 'desktop',
        sessionId,
        toolName: 'Write',
        historyOutcome: 'ask-approved',
        trace: expect.objectContaining({
          steps: expect.arrayContaining([
            expect.objectContaining({ rule: 'W3: outside_project', result: 'ask' }),
          ]),
        }),
      }),
    );
    expect(autoApprovalLogs()).toEqual([]);
  });

  it('auto-approves a subagent read-only shell command at default mode and logs a non-empty rule id', async () => {
    const sessionId = 'subagent-readonly-shell';
    const requestPermission = vi.fn().mockResolvedValue(false);
    const { executor, policy } = buildSubagentRuntime(sessionId, requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: 'wc -l 会议纪要.md' },
      { sessionId, agentId: 'helper', subagentPolicy: policy },
    );

    expect(result.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).toHaveBeenCalledOnce();
    const logs = autoApprovalLogs();
    expect(logs).toHaveLength(1);
    const [message, meta] = logs[0] as [string, { tool: string; rule: string; sessionId: string }];
    expect(message).toBe('Permission auto-approved');
    expect(meta.tool).toBe('Bash');
    expect(meta.sessionId).toBe(sessionId);
    expect(typeof meta.rule).toBe('string');
    expect(meta.rule.trim().length).toBeGreaterThan(0);
    expect(appendPermissionDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: 'subagent',
        sessionId,
        toolName: 'Bash',
        historyOutcome: 'auto-approve',
      }),
    );
  });

  it('requests approval for a subagent shell command copying a file to /tmp and never executes on denial', async () => {
    const sessionId = 'subagent-tmp-copy-denied';
    const requestPermission = vi.fn().mockResolvedValue(false);
    const { executor, policy } = buildSubagentRuntime(sessionId, requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: 'cp summary.md /tmp/neo-fu1-helper-copy.md' },
      { sessionId, agentId: 'helper', subagentPolicy: policy },
    );

    expect(result.success).toBe(false);
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(resolverState.execute).not.toHaveBeenCalled();
    expect(autoApprovalLogs()).toEqual([]);
    expect(appendPermissionDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: 'subagent',
        sessionId,
        toolName: 'Bash',
        historyOutcome: 'ask-denied',
      }),
    );
  });
});
