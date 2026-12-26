// ============================================================================
// MessageProcessor 交付物落盘核对（issue #1998）— 补轮闭环
// 声称交付且文件在 → 放行收尾（break）；声称交付但文件缺 → 回喂补一轮（continue），
// 预算（TURN_OUTCOME.MAX_DELIVERABLE_REPAIR_ROUNDS）用尽仍缺 → break 且 final 如实说明。
// ============================================================================

import PptxGenJS from 'pptxgenjs';
import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { desktopVerification } from '../../../src/shared/i18n/desktopVerification';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';

vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn(() => 'zh') }));

const sessionManagerState = vi.hoisted(() => ({
  addMessage: vi.fn(),
  addMessageToSession: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManagerState,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: {
    agent: vi.fn(),
    tool: vi.fn(),
    browser: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
}));

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';

// 见 messageProcessor.deliveryCritic.test.ts 同名类型的注释：局部 mock 需要深层可选。
type DeepPartial<T> = T extends (infer U)[]
  ? DeepPartial<U>[]
  : T extends object
    ? { -readonly [P in keyof T]?: DeepPartial<T[P]> }
    : T;

const workRoot = path.join(os.tmpdir(), `mp-deliverable-check-${process.pid}-${Date.now()}`);

function createProcessor(
  ctx: DeepPartial<RuntimeContext>,
  contextAssembly: Partial<ContextAssembly> = {},
  runFinalizer: Partial<RunFinalizer> = {},
  toolEngine: Partial<ToolExecutionEngine> = {},
): MessageProcessor {
  if (!ctx.turnQualityState) ctx.turnQualityState = {};
  return new MessageProcessor(
    ctx as RuntimeContext,
    contextAssembly as ContextAssembly,
    runFinalizer as RunFinalizer,
    toolEngine as ToolExecutionEngine,
  );
}

function buildCtx(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'runtime-session-1',
    workingDirectory: workRoot,
    artifact: ArtifactState.forTest(),
    // 带一条成功的 Write 调用：推断声称只在本 run 有产出类工具活动时核对（纯问答不触发）。
    messages: [
      { id: 'user-1', role: 'user', content: '做一份周报页面', timestamp: Date.now() },
      {
        id: 'wrote-1', role: 'assistant', content: '', timestamp: Date.now() + 1,
        toolCalls: [{ id: 'write-1', name: 'Write', arguments: { file_path: 'out.html' } }],
        toolResults: [{ toolCallId: 'write-1', success: true, output: 'ok' }],
      },
    ],
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    hookManager: undefined,
    planningService: undefined,
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 'turn-1', currentIterationSpanId: 'iteration-1', researchModeActive: false, toolsUsedInTurn: [], isSimpleTaskMode: false } as never),
    turnQualityState: {},
    control: ControlState.forTest({ runAbortController: { signal: { aborted: false } } } as never),
    stats: RunStatsState.forTest({ totalToolCallCount: 1 } as never),
    enableDeliveryCritic: false,
    nudgeManager: {
      runNudgeChecks: vi.fn(() => false),
      runOutputValidation: vi.fn(() => false),
      getModifiedFiles: vi.fn(() => new Set<string>()),
      getModifiedFilesSince: vi.fn(() => [] as string[]),
    },
    onEvent: vi.fn(),
    telemetryAdapter: { onTurnEnd: vi.fn() },
    ...overrides,
  };
}

function buildContextAssembly(ctx: { messages: unknown[] }) {
  return {
    stripInternalFormatMimicry: vi.fn((content: string) => content),
    generateId: vi.fn().mockReturnValue('assistant-message-1'),
    addAndPersistMessage: vi.fn(async (message: unknown) => {
      ctx.messages.push(message);
    }),
    injectSystemMessage: vi.fn(),
    updateContextHealth: vi.fn(),
  };
}

function buildRunFinalizer() {
  return {
    emitTaskProgress: vi.fn(),
    emitTaskComplete: vi.fn(),
    tryParseTodosFromResponse: vi.fn(),
  };
}

