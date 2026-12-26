import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const mocks = vi.hoisted(() => {
  const responses: Array<Record<string, unknown>> = [];
  const inferenceMessages: Array<Array<{ role: string; content: unknown }>> = [];
  const inference = vi.fn(async (messages: Array<{ role: string; content: unknown }>) => {
    inferenceMessages.push(messages);
    const response = responses.shift();
    if (!response) throw new Error('Missing mocked inference response');
    return response;
  });
  const toolExecute = vi.fn<ToolExecutor['execute']>(async (name) => ({
    success: true,
    output: `${name} partial output`,
  }));
  const pipelineContext = {
    agentId: 'pipeline-agent',
    permissionConfig: { blockedCommands: [] as string[] },
  };
  const pipeline = {
    createContext: vi.fn(() => pipelineContext),
    checkBudget: vi.fn(() => ({ allowed: true, warnings: [] as string[] })),
    checkToolExecution: vi.fn(() => ({ allowed: true })),
    completeContext: vi.fn(),
    getBudgetStatus: vi.fn(() => ({ subagentCost: 0 })),
    getRemainingBudget: vi.fn(() => undefined),
    recordTokenUsage: vi.fn(),
    recordToolUsage: vi.fn(),
  };
  const cancelDescendants = vi.fn();
  const spawnGuardBridge = {
    active: null as null | ReturnType<typeof import('../../../src/host/agent/spawnGuard').getSpawnGuard>,
  };
  return {
    responses,
    inferenceMessages,
    inference,
    toolExecute,
    pipeline,
    pipelineContext,
    cancelDescendants,
    spawnGuardBridge,
  };
});

vi.mock('../../../src/host/model/modelRouter', () => ({
  ModelRouter: class {
    inference = mocks.inference;
  },
  PROVIDER_REGISTRY: {
    test: { models: [{ id: 'test-model', supportsTool: true }] },
  },
}));

vi.mock('../../../src/host/model/adapters/aiSdkAdapter', () => ({
  aiSdkSupportsProvider: () => false,
  inferenceViaAiSdk: vi.fn(),
}));

vi.mock('../../../src/host/agent/subagentPipeline', () => ({
  getSubagentPipeline: () => mocks.pipeline,
}));

vi.mock('../../../src/host/agent/subagentToolRuntime', () => ({
  createSubagentToolRuntime: () => ({
    executor: { execute: mocks.toolExecute },
    policy: {},
  }),
}));

vi.mock('../../../src/host/agent/agentTask', () => ({
  AgentTask: class {
    id: string;
    appendTranscript = vi.fn();
    stop = vi.fn();
    fail = vi.fn();

    constructor(id: string) {
      this.id = id;
    }
  },
}));

vi.mock('../../../src/host/agent/subagentLifecycleHooks', () => ({
  startSubagentLifecycle: ({ context }: { context: { sessionId: string } }) => context.sessionId,
}));

vi.mock('../../../src/host/agent/subagentExecutionTracing', () => ({
  runSubagentExecutionWithTrace: (
    _request: unknown,
    run: () => Promise<unknown>,
  ) => run(),
}));

vi.mock('../../../src/host/agent/subagentExecutionRouter', () => ({
  routeExternalSubagentExecution: () => null,
}));

vi.mock('../../../src/host/testing/e2e/subagentE2ELocalExecutor', () => ({
  shouldUseE2ELocalSubagentExecutor: () => false,
  executeE2ELocalSubagent: vi.fn(),
}));

vi.mock('../../../src/host/agent/subagentFirstRunPreset', () => ({
  resolveSubagentPreset: async (preset: unknown) => preset,
}));

vi.mock('../../../src/host/agent/subagentProtocolContext', () => ({
  normalizeSubagentModelContext: (context: unknown) => context,
  resolveSubagentParentContext: () => ({ availableTools: [] }),
}));

vi.mock('../../../src/host/agent/childContext', () => ({
  buildChildContext: (child: { allowedTools: string[] }) => ({
    toolPool: child.allowedTools,
    permissions: {
      deny: [],
      blockedCommands: [],
      effectiveMode: 'default',
    },
  }),
}));

vi.mock('../../../src/host/agent/subagentExecutorCancellation', () => ({
  getChildSubagentExecutionTimeout: () => 60_000,
  getSubagentIdleTimeout: () => 30_000,
  createSubagentCancellationLifecycle: () => {
    const controller = new AbortController();
    return {
      effectiveController: controller,
      effectiveSignal: controller.signal,
      cleanupTimer: vi.fn(),
      markProgress: vi.fn(),
      markRequestStart: vi.fn(),
      markRequestEnd: vi.fn(),
      markToolStart: vi.fn(),
      markToolEnd: vi.fn(),
      stopIdleWatchdog: vi.fn(),
    };
  },
}));

vi.mock('../../../src/host/context/subagentContextStore', () => ({
  getSubagentContextStore: () => ({ upsert: vi.fn() }),
}));

vi.mock('../../../src/host/context/contextInterventionState', () => ({
  getContextInterventionState: () => ({ getEffectiveSnapshot: () => ({}) }),
}));

vi.mock('../../../src/host/context/contextInterventionHelpers', () => ({
  applyInterventionsToMessages: (messages: unknown) => messages,
}));

