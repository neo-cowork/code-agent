// ============================================================================
// SpawnAgent / AgentSpawn (native ToolModule) Tests — Wave 3 multiagent
//
// Protocol shell + native service dispatch，单测覆盖：
// - schema 字段对齐（spawn_agent 与 AgentSpawn 共享 inputSchema）
// - 五链 gate（INVALID_ARGS / PERMISSION_DENIED / ABORTED / NOT_INITIALIZED）
// - 透传 args + 显式 execution context + 复制 success/error
// - onProgress 事件
// 完整 spawn 业务逻辑（worktree / parallel / fork cache 等）由
// tests/unit/agent/spawnGuard*.test.ts 等覆盖。
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolContext, CanUseToolFn, Logger } from '../../../../../src/host/protocol/tools';

const { executeSpawnAgentMock } = vi.hoisted(() => ({
  executeSpawnAgentMock: vi.fn(),
}));

vi.mock('../../../../../src/host/agent/multiagentTools/spawnAgent', () => ({
  executeSpawnAgent: executeSpawnAgentMock,
}));

import {
  spawnAgentModule,
  agentSpawnModule,
} from '../../../../../src/host/tools/modules/multiagent/spawnAgent';
import { executeTaskStatus } from '../../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { formatSystemReminderForCompletions } from '../../../../../src/host/agent/subagentCompletionNotification';
import { getBackgroundSubagentRegistry } from '../../../../../src/host/agent/backgroundSubagentRegistry';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'sess',
    workingDir: '/tmp/test',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    modelConfig: { provider: 'kimi', model: 'kimi-k2.5' },
    resolver: { getDefinition: vi.fn() },
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'no' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('spawn_agent / AgentSpawn schemas', () => {
  it('两 module 共享 inputSchema 但 description 不同', () => {
    expect(spawnAgentModule.schema.name).toBe('spawn_agent');
    expect(agentSpawnModule.schema.name).toBe('AgentSpawn');
    expect(spawnAgentModule.schema.inputSchema).toEqual(agentSpawnModule.schema.inputSchema);
    expect(spawnAgentModule.schema.description).not.toBe(agentSpawnModule.schema.description);
    expect(agentSpawnModule.schema.description).toContain('Advanced agent creation');
  });

  it('description 明确嵌套路由、并行路由和不派 agent 的边界', () => {
    expect(spawnAgentModule.schema.description).toContain('tree-shaped');
    expect(spawnAgentModule.schema.description).toContain('nested spawn');
    expect(spawnAgentModule.schema.description).toContain('parallel multi-agent');
    expect(spawnAgentModule.schema.description).toContain('single fact lookup');
    expect(spawnAgentModule.schema.description).toContain('known file location');
    expect(spawnAgentModule.schema.description).toContain('context offload');
    expect(spawnAgentModule.schema.description).toContain('2-3 layers');
  });

  it('inputSchema 含 role/task/engine/agents/parallel/forkContext/isolation/ownedPaths/foregroundBlockingBudgetMs', () => {
    const props = spawnAgentModule.schema.inputSchema.properties as Record<string, unknown>;
    expect(props).toHaveProperty('role');
    expect(props).toHaveProperty('engine');
    expect(props).toHaveProperty('task');
    expect(props).toHaveProperty('agents');
    expect(props).toHaveProperty('parallel');
    expect(props).toHaveProperty('forkContext');
    expect(props).toHaveProperty('isolation');
    expect(props).toHaveProperty('ownedPaths');
    expect(props).toHaveProperty('foregroundBlockingBudgetMs');
    const agents = props.agents as { items: { properties: Record<string, unknown> } };
    expect(agents.items.properties).toHaveProperty('ownedPaths');
    expect(spawnAgentModule.schema.description).toContain('first-write-wins');
  });

  it('permissionLevel = execute', () => {
    expect(spawnAgentModule.schema.permissionLevel).toBe('execute');
    expect(agentSpawnModule.schema.permissionLevel).toBe('execute');
  });
});

