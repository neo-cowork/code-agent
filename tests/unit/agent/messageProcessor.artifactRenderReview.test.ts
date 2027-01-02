// ============================================================================
// MessageProcessor 接入点：docx 视觉审查补轮
// 声称已交付且文件在盘上，但渲染审查指出溢出 → continue 回喂。
// 反向变异：把 applyDeliverableCloseGates 里的视觉审查调用摘掉，本文件必须红。
// ============================================================================

import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { writeOverflowDocx } from './runtime/artifactRenderReview.fixtures';

const sessionManagerState = vi.hoisted(() => ({
  addMessage: vi.fn(),
  addMessageToSession: vi.fn(),
}));

const visionMock = vi.hoisted(() => ({
  analyzeImageWithVision: vi.fn(async () => JSON.stringify({
    passed: false,
    issues: [{ kind: 'overflow', description: '右侧表格被裁切，最后一列看不见', severity: 'high' }],
  })),
}));

const rasterMock = vi.hoisted(() => ({
  isLibreOfficeAvailable: vi.fn(() => true),
  convertOfficeToPdf: vi.fn(async (input: string) => input.replace(/\.docx$/i, '.pdf')),
  rasterizePdfToImages: vi.fn(async (_pdf: string, outputDir: string) => {
    const page = path.join(outputDir, 'overflow-1.jpg');
    writeFileSync(page, 'img');
    return [page];
  }),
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

vi.mock('../../../src/host/services/desktop/visionAnalysisService', () => visionMock);

vi.mock('../../../src/host/tools/media/officeRaster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/tools/media/officeRaster')>();
  return { ...actual, ...rasterMock };
});

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';

type DeepPartial<T> = T extends (infer U)[]
  ? DeepPartial<U>[]
  : T extends object
    ? { -readonly [P in keyof T]?: DeepPartial<T[P]> }
    : T;

const workRoot = path.join(os.tmpdir(), `mp-artifact-render-${process.pid}-${Date.now()}`);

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

function buildCtx(filePath: string) {
  return {
    sessionId: 'runtime-session-1',
    workingDirectory: workRoot,
    artifact: ArtifactState.forTest(),
    messages: [
      { id: 'user-1', role: 'user', content: '做一份报告', timestamp: Date.now() },
      {
        id: 'wrote-1', role: 'assistant', content: '', timestamp: Date.now() + 1,
        toolCalls: [{ id: 'write-1', name: 'Write', arguments: { file_path: filePath } }],
        toolResults: [{ toolCallId: 'write-1', success: true, output: 'ok', metadata: { outputPath: filePath } }],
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
  };
}

describe('MessageProcessor artifact render review hook', () => {
  beforeEach(() => {
    sessionManagerState.addMessage.mockReset();
    sessionManagerState.addMessageToSession.mockReset();
    sessionManagerState.addMessageToSession.mockResolvedValue(undefined);
    mkdirSync(workRoot, { recursive: true });
    visionMock.analyzeImageWithVision.mockClear();
  });

  afterEach(() => {
    if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
  });

  it('overflow docx on disk is intercepted: repair round, not persisted', async () => {
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    const ctx = buildCtx(filePath);
    const contextAssembly = {
      stripInternalFormatMimicry: vi.fn((content: string) => content),
      generateId: vi.fn().mockReturnValue('assistant-message-1'),
      addAndPersistMessage: vi.fn(async () => undefined),
      injectSystemMessage: vi.fn(),
      updateContextHealth: vi.fn(),
    };
    const processor = createProcessor(
      ctx as DeepPartial<RuntimeContext>,
      contextAssembly as Partial<ContextAssembly>,
      { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() },
    );

    const action = await processor.handleTextResponse(
      { type: 'text', content: '已生成 `overflow.docx`，请查收。', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 8 } },
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );

    expect(action).toBe('continue');
    expect(processor.guardStateForTest.artifactRenderRepairCount).toBe(1);
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('<artifact-render-review>'),
      'artifact-render-review',
    );
    expect(contextAssembly.injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('右侧表格被裁切'),
      'artifact-render-review',
    );
    expect(contextAssembly.addAndPersistMessage).not.toHaveBeenCalled();
    expect(ctx.artifact.renderReview?.status).toBe('failed');
  });

  // 退回要求要排在历史末尾，模型才会先改文件；通过以后撤下，不影响同一轮里后面的步骤。
  it('the review findings stay at the end of the request until the next review passes', async () => {
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    const ctx = buildCtx(filePath);
    const contextAssembly = {
      stripInternalFormatMimicry: vi.fn((content: string) => content),
      generateId: vi.fn().mockReturnValue('assistant-message-1'),
      addAndPersistMessage: vi.fn(async () => undefined),
      injectSystemMessage: vi.fn(),
      updateContextHealth: vi.fn(),
    };
    const processor = createProcessor(
      ctx as DeepPartial<RuntimeContext>,
      contextAssembly as Partial<ContextAssembly>,
      { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() },
    );
    const close = () => processor.handleTextResponse(
      { type: 'text', content: '已生成 `overflow.docx`，请查收。', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 8 } },
      false, 2, false, { endSpan: vi.fn() },
    );

    expect(await close()).toBe('continue');
    const [reminder, ...others] = ctx.turn.advisoryTailBlocks;
    expect(others).toEqual([]);
    expect(reminder).toContain('<artifact-render-review>');
    expect(reminder).toContain('右侧表格被裁切');
    expect(reminder).toContain('文件还没改就先动手改');
    // 真跑 zh/r20-ppt：文件改了，最后的回复却只写“已修复，第 3 页标题缩短为……”。被撤下的那次回复用户没有看到。
    expect(reminder).toContain('重新写完整的交付说明');

    visionMock.analyzeImageWithVision.mockResolvedValueOnce('{"passed": true, "issues": []}');
    await close();
    expect(ctx.artifact.renderReview?.status).toBe('passed');
    expect(ctx.turn.advisoryTailBlocks).toEqual([]);
  });

  // 真跑 zh/r23-xlsx-3：第一次改列宽就修好了，可退回要求还原样挂在每次请求末尾，模型又改了 5 次同一列。
  it('once the file is saved again the reminder stops repeating the old findings and asks for the closing reply', async () => {
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    const ctx = buildCtx(filePath);
    const processor = createProcessor(
      ctx as DeepPartial<RuntimeContext>,
      {
        stripInternalFormatMimicry: vi.fn((content: string) => content),
        generateId: vi.fn().mockReturnValue('assistant-message-1'),
        addAndPersistMessage: vi.fn(async () => undefined),
        injectSystemMessage: vi.fn(),
        updateContextHealth: vi.fn(),
      } as Partial<ContextAssembly>,
      { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() },
    );
    expect(await processor.handleTextResponse(
      { type: 'text', content: '已生成 `overflow.docx`，请查收。', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 8 } },
      false, 2, false, { endSpan: vi.fn() },
    )).toBe('continue');
    expect(ctx.turn.advisoryTailBlocks[0]).toContain('右侧表格被裁切');

    // 只写了修复脚本，成品还没动：要求照旧。
    writeFileSync(path.join(workRoot, 'fix.py'), 'print(1)\n');
    expect(ctx.turn.advisoryTailBlocks[0]).toContain('右侧表格被裁切');

    const later = new Date(Date.now() + 5_000);
    utimesSync(filePath, later, later);
    const [reminder, ...others] = ctx.turn.advisoryTailBlocks;
    expect(others).toEqual([]);
    expect(reminder).not.toContain('右侧表格被裁切');
    expect(reminder).toContain('`overflow.docx` 在那之后已经重新保存过');
    expect(reminder).toContain('重新写完整的交付说明');
    expect(reminder).toContain('还有没改的，先改完再收尾');
  });
});
