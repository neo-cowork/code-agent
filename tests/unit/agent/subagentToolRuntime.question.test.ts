import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { UserQuestionRequest, UserQuestionResponse } from '../../../src/shared/contract';
import { executeSpawnAgent } from '../../../src/host/agent/multiagentTools/spawnAgent';
import type { SubagentExecutionRequest, SubagentExecutionContext } from '../../../src/host/agent/subagentExecutorTypes';
import { getSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { getSubagentPipeline } from '../../../src/host/agent/subagentPipeline';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { handlers } from '../../../src/host/platform/ipcRegistry';
import { AppWindow, onRendererPush } from '../../../src/host/platform/windowBridge';

vi.mock('../../../src/host/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/platform')>();
  const { AppWindow, hasInteractiveUi } = await import('../../../src/host/platform/windowBridge');
  const { ipcHost } = await import('../../../src/host/platform/ipcRegistry');
  return { ...actual, AppWindow, hasInteractiveUi, ipcHost };
});
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { askUserQuestionModule } from '../../../src/host/tools/modules/planning/askUserQuestion';
import { setProtocolToolRegistryPort } from '../../../src/host/tools/protocolToolRegistration';
import { ToolRegistry } from '../../../src/host/tools/registry';
import { listPendingUserQuestions } from '../../../src/host/tools/utils/userQuestionPrompt';

const executeHelper = vi.hoisted(() => vi.fn<(request: SubagentExecutionRequest) => Promise<unknown>>());
vi.mock('../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({ execute: executeHelper }),
}));
vi.mock('../../../src/host/agent/multiagentTools/spawnAgentForegroundBackground', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/agent/multiagentTools/spawnAgentForegroundBackground')>()),
  publishBackgroundSubagentVisibility: vi.fn(),
  registerDetachedSubagent: vi.fn(),
}));

const sessionId = 'parent-session';
const agentId = 'background-helper';
const toolName = askUserQuestionModule.schema.name;
const questions = [{
  header: 'Tone',
  question: 'formal or casual?',
  options: [{ label: 'formal', description: 'Professional' }, { label: 'casual', description: 'Conversational' }],
}];