describe('spawn_agent five-link gates', () => {
  it('canUseTool 拒绝 → PERMISSION_DENIED', async () => {
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute({ role: 'coder', task: 't' }, makeCtx(), denyAll);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
  });

  it('已 abort → ABORTED', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 't' },
      makeCtx({ abortSignal: ctrl.signal }),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ABORTED');
  });

  it('opaque service handle: 缺 ctx.modelConfig → NOT_INITIALIZED', async () => {
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 't' },
      makeCtx({ modelConfig: undefined }),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('NOT_INITIALIZED');
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
  });

  // N-CAP-NOTICE-LEAK：派发入口输入校验。空/缺 task 的后台 spawn 修复前会先
  // 注册一个注定失败的占位子 agent（真机：模型把注入块当任务派「跳过占位」，
  // 占位子代理失败、主会话整轮失败）；agents 数组缺 task 会在 service 层炸裸
  // TypeError。入口提前返回可读 INVALID_ARGS，模型立刻能自我纠正。
  it('run_in_background + 空 task → 入口 INVALID_ARGS，不注册占位后台子代理', async () => {
    const before = getBackgroundSubagentRegistry().list().length;
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', run_in_background: true },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('task');
    }
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
    expect(getBackgroundSubagentRegistry().list().length).toBe(before);
  });

  it('task 为空白字符串 → 同样 INVALID_ARGS（空白不当作有效任务）', async () => {
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: '   ', run_in_background: true },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
  });

  it('parallel agents 缺 task → 入口 INVALID_ARGS，可读错误指明是第几项', async () => {
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { parallel: true, agents: [{ role: 'coder', task: 'ok' }, { role: 'explorer' }] },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('agents[1].task');
    }
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
  });

  it('parallel agents 缺 role → 入口 INVALID_ARGS', async () => {
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { parallel: true, agents: [{ task: '做点什么' }] },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('agents[0].role');
    }
    expect(executeSpawnAgentMock).not.toHaveBeenCalled();
  });

  it('合法后台 spawn 不受入口校验影响：照常注册后台子代理', async () => {
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'bg done' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'background work', run_in_background: true },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(true);
    await vi.waitFor(() => {
      expect(executeSpawnAgentMock).toHaveBeenCalled();
    });
  });
});

