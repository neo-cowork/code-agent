import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { UserQuestionRequest, UserQuestionResponse } from '../../../src/shared/contract';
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
    push.mockClear();
    unsubscribe = onRendererPush((channel, request) => push(channel, request as UserQuestionRequest));
  });

  afterEach(() => {
    controller.abort();
    unsubscribe();
    window.destroy();
  });

  function ask() {
    const allowedTools = [toolName].filter((name) => !getSpawnGuard().getDisabledTools(true).includes(name));
    const pipeline = getSubagentPipeline();
    const pipelineContext = pipeline.createContext({
      name: 'Tone Helper',
      systemPrompt: 'Ask about tone',
      tools: allowedTools,
    }, process.cwd());
    const { executor, policy } = createSubagentToolRuntime({
      context: {
        sessionId,
        cwd: process.cwd(),
        abortSignal: controller.signal,
        spawnGuardId: agentId,
        events: { detached: true, emit: vi.fn() },
        modelConfig: { provider: 'xiaomi', model: 'model-for-test' },
        resolver: getToolResolver(),
        permission: { request: vi.fn(async () => false) },
      },
      identity: { agentId, runId: 'helper-run' },
      sessionId,
      effectiveMode: 'default',
      allowedToolNames: new Set(allowedTools),
      checkToolExecution: (request) => pipeline.checkToolExecution(pipelineContext, request),
    });
    executor.setAuditEnabled(false);
    return executor.execute(toolName, { questions }, {
      sessionId, agentId, abortSignal: controller.signal, subagentPolicy: policy,
    });
  }

  async function requestFromRun() {
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(
      IPC_CHANNELS.USER_QUESTION_ASK,
      expect.objectContaining({ sessionId, agentId, questions }),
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