vi.mock('../../../src/host/agent/subagentCompaction', () => ({
  compactSubagentMessages: () => false,
}));

vi.mock('../../../src/host/telemetry/telemetryCollector', () => ({
  getTelemetryCollector: () => ({ recordDetachedTurn: vi.fn() }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => ({ permissions: { inheritance: 'strict-inherit' } }),
  }),
}));

vi.mock('../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
  adoptOrphanTasks: vi.fn(),
}));

vi.mock('../../../src/host/services/roleAssets', () => ({
  buildRoleContextBlock: vi.fn(),
  runRoleWriteBack: vi.fn(),
  recordRoleParticipation: vi.fn(),
  // K2：子代理分流前统一收窄 request；本用例不测边界，透传即可（不许在这里模拟收窄，
  // 否则 doomLoop 的断言会被无关的工具表变化带偏）。
  applyRoleBoundaryToSubagentRequest: vi.fn((request: unknown) => request),
}));

vi.mock('../../../src/host/agent/spawnGuard', () => ({
  getSpawnGuard: () => mocks.spawnGuardBridge.active ?? ({
    drainMessages: () => [],
    peekMessages: () => [],
    cancelDescendants: mocks.cancelDescendants,
  }),
}));

import { formatManagedAgentNotification } from '../../../src/host/agent/spawnGuardNotification';
import * as memberAnswers from '../../../src/host/agent/memberInputWindDown';
import { SubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import { createProtocolSubagentExecutionContext } from '../../../src/host/agent/subagentExecutionContext';
import { resolveSpawnDisplayArgs } from '../../../src/host/agent/spawnDisplayNamePolicy';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';

type CapturedEvent = { type: string; data: Record<string, unknown> };

function toolResponse(
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
) {
  return {
    type: 'tool_use',
    content: '',
    toolCalls: calls,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

function textResponse(content: string) {
  return {
    type: 'text',
    content,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

function createHarness(options: { spawnGuardId?: string } = {}) {
  const events: CapturedEvent[] = [];
  const resolver = {
    getDefinition: (name: string) => ({
      name,
      description: `${name} test tool`,
      inputSchema: { type: 'object' as const },
      outputSchema: { type: 'object' as const },
      requiresPermission: false,
      permissionLevel: 'read' as const,
    }),
  };
  const context = {
    sessionId: 'doom-session',
    runId: 'doom-run',
    executionAgentId: 'doom-agent',
    ...(options.spawnGuardId ? { spawnGuardId: options.spawnGuardId } : {}),
    cwd: '/tmp',
    modelConfig: { provider: 'test', model: 'test-model' },
    resolver,
    permission: { request: vi.fn(async () => true) },
    events: {
      emit: (type: string, data: unknown) => events.push({
        type,
        data: data as Record<string, unknown>,
      }),
    },
    abortSignal: new AbortController().signal,
  };
  const config = {
    name: 'Doom Test Agent',
    systemPrompt: 'Test the background loop.',
    availableTools: ['Read', 'Grep', 'browser_action'],
    maxIterations: 10,
  };
  return { events, request: { prompt: 'Run the test', config, context } };
}

describe('SubagentExecutor doom-loop guard', () => {
  beforeEach(() => {
    mocks.responses.length = 0;
    mocks.inferenceMessages.length = 0;
    mocks.spawnGuardBridge.active = null;
    vi.clearAllMocks();
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
  });

  it.each([
    { original: '请让两位助手分别核算费用和核对行程。', keepsSecond: true },
    { original: 'Please have the assistant named 费用核算 check the costs, and ask another assistant to review the itinerary.', keepsSecond: false },
    { original: undefined, keepsSecond: true },
  ])('keeps original naming intent when a child dispatches a nested team ($original)', async ({ original, keepsSecond }) => {
    const { request, events } = createHarness();
    const source = {
      sessionId: request.context.sessionId, runId: request.context.runId, spawnDepth: 1,
      workingDir: request.context.cwd, abortSignal: request.context.abortSignal,
      modelConfig: request.context.modelConfig, resolver: request.context.resolver,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: (event: { type: string; data?: unknown }) => request.context.events.emit(event.type, event.data),
      spawnNamingUserPrompt: original,
    };
    const args = { parallel: true, agents: [
      { role: 'explore', task: 'Review costs', name: '费用核算' },
      { role: 'explore', task: 'Review itinerary', name: '行程核对' },
    ] };
    const expected = { ...args, agents: [args.agents[0], keepsSecond ? args.agents[1] : { role: 'explore', task: 'Review itinerary' }] };
    const finalized = vi.fn();
    mocks.toolExecute.mockImplementationOnce(async (name, input, options) => {
      finalized(resolveSpawnDisplayArgs(name, input, options.spawnNamingUserPrompt ?? options.foregroundUserPrompt));
      return { success: true, output: 'Team started' };
    });
    mocks.responses.push(toolResponse([{ id: 'nested-1', name: 'spawn_agent', arguments: args }]), textResponse('Team started.'));
    const locale = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
    try {
      await new SubagentExecutor().execute({
        prompt: 'Review trip details. Use assistants if needed.',
        config: { ...request.config, availableTools: ['spawn_agent'] },
        context: createProtocolSubagentExecutionContext(source, async () => ({ allow: true })),
      });
    } finally {
      locale.mockRestore();
    }
    expect(finalized).toHaveBeenCalledWith(expected);
    expect(mocks.toolExecute).toHaveBeenCalledWith('spawn_agent', expected, expect.objectContaining({ spawnNamingUserPrompt: original }));
    expect(events.find((event) => event.type === 'tool_call_start')?.data).toMatchObject({ id: 'nested-1', arguments: expected });
  });

  it('reports a step-capped child as failed after its final tool call', async () => {
    mocks.responses.push(toolResponse([{ id: 'read-1', name: 'Read', arguments: { path: 'sales.csv' } }]));
    const { events, request } = createHarness();
    request.config.maxIterations = 1;

    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({ success: false, error: 'Max iterations reached', iterations: 1, toolsUsed: ['Read'], failureCode: 'step-cap-reached' });
    expect(mocks.pipeline.completeContext).toHaveBeenCalledWith('pipeline-agent', false, 'Max iterations reached');
    expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('failed');
  });

  it('cancels spawned grandchild descendants when a subagent exhausts maxIterations on a tool step', async () => {
    const actualSpawnGuard = await vi.importActual<typeof import('../../../src/host/agent/spawnGuard')>(
      '../../../src/host/agent/spawnGuard',
    );
    actualSpawnGuard.resetSpawnGuard();
    const guard = actualSpawnGuard.getSpawnGuard({ maxAgents: 4 });
    mocks.spawnGuardBridge.active = guard;

    const grandchildAbort = new AbortController();
    const grandchildPromise = new Promise<{
      success: boolean;
      output: string;
      toolsUsed: string[];
      iterations: number;
    }>((resolve) => {
      grandchildAbort.signal.addEventListener('abort', () => {
        resolve({ success: false, output: '', toolsUsed: [], iterations: 0 });
      }, { once: true });
    });

    try {
      mocks.toolExecute.mockImplementationOnce(async (_name, _args, execOptions) => {
        expect(execOptions.spawnParentAgentId).toBe('child-guard-id');
        await guard.acquireSlot({ treeId: 'doom-session' });
        guard.register('grandchild-bg-id', 'coder', 'nested background work', grandchildPromise, grandchildAbort, {
          treeId: 'doom-session',
          parentRunId: 'doom-run',
          parentId: execOptions.spawnParentAgentId,
          background: true,
          slotAcquired: true,
        });
        return { success: true, output: 'Spawned grandchild-bg-id' };
      });

      mocks.responses.push(toolResponse([{ id: 'spawn-1', name: 'Read', arguments: { path: 'sales.csv' } }]));
      const { events, request } = createHarness({ spawnGuardId: 'child-guard-id' });
      request.config.maxIterations = 1;

      await guard.acquireSlot({ treeId: 'doom-session' });
      const childPromise = new SubagentExecutor().execute(request);
      guard.register('child-guard-id', 'coder', 'background child', childPromise, new AbortController(), {
        treeId: 'doom-session',
        parentRunId: 'doom-run',
        background: true,
        slotAcquired: true,
      });

      const result = await childPromise;

      expect(result).toMatchObject({
        success: false,
        error: 'Max iterations reached',
        iterations: 1,
        failureCode: 'step-cap-reached',
      });
      expect(grandchildAbort.signal.aborted).toBe(true);
      expect(grandchildAbort.signal.reason).toBe('parent-cancel');
      expect(guard.get('grandchild-bg-id')?.status).toBe('cancelled');
      expect(guard.getRunningCount()).toBe(0);
      expect(guard.getReservedCount('doom-session')).toBe(0);
      expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('failed');
      await grandchildPromise;
    } finally {
      grandchildAbort.abort('test-cleanup');
      actualSpawnGuard.resetSpawnGuard();
    }
  });

  it('accepts an actual final answer on the last allowed step', async () => {
    mocks.responses.push(textResponse('Completed the analysis.'));
    const { events, request } = createHarness();
    request.config.maxIterations = 1;

    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({ success: true, output: 'Completed the analysis.', iterations: 1 });
    expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('completed');
  });

  it('injects the same-call nudge, then cancels the run while preserving partial results', async () => {
    for (let iteration = 1; iteration <= 4; iteration++) {
      mocks.responses.push(toolResponse([{
        id: `read-${iteration}`,
        name: 'Read',
        arguments: { path: 'same.ts' },
      }]));
    }
    const { events, request } = createHarness();

    const result = await new SubagentExecutor().execute(request);

    expect(mocks.inference).toHaveBeenCalledTimes(4);
    expect(mocks.toolExecute).toHaveBeenCalledTimes(3);
    expect(mocks.inferenceMessages[3]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'system',
        content: expect.stringContaining('<doom-loop-guard>'),
      }),
    ]));
    expect(result).toMatchObject({
      success: false,
      output: '',
      iterations: 4,
      toolsUsed: ['Read'],
      error: expect.stringContaining('doom-loop guard'),
      contextSnapshot: {
        tools: ['Read'],
      },
    });
    expect(result.contextSnapshot?.previews).toEqual(expect.arrayContaining([
      expect.objectContaining({ contentPreview: expect.stringContaining('Read partial output') }),
    ]));
    expect(events.filter((event) => event.type === 'subagent_run_end')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ status: 'cancelled' }),
      }),
    ]);
  });

  it('nudges an identical multi-tool step without cancelling it', async () => {
    for (let iteration = 1; iteration <= 3; iteration++) {
      mocks.responses.push(toolResponse([
        { id: `read-${iteration}`, name: 'Read', arguments: { path: 'same.ts' } },
        { id: `grep-${iteration}`, name: 'Grep', arguments: { pattern: 'same' } },
      ]));
    }
    mocks.responses.push(textResponse('Recovered after the repeated-step nudge.'));
    const { events, request } = createHarness();

    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({
      success: true,
      output: 'Recovered after the repeated-step nudge.',
      iterations: 4,
    });
    expect(mocks.toolExecute).toHaveBeenCalledTimes(6);
    expect(mocks.inferenceMessages[3]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'system',
        content: expect.stringContaining('steps have been identical'),
      }),
    ]));
    expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('completed');
  });

  it('continues empty output to the shared limit and then cancels', async () => {
    mocks.responses.push(
      textResponse(''),
      textResponse('   '),
      textResponse(''),
      textResponse(''),
    );
    const { events, request } = createHarness();

    const result = await new SubagentExecutor().execute(request);

    expect(mocks.inference).toHaveBeenCalledTimes(4);
    expect(mocks.inferenceMessages[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'system',
        content: expect.stringContaining('no usable answer'),
      }),
    ]));
    expect(result).toMatchObject({
      success: false,
      output: '',
      iterations: 4,
      error: expect.stringContaining('empty model output'),
    });
    expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('cancelled');
  });

  it('injects a same_error_family strategy-change nudge after repeated failed browser actions with varying arguments', async () => {
    mocks.toolExecute.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'browser_action' && args?.action === 'type') {
        return {
          success: false,
          error: 'Cannot fill selector "#searchInput": element found but not visible (current innerWidth=500px; the page may be showing a narrow/compact layout). Take a snapshot with browser_action.get_dom_snapshot and use a targetRef for a visible input, or construct the search URL directly with browser_action.navigate.',
        };
      }
      return { success: true, output: `${name} partial output` };
    });

    mocks.responses.push(
      toolResponse([{ id: 'b-1', name: 'browser_action', arguments: { action: 'type', selector: '#searchInput', text: 'Tauri' } }]),
      toolResponse([{ id: 'b-2', name: 'browser_action', arguments: { action: 'type', selector: '#searchInput', text: 'Tauri framework' } }]),
      toolResponse([{ id: 'b-3', name: 'browser_action', arguments: { action: 'type', selector: '#searchInput', text: 'Tauri app' } }]),
      textResponse('Switched to direct search URL after same_error_family nudge.'),
    );
    const { request } = createHarness();

    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({
      success: true,
      output: 'Switched to direct search URL after same_error_family nudge.',
      iterations: 4,
    });
    expect(mocks.inferenceMessages[3]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'system',
        content: expect.stringContaining('same_error_family'),
      }),
    ]));
  });
});


