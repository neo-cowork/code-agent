import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

const loggerState = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: loggerState,
  createLogger: () => loggerState,
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn(() => 'en') }));

import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { getDecisionHistory } from '../../../src/host/security/decisionHistory';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import { detectReplyEgressLeaks } from '../../../src/shared/replyEgressLeakDetect';
import { getSubagentPipeline, resetSubagentPipeline } from '../../../src/host/agent/subagentPipeline';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import type { SubagentExecutionContext } from '../../../src/host/agent/subagentExecutorTypes';

const BASH_DEF = {
  name: 'Bash',
  description: 'Execute bash command',
  inputSchema: {
    type: 'object',
    properties: { command: { type: 'string' } },
    required: ['command'],
  },
  requiresPermission: true,
  permissionLevel: 'execute' as const,
};

const WRITE_DEF = {
  name: 'Write',
  description: 'Write file',
  inputSchema: {
    type: 'object',
    properties: { file_path: { type: 'string' }, content: { type: 'string' } },
    required: ['file_path', 'content'],
  },
  requiresPermission: true,
  permissionLevel: 'write' as const,
};

function buildPipelineRuntime(input: {
  preset?: 'development' | 'strict' | 'ci';
  workingDirectory?: string;
  requestPermission?: (req: Record<string, unknown>) => Promise<boolean>;
}) {
  const workingDirectory = input.workingDirectory ?? '/tmp/workbench';
  const preset = input.preset ?? 'development';
  const pipeline = getSubagentPipeline();
  const pipelineContext = pipeline.createContext(
    {
      name: 'subagent-worker',
      prompt: 'worker',
      tools: ['Bash', 'Write'],
      permissionPreset: preset,
    },
    workingDirectory,
  );
  const permissionRequest = vi.fn(input.requestPermission ?? (async () => true));
  const context = {
    sessionId: 'session-pipeline-gate',
    cwd: workingDirectory,
    resolver: { getDefinition: resolverState.getDefinition },
    permission: { request: permissionRequest },
    events: { emit: vi.fn() },
    abortSignal: new AbortController().signal,
  } as unknown as SubagentExecutionContext;

  const runtime = createSubagentToolRuntime({
    context,
    sessionId: 'session-pipeline-gate',
    effectiveMode: 'default',
    identity: { agentId: 'agent-1', runId: 'run-1', parentToolUseId: 'parent-tool-1' },
    allowedToolNames: new Set(['Bash', 'Write']),
    policyName: preset,
    checkToolExecution: (request) => pipeline.checkToolExecution(pipelineContext, request),
  });
  runtime.executor.setAuditEnabled(false);

  return {
    ...runtime,
    pipeline,
    pipelineContext,
    permissionRequest,
  };
}