function textResponse(content: string) {
  return {
    type: 'text' as const,
    content,
    finishReason: 'stop' as const,
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

describe('MessageProcessor deliverable disk check (#1998)', () => {
  beforeEach(() => {
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    sessionManagerState.addMessage.mockReset();
    sessionManagerState.addMessageToSession.mockReset();
    sessionManagerState.addMessageToSession.mockResolvedValue(undefined);
    mkdirSync(workRoot, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
  });

  it('claims delivered and file exists → break without any repair injection', async () => {
    const ctx = buildCtx();
    const report = path.join(workRoot, 'report.html');
    writeFileSync(report, '<html>周报</html>');
    // Pin the successful write after the request even on coarse filesystem clocks.
    const written = new Date(ctx.messages[1].timestamp);
    utimesSync(report, written, written);
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('已生成 `report.html`，请查收。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('break');
    expect(processor.guardStateForTest.deliverableRepairCount).toBe(0);
    expect(contextAssembly.injectSystemMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('<deliverable-disk-check>'),
      'deliverable-disk-check',
    );
    // PR#2079 Round 2 Nit：闸结果透传到 artifact 槽（checkedAtMs 属本 run），
    // turnOutcomeStamp 收尾复用同一份结论，不二次解析 office 交付物。
    const lastUserTimestamp = Math.max(...ctx.messages.filter((entry) => entry.role === 'user').map((entry) => entry.timestamp));
    const lastCheck = ctx.artifact.lastDeliverableCheck;
    expect(lastCheck).toBeDefined();
    expect(lastCheck?.checkedAtMs).toBeGreaterThanOrEqual(lastUserTimestamp);
    expect(lastCheck?.result.missing).toEqual([]);
    expect(lastCheck?.result.claims.map((claim) => claim.claimed)).toEqual(['report.html']);
  });

  it('claims delivered but file missing → feeds back one bounded repair round', async () => {
    const ctx = buildCtx();
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('已生成 `ghost.html`，请查收。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('continue');
    expect(processor.guardStateForTest.deliverableRepairCount).toBe(1);
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('<deliverable-disk-check>'),
      'deliverable-disk-check',
    );
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining(path.join(workRoot, 'ghost.html')),
      'deliverable-disk-check',
    );
    expect(ctx.onEvent).toHaveBeenCalledWith({
      type: 'message_delta',
      data: expect.objectContaining({ role: 'assistant', path: 'content', op: 'replace', text: '', turnId: 'turn-1' }),
    });
    // 补轮拦截发生在落库前：幻觉回复不进账本。
    expect(contextAssembly.addAndPersistMessage).not.toHaveBeenCalled();
  });

  it('requested file with only a generator script → feeds back one bounded repair round', async () => {
    const ctx = buildCtx({
      messages: [
        { id: 'user-1', role: 'user', content: '请生成一个 xlsx 文件', timestamp: Date.now() },
        {
          id: 'script-1', role: 'assistant', content: '', timestamp: Date.now() + 1,
          toolResults: [{
            toolCallId: 'write-script', success: true,
            metadata: { changedFiles: ['build_reporting.py'] },
          }],
        },
      ],
    });
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('已处理本轮请求。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('continue');
    expect(processor.guardStateForTest.deliverableRepairCount).toBe(1);
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('运行生成脚本或现在生成文件'),
      'deliverable-disk-check',
    );
  });

  it.each([
    '用表格输出一下 A 和 B 的对比',
    '帮我读这个文档生成摘要',
  ])('conversational request %j does not inject a repair round or an undelivered note', async (userContent) => {
    const ctx = buildCtx({
      messages: [
        { id: 'user-1', role: 'user', content: userContent, timestamp: Date.now() },
      ],
    });
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('已处理本轮请求。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('break');
    expect(processor.guardStateForTest.deliverableRepairCount).toBe(0);
    expect(contextAssembly.injectSystemMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('<deliverable-disk-check>'),
      'deliverable-disk-check',
    );
    const persisted = contextAssembly.addAndPersistMessage.mock.calls[0]?.[0] as { content: string } | undefined;
    expect(persisted?.content).toContain('已处理本轮请求。');
    expect(persisted?.content).not.toContain('本轮实际未交付');
    expect(ctx.artifact.lastDeliverableCheck?.result.missing).toEqual([]);
  });

  it('explains the remaining PPTX placeholder in English after one repair', async () => {
    vi.mocked(getHostUiLocale).mockReturnValue('en');
    const ctx = buildCtx();
    ctx.messages[0].content = 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx';
    const deck = new PptxGenJS();
    deck.addSlide().addText('[TODO]', { x: 1, y: 1, w: 8, h: 1 });
    await deck.writeFile({ fileName: path.join(workRoot, 'office-sales.pptx') });
    ctx.messages[1].toolCalls![0].arguments.file_path = 'office-sales.pptx';
    const assembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, assembly, buildRunFinalizer());
    const claim = 'I saved the finished sales summary. Saved to `office-sales.pptx`.';
    const close = (iteration: number) => processor.handleTextResponse(
      { ...textResponse(claim), contentParts: [{ type: 'text', text: claim }] },
      false, iteration, false, { endSpan: vi.fn() },
    );
    expect(await close(2)).toBe('continue');
    expect(assembly.addAndPersistMessage).not.toHaveBeenCalled();
    expect(await close(3)).toBe('break');
    expect(assembly.addAndPersistMessage).toHaveBeenCalledTimes(1);
    const reply = assembly.addAndPersistMessage.mock.calls[0][0] as { content: string };
    expect(reply.content).toMatch(/^Delivery is incomplete\./);
    expect(reply.content).toContain('office-sales.pptx');
    expect(reply.content).toContain('placeholder');
    expect(reply.content).toContain('slide 1');
    expect(reply.content).toContain('[TODO]');
    expect(reply.content).not.toMatch(/I saved|[一-龥]/);
    expect(reply).toMatchObject({ contentParts: [{ type: 'text', text: reply.content }] });
  });

  it('still missing after the repair budget → break and the final reply states what was not delivered', async () => {
    const ctx = buildCtx();
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());
    processor.guardStateForTest.deliverableRepairCount = 1;

    const action = await processor.handleTextResponse(
      { ...textResponse('已生成 `ghost.html`，请查收。'), contentParts: [{ type: 'text', text: '已生成 `ghost.html`，请查收。' }] },
      false,
      3,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('break');
    expect(contextAssembly.injectSystemMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('<deliverable-disk-check>'),
      'deliverable-disk-check',
    );
    const persisted = contextAssembly.addAndPersistMessage.mock.calls[0][0] as { content: string };
    expect(persisted.content).toContain('本轮实际未交付');
    expect(persisted.content).toContain('ghost.html');
    expect(persisted.content).not.toContain('已生成');
    expect(persisted).toMatchObject({ contentParts: [{ type: 'text', text: persisted.content }] });
  });

  it('an unconfirmed desktop change leaves the undelivered statement whole and drops the claim', async () => {
    const ctx = buildCtx();
    ctx.messages.push({
      id: 'clicked-1', role: 'assistant', content: '', timestamp: Date.now() + 2,
      toolCalls: [{ id: 'click-1', name: 'mcp__cua-driver__click', arguments: { pid: 101, window_id: 47 } }],
      toolResults: [{ toolCallId: 'click-1', success: true, output: 'Clicked' }],
    } as never);
    ctx.turn.claimDesktopLook();
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());
    processor.guardStateForTest.deliverableRepairCount = 1;

    const action = await processor.handleTextResponse(
      textResponse('标题已居中。\n已生成 `ghost.html`，请查收。'), false, 3, false, { endSpan: vi.fn() },
    );

    expect(action).toBe('break');
    const persisted = contextAssembly.addAndPersistMessage.mock.calls[0][0] as { content: string };
    expect(persisted).toMatchObject({ metadata: { desktopVerification: 'unverified' } });
    expect(persisted.content).toMatch(/^交付尚未完成。[\s\S]*本轮实际未交付：\n- ghost\.html/);
    expect(persisted.content.endsWith('\n\n' + desktopVerification.zh.explanation)).toBe(true);
    expect(persisted.content).not.toMatch(/标题已居中|已生成/);
  });

  it('declared deliverable (declare_deliverables this run) missing → same repair round', async () => {
    const artifact = ArtifactState.forTest();
    const ctx = buildCtx({ artifact });
    // 必须在 buildCtx 之后声明：user-1 的 timestamp 在 buildCtx 内取 Date.now()，防陈旧账本守卫要求 declaredAtMs 不早于它。
    artifact.declareDeliverables({ finalArtifacts: ['declared-missing.html'], declaredAtMs: Date.now() });
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('做完了，如上所述。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('continue');
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('declared-missing.html'),
      'deliverable-disk-check',
    );
  });

  it('references to the input materials directory (资料/) are not treated as deliverables', async () => {
    const ctx = buildCtx();
    const contextAssembly = buildContextAssembly(ctx);
    const processor = createProcessor(ctx as DeepPartial<RuntimeContext>, contextAssembly, buildRunFinalizer());

    const action = await processor.handleTextResponse(
      textResponse('已读取 资料/周报.md，总结如下。'),
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('break');
    expect(contextAssembly.injectSystemMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('<deliverable-disk-check>'),
      'deliverable-disk-check',
    );
  });
});