describe('SubagentExecutor text tool-call repair', () => {
  const pseudoCall = 'Calling Grep({"path":"x","pattern":"."})';
  const findings = 'The rollback plan is in operations-handover.md: pause rollout, restore the stable release, and verify sign-in.';

  beforeEach(() => {
    mocks.responses.length = 0;
    mocks.inferenceMessages.length = 0;
    vi.clearAllMocks();
  });

  it.each([
    'Calling Grep({"path":"x","pattern":"."})',
    'Calling Grep({"path":"x","pattern":"."})\nCalling Read({"file_path":"x"})',
    'Called Grep({"path":"x","pattern":"."})',
  ])('retries pseudo text %s through executeInternal and returns the actual findings', async (content) => {
    mocks.responses.push(textResponse(content), textResponse(findings));
    const { request } = createHarness();
    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({ success: true, output: findings, iterations: 2 });
    expect(mocks.inference).toHaveBeenCalledTimes(2);
    expect(mocks.toolExecute).not.toHaveBeenCalled();
    expect(mocks.inferenceMessages[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assistant', content }),
      expect.objectContaining({ role: 'system', content: expect.stringContaining('<tool-call-format-error>') }),
    ]));
  });

  // r5 step 4, with the private workspace prefix replaced.
  const workspace = '/tmp/' + 'x'.repeat(81);
  const truncated = `\n\nCalling Bash({"command":"cp \\"${workspace}/summary.md\\" /tmp/neo-fu1-helper-copy.md && ls -l /`;

  function startCopyTask() {
    const harness = createHarness();
    harness.request.context.cwd = workspace;
    harness.request.config.availableTools = ['Bash', 'Write'];
    mocks.responses.push(
      toolResponse([{ id: 'count', name: 'Bash', arguments: { command: 'wc -l 会议纪要.md' } }]),
      toolResponse([{ id: 'note', name: 'Write', arguments: { file_path: 'helper-note.md', content: '12 lines' } }]),
    );
    return harness;
  }

  it('4a retries the truncated r5 call and runs only the real copy', async () => {
    const { request } = startCopyTask();
    const command = 'cp summary.md /tmp/neo-fu1-helper-copy.md';
    mocks.responses.push(
      textResponse(truncated),
      toolResponse([{ id: 'copy', name: 'Bash', arguments: { command } }]),
      textResponse('Copied the summary.'),
    );
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: true, toolCallCount: 3, output: 'Copied the summary.' });
    expect(mocks.toolExecute.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ['Bash', expect.objectContaining({ command: 'wc -l 会议纪要.md' })],
      ['Write', expect.objectContaining({ file_path: 'helper-note.md' })],
      ['Bash', expect.objectContaining({ command })],
    ]);
  });

  it('4b reports a failed notification after three truncated r5 calls', async () => {
    const { request, events } = startCopyTask();
    mocks.responses.push(textResponse(truncated), textResponse(truncated), textResponse(truncated));
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: false, toolCallCount: 2, iterations: 5, output: '' });
    expect(mocks.toolExecute).toHaveBeenCalledTimes(2);
    expect(events.find(e => e.type === 'subagent_run_end')?.data.status).toBe('failed');
    expect(result.error).toContain('Tools run earlier: Bash, Write');
    expect(result.error).toContain('An earlier file write succeeded.');
    expect(result.error).toContain('Bash step was written as text and was not executed');
    const notice = formatManagedAgentNotification({
      id: request.context.executionAgentId, role: 'helper', treeId: request.context.sessionId,
      task: request.prompt, status: result.success ? 'completed' : 'failed', result, error: result.error,
      promise: Promise.resolve(result), abortController: new AbortController(), messageQueue: [], createdAt: 1,
    });
    expect(notice).toContain('"status": "failed"');
    expect(notice).toContain(result.error);
    expect(notice).not.toContain('completed');
  });

  it.each(['', 'wc -l 会议纪要.md', 'cp other.md /tmp/neo-fu1-helper-copy.md'])(
    'rejects an unsupported copy claim after retry with %s',
    async (command) => {
      const { request } = startCopyTask();
      mocks.responses.push(textResponse(truncated));
      if (command) mocks.responses.push(toolResponse([{ id: 'other', name: 'Bash', arguments: { command } }]));
      mocks.responses.push(textResponse('Copied the summary.'));
      const result = await new SubagentExecutor().execute(request);
      expect(result).toMatchObject({ success: false, output: '', toolCallCount: command ? 3 : 2 });
      expect(result.error).toContain('Bash step was written as text and was not executed');
      expect(result.error).toContain('copy');
    },
  );

  it('distinguishes an attempted but failed copy from a missing execution', async () => {
    const { request } = startCopyTask();
    mocks.toolExecute
      .mockResolvedValueOnce({ success: true, output: '16' })
      .mockResolvedValueOnce({ success: true, output: 'Written' })
      .mockResolvedValueOnce({ success: false, error: 'No space left' });
    mocks.responses.push(
      textResponse(truncated),
      toolResponse([{ id: 'copy', name: 'Bash', arguments: { command: 'cp summary.md /tmp/neo-fu1-helper-copy.md' } }]),
      textResponse('Copied the summary.'),
    );
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: false, output: '', toolCallCount: 3 });
    expect(result.error).toContain('retried file copy failed');
  });

  const note = { file_path: 'helper-note.md', content: '16 lines' };
  const textWrite = textResponse(`Calling Write(${JSON.stringify(note)})`);
  const realWrite = (file: string) => toolResponse([{ id: 'save', name: 'Write', arguments: { ...note, file_path: file } }]);

  it.each(['other.md', '/tmp/elsewhere/helper-note.md', `${workspace}/helper-note.md`])(
    'matches the pending Write by target: %s',
    async (target) => {
      const { request } = createHarness();
      request.context.cwd = workspace;
      request.config.availableTools = ['Write'];
      mocks.responses.push(textWrite, realWrite(target), textResponse('Saved the note.'));
      const result = await new SubagentExecutor().execute(request);
      expect(result.success).toBe(target === `${workspace}/helper-note.md`);
      if (!result.success) expect(result.error).toContain('requested file was not written');
    },
  );

  it.each([false, true])('tracks separate note and copy steps when copy runs: %s', async (copy) => {
    const { request, events } = createHarness();
    request.context.cwd = workspace;
    request.config.availableTools = ['Bash', 'Write'];
    mocks.responses.push(
      toolResponse([{ id: 'count', name: 'Bash', arguments: { command: 'wc -l 会议纪要.md' } }]),
      textWrite, textResponse(truncated), realWrite(note.file_path),
    );
    if (copy) mocks.responses.push(toolResponse([{
      id: 'copy', name: 'Bash', arguments: { command: 'cp summary.md /tmp/neo-fu1-helper-copy.md' },
    }]));
    mocks.responses.push(textResponse('Copied the summary.'));
    const result = await new SubagentExecutor().execute(request);
    expect(result.success).toBe(copy);
    expect(events.find(e => e.type === 'subagent_run_end')?.data.status).toBe(copy ? 'completed' : 'failed');
    if (!copy) expect(result.error).toContain('file copy did not run');
  });

  it.each([
    ['cp a b && cat x >', 'cp a b'],
    ['cp a b && cat <<EOF\ntext\nEOF', 'cp a b'],
    ['cat <<EOF\na\\b\nEOF', 'cat <<EOF\na\\b\nEOF'],
    ['printf "a\\nb"\nls', 'printf "a\\nb"\nls'],
  ])('recognizes execution despite a complex or truncated suffix in %s', async (text, command) => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(
      textResponse(`Calling Bash(${JSON.stringify({ command: text }).slice(0, -2)}`),
      toolResponse([{ id: 'actual', name: 'Bash', arguments: { command } }]),
      textResponse('Done.'),
    );
    expect(await new SubagentExecutor().execute(request)).toMatchObject({ success: true, toolCallCount: 1 });
  });

  const count = 'wc -l 会议纪要.md';
  const copy = 'cp summary.md /tmp/neo-fu1-helper-copy.md';
  const bashText = (command: string) => `Calling Bash(${JSON.stringify({ command })})`;
  const bashTurn = (command: string) => toolResponse([{ id: command, name: 'Bash', arguments: { command } }]);

  it.each(['||', '&&'])('checks shell evidence for a report echo with %s', async (operator) => {
    const { request, events } = createHarness();
    request.config.availableTools = ['Bash'];
    const command = `${count} ${operator} ${copy}`;
    const report = `Counted lines.\n${bashText(command)}\nCopied the summary.`;
    // The meeting file exists. wc succeeds, so only && reaches cp.
    mocks.toolExecute.mockResolvedValueOnce({ success: true, output: '16 会议纪要.md' });
    mocks.responses.push(bashTurn(command), textResponse(report), textResponse('Copied the summary.'));
    const result = await new SubagentExecutor().execute(request);
    expect(mocks.toolExecute).toHaveBeenCalledTimes(1);
    expect(mocks.toolExecute.mock.calls[0][1]).toMatchObject({ command });
    if (operator === '&&') {
      expect(result).toMatchObject({ success: true, output: report, toolCallCount: 1 });
      return;
    }
    expect(result).toMatchObject({ success: false, output: '', toolCallCount: 1 });
    expect(events.find(e => e.type === 'subagent_run_end')?.data.status).toBe('failed');
    const notice = formatManagedAgentNotification({
      id: request.context.executionAgentId, role: 'helper', treeId: request.context.sessionId,
      task: request.prompt, status: result.success ? 'completed' : 'failed', result, error: result.error,
      promise: Promise.resolve(result), abortController: new AbortController(), messageQueue: [], createdAt: 1,
    });
    expect(notice).toContain('"status": "failed"');
    expect(notice).toMatch(/file copy (did not run|could not be verified)/);
    expect(notice).not.toContain('Copied the summary');
  });

  it.each([
    [`${copy}; ${count}`, false],
    [`${copy}\n${count}`, false],
    [`${count}; ${copy}`, true],
    [`${count}\n${copy}`, true],
    [`${copy} || ${count}`, false],
    [`${copy} | cat`, false],
    [`${copy} & ${count}`, false],
    [`( ${copy} )`, false],
    [`if false; then ${count}; ${copy}; fi`, false],
    [`case x in y) ${copy} ;; esac`, false],
  ] as const)('checks pending copy evidence from %s', async (command, proven) => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(textResponse(bashText(copy)), bashTurn(command), textResponse('Copied the summary.'));
    const result = await new SubagentExecutor().execute(request);
    expect(result.success).toBe(proven);
    if (!proven) expect(result.error).toMatch(/file copy (did not run|could not be verified)/);
  });

  it.each(['||', '&&'])('checks the actual file after a %s shell echo in an isolated folder', async operator => {
    const cwd = await mkdtemp(join(tmpdir(), 'helper-echo-'));
    try {
      await writeFile(join(cwd, '会议纪要.md'), 'meeting\n');
      await writeFile(join(cwd, 'summary.md'), 'summary');
      const { request } = createHarness();
      request.context.cwd = cwd;
      request.config.availableTools = ['Bash'];
      const command = `${count} ${operator} cp summary.md copy.md`;
      mocks.toolExecute.mockImplementationOnce(async (_name, args) => {
        expect(args).toMatchObject({ command });
        const output = execFileSync('bash', ['-c', command], { cwd, encoding: 'utf8' });
        return { success: true, output };
      });
      mocks.responses.push(bashTurn(command), textResponse(`Counted lines.\n${bashText(command)}\nCopied the summary.`));
      const result = await new SubagentExecutor().execute(request);
      expect(result).toMatchObject({ success: operator === '&&', toolCallCount: 1 });
      const output = readFile(join(cwd, 'copy.md'), 'utf8');
      if (operator === '&&') await expect(output).resolves.toBe('summary');
      else await expect(output).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('rejects a failed copy masked by a successful fallback count', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'helper-fallback-'));
    try {
      await writeFile(join(cwd, '会议纪要.md'), 'meeting\n');
      const { request } = createHarness();
      request.context.cwd = cwd;
      request.config.availableTools = ['Bash'];
      const missing = 'cp missing.md copy.md';
      const command = `${missing} || ${count}`;
      mocks.toolExecute.mockImplementationOnce(async (_name, args) => {
        expect(args).toMatchObject({ command });
        const output = execFileSync('bash', ['-c', command], { cwd, encoding: 'utf8', stdio: 'pipe' });
        expect(output).toMatch(/1\s+会议纪要.md/);
        return { success: true, output };
      });
      mocks.responses.push(textResponse(bashText(missing)), bashTurn(command), textResponse('Copied the summary.'));
      const result = await new SubagentExecutor().execute(request);
      await expect(readFile(join(cwd, 'copy.md'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(result).toMatchObject({ success: false, output: '', toolCallCount: 1 });
      expect(result.error).toContain('file copy could not be verified');
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('accepts an exact completed call echoed in a report without repeating the append', async () => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    const append = 'echo hello >> note.md';
    const report = `Saved the note.\n${bashText(append)}\nOne line added.`;
    mocks.responses.push(bashTurn(append), textResponse(report));
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: true, output: report, toolCallCount: 1 });
    expect(mocks.inference).toHaveBeenCalledTimes(2);
    expect(mocks.toolExecute).toHaveBeenCalledTimes(1);
  });

  it('keeps a new copy pending alongside an echoed count', async () => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(
      bashTurn(count),
      textResponse(`Counted lines.\n${bashText(count)}\n${bashText(copy)}`),
      textResponse('Copied the summary.'),
    );
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: false, toolCallCount: 1 });
    expect(result.error).toContain('file copy did not run');
  });

  it.each([false, true])('requires the single-quoted copy action when copy runs: %s', async (copied) => {
    const { request, events } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(
      textResponse(`Calling Bash({'command':'${copy}'})`),
      bashTurn(copied ? copy : count),
      textResponse('Copied the summary.'),
    );
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: copied, toolCallCount: 1 });
    expect(mocks.toolExecute.mock.calls[0][1]).toMatchObject({ command: copied ? copy : count });
    if (copied) return;
    expect(events.find(e => e.type === 'subagent_run_end')?.data.status).toBe('failed');
    expect(result.error).toContain('file copy did not run');
    const notice = formatManagedAgentNotification({
      id: request.context.executionAgentId, role: 'helper', treeId: request.context.sessionId,
      task: request.prompt, status: result.success ? 'completed' : 'failed', result, error: result.error,
      promise: Promise.resolve(result), abortController: new AbortController(), messageQueue: [], createdAt: 1,
    });
    expect(notice).toContain('"status": "failed"');
    expect(notice).toContain('file copy did not run');
    expect(notice).not.toContain('Copied the summary.');
    expect(notice).not.toContain('completed');
  });

  it('does not clear undecodable arguments with an unrelated count', async () => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(
      textResponse(`Calling Bash({command: ['${copy}']})`),
      bashTurn(count),
      textResponse('Copied the summary.'),
    );
    expect(await new SubagentExecutor().execute(request)).toMatchObject({ success: false, output: '' });
  });

  it.each([false, true])('accounts for both headers in one reply when copy runs: %s', async (copied) => {
    const { request } = createHarness();
    request.config.availableTools = ['Write', 'Bash'];
    mocks.responses.push(textResponse(`${textWrite.content}\n${bashText(copy)}`), realWrite(note.file_path));
    if (copied) mocks.responses.push(bashTurn(copy));
    mocks.responses.push(textResponse('Copied the summary.'));
    const result = await new SubagentExecutor().execute(request);
    expect(result.success).toBe(copied);
    expect(mocks.inferenceMessages[1]).toContainEqual(expect.objectContaining({
      role: 'system', content: expect.stringContaining('call the "Write" tool'),
    }));
    if (!copied) expect(result.error).toContain('file copy did not run');
  });

  it.each([
    { actual: [count], copied: false },
    { actual: [`${count} && cp other.md /tmp/neo-fu1-helper-copy.md`], copied: false },
    { actual: [`${count} || ${copy}`], copied: false },
    { actual: [count, `cat <<EOF\n${copy}\nEOF`], copied: false },
    { actual: [count, copy], copied: true },
    { actual: [`${count} && ${copy}`], copied: true },
  ])('checks later shell actions after retry with $actual', async ({ actual, copied }) => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    mocks.responses.push(
      textResponse(bashText(`${count} && ${copy}`)),
      ...actual.map(bashTurn),
      textResponse('Copied the summary.'),
    );
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: copied, toolCallCount: actual.length });
    if (!copied) expect(result.error).toContain('file copy did not run');
  });

  it('rejects a skipped conditional copy even when the trailing count returned success', async () => {
    const { request } = createHarness();
    request.config.availableTools = ['Bash'];
    // The destination exists, so test ! -e fails, cp is skipped, and wc returns zero.
    const command = `test ! -e /tmp/neo-fu1-helper-copy.md && ${copy}; ${count}`;
    mocks.toolExecute.mockResolvedValueOnce({ success: true, output: '16 会议纪要.md' });
    mocks.responses.push(textResponse(bashText(copy)), bashTurn(command), textResponse('Copied the summary.'));
    const result = await new SubagentExecutor().execute(request);
    expect(result).toMatchObject({ success: false, output: '', toolCallCount: 1 });
    expect(result.error).toContain('file copy could not be verified');
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['Calling Bash(', 'Bash', { command: 'ls -la' }],
    ['Calling Bash(ls -la)', 'Bash', { command: 'ls -la' }],
    ['Calling Bash({"comm', 'Bash', { command: 'ls -la' }],
    ['Calling Write(', 'Write', note],
    ['Called Edit({"file_', 'Edit', { file_path: 'helper-note.md', old_string: '16', new_string: '17' }],
  ])('accepts a real retry after %s', async (header, name, args) => {
    const { request } = createHarness();
    request.config.availableTools = [name];
    mocks.responses.push(
      textResponse(header),
      toolResponse([{ id: 'retry', name, arguments: args }]),
      textResponse('Done.'),
    );
    expect(await new SubagentExecutor().execute(request)).toMatchObject({ success: true, toolCallCount: 1 });
  });

  it('4c accepts a prose report mentioning Bash', async () => {
    const { request } = startCopyTask();
    const output = 'I used Bash to count lines.';
    mocks.responses.push(textResponse(output));
    expect(await new SubagentExecutor().execute(request)).toMatchObject({ success: true, output, iterations: 3 });
  });

  it('checks available tools after prose and skips unknown headers', async () => {
    const { request } = startCopyTask();
    request.config.maxIterations = 3;
    mocks.responses.push(textResponse('Counted lines.\nCalling Unavailable(\n  Called Write('));
    const result = await new SubagentExecutor().execute(request);
    expect(result.error).toContain('final Write step');
  });

  it('fails after two nudges when the model keeps returning pseudo calls', async () => {
    mocks.responses.push(...Array.from({ length: 6 }, () => textResponse(pseudoCall)));
    const { request, events } = createHarness();
    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({ success: false, output: '', iterations: 3 });
    expect(result.error).toContain('could not produce a result');
    expect(mocks.inference).toHaveBeenCalledTimes(3);
    expect(mocks.pipeline.completeContext).toHaveBeenCalledWith('pipeline-agent', false, result.error);
    expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('failed');
  });

  it('fails rather than falling through to success at the iteration cap', async () => {
    mocks.responses.push(textResponse(pseudoCall));
    const { request } = createHarness();
    request.config.maxIterations = 1;
    const result = await new SubagentExecutor().execute(request);

    expect(result).toMatchObject({ success: false, output: '', iterations: 1 });
    expect(result.error).toContain('could not produce a result');
  });

  it.each([pseudoCall, 'Progress.\nCalled Grep('])('rejects pseudo text remaining in the settled answer at finalization: %s', async (remaining) => {
    const createLedger = memberAnswers.createMemberAnswerLedger;
    const spy = vi.spyOn(memberAnswers, 'createMemberAnswerLedger').mockImplementationOnce((...args) => ({
      ...createLedger(...args),
      settled: () => remaining,
    }));
    mocks.responses.push(textResponse(findings));
    const { request, events } = createHarness();
    try {
      const result = await new SubagentExecutor().execute(request);
      expect(result).toMatchObject({ success: false, output: '' });
      expect(result.error).toContain('could not produce a result');
      expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('failed');
    } finally {
      spy.mockRestore();
    }
  });
});