describe('subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE)', () => {
  beforeEach(() => {
    resetSubagentPipeline();
    resetPermissionModeManager();
    resolverState.getDefinition.mockReset();
    resolverState.execute.mockReset();
    loggerState.warn.mockReset();
    resolverState.getDefinition.mockImplementation((name: string) => {
      if (name === 'Bash' || name === 'bash') return BASH_DEF;
      if (name === 'Write' || name === 'write_file') return WRITE_DEF;
      return undefined;
    });
    resolverState.execute.mockResolvedValue({ success: true, output: 'file1.txt\nfile2.txt' });
  });

  it('allows development preset Bash `ls` (no path) through the pipeline gate and executes via the normal pipeline', async () => {
    const { executor, policy, pipeline, pipelineContext, permissionRequest } = buildPipelineRuntime({
      preset: 'development',
    });

    const directCheck = pipeline.checkToolExecution(pipelineContext, {
      toolName: 'Bash',
      permissionLevel: 'execute',
      command: 'ls',
    });
    expect(directCheck.allowed).toBe(true);

    const result = await executor.execute(
      'Bash',
      { command: 'ls' },
      { sessionId: 'session-pipeline-gate', subagentPolicy: policy },
    );

    expect(result.success).toBe(true);
    expect(result.output).toBe('file1.txt\nfile2.txt');
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(permissionRequest).not.toHaveBeenCalled();
  });

  it('forwards a non-auto-approved command that requires approval to context.permission.request', async () => {
    const { executor, policy, permissionRequest } = buildPipelineRuntime({
      preset: 'development',
      requestPermission: async () => true,
    });

    const result = await executor.execute(
      'Bash',
      { command: 'npm publish --tag beta' },
      { sessionId: 'session-pipeline-gate', subagentPolicy: policy },
    );

    expect(permissionRequest).toHaveBeenCalledTimes(1);
    expect(permissionRequest).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'agent-1',
      runId: 'run-1',
      parentToolUseId: 'parent-tool-1',
      tool: 'Bash',
      type: 'command',
    }));
    expect(result.success).toBe(true);
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
  });

  it.each(['zh', 'en'] as const)('reports the blocked command in %s and records the preset only in diagnostics', async (locale) => {
    vi.mocked(getHostUiLocale).mockReturnValue(locale);
    const { executor, policy, permissionRequest } = buildPipelineRuntime({ preset: 'development' });
    const command = 'rm -rf ~/x';
    const result = await executor.execute('Bash', { command }, {
      sessionId: 'session-pipeline-gate', subagentPolicy: policy,
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe(locale === 'en'
      ? 'This background task cannot run this command: rm -rf ~/x. Commands like this can delete many files or change the system, so Neo does not let background tasks run them. Do not retry or rephrase it. Tell the user plainly what was not done and the next step.'
      : '后台任务不能运行这条命令：rm -rf ~/x。这类命令可能大范围删除文件或改动系统，Neo 不允许后台任务执行。不要重试，也不要换个说法再试。请直白地告诉用户哪些事没做、下一步该怎么做。');
    expect(result.error).not.toMatch(/policy|permission|development|strict|\bci\b|subagent|策略|子代理/i);
    expect(detectReplyEgressLeaks(result.error!)).toEqual({ categories: [], matchedTokens: [] });
    const code = HostReasonCode.SubagentStepDenied;
    expect(result.metadata?.hostReason).toEqual({ code, modelText: result.error });
    const reason = 'Command is blocked: rm -rf ~/x';
    expect(loggerState.warn).toHaveBeenCalledWith(result.error, expect.objectContaining({
      toolName: 'Bash', policy: 'development', reason,
    }));
    expect(getDecisionHistory().getRecent(1)).toMatchObject([{
      outcome: 'policy-deny', reason,
      decisionTrace: {
        finalOutcome: 'deny',
        steps: [{
          layer: 'policy_enforcer', rule: 'subagent_policy', result: 'deny',
          reason: { code, modelText: reason, metadata: { policyName: 'development' } },
        }],
      },
    }]);
    expect(permissionRequest).not.toHaveBeenCalled();
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it('limits the command summary to one line and 80 characters', async () => {
    vi.mocked(getHostUiLocale).mockReturnValue('en');
    const { executor, policy } = buildPipelineRuntime({});
    const command = 'rm -rf ~/x\n/home/example/policy/' + 'a'.repeat(100);
    const result = await executor.execute('Bash', { command }, { subagentPolicy: policy });
    const summary = result.error?.split('command: ')[1]?.split('. Commands')[0];
    expect(summary).toHaveLength(80);
    expect(summary).toMatch(/^rm -rf ~\/x ~\/…\/a+…$/);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it.each([
    [{ path: '/tmp/a.txt' }, '后台任务不能修改这个文件：a.txt。'],
    [{}, '后台任务不能使用「写入文件」。'],
  ] as const)('handles the string denial for %j', async (params, expected) => {
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    const { executor, policy } = buildPipelineRuntime({});
    vi.spyOn(policy, 'check').mockReturnValueOnce('deny');
    const result = await executor.execute('Write', params, { subagentPolicy: policy });
    expect(result.error).toBe(expected + '不要重试，也不要换个说法再试。请直白地告诉用户哪些事没做、下一步该怎么做。');
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it.each(['strict', 'development'] as const)('never lets the classifier auto-approve an out-of-workspace temp-dir Write in %s mode', async (preset) => {
    const tempPath = '/tmp/subagent-outside-gate.sh';
    const { executor, policy, permissionRequest } = buildPipelineRuntime({
      preset,
      workingDirectory: '/work/project',
      requestPermission: async () => false,
    });

    const result = await executor.execute(
      'Write',
      { file_path: tempPath, content: 'echo hi' },
      { sessionId: 'session-pipeline-gate', subagentPolicy: policy },
    );

    expect(permissionRequest).toHaveBeenCalledTimes(1);
    expect(permissionRequest).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'Write', details: expect.objectContaining({ path: tempPath }), forceConfirm: true,
    }));
    expect(result.success).toBe(false);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it.each(['strict', 'development'] as const)('parks an out-of-workspace Write until approve once in %s mode', async (preset) => {
    const workingDirectory = '/work/project';
    const outsidePath = '/work/outside/approve.txt';
    let approveOnce!: (allowed: boolean) => void;
    const { executor, policy, permissionRequest } = buildPipelineRuntime({
      preset,
      workingDirectory,
      requestPermission: () => new Promise<boolean>((resolve) => { approveOnce = resolve; }),
    });

    const execution = executor.execute(
      'Write',
      { file_path: outsidePath, content: 'requested outside content' },
      { sessionId: 'session-pipeline-gate', subagentPolicy: policy },
    );

    await vi.waitFor(() => expect(permissionRequest).toHaveBeenCalledTimes(1));
    expect(permissionRequest).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'agent-1',
      runId: 'run-1',
      parentToolUseId: 'parent-tool-1',
      tool: 'Write',
      type: 'file_write',
      details: expect.objectContaining({ path: outsidePath }),
      forceConfirm: true,
    }));
    expect(resolverState.execute).not.toHaveBeenCalled();
    approveOnce(true);

    expect((await execution).success).toBe(true);
    expect(resolverState.execute).toHaveBeenCalledExactlyOnceWith('Write', expect.objectContaining({
      file_path: outsidePath,
      content: 'requested outside content',
    }), expect.anything());
  });

  it('returns explicit refusal for a denied out-of-workspace Write without executing a substitute', async () => {
    const outsidePath = '/work/outside/refused.txt';
    const { executor, policy, permissionRequest } = buildPipelineRuntime({
      preset: 'development',
      workingDirectory: '/work/project',
      requestPermission: async () => false,
    });

    const result = await executor.execute(
      'Write',
      { file_path: outsidePath, content: 'must not be written' },
      { sessionId: 'session-pipeline-gate', subagentPolicy: policy },
    );

    expect(permissionRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tool: 'Write',
      details: expect.objectContaining({ path: outsidePath }),
      forceConfirm: true,
    }));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/denied by user/i);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });
});
