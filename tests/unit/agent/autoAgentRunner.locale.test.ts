import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  locale: 'zh' as 'zh' | 'en',
  dagCtorCalls: [] as unknown[][],
  addAgentTaskCalls: [] as unknown[][],
  sendDAGInitEvent: vi.fn(),
  createAgents: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => state.locale,
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/host/agent/autoAgentCoordinator', () => ({
  getAutoAgentCoordinator: () => ({ execute: state.execute }),
}));
vi.mock('../../../src/host/agent/dynamicAgentFactory', () => ({
  getDynamicAgentFactory: () => ({ create: state.createAgents }),
}));
vi.mock('../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: vi.fn() }),
}));
vi.mock('../../../src/host/agent/autoAgentDurableRuntime', () => ({
  getAutoAgentDurableRuntime: () => ({
    start: vi.fn(async () => ({
      runId: 'durable-1',
      persist: vi.fn(),
      terminal: vi.fn(),
    })),
  }),
}));
vi.mock('../../../src/host/telemetry/runTraceContext', () => ({
  getActiveRunTraceContext: () => undefined,
}));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessageToSession: vi.fn() }),
}));
vi.mock('../../../src/host/scheduler/TaskDAG', () => ({
  TaskDAG: class {
    constructor(...args: unknown[]) {
      state.dagCtorCalls.push(args);
    }
    addAgentTask(...args: unknown[]) {
      state.addAgentTaskCalls.push(args);
    }
  },
}));
vi.mock('../../../src/host/scheduler/dagEventBridge', () => ({
  sendDAGInitEvent: (...args: unknown[]) => state.sendDAGInitEvent(...args),
}));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({ name: 'mock-tool-resolver' }),
}));

import { runAutoAgentMode } from '../../../src/host/agent/orchestrator/autoAgentRunner';

const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function makeDeps() {
  return {
    requestPermission: vi.fn(async () => false),
    workingDirectory: '/tmp/project',
    sessionId: 'sess-locale',
    sourceMessageId: 'msg-1',
    taskListManager: {
      reset: vi.fn(),
      createTask: vi.fn((input: { subject: string; description: string }) => ({
        id: `t-${input.subject}`,
        subject: input.subject,
        description: input.description,
      })),
      getState: vi.fn(() => ({ requireApproval: false })),
      waitForApproval: vi.fn(),
      startExecution: vi.fn(),
      completeExecution: vi.fn(),
      failExecution: vi.fn(),
    } as never,
    generateId: () => 'm-1',
    addMessage: vi.fn(),
    sendDAGStatusEvent: vi.fn(),
    runStandardAgentLoop: vi.fn(),
  };
}

describe('runAutoAgentMode DAG locale (Acceptance ⑤)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.dagCtorCalls = [];
    state.addAgentTaskCalls = [];
    state.createAgents.mockReturnValue([
      {
        id: 'agent-1',
        name: 'Risk Reviewer',
        role: 'reviewer',
        systemPrompt: 'List risks',
        tools: ['Read', 'Grep', 'Glob', 'Write'],
      },
    ]);
    state.execute.mockResolvedValue({
      success: true,
      finalOutput: 'Done',
      results: [{ agentId: 'agent-1', status: 'completed', result: { success: true, output: 'Done' } }],
      errors: [],
      totalDuration: 10,
      totalIterations: 1,
      totalCost: 0,
    });
  });

  it('sends a CJK-free DAG name and node description when host UI locale is en', async () => {
    state.locale = 'en';
    await runAutoAgentMode(
      'Review report',
      'Review report',
      { taskType: 'analysis', executionStrategy: 'parallel', confidence: 0.9 } as never,
      vi.fn(),
      { provider: 'mock', model: 'mock-model' } as never,
      makeDeps(),
      'sess-locale',
    );

    expect(state.sendDAGInitEvent).toHaveBeenCalledTimes(1);
    const dagName = String(state.dagCtorCalls[0]?.[1] ?? '');
    const meta = state.addAgentTaskCalls[0]?.[2] as { name: string; description: string };
    expect(dagName).toBe('Auto Agent: analysis');
    expect(dagName).not.toMatch(CJK_RE);
    expect(meta.description).toBe('Tools: Read, Grep, Glob...');
    expect(meta.description).not.toMatch(CJK_RE);
  });

  it('preserves the pre-change Chinese DAG name and node description when host UI locale is zh', async () => {
    state.locale = 'zh';
    await runAutoAgentMode(
      'Review report',
      'Review report',
      { taskType: 'analysis', executionStrategy: 'parallel', confidence: 0.9 } as never,
      vi.fn(),
      { provider: 'mock', model: 'mock-model' } as never,
      makeDeps(),
      'sess-locale',
    );

    expect(state.sendDAGInitEvent).toHaveBeenCalledTimes(1);
    const dagName = String(state.dagCtorCalls[0]?.[1] ?? '');
    const meta = state.addAgentTaskCalls[0]?.[2] as { name: string; description: string };
    expect(dagName).toBe('自动 Agent: analysis');
    expect(meta.description).toBe('工具: Read, Grep, Glob...');
  });
});