describe('spawn_agent dispatch to protocol-native service', () => {
  it('happy path 透传 args + 桥接 ctx + adapt 结果', async () => {
    executeSpawnAgentMock.mockResolvedValue({
      success: true,
      output: 'spawned',
      metadata: { agentId: 'a1' },
    });
    const handler = await spawnAgentModule.createHandler();
    const onProgress = vi.fn();
    const result = await handler.execute(
      { role: 'coder', task: 'do thing' },
      makeCtx(),
      allowAll,
      onProgress,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toBe('spawned');
      expect(result.meta).toMatchObject({
        agentId: 'a1',
        action: 'spawn',
        status: 'completed',
        targets: ['coder'],
        counts: { agents: 1 },
        result: { agentId: 'a1' },
        artifact: expect.objectContaining({ kind: 'text', sourceTool: 'spawn_agent' }),
      });
    }
    expect(executeSpawnAgentMock).toHaveBeenCalledWith(
      { role: 'coder', task: 'do thing' },
      expect.objectContaining({
        sessionId: 'sess',
        cwd: '/tmp/test',
        modelConfig: { provider: 'kimi', model: 'kimi-k2.5' },
        resolver: expect.any(Object),
        permission: expect.any(Object),
      }),
    );
    expect(onProgress).toHaveBeenCalledWith({ stage: 'starting', detail: 'spawn_agent' });
    expect(onProgress).toHaveBeenCalledWith({ stage: 'completing', percent: 100 });
  });

  it('stores the report only once while preserving artifact identity', async () => {
    const marker = 'A tested recovery plan is missing.';
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: marker });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute({ role: 'explore', task: 'Review risks' }, makeCtx(), allowAll);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.stringify(result).split(marker)).toHaveLength(2);
    expect(result.meta?.artifact).toMatchObject({
      artifactId: expect.any(String), name: 'spawn_agent result', contentLength: marker.length,
    });
  });

  it('stores the foreground budget hand-off output once', async () => {
    const marker = 'Agent [Explorer] exceeded foreground budget and continues in background:';
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: `${marker}\n- foreground_budget_ms=1000` });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute({ role: 'explore', task: 'Review risks' }, makeCtx(), allowAll);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.stringify(result).split(marker)).toHaveLength(2);
    expect(result.meta?.artifacts).toBeUndefined();
  });

  it('normalizes public role aliases before dispatching to native spawn', async () => {
    executeSpawnAgentMock.mockResolvedValue({
      success: true,
      output: 'spawned',
      metadata: { agentId: 'a2' },
    });
    const handler = await agentSpawnModule.createHandler();
    const result = await handler.execute(
      { role: 'explorer', task: 'inspect', agents: [{ role: 'planner', task: 'plan' }] },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    expect(executeSpawnAgentMock).toHaveBeenCalledWith(
      { role: 'explore', task: 'inspect', agents: [{ role: 'plan', task: 'plan' }] },
      expect.objectContaining({ cwd: '/tmp/test' }),
    );
    if (result.ok) {
      expect(result.meta).toMatchObject({
        targets: ['explore', 'plan'],
      });
    }
  });

  it('service failure → ok=false + error 透传', async () => {
    executeSpawnAgentMock.mockResolvedValue({ success: false, error: 'capacity exceeded' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 't' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('capacity exceeded');
  });

  it('AgentSpawn 入口同样透传到 executeSpawnAgent', async () => {
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'parallel done' });
    const handler = await agentSpawnModule.createHandler();
    const result = await handler.execute(
      { parallel: true, agents: [{ role: 'explorer', task: 'a' }] },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(true);
    expect(executeSpawnAgentMock).toHaveBeenCalled();
  });

  it.each([
    { name: 'helper-runner', label: '后台任务' },
    { name: 'helper-count-copy', label: '后台任务' },
    { name: ' 文档主题整理 ', label: '文档主题整理' },
    { name: undefined, label: 'Read seven documents and count them by topic' },
    { name: '   ', label: 'Read seven documents and count them by topic' },
  ])('run_in_background completion notice row uses $label (name=$name)', async ({ name, label }) => {
    const sessionId = `completion-label-${String(name)}`;
    const registry = getBackgroundSubagentRegistry();
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'Counted seven documents' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'explore', name, task: ' Read seven documents and count them by topic ', run_in_background: true },
      makeCtx({ sessionId, suppressBackgroundSubagentIdleWake: true }),
      allowAll,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const agentId = result.meta?.agentId as string;
    await vi.waitFor(() => expect(registry.getStatus(agentId)?.status).toBe('completed'));
    const records = registry.drainCompletionNotifications({ sessionId });
    expect(records).toHaveLength(1);
    expect(records[0].title).toBe(label);
    expect(records[0].kind).toBe('internal');
    expect(formatSystemReminderForCompletions(records)).toContain(`- ${label}: completed`);
  });

  it('run_in_background receipt title truncates at a word boundary, not mid-word', async () => {
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'done' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'Read seven documents and count them by topic carefully', run_in_background: true },
      makeCtx({ sessionId: 'background-title-boundary-session' }),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 旧实现 slice(0, 29) 会得到「…and coun…」半词；整词截断必须落在完整词上。
    expect(result.output).toContain('已在后台开始处理「Read seven documents and count…」');
    expect(result.output).not.toContain('coun…」');
    expect(result.output).not.toContain('count t…');
  });

  it('run_in_background uses a child-owned abort signal', async () => {
    const parent = new AbortController();
    let childSignal: AbortSignal | undefined;
    executeSpawnAgentMock.mockImplementation(async (_args, executionContext) => {
      childSignal = executionContext.abortSignal;
      return { success: true, output: 'background done' };
    });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'background', run_in_background: true },
      makeCtx({ abortSignal: parent.signal }),
      allowAll,
    );

    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    expect(childSignal).not.toBe(parent.signal);
    parent.abort('parent-finished');
    expect(childSignal?.aborted).toBe(false);
  });

  it('run_in_background receipt is user-facing and task_status lists the running sub-agent', async () => {
    const sessionId = 'background-status-running-session';
    const gate = deferred<{ success: true; output: string }>();
    executeSpawnAgentMock.mockReturnValue(gate.promise);
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: '整理三份会议笔记中的行动项', run_in_background: true },
      makeCtx({ sessionId }),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain('已在后台开始处理「整理三份会议笔记中的行动项」');
    expect(result.output).toContain('- Agent ID: ');
    expect(result.output).not.toContain('前台不阻塞');
    expect(result.output).not.toContain('查询状态');

    const agentId = result.meta?.agentId as string;
    await vi.waitFor(() => expect(getBackgroundSubagentRegistry().getStatus(agentId)?.status).toBe('running'));
    const status = await executeTaskStatus({}, makeCtx({ sessionId }), allowAll);
    expect(status).toEqual({
      ok: true,
      output: expect.stringMatching(new RegExp(`- coder ：进行中，已用时.*（Agent ID: ${agentId}）`)),
      meta: { sessionTask: { outcome: 'status', tasks: [] } },
    });

    gate.resolve({ success: true, output: '已列出行动项' });
    await vi.waitFor(() => expect(getBackgroundSubagentRegistry().getStatus(agentId)?.status).toBe('completed'));
  });

  it('task_status lists a completed spawn_agent sub-agent with its result', async () => {
    const sessionId = 'background-status-completed-session';
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: '行动项：确认负责人和截止时间' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: '完成会议笔记整理', run_in_background: true },
      makeCtx({ sessionId }),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const agentId = result.meta?.agentId as string;
    await vi.waitFor(() => expect(getBackgroundSubagentRegistry().getStatus(agentId)?.status).toBe('completed'));

    const status = await executeTaskStatus({}, makeCtx({ sessionId }), allowAll);
    expect(status).toEqual({
      ok: true,
      output: expect.stringContaining(`- coder ：已完成，已用时0 秒：行动项：确认负责人和截止时间`),
      meta: { sessionTask: { outcome: 'status', tasks: [] } },
    });
  });

  it('task_status scopes spawn_agent sub-agents to the current session and keeps empty sessions explicit', async () => {
    const sessionId = 'background-status-scope-source';
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'done' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: '仅属于源会话的后台任务', run_in_background: true },
      makeCtx({ sessionId }),
      allowAll,
    );
    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(getBackgroundSubagentRegistry().listBySession(sessionId)).toHaveLength(1));

    const otherSessionStatus = await executeTaskStatus(
      {},
      makeCtx({ sessionId: 'background-status-scope-other' }),
      allowAll,
    );
    expect(otherSessionStatus).toEqual({ ok: true, output: '当前会话还没有后台任务。' });

    const emptySessionStatus = await executeTaskStatus(
      {},
      makeCtx({ sessionId: 'background-status-empty-session' }),
      allowAll,
    );
    expect(emptySessionStatus).toEqual({ ok: true, output: '当前会话还没有后台任务。' });
  });

  it('run_in_background 标 executionTopology=async_agent（2026-07-13 拓扑激活批）', async () => {
    let topology: string | undefined = 'unset';
    executeSpawnAgentMock.mockImplementation(async (_args, executionContext) => {
      topology = executionContext.executionTopology;
      return { success: true, output: 'background done' };
    });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'background', run_in_background: true },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(topology).toBe('async_agent'));
  });

  it('run_in_background（显式后台）：service 层 metadata 里的 missingTools 随后台结果进入 registry，collect 时父模型可见（N-SUBAGENT-ZEROTOOLS 返修）', async () => {
    executeSpawnAgentMock.mockResolvedValue({
      success: true,
      output: 'Agent [coder] completed task: ...\n- Missing tools: mcp__gone__x（声明的工具未全部装配）',
      metadata: { agentId: 'bg-missing-tools-1', missingTools: ['mcp__gone__x'] },
    });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'bg work', run_in_background: true },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const agentId = result.meta?.agentId as string;
      await vi.waitFor(() => {
        expect(getBackgroundSubagentRegistry().getStatus(agentId)?.status).toBe('completed');
      });
      // 重投影后的 SubagentResult 必须带着缺失清单——完成通知与 collect_agent 都从这里取
      expect(getBackgroundSubagentRegistry().getStatus(agentId)?.result?.missingTools)
        .toEqual(['mcp__gone__x']);
    }
  });

  it('returns background images through collect_agent and automatic completion', async () => {
    const { executeCollectAgent } = await import('../../../../../src/host/tools/modules/multiagent/collectAgent');
    const ctx = makeCtx({ sessionId: 'chart-session' });
    const image = { path: '/tmp/test/chart.png', mimeType: 'image/png' };
    executeSpawnAgentMock.mockResolvedValue({
      success: true, output: 'Chart ready', metadata: { images: [image, { path: 'invalid' }] },
    });
    const handler = await spawnAgentModule.createHandler();
    const started = await handler.execute({ role: 'coder', task: 'Chart sales', run_in_background: true }, ctx, allowAll);
    if (!started.ok) throw new Error(started.error);
    const collected = await executeCollectAgent({ agentId: started.meta?.agentId }, ctx, allowAll);
    expect(collected.ok && collected.meta?.images).toEqual([image]);
    const records = getBackgroundSubagentRegistry().drainCompletionNotifications({ sessionId: ctx.sessionId });
    expect(records[0]).toMatchObject({ images: [image] });
  });

  it('run_in_background preserves usage and tool stats for the completion report', async () => {
    executeSpawnAgentMock.mockResolvedValue({
      success: true,
      output: 'bg done',
      metadata: { agentId: 'bg-cost-1', cost: 0.42, tokensUsed: 1234, toolsUsed: ['AskUserQuestion'], iterations: 2 },
    });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'bg work', run_in_background: true },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const agentId = result.meta?.agentId as string;
      await vi.waitFor(() => {
        expect(getBackgroundSubagentRegistry().getStatus(agentId)?.status).toBe('completed');
      });
      // 完成通知与 collect_agent 的「花了多少钱」都从这个重投影取
      expect(getBackgroundSubagentRegistry().getStatus(agentId)?.result)
        .toMatchObject({ cost: 0.42, tokensUsed: 1234, toolsUsed: ['AskUserQuestion'], iterations: 2 });
    }
  });

  it('前台 spawn 不标拓扑（缺省 main，行为不变）', async () => {
    executeSpawnAgentMock.mockResolvedValue({ success: true, output: 'done' });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      { role: 'coder', task: 'foreground' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    expect(executeSpawnAgentMock.mock.calls[0][1].executionTopology).toBeUndefined();
  });

  it('parallel team launch ignores run_in_background and blocks synchronously through executeSpawnAgent', async () => {
    const sessionId = 'parallel-team-sync-session';
    executeSpawnAgentMock.mockResolvedValue({
      success: true,
      output: 'Agent Results:\n[溯真] completed\n想法A\n\n---\n\n[青禾] completed\n想法B',
    });
    const handler = await spawnAgentModule.createHandler();
    const result = await handler.execute(
      {
        parallel: true,
        run_in_background: true,
        agents: [
          { role: '溯真', task: '提出点子 A' },
          { role: '青禾', task: '提出点子 B' },
        ],
      },
      makeCtx({ sessionId }),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('想法A');
      expect(result.output).toContain('想法B');
    }
    expect(executeSpawnAgentMock).toHaveBeenCalledTimes(1);
    expect(executeSpawnAgentMock.mock.calls[0][1].executionTopology).toBeUndefined();
    expect(getBackgroundSubagentRegistry().listBySession(sessionId)).toHaveLength(0);
  });
});