describe.each(['text branch', 'final ledger'] as const)('SubagentExecutor usable results: %s', (entry) => {
  beforeEach(() => {
    mocks.responses.length = 0;
    mocks.inferenceMessages.length = 0;
    vi.clearAllMocks();
  });

  it.each([
    'Created src/utils/report.ts with the requested helper.',
    'Edited src/a.ts to handle null',
    'Read the release checklist and confirmed the rollback owner.',
    'Ran: the validation suite; all checks passed.',
    'Found files matching: src/**/*.ts',
    'Searched for: rollback; the plan is in operations-handover.md.',
    'Listed: four release documents.',
    'Fetched: the release notes.',
    'Invoked skill: document review completed.',
    '{"name":"x","params":{"status":"complete"}}',
    '{"name":"x","input":{"status":"complete"}}',
    '{"name":"x","arguments":{"status":"complete"}}',
    '{"tool":"x","params":{"status":"complete"}}',
    'The check Calling Grep({"path":"x","pattern":"."}) found the rollback plan.',
    'Example syntax: `Calling Grep({"path":"x","pattern":"."})`.',
  ])('preserves a completed result verbatim: %s', async (content) => {
    const createLedger = memberAnswers.createMemberAnswerLedger;
    const spy = entry === 'final ledger'
      ? vi.spyOn(memberAnswers, 'createMemberAnswerLedger').mockImplementationOnce((...args) => ({
        ...createLedger(...args),
        settled: () => content,
      }))
      : undefined;
    mocks.responses.push(...Array.from({ length: 3 }, () => textResponse(entry === 'final ledger' ? 'Review complete.' : content)));
    const { request, events } = createHarness();
    try {
      const result = await new SubagentExecutor().execute(request);
      expect(result).toMatchObject({ success: true, output: content, iterations: 1 });
      expect(mocks.inference).toHaveBeenCalledTimes(1);
      expect(mocks.toolExecute).not.toHaveBeenCalled();
      expect(events.find((event) => event.type === 'subagent_run_end')?.data.status).toBe('completed');
    } finally {
      spy?.mockRestore();
    }
  });
});
