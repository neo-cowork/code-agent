// ============================================================================
// spawn_agent waitForCompletion:false 后台子代理不随工具调用收口被取消
//
// 回归（PR #2015 review）：引擎给每次工具调用派生独立 AbortController 并在 finally
// 无条件 abort；后台分支把子代理控制器挂在这个信号上，返回前不摘除的话，工具一收口
// 已报告「后台运行中」的子代理就被连带取消，wait_agent 只能拿到取消结果。
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  executorExecute: vi.fn(),
  guardRegister: vi.fn(),
  guardAcquireSlot: vi.fn(),
  raceForegroundBlockingBudget: vi.fn(),
  adoptForegroundSubagent: vi.fn(),
  finalizeForegroundSpawnAgentWorktree: vi.fn(),
}));

vi.mock('../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({ execute: harness.executorExecute }),
}));

vi.mock('../../../src/host/agent/spawnGuard', () => ({
  getSpawnGuard: () => ({
    getMaxDepth: () => 5,
    checkDepth: () => true,
    acquireSlot: harness.guardAcquireSlot,
    register: harness.guardRegister,
    getDisabledTools: () => [],
    getReadonlyDisabledTools: () => [],
    getRunningCount: () => 1,
    onComplete: vi.fn(),
  }),
}));

vi.mock('../../../src/host/agent/agentWorktree', () => ({
  cleanupAgentWorktree: vi.fn(),
  cleanupOrphanedWorktrees: vi.fn().mockResolvedValue(undefined),
  discardAgentWorktree: vi.fn(),
  resolveAgentWorktreeIsolation: vi.fn().mockResolvedValue('none'),
}));

vi.mock('../../../src/host/agent/multiagentTools/spawnAgentForegroundBackground', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/agent/multiagentTools/spawnAgentForegroundBackground')>()),
  adoptForegroundSubagent: harness.adoptForegroundSubagent,
  delegateSpawnAgentWorktreeCleanup: vi.fn(),
  finalizeForegroundSpawnAgentWorktree: harness.finalizeForegroundSpawnAgentWorktree,
  publishBackgroundSubagentVisibility: vi.fn(),
  registerDetachedSubagent: vi.fn(),
  raceForegroundBlockingBudget: harness.raceForegroundBlockingBudget,
  resolveForegroundBlockingBudgetMs: () => 600_000,
  resolveSingleSpawnRunScope: () => ({}),
  validateForegroundBlockingBudget: vi.fn(),
}));

vi.mock('../../../src/host/permissions/modes', () => ({
  getPermissionModeManager: () => ({ getModeForSession: () => 'development' }),
}));

vi.mock('../../../src/host/services/infra/fileOwnershipRegistry', () => ({
  bindFileOwnershipReleaseHook: vi.fn(),
}));

vi.mock('../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({ getSessionState: () => ({ status: 'idle' }) }),
}));

import { executeSpawnAgent } from '../../../src/host/agent/multiagentTools/spawnAgent';
import type { SubagentExecutionContext } from '../../../src/host/agent/subagentExecutorTypes';
import { buildSubagentCompletionRecord, formatSystemReminderForCompletions } from '../../../src/host/agent/subagentCompletionNotification';

function makeContext(parentSignal: AbortSignal): SubagentExecutionContext {
  return {
    runId: 'run-bg-detach',
    sessionId: 'session-bg-detach',
    workspace: '/tmp',
    cwd: '/tmp',
    modelConfig: { provider: 'test', model: 'test-model' },
    resolver: undefined,
    permission: { request: async () => true },
    events: { emit: () => undefined },
    abortSignal: parentSignal,
    currentToolCallId: 'tool-bg-detach',
  } as unknown as SubagentExecutionContext;
}