describe('background helper question through its tool runtime', () => {
  let controller: AbortController;
  let window: AppWindow;
  let unsubscribe: () => void;
  const push = vi.fn<(channel: string, request: UserQuestionRequest) => void>();

  beforeAll(() => {
    const registry = new ToolRegistry();
    registry.register(askUserQuestionModule.schema, async () => askUserQuestionModule);
    setProtocolToolRegistryPort(registry);
  });

  beforeEach(() => {
    controller = new AbortController();
    window = new AppWindow();
    executeHelper.mockReset();
    push.mockClear();
    unsubscribe = onRendererPush((channel, request) => push(channel, request as UserQuestionRequest));
  });

  afterEach(() => {
    controller.abort();
    unsubscribe();
    window.destroy();
  });

  function makeContext(): SubagentExecutionContext {
    return {
      sessionId,
      cwd: process.cwd(),
      abortSignal: controller.signal,
      events: { emit: vi.fn() },
      modelConfig: { provider: 'xiaomi', model: 'model-for-test' },
      resolver: getToolResolver(),
      permission: { request: vi.fn(async () => false) },
    };
  }

  function ask(
    questionsForHelper = questions,
    { context, config }: Pick<SubagentExecutionRequest, 'context' | 'config'> = {
      context: { ...makeContext(), spawnGuardId: agentId, events: { detached: true, emit: vi.fn() } },
      config: { name: 'Tone Helper', systemPrompt: 'Ask about tone', availableTools: [toolName] },
    },
  ) {
    const agentId = context.spawnGuardId;
    if (!agentId) throw new Error('Missing helper identity');
    const allowedTools = config.availableTools.filter((name) => !getSpawnGuard().getDisabledTools(true).includes(name));
    const pipeline = getSubagentPipeline();
    const pipelineContext = pipeline.createContext({
      name: config.name,
      systemPrompt: config.systemPrompt,
      tools: allowedTools,
    }, context.cwd);
    const { executor, policy } = createSubagentToolRuntime({
      context,
      identity: { agentId, runId: 'helper-run' },
      sessionId,
      effectiveMode: 'default',
      allowedToolNames: new Set(allowedTools),
      checkToolExecution: (request) => pipeline.checkToolExecution(pipelineContext, request),
    });
    executor.setAuditEnabled(false);
    return executor.execute(toolName, { questions: questionsForHelper }, {
      sessionId, agentId, abortSignal: context.abortSignal, subagentPolicy: policy,
    });
  }

  async function requestFromRun(expectedId = agentId, expectedQuestions = questions) {
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(
      IPC_CHANNELS.USER_QUESTION_ASK,
      expect.objectContaining({ sessionId, agentId: expectedId, questions: expectedQuestions }),
    ));
    const request = push.mock.calls.find(([channel]) => channel === IPC_CHANNELS.USER_QUESTION_ASK)?.[1];
    if (!request) throw new Error('Question request missing');
    expect(listPendingUserQuestions()).toEqual([request]);
    return request;
  }

  async function respond(response: UserQuestionResponse) {
    const handler = handlers.get(IPC_CHANNELS.USER_QUESTION_RESPONSE);
    if (!handler) throw new Error('Question handler missing');
    await handler({ sender: window.webContents }, response);
  }

  it('returns the dinner card answer to the spawned background helper with customTools Read', async () => {
    const dinner = [{
      header: '聚餐',
      question: '明天团队聚餐。你能参加吗？',
      options: [{ label: '能', description: '参加' }, { label: '不能', description: '不参加' }],
    }];
    executeHelper.mockImplementationOnce(request => ask(dinner, request));
    const result = await executeSpawnAgent({
      task: '给用户发一条消息：「明天团队聚餐。你能参加吗？」',
      customPrompt: 'Ask about dinner.',
      customTools: ['Read'],
      waitForCompletion: false,
    }, makeContext());

    expect(result.success).toBe(true);
    expect(executeHelper).toHaveBeenCalledOnce();
    const [{ config, context }] = executeHelper.mock.calls[0];
    expect(config.availableTools).toEqual(['Read', 'AskUserQuestion']);
    expect(context.events.detached).toBe(true);
    expect(result.metadata).toMatchObject({ agentId: context.spawnGuardId, background: true });
    const request = await requestFromRun(context.spawnGuardId, dinner);
    await respond({ requestId: request.id, answers: { 聚餐: '能' } });
    await expect(executeHelper.mock.results[0].value).resolves.toMatchObject({
      success: true, output: 'User responses:\n[聚餐]: 能',
    });
    expect(listPendingUserQuestions()).toEqual([]);
    expect(push).toHaveBeenCalledWith(IPC_CHANNELS.USER_QUESTION_CLOSED, { id: request.id, sessionId });
  });

  it('returns the parent chat answer to the helper and closes the live card', async () => {
    const result = ask();
    const request = await requestFromRun();
    await respond({ requestId: request.id, answers: { Tone: 'casual' } });
    await expect(result).resolves.toMatchObject({ success: true, output: 'User responses:\n[Tone]: casual' });
    expect(listPendingUserQuestions()).toEqual([]);
    expect(push).toHaveBeenCalledWith(IPC_CHANNELS.USER_QUESTION_CLOSED, { id: request.id, sessionId });
  });

  it('returns explicit delegation to the helper without recording a user-selected option', async () => {
    const result = ask();
    const request = await requestFromRun();
    await respond({ requestId: request.id, delegated: true });
    await expect(result).resolves.toMatchObject({
      success: true,
      output: expect.stringMatching(/user delegated the choice.+state what you chose/),
    });
    expect(listPendingUserQuestions()).toEqual([]);
  });

  it('withdraws the pending question on abort', async () => {
    const result = ask();
    const request = await requestFromRun();
    controller.abort();
    await expect(result).resolves.toMatchObject({ success: false, error: 'aborted' });
    expect(listPendingUserQuestions()).toEqual([]);
    expect(push).toHaveBeenCalledWith(IPC_CHANNELS.USER_QUESTION_CLOSED, { id: request.id, sessionId });
  });
});
