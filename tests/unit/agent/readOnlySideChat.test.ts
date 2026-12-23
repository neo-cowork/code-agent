import { describe, expect, it, vi } from 'vitest';
import { runReadOnlySideChat } from '../../../src/host/agent/readOnlySideChat';
import type { SubagentExecutionContext, SubagentExecutionRequest, SubagentResult } from '../../../src/host/agent/subagentExecutorTypes';
import type { Message } from '../../../src/shared/contract';

function fakeResult(output: string): SubagentResult {
  return { success: true, output, toolsUsed: [], iterations: 1 };
}

const baseContext = {
  sessionId: 'side-chat-test',
  cwd: '/tmp',
  modelConfig: { provider: 'openai', model: 'gpt-test' },
  resolver: { getDefinition: vi.fn() },
  permission: { request: vi.fn(async () => false) },
  events: { emit: vi.fn() },
  abortSignal: new AbortController().signal,
} as unknown as SubagentExecutionContext;

const parentMessages = [
  { role: 'user', content: '帮我重构 foo.ts' },
  { role: 'assistant', content: '好的，正在拆分 foo.ts 的 god function' },
] as unknown as Message[];

describe('runReadOnlySideChat', () => {
  it('spawns a read-only subagent (no tools) inheriting parent context and returns its answer', async () => {
    const execute = vi.fn(async (_request: SubagentExecutionRequest) => fakeResult('今天是周四'));

    const answer = await runReadOnlySideChat(
      { executor: { execute }, baseContext, parentMessages },
      '顺便问下，今天周几？',
    );

    expect(answer).toBe('今天是周四');
    expect(execute).toHaveBeenCalledTimes(1);

    const { prompt, config } = execute.mock.calls[0][0] as SubagentExecutionRequest;
    // 用户的岔开问题作为 prompt
    expect(prompt).toBe('顺便问下，今天周几？');
    // read-only：禁用所有工具
    expect(config.availableTools).toEqual([]);
    expect(config.name).toBe('side-chat');
    // 继承父上下文：系统提示里带到主会话最近的进展
    expect(config.systemPrompt).toContain('foo.ts');
  });

  it('passes through the explicit execution context', async () => {
    const execute = vi.fn(async (_request: SubagentExecutionRequest) => fakeResult('ok'));
    await runReadOnlySideChat({ executor: { execute }, baseContext, parentMessages }, 'q');
    const { context: ctx } = execute.mock.calls[0][0] as SubagentExecutionRequest;
    expect(ctx.modelConfig).toBe(baseContext.modelConfig);
    expect(ctx.cwd).toBe(baseContext.cwd);
  });

  it('works with no parent messages (empty context) and returns empty string when no output', async () => {
    const execute = vi.fn(async (_request: SubagentExecutionRequest) => ({ ...fakeResult(''), output: '' }));
    const answer = await runReadOnlySideChat(
      { executor: { execute }, baseContext, parentMessages: [] },
      'hi',
    );
    expect(answer).toBe('');
    const { config } = execute.mock.calls[0][0] as SubagentExecutionRequest;
    expect(config.availableTools).toEqual([]);
  });

  it('目标卡（只供界面展示的落库行）不渲进侧聊继承的上下文', async () => {
    const execute = vi.fn(async (_request: SubagentExecutionRequest) => fakeResult('ok'));
    const startCard = {
      id: 'goal-start:u-1', role: 'system', content: '',
      metadata: { goalNotice: { kind: 'start', goal: '把项目周报整理成三条要点' } },
    } as unknown as Message;
    const receipt = {
      id: 'goal-end:u-1', role: 'system', content: '',
      metadata: { goalNotice: { kind: 'aborted', goal: '', reasonCode: 'GOAL_ABORT_TURN_LIMIT' } },
    } as unknown as Message;
    // 上一版（#5320）写在正文里的回执。
    const legacyReceipt = {
      id: 'goal-receipt:run-old', role: 'system', isMeta: true,
      content: JSON.stringify({ __goalNotice: { kind: 'met', goal: '把项目周报整理成三条要点', turns: 1, verificationCard: { status: 'not_run' } } }),
    } as unknown as Message;
    await runReadOnlySideChat(
      { executor: { execute }, baseContext, parentMessages: [parentMessages[0], startCard, legacyReceipt, receipt, parentMessages[1]] },
      'q',
    );
    const { config } = execute.mock.calls[0][0] as SubagentExecutionRequest;
    // 继承的只有对话行：三张卡都不在上下文里（既没有载荷文字，也没有「system: 」空行）。
    expect(config.systemPrompt).toContain(
      '<conversation-context>\nuser: 帮我重构 foo.ts\nassistant: 好的，正在拆分 foo.ts 的 god function\n</conversation-context>',
    );
    expect(config.systemPrompt).not.toMatch(/__goalNotice|system:/);
  });
});
