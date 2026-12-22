import { beforeEach, describe, expect, it, vi } from 'vitest';

const executeSubagentMock = vi.fn();
const resolveProviderApiKeyMock = vi.fn();

vi.mock('../../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({
    execute: (...args: unknown[]) => executeSubagentMock(...args),
  }),
}));

vi.mock('../../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({}),
}));

vi.mock('../../../../src/host/agent/hybrid/coreAgents', () => ({
  getModelConfig: () => ({ provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' }),
}));

vi.mock('../../../../src/host/model/providers/providerResolution', () => ({
  resolveProviderApiKey: (...args: unknown[]) => resolveProviderApiKeyMock(...args),
}));

vi.mock('../../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({ getHealthMap: () => new Map() }),
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ appendToolExecutionComplete: vi.fn() }),
}));

import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import { handleGoalCompletionGate } from '../../../../src/host/agent/runtime/goalCompletionGate';
import { GoalModeController } from '../../../../src/host/agent/goalModeController';
import type { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import type { Message, ToolCall, ToolResult } from '../../../../src/shared/contract';

describe('handleGoalCompletionGate — 纯浏览器会话全链路（闸0 → 闸1 → 闸2）零失败直通', () => {
  beforeEach(() => {
    executeSubagentMock.mockReset();
    resolveProviderApiKeyMock.mockReset();
    resolveProviderApiKeyMock.mockReturnValue('sk-test');
  });

  it.each([true, false])('reviews successful recall against host evidence (found=%s)', async (found) => {
    const emptyWorkspace = await mkdtemp(path.join(tmpdir(), 'recall-goal-'));
    const answer = found ? 'Error 42' : 'I searched and did not find it.';
    const snippets = found ? [{ sessionId: 's-recall', role: 'user', snippet: 'Original incident: Error 42' }] : [];
    const results = [
      { toolCallId: 'r', success: true, output: JSON.stringify({ total: snippets.length, snippets }) },
      { toolCallId: 'f', success: false, output: JSON.stringify({ total: 1, snippets: [{ sessionId: 's-recall', role: 'user', snippet: 'failed hit' }] }) },
    ];
    const messages: Message[] = [
      { id: 'old', role: 'assistant', content: 'Unrelated prior reply', timestamp: -1 },
      { id: 'request', role: 'user', content: 'Quote the earlier incident', timestamp: 0 },
      { id: 'a', role: 'assistant', content: '', timestamp: 1, toolCalls: ['r', 'f'].map(id => ({
        id, name: 'EpisodicRecall', arguments: { query: 'incident', session_scope: 'current' },
      })) },
      { id: 't', role: 'tool', content: JSON.stringify(results), timestamp: 2, toolResults: results },
    ];
    executeSubagentMock.mockResolvedValue({ success: true, output: 'Checked the records. VERDICT: PASS', iterations: 1, toolsUsed: [] });
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const goalMode = new GoalModeController({
      goal: 'Quote the earlier incident',
      reviewCondition: 'Check against the original exchange',
      tokenBudget: 200_000,
      maxTurns: 6,
    });
    const ctx = {
      artifact: ArtifactState.forTest(),
      goalMode,
      workingDirectory: emptyWorkspace,
      sessionId: 's-recall',
      control: ControlState.forTest(),
      hookManager: undefined,
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      stats: RunStatsState.forTest({ totalInputTokens: 500, totalOutputTokens: 200 } as never),
      goalEvidenceState: { bounces: 0 },
      messages,
      onEvent: (event: { type: string; data: Record<string, unknown> }) => events.push(event),
    } as unknown as RuntimeContext;
    const contextAssembly = {
      injectSystemMessage: vi.fn(),
      addAndPersistMessage: vi.fn(async (msg: Message) => { messages.push(msg); }),
      generateId: () => 'm-final',
      stripInternalFormatMimicry: (text: string) => text,
    } as unknown as ContextAssembly;

    const outcome = await handleGoalCompletionGate(ctx, contextAssembly, [{
      id: 'complete', name: 'attempt_completion',
      arguments: { summary: answer, evidence: { commands: ['EpisodicRecall'] } },
    }], 2, { content: answer });
    expect(outcome).toBe('break');
    expect(goalMode.getStatus()).toBe('met');
    expect(goalMode.isVerificationDegraded()).toBe(false);
    expect(events.filter(e => e.type === 'goal_gate').map(e => [e.data.gate, e.data.pass]))
      .toEqual([[0, true], [1, true], [2, true]]);
    expect(executeSubagentMock).toHaveBeenCalledTimes(1);
    const prompt = executeSubagentMock.mock.calls[0][0].prompt;
    expect(prompt).toContain(answer);
    expect(prompt).not.toContain('Unrelated prior reply');
    expect(prompt).toContain('"query":"incident"');
    expect(prompt).toContain(found ? 'Original incident: Error 42' : '"snippets":[]');
    expect(prompt).not.toContain('failed hit');
    expect(prompt).toContain('仅核对对话时');
    expect(prompt).toContain('涉及文件时必须核对工作目录里的真实文件状态');
    expect(prompt).toContain('不能用片段中的完成声明代替核验');
  });

  it('重放空工作目录的纯浏览器会话（含被拒调用对照）：闸0/闸1/闸2 一次全绿，无任何失败闸事件', async () => {
    const emptyWorkspace = await mkdtemp(path.join(tmpdir(), 'browser-goal-fullchain-'));
    executeSubagentMock.mockImplementation(async (input: { prompt: string }) => {
      // 模拟真实闸2 Reviewer：核对宿主提取的浏览器执行记录（非文件）与待审回答
      const hasObjectiveBrowserProof =
        input.prompt.includes('宿主核实的浏览器成功执行记录')
        && input.prompt.includes('Secret code A: ALPHA-17')
        && input.prompt.includes('Hello, Neo')
        && input.prompt.includes('Secret code B: BRAVO-42')
        && input.prompt.includes('Status: ready. Secret code C: CHARLIE-99')
        && !input.prompt.includes('DENIED-SECRET-SHOULD-NOT-APPEAR');
      return {
        success: true,
        output: hasObjectiveBrowserProof
          ? '宿主核实的浏览器返回包含 ALPHA-17、Hello, Neo、BRAVO-42、CHARLIE-99，与最终回答完全一致。\nVERDICT: PASS'
          : '缺少客观页面读取证据。\nVERDICT: FAIL',
        iterations: 1,
        toolsUsed: [],
      };
    });

    const browserCalls: ToolCall[] = [
      { id: 'b1', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url: 'http://127.0.0.1:61000/' } },
      { id: 'b2', name: 'Browser', arguments: { action: 'get_content', engine: 'managed' } },
      { id: 'b3', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url: 'http://127.0.0.1:61000/form' } },
      { id: 'b4', name: 'Browser', arguments: { action: 'type', engine: 'managed', text: 'Neo', targetRef: 'tref_1' } },
      { id: 'b5', name: 'Browser', arguments: { action: 'click', engine: 'managed', targetRef: 'tref_2' } },
      { id: 'b6', name: 'Browser', arguments: { action: 'get_content', engine: 'managed' } },
      { id: 'b7', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url: 'http://127.0.0.1:61000/reveal' } },
      { id: 'b8', name: 'Browser', arguments: { action: 'click', engine: 'managed', targetRef: 'tref_3' } },
      { id: 'b9', name: 'Browser', arguments: { action: 'get_content', engine: 'managed' } },
      { id: 'b10', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url: 'http://127.0.0.1:61000/delayed' } },
      { id: 'b11', name: 'Browser', arguments: { action: 'wait', engine: 'managed', timeout: 5000 } },
      { id: 'b12', name: 'Browser', arguments: { action: 'get_content', engine: 'managed' } },
      { id: 'b-denied', name: 'Browser', arguments: { action: 'get_content', engine: 'managed' } },
    ];
    const outputs: Record<string, string> = {
      b1: 'Navigated to: http://127.0.0.1:61000/',
      b2: 'Welcome. Secret code A: ALPHA-17.',
      b3: 'Navigated to: http://127.0.0.1:61000/form',
      b4: 'Typed 3 chars into targetRef: #name',
      b5: 'Clicked targetRef: Greet',
      b6: 'Greeting: Hello, Neo',
      b7: 'Navigated to: http://127.0.0.1:61000/reveal',
      b8: 'Clicked targetRef: Show secret',
      b9: 'Secret code B: BRAVO-42',
      b10: 'Navigated to: http://127.0.0.1:61000/delayed',
      b11: 'Waited 5000ms',
      b12: 'Status: ready. Secret code C: CHARLIE-99',
    };
    const results: ToolResult[] = browserCalls.map((call) => (
      call.id === 'b-denied'
        ? { toolCallId: call.id, success: false, output: 'DENIED-SECRET-SHOULD-NOT-APPEAR', error: 'denied' }
        : { toolCallId: call.id, success: true, output: outputs[call.id] ?? 'ok', duration: 10 }
    ));

    const messages: Message[] = [
      { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls: browserCalls },
      { id: 'm2', role: 'tool', content: JSON.stringify(results), timestamp: 2, toolResults: results },
    ];
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const goalMode = new GoalModeController({
      goal: '仅使用 Browser 工具读取页面要素，不要用其它工具',
      reviewCondition: '最终回答必须包含 Secret code A、B、C 和问候语，且都是真实从页面读到的',
      tokenBudget: 200_000,
      maxTurns: 40,
    });
    const ctx = {
      artifact: ArtifactState.forTest(),
      goalMode,
      workingDirectory: emptyWorkspace,
      sessionId: 's-browser-fullchain',
      control: ControlState.forTest(),
      hookManager: undefined,
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      stats: RunStatsState.forTest({ totalInputTokens: 500, totalOutputTokens: 200 } as never),
      goalEvidenceState: { bounces: 0 },
      messages,
      onEvent: (event: { type: string; data: Record<string, unknown> }) => events.push(event),
    } as unknown as RuntimeContext;
    const contextAssembly = {
      injectSystemMessage: vi.fn(),
      addAndPersistMessage: vi.fn(async (msg: Message) => { messages.push(msg); }),
      generateId: () => 'm-final',
      stripInternalFormatMimicry: (text: string) => text,
    } as unknown as ContextAssembly;

    const finalTable = '汇总：Secret code A=ALPHA-17，问候语=Hello, Neo，Secret code B=BRAVO-42，Secret code C=CHARLIE-99。';
    const outcome = await handleGoalCompletionGate(
      ctx,
      contextAssembly,
      [{
        id: 'c-complete',
        name: 'attempt_completion',
        arguments: {
          summary: finalTable,
          evidence: {
            commands: [
              'Browser navigate http://127.0.0.1:61000/',
              'Browser navigate http://127.0.0.1:61000/form',
              'Browser type Neo',
              'Browser click',
              'Browser navigate http://127.0.0.1:61000/reveal',
              'Browser navigate http://127.0.0.1:61000/delayed',
              'Browser wait',
              'Browser get_content',
            ],
          },
        },
      }],
      8,
      { content: finalTable },
    );

    expect(outcome).toBe('break');
    expect(goalMode.getStatus()).toBe('met');
    expect(goalMode.isVerificationDegraded()).toBe(false);

    const gateEvents = events.filter((e) => e.type === 'goal_gate');
    expect(gateEvents.map((e) => ({ gate: e.data.gate, pass: e.data.pass }))).toEqual([
      { gate: 0, pass: true },
      { gate: 1, pass: true },
      { gate: 2, pass: true },
    ]);
    expect(messages[messages.length - 1]).toMatchObject({
      role: 'assistant',
      content: finalTable,
    });
  });
});