describe('spawn_agent waitForCompletion:false 后台分离', () => {
  afterEach(() => {
    harness.executorExecute.mockReset();
    harness.guardRegister.mockReset();
    harness.guardAcquireSlot.mockReset();
    harness.raceForegroundBlockingBudget.mockReset();
    harness.adoptForegroundSubagent.mockReset();
    harness.finalizeForegroundSpawnAgentWorktree.mockReset();
  });

  it('工具调用收口（父信号 abort）不连带取消已报告后台运行的子代理', async () => {
    // 子代理一直跑，永不 resolve（后台语义）。
    harness.executorExecute.mockReturnValue(new Promise(() => undefined));
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    const parentController = new AbortController();

    const result = await executeSpawnAgent(
      { task: '后台验证任务', customPrompt: '你是后台验证代理', waitForCompletion: false },
      makeContext(parentController.signal),
    );

    expect(result.success).toBe(true);
    expect(result.output).toContain('spawned in background');
    const subagentController = harness.guardRegister.mock.calls[0]?.[4] as AbortController | undefined;
    expect(subagentController).toBeInstanceOf(AbortController);

    // 模拟引擎 finally：工具调用收口时 abort 本次调用的信号。
    parentController.abort(new Error('tool execution settled'));

    expect(subagentController?.signal.aborted).toBe(false);
  });

  it('前台子代理安静跑满预算：转后台收养而不是被取消', async () => {
    // 子代理一直跑，转后台预算先到期（raced.kind === 'timeout'）。
    harness.executorExecute.mockReturnValue(new Promise(() => undefined));
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    harness.raceForegroundBlockingBudget.mockResolvedValue({ kind: 'timeout' });
    harness.adoptForegroundSubagent.mockResolvedValue({ success: true, output: 'adopted-marker' });
    const parentController = new AbortController();

    const result = await executeSpawnAgent(
      { task: '前台长任务', customPrompt: '你是前台验证代理' },
      makeContext(parentController.signal),
    );

    // 预算是转后台，不是取消：结果来自 adoptForegroundSubagent，而非超时失败。
    expect(harness.adoptForegroundSubagent).toHaveBeenCalledOnce();
    expect(result.output).toBe('adopted-marker');
    const subagentController = harness.guardRegister.mock.calls[0]?.[4] as AbortController | undefined;
    expect(subagentController).toBeInstanceOf(AbortController);

    // 收养后工具调用收口（父信号 abort）不得连带取消已转后台的子代理。
    parentController.abort(new Error('tool execution settled'));
    expect(subagentController?.signal.aborted).toBe(false);
  });

  it.each([true, false])('does not wrap background completion results with an internal name (success=%s)', async (success) => {
    const output = '产品 8 份、客户 8 份、运营 8 份，共 24 份。';
    const result = { success, output, error: success ? undefined : 'Document unavailable', iterations: 2, toolsUsed: ['Read'], cost: 0.01, tokensUsed: 100 };
    harness.executorExecute.mockResolvedValue(result);
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    harness.raceForegroundBlockingBudget.mockResolvedValue({ kind: 'result', result });
    harness.finalizeForegroundSpawnAgentWorktree.mockResolvedValue({ finalized: true, worktreeNote: '' });

    const completed = await executeSpawnAgent(
      { task: '文档主题统计', customPrompt: '核对文档主题', name: 'Explorer', run_in_background: true },
      makeContext(new AbortController().signal),
    );
    expect(completed.success).toBe(success);
    expect(completed.output).toBe(output);
    expect(completed.error).toBe(result.error);
    expect(completed.metadata).toMatchObject({ cost: 0.01, tokensUsed: 100 });
    const notification = buildSubagentCompletionRecord({
      agentId: 'background-count', title: '文档主题统计', role: 'explore',
      status: success ? 'completed' : 'failed', output: success ? completed.output as string : '', error: completed.error,
    });
    expect(formatSystemReminderForCompletions([notification])).not.toMatch(/Explorer|explore|Tools used:|Pipeline ID:/);
  });

  it.each([
    'Draft the notice and ask me whether it should be formal or casual.',
    'Ask the user for a tone preference.',
    'Send a question card so I can pick the tone.',
    'Use AskUserQuestion to confirm the tone.',
    'Call ask_user_question to confirm the tone.',
    'Use the AskUserQuestion tool to confirm the tone, then draft.',
    'Call the AskUserQuestion tool with two options: Formal and Casual.',
    'First, call the `ask_user_question` tool, then draft.',
    'Steps:\n1. AskUserQuestion tool: confirm the tone.\n2. Draft the notice.',
    '用 AskUserQuestion 提出语气问题，再写通知。',
    '用 AskUserQuestion 的方式确认语气，再写通知。',
    '先问我用正式还是随意的语气。',
    '问我为什么登录 401。',
    '请先问我为什么登录返回 401。',
    '追问我为什么登录 401。',
    '请向我提问确认语气。',
    '先问我想要正式还是随意的语气，等我回答后再写通知。',
    '请向用户提一个问题：「通知要正式还是随意？」等用户回答后再写。',
    '请向用户问一下通知要正式还是随意？等用户回答后再写。',
    '请给用户发：通知要正式还是随意？等用户回答后再写。',
    '请向用户提一个简短的问题：「通知要正式还是随意？」等用户回答后再写。',
    '请向用户提出以下问题：「通知要正式还是随意？」等用户回答后再写。',
    '请向我提出一个问题，确认语气。',
    '向用户提两个问题再写。',
    '给我提 1 个问题再写。',
    '对用户提出问题，确认语气。',
    '不要向用户提一个问题，改为向我提个问题。',
    '请特别问我希望用哪种语气。',
    '先问一下我希望用哪种语气。',
    '问问用户希望用哪种语气。',
    '询问我喜欢哪种语气。',
    '发张提问卡，让我选一种语气。',
    '让我选语气。',
    "Don't ask me about the title. Ask me about the tone.",
  ])('refuses a foreground helper before launch for %s', async (task) => {
    const result = await executeSpawnAgent(
      { task, customPrompt: 'Draft a notice.' },
      makeContext(new AbortController().signal),
    );

    expect(result).toMatchObject({ success: false, metadata: { code: 'HELPER_CANNOT_ASK_USER' } });
    expect(result.error).toContain('Do not say the helper started');
    expect(result.error).toContain('cannot ask them directly');
    expect(result.error).toContain('main chat now');
    expect(result.error).toContain('background helper whose question appears in "Waiting for you"');
    expect(result.error).toContain('ask after the helper reports');
    expect(harness.guardAcquireSlot).not.toHaveBeenCalled();
    expect(harness.guardRegister).not.toHaveBeenCalled();
    expect(harness.executorExecute).not.toHaveBeenCalled();
  });

  it.each([
    '给用户发一条消息：「明天团队聚餐。你能参加吗？」',
    '跟用户确认一下聚餐安排：「明天团队聚餐。你能参加吗？」',
    '请给用户发：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。',
    '请跟用户确认：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。',
  ])('refuses a wait-for-completion helper whose quoted message asks a question after a full stop: %s', async (task) => {
    const result = await executeSpawnAgent({ task, waitForCompletion: true }, makeContext(new AbortController().signal));

    expect(result).toMatchObject({ success: false, metadata: { code: 'HELPER_CANNOT_ASK_USER' } });
    expect(result.error).toContain('cannot ask them directly');
    expect(result.error).toContain('main chat now');
    expect(result.error).toContain('background helper whose question appears in "Waiting for you"');
    expect(result.error).toContain('ask after the helper reports');
    expect(harness.guardAcquireSlot).not.toHaveBeenCalled();
    expect(harness.guardRegister).not.toHaveBeenCalled();
    expect(harness.executorExecute).not.toHaveBeenCalled();
  });

  it('refuses the whole foreground team before launching any member', async () => {
    const result = await executeSpawnAgent(
      {
        parallel: true,
        agents: [
          { role: 'explore', task: 'Review the team notes.' },
          { role: 'coder', task: 'Draft the notice after you ask me about the tone.' },
        ],
      },
      makeContext(new AbortController().signal),
    );

    expect(result).toMatchObject({ success: false, metadata: { code: 'HELPER_CANNOT_ASK_USER' } });
    expect(harness.guardAcquireSlot).not.toHaveBeenCalled();
    expect(harness.guardRegister).not.toHaveBeenCalled();
    expect(harness.executorExecute).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'custom tools with AskUserQuestion', request: { customTools: ['Read', 'AskUserQuestion'] } },
    { label: 'custom tools with ask_user_question', request: { role: 'coder', customTools: ['ask_user_question'] } },
    {
      label: 'a custom prompt that names the question tool',
      request: { customPrompt: 'You are a short-form internal comms writer. You MUST use the AskUserQuestion tool to ask the user exactly one question before drafting.' },
    },
    { label: 'a custom prompt that asks the user', request: { customPrompt: 'Before drafting, ask the user whether the notice should be formal or casual.' } },
    { label: 'a Chinese custom prompt that asks the user', request: { customPrompt: '起草前先向用户提问，确认用正式还是随意的语气。' } },
  ])('refuses a foreground helper with a neutral task and $label', async ({ request }) => {
    const result = await executeSpawnAgent(
      { task: 'Draft a two-line team notice.', customPrompt: 'Draft a notice.', ...request },
      makeContext(new AbortController().signal),
    );

    expect(result).toMatchObject({ success: false, metadata: { code: 'HELPER_CANNOT_ASK_USER' } });
    expect(harness.guardAcquireSlot).not.toHaveBeenCalled();
    expect(harness.guardRegister).not.toHaveBeenCalled();
    expect(harness.executorExecute).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'names the question tool in its task', member: { task: 'Use the AskUserQuestion tool to confirm the tone, then draft.' } },
    { label: 'asks the user a question in Chinese', member: { task: '请向用户提一个问题：「通知要正式还是随意？」等用户回答后再写。' } },
    { label: 'asks the user a short question in Chinese', member: { task: '请向用户提一个简短的问题：「通知要正式还是随意？」等用户回答后再写。' } },
    { label: 'asks the user the following question in Chinese', member: { task: '请向用户提出以下问题：「通知要正式还是随意？」等用户回答后再写。' } },
    { label: 'asks an unquoted question via 问', member: { task: '请向用户问一下通知要正式还是随意？等用户回答后再写。' } },
    { label: 'asks an unquoted question via 发', member: { task: '请给用户发：通知要正式还是随意？等用户回答后再写。' } },
    { label: 'sends a described message with a second-sentence question', member: { task: '给用户发一条消息：「明天团队聚餐。你能参加吗？」' } },
    { label: 'confirms arrangements with a second-sentence question', member: { task: '跟用户确认一下聚餐安排：「明天团队聚餐。你能参加吗？」' } },
    { label: 'sends a quoted question after a full stop', member: { task: '请给用户发：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。' } },
    { label: 'confirms a quoted question after a full stop', member: { task: '请跟用户确认：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。' } },
    { label: 'lists the question tool', member: { task: 'Draft the notice.', customTools: ['AskUserQuestion'] } },
    { label: 'has a custom prompt asking the question', member: { task: 'Draft the notice.', customPrompt: 'You MUST use the AskUserQuestion tool before drafting.' } },
  ])('refuses a foreground team when a member $label', async ({ member }) => {
    const result = await executeSpawnAgent(
      { parallel: true, agents: [{ role: 'explore', task: 'Review the team notes.' }, { role: 'coder', ...member }] },
      makeContext(new AbortController().signal),
    );

    expect(result).toMatchObject({ success: false, metadata: { code: 'HELPER_CANNOT_ASK_USER' } });
    expect(result.error).toContain('cannot ask them directly');
    expect(result.error).toContain('main chat now');
    expect(result.error).toContain('background helper whose question appears in "Waiting for you"');
    expect(result.error).toContain('ask after the helper reports');
    expect(harness.guardAcquireSlot).not.toHaveBeenCalled();
    expect(harness.guardRegister).not.toHaveBeenCalled();
    expect(harness.executorExecute).not.toHaveBeenCalled();
  });

  it('starts a foreground helper whose custom prompt rules out the question', async () => {
    const result = { success: true, output: 'Report complete.', iterations: 1, toolsUsed: [] };
    harness.executorExecute.mockResolvedValue(result);
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    harness.raceForegroundBlockingBudget.mockResolvedValue({ kind: 'result', result });
    harness.finalizeForegroundSpawnAgentWorktree.mockResolvedValue({ finalized: true, worktreeNote: '' });

    const completed = await executeSpawnAgent(
      { task: 'Draft a two-line team notice.', customPrompt: 'Do not use the AskUserQuestion tool. Pick the tone yourself.', customTools: ['Read'] },
      makeContext(new AbortController().signal),
    );

    expect(completed.success).toBe(true);
    expect(harness.executorExecute).toHaveBeenCalledOnce();
    expect(harness.executorExecute.mock.calls[0]?.[0].config.availableTools).toEqual(['Read']);
  });

  it.each([
    "Don't ask me, just write it.",
    'Do not ask the user. Draft the notice.',
    'Never ask me. Decide the tone yourself.',
    '不要问我，直接写。',
    '不要向用户提一个问题，直接写通知。',
    '无需向我提出任何问题，直接写。',
    '给用户发一条通知：部署完成。',
    '不要向用户问一下通知要正式还是随意？',
    '给用户发：「部署完成。」需要归档吗？',
    '别给用户发：通知要正式还是随意？',
    '向用户提出一个建议。',
    '不要向用户提出以下问题，直接写通知。',
    '整理用户提出的问题。',
    '别问我语气，直接写。',
    '不用问我语气。',
    '无需问我语气。',
    '不问我，直接写通知。',
    '实现一个让我选择日期的控件。',
    '访问我的日历并整理。',
    '访问我之前打开的资料页。',
    '请问我为什么登录 401',
    '查登录接口的报错。请问我为什么登录 401。',
    '请问一下我为什么登录会 401。',
    '请问用户为什么登录返回 401。',
    '问我们的负责人是否已经发通知。',
    '询问我的同事是否已经发通知。',
    'Fix the question card layout.',
    'Update the AskUserQuestion input schema.',
    'Do not send a question card.',
    'Do not use the AskUserQuestion tool. Pick the tone yourself.',
    "Don't call the ask_user_question tool; decide the tone yourself.",
    '不要用 AskUserQuestion，直接写。',
    '不需要用 AskUserQuestion，直接写。',
    'No need to ask me; pick the tone yourself.',
    "You don't need to use the AskUserQuestion tool.",
    'Explain how the AskUserQuestion tool works.',
    'Fix the AskUserQuestion tool: it drops the header.',
    '测试子代理调用 AskUserQuestion 的行为。',
  ])('starts a foreground helper when the task does not request a question: %s', async (task) => {
    const result = { success: true, output: 'Report complete.', iterations: 1, toolsUsed: [] };
    harness.executorExecute.mockResolvedValue(result);
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    harness.raceForegroundBlockingBudget.mockResolvedValue({ kind: 'result', result });
    harness.finalizeForegroundSpawnAgentWorktree.mockResolvedValue({ finalized: true, worktreeNote: '' });

    const completed = await executeSpawnAgent(
      { task, customPrompt: 'Draft a notice.' },
      makeContext(new AbortController().signal),
    );

    expect(completed.success).toBe(true);
    expect(harness.executorExecute).toHaveBeenCalledOnce();
    expect(harness.executorExecute.mock.calls[0]?.[0].config.systemPrompt).toContain(
      'end your report with one plain line stating the question they still need to answer',
    );
  });

  it.each([
    'Ask me about the tone and then draft a notice.',
    '给用户发一条消息：「明天团队聚餐。你能参加吗？」',
  ])('adds the question capability to a background helper with custom tools: %s', async (task) => {
    harness.executorExecute.mockResolvedValue({ success: true, output: 'Report complete.', iterations: 1 });
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });

    const result = await executeSpawnAgent(
      {
        task,
        customPrompt: 'Draft a notice.',
        customTools: ['Read'],
        waitForCompletion: false,
      },
      makeContext(new AbortController().signal),
    );

    expect(result.success).toBe(true);
    expect(harness.executorExecute.mock.calls[0]?.[0].config.availableTools).toEqual(['Read', 'AskUserQuestion']);
    expect(harness.executorExecute.mock.calls[0]?.[0].config.systemPrompt).toBe('Draft a notice.');
  });

  it('starts a background helper that lists the question tool and names it in the task', async () => {
    harness.executorExecute.mockResolvedValue({ success: true, output: 'Report complete.', iterations: 1 });
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });

    const result = await executeSpawnAgent(
      {
        task: 'Use the AskUserQuestion tool to confirm the tone, then draft.',
        customPrompt: 'You MUST use the AskUserQuestion tool before drafting.',
        customTools: ['Read', 'AskUserQuestion'],
        waitForCompletion: false,
      },
      makeContext(new AbortController().signal),
    );

    expect(result.success).toBe(true);
    expect(harness.executorExecute.mock.calls[0]?.[0].config.availableTools).toEqual(['Read', 'AskUserQuestion']);
  });

  it('preserves the foreground tool result wrapper', async () => {
    const result = { success: true, output: '统计完成。', iterations: 1, toolsUsed: ['Read'] };
    harness.executorExecute.mockResolvedValue(result);
    harness.guardAcquireSlot.mockResolvedValue({ release: vi.fn() });
    harness.raceForegroundBlockingBudget.mockResolvedValue({ kind: 'result', result });
    harness.finalizeForegroundSpawnAgentWorktree.mockResolvedValue({ finalized: true, worktreeNote: '' });

    const completed = await executeSpawnAgent(
      { task: '文档主题统计', customPrompt: '核对文档主题', name: 'Explorer' },
      makeContext(new AbortController().signal),
    );
    expect(completed.output).toContain('Agent [Explorer] completed task:');
    expect(completed.output).toContain('Tools used: Read');
  });
});
