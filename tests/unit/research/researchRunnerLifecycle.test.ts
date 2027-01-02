import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, ModelConfig, ModelProvider } from '../../../src/shared/contract';
import type { ModelRouter } from '../../../src/host/model/modelRouter';
import type { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { ToolExecutionResult } from '../../../src/host/tools/types';
import { webFetchSchema } from '../../../src/host/tools/modules/network/webFetch.schema';
import { webSearchSchema } from '../../../src/host/tools/modules/network/webSearch.schema';
import type { DeepResearchMode } from '../../../src/host/research/deepResearchMode';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ models: { default: '', providers: {} } }),
    getApiKey: () => '',
    onSettingsUpdated: () => () => {},
  }),
}));

import { runDeepResearch } from '../../../src/host/agent/orchestrator/researchRunner';

type ChatCall = {
  provider: ModelProvider;
  model: string;
  messages: Array<{ role: string; content: string }>;
};

const PLAN_JSON = {
  clarifiedTopic: 'Distributed consensus trade-offs',
  objectives: ['Compare Raft and Paxos'],
  steps: [
    {
      id: 'step_1',
      title: 'Gather protocol notes',
      description: 'Search primary references',
      stepType: 'research',
      needSearch: true,
      searchQueries: ['raft vs paxos latency'],
    },
    {
      id: 'step_2',
      title: 'Synthesize comparison',
      description: 'Analyze collected sources',
      stepType: 'analysis',
    },
  ],
  expectedOutput: 'Structured report',
};

const SEARCH_RESULT: ToolExecutionResult = {
  success: true,
  result: '1. **Raft paper notes** — https://example.org/raft\n   Leader election overview.',
};

describe('runDeepResearch lifecycle, cancellation, and modelConfig forwarding', () => {
  it('forwards modelConfig provider and model across planning, analysis, reflection, and reporting', async () => {
    const calls: ChatCall[] = [];
    const chat = vi.fn(async (req: ChatCall) => {
      calls.push(req);
      const prompt = req.messages[0].content;
      if (prompt.includes('"clarifiedTopic"')) {
        return { content: JSON.stringify(PLAN_JSON) };
      }
      if (prompt.includes('You are a research quality evaluator')) {
        return { content: JSON.stringify({ is_sufficient: true, recommendation: 'proceed' }) };
      }
      if (prompt.includes('请基于以下研究内容，生成一份完整的研究报告')) {
        return { content: '# Report\n\nRaft overview [src1].' };
      }
      return { content: 'Analysis summary.' };
    });

    const execute = vi.fn(async (name: string): Promise<ToolExecutionResult> => {
      if (name === webSearchSchema.name) return SEARCH_RESULT;
      if (name === webFetchSchema.name) return { success: true, result: 'Fetched paper body.' };
      return { success: false, error: 'unexpected tool' };
    });

    const messages: Message[] = [];
    const events: AgentEvent[] = [];
    let createdInstance: DeepResearchMode | null = null;
    let clearedInstance: DeepResearchMode | null = null;

    const modelConfig: ModelConfig = {
      provider: 'openrouter',
      model: 'custom-research-model-fixture',
    };

    await runDeepResearch(
      'Compare Raft and Paxos',
      'default',
      (e) => events.push(e),
      modelConfig,
      {
        toolExecutor: { execute } as unknown as ToolExecutor,
        modelRouter: { chat } as unknown as ModelRouter,
        generateId: () => 'msg-report-1',
        addMessage: (m) => messages.push(m),
        onInstanceCreated: (inst) => {
          createdInstance = inst;
        },
        onInstanceCleared: (inst) => {
          clearedInstance = inst;
        },
      }
    );

    expect(createdInstance).not.toBeNull();
    expect(clearedInstance).toBe(createdInstance);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
      expect(call.provider).toBe('openrouter');
      expect(call.model).toBe('custom-research-model-fixture');
    }
    expect(messages).toHaveLength(1);
    expect(events.some((e) => e.type === 'agent_complete')).toBe(true);
  });

  it('aborts dependent steps, reflection, and reporting when cancelled via the exposed instance', async () => {
    let activeInstance: DeepResearchMode | null = null;
    let cleared = false;
    const chatPrompts: string[] = [];

    const chat = vi.fn(async (req: ChatCall) => {
      const prompt = req.messages[0].content;
      chatPrompts.push(prompt);
      if (prompt.includes('"clarifiedTopic"')) {
        return { content: JSON.stringify(PLAN_JSON) };
      }
      return { content: 'should not be called after cancel' };
    });

    const execute = vi.fn(async (name: string): Promise<ToolExecutionResult> => {
      if (name === webSearchSchema.name) {
        // User cancels while the research step is in flight.
        expect(activeInstance).not.toBeNull();
        activeInstance!.cancel();
        return SEARCH_RESULT;
      }
      return { success: true, result: 'Fetched' };
    });

    const messages: Message[] = [];
    const events: AgentEvent[] = [];

    await runDeepResearch(
      'Compare Raft and Paxos',
      'default',
      (e) => events.push(e),
      { provider: 'openai', model: 'custom-cancel-model-fixture' },
      {
        toolExecutor: { execute } as unknown as ToolExecutor,
        modelRouter: { chat } as unknown as ModelRouter,
        generateId: () => 'msg-cancelled',
        addMessage: (m) => messages.push(m),
        onInstanceCreated: (inst) => {
          activeInstance = inst;
        },
        onInstanceCleared: () => {
          cleared = true;
        },
      }
    );

    expect(cleared).toBe(true);
    // Only planner ran; dependent analysis, reflection, and report generation were skipped.
    expect(chatPrompts).toHaveLength(1);
    expect(messages).toHaveLength(0);
    expect(events.some((e) => e.type === 'research_complete')).toBe(false);
    expect(events.some((e) => e.type === 'agent_complete')).toBe(true);
  });
});
