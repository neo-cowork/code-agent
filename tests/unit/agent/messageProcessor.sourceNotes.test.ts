// 从读材料到收尾走一遍真实链路：真 ToolExecutionEngine、真 MessageProcessor，只有工具本体和快模型是桩。
// 证明两件事：模型读到的结果里带着算好的要点；写反了的成品收不了尾，改好以后能正常结束。
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { Message } from '../../../src/shared/contract';
import type { SkillToolBoundary } from '../../../src/shared/contract/agentSkill';

const quickTask = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask }));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessage: vi.fn(), addMessageToSession: vi.fn(async () => undefined) }),
  getLangfuseService: () => ({ startNestedSpan: vi.fn(), endSpan: vi.fn() }),
  getConfigService: vi.fn(), getAuthService: vi.fn(), getBudgetService: vi.fn(), BudgetAlertLevel: {},
}));
vi.mock('../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({ getRecentExternalChanges: vi.fn().mockReturnValue([]), markAsAgentModified: vi.fn() }),
}));
vi.mock('../../../src/host/services/git/gitStatusService', () => ({ getGitStatusService: () => ({ onPostToolUse: vi.fn() }) }));
vi.mock('../../../src/host/services/citation/citationService', () => ({
  getCitationService: () => ({ extractAndStore: vi.fn().mockReturnValue([]) }),
}));
vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({ getToolAnnotationsMap: () => new Map(), getToolDefinitions: () => [], parseMCPToolName: () => null }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), tool: vi.fn(), browser: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
}));

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';

const TRANSCRIPT = `试用讨论｜2026-12-11

[00:00:43] 方舟：那周三只给试用团队开，原来全员开放的安排取消。我周三发通知和反馈表。
[00:00:56] 周然：如果旧表还有失败，就保留旧入口，扩大试用先往后推。
[00:01:04] 林青：同意。
`;
const WEEKLY = '# 周报\n\n- 剩余 6 条待补测。\n- 灰度日期暂定 12 月 17 日，两个前置条件都满足后再发通知。\n';
const BUILTIN: SkillToolBoundary = { skillName: 'research-brief-and-split', source: 'builtin', allowedTools: ['Read', 'Write'] };

describe('source notes from the first read to the close', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'source-notes-runtime-'));
    await writeFile(join(dir, 'transcript.txt'), TRANSCRIPT);
    await writeFile(join(dir, 'weekly.md'), WEEKLY);
    quickTask.mockReset();
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  function start(boundary: SkillToolBoundary | undefined) {
    const execute = vi.fn(async (name: string, args: Record<string, unknown>) => {
      const file = join(dir, String(args.file_path));
      if (name === 'Read') return { success: true, output: await readFile(file, 'utf8') };
      await writeFile(file, String(args.content));
      return { success: true, output: 'ok', metadata: { filePath: file } };
    });
    const ctx = {
      sessionId: 's', runId: 'run-1', workingDirectory: dir,
      messages: [{ id: 'u', role: 'user', content: '根据 weekly.md 和 transcript.txt 写 brief.md', timestamp: Date.now() }] as Message[],
      artifact: ArtifactState.forTest(),
      modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
      contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
      MAX_CONSECUTIVE_TRUNCATIONS: 3,
      turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 'turn-1', currentIterationSpanId: 'i-1', toolsUsedInTurn: [], ...(boundary ? { skillToolBoundary: boundary } : {}) } as never),
      turnQualityState: {},
      control: ControlState.forTest({ runAbortController: new AbortController() } as never),
      stats: RunStatsState.forTest({ traceId: 'trace-1', totalToolCallCount: 1 } as never),
      nudgeManager: {
        runNudgeChecks: vi.fn(() => false), runOutputValidation: vi.fn(() => false), getModifiedFiles: vi.fn(() => new Set<string>()),
        getModifiedFilesSince: vi.fn(() => [] as string[]), trackModifiedFile: vi.fn(), checkProgressState: vi.fn(), checkPostForceExecute: vi.fn(),
      },
      antiPatternDetector: {
        markSemanticProgress: vi.fn(), trackToolFailure: vi.fn(), clearToolFailure: vi.fn(), trackDuplicateCall: vi.fn(), trackFileReread: vi.fn(),
        trackToolExecution: vi.fn(), trackReadOnlyShellCommand: vi.fn(), isReadOnlyShellCommand: vi.fn().mockReturnValue(false),
        preflightReadOnlyToolExecution: vi.fn().mockReturnValue(null), preflightReadOnlyShellCommand: vi.fn().mockReturnValue(null), generateHardLimitError: vi.fn(),
      },
      circuitBreaker: { recordFailure: vi.fn().mockReturnValue(false), recordSuccess: vi.fn(), generateWarningMessage: vi.fn(), generateUserErrorMessage: vi.fn() },
      goalTracker: { recordAction: vi.fn() },
      turnTrace: { setTurn: vi.fn(), record: vi.fn(), flush: vi.fn(), getEvents: vi.fn().mockReturnValue([]) },
      onEvent: vi.fn(),
      telemetryAdapter: { onTurnStart: vi.fn(), onModelCall: vi.fn(), onToolCallStart: vi.fn(), onToolCallEnd: vi.fn(), onTurnEnd: vi.fn() },
      toolExecutor: { execute }, enableHooks: false, enableDeliveryCritic: false, maxToolCallRetries: 0,
    };
    const injected: Array<[string, string | undefined]> = [];
    const assembly = {
      generateId: vi.fn(() => `m-${ctx.messages.length + 1}`),
      addAndPersistMessage: vi.fn(async (message: Message) => { ctx.messages.push(message); }),
      injectSystemMessage: vi.fn((text: string, tag?: string) => {
        injected.push([text, tag]);
        ctx.messages.push({ id: `m-${ctx.messages.length + 1}`, role: 'system', content: text, timestamp: Date.now() });
      }),
      pushPersistentSystemContext: vi.fn(), stripInternalFormatMimicry: vi.fn((value: string) => value), flushHookMessageBuffer: vi.fn(),
      updateContextHealth: vi.fn(), checkAndAutoCompress: vi.fn(), maybeInjectThinking: vi.fn(), getCurrentAttachments: vi.fn(() => []),
      formatArtifactRepairToolResultContent: vi.fn((_result: unknown, output: string) => output),
    };
    const finalizer = { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn(), autoAdvanceTodos: vi.fn() };
    const engine = new ToolExecutionEngine(ctx as unknown as RuntimeContext);
    engine.setModules(assembly as never, finalizer as never, { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never);
    const processor = new MessageProcessor(
      ctx as unknown as RuntimeContext, assembly as unknown as ContextAssembly, finalizer as unknown as RunFinalizer, engine,
    );
    let step = 0;
    return {
      injected,
      async use(name: string, args: Record<string, unknown>): Promise<string> {
        step += 1;
        const id = `call-${step}`;
        await processor.handleToolResponse({
          type: 'tool_use', content: '', toolCalls: [{ id, name, arguments: args }], runtimeDiagnostics: { visibleToolNames: ['Read', 'Write'] },
        } as unknown as ModelResponse, false, step, { endSpan: vi.fn() } as never);
        return ctx.messages.flatMap((message) => message.toolResults ?? []).find((result) => result.toolCallId === id)?.output ?? '';
      },
      reply: (content: string) => processor.handleTextResponse(
        { type: 'text', content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } } as unknown as ModelResponse,
        false, step + 1, false, { endSpan: vi.fn(), endTrace: vi.fn() } as never,
      ),
    };
  }

  it('hands the model the source text followed by the notes, and pairs up two sources on the second read', async () => {
    const run = start(BUILTIN);
    const first = await run.use('Read', { file_path: 'transcript.txt' });
    expect(first).toContain(TRANSCRIPT.trim());
    expect(first.indexOf('<source-notes>')).toBeGreaterThan(first.indexOf('林青：同意'));
    expect(first).toContain('transcript.txt:5 林青 [00:01:04] 说的“同意”接的是上一句，周然 [00:00:56]');
    expect(first).toMatch(/<\/source-notes>\n\n<document-evidence>[^\n]*<\/document-evidence>$/);
    expect(first).not.toContain('weekly.md');

    const second = await run.use('Read', { file_path: 'weekly.md' });
    expect(second).toContain('weekly.md:4 “两个前置条件都满足后再发通知”');
    expect(second).toContain('和 transcript.txt 第 3 行“我周三发通知和反馈表”都说到“通知”，材料没说是不是同一件事');
  });

  it('adds nothing in an ordinary chat, for a user-installed skill, or to a file this run wrote', async () => {
    expect(await start(undefined).use('Read', { file_path: 'transcript.txt' })).not.toContain('<source-notes>');
    expect(await start({ ...BUILTIN, source: 'user' }).use('Read', { file_path: 'transcript.txt' })).not.toContain('<source-notes>');
    const run = start(BUILTIN);
    await run.use('Write', { file_path: 'brief.md', content: '剩余 6 条待补测。\n第二行：剩余 2 条待补测。\n' });
    expect(await run.use('Read', { file_path: 'brief.md' })).not.toContain('<source-notes>');
  });

  // 命令和子任务写的文件，这一轮的工具记录里没有“写”，只能看时间。
  it('adds nothing to a file that appeared or changed after the request, and does not pair it with the material', async () => {
    const run = start(BUILTIN);
    expect(await run.use('Read', { file_path: 'weekly.md' })).toContain('<source-notes>');
    await writeFile(join(dir, 'outline.md'), TRANSCRIPT);
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, 'outline.md'), later, later);
    expect(await run.use('Read', { file_path: 'outline.md' })).not.toContain('<source-notes>');
    expect(await run.use('Read', { file_path: 'transcript.txt' })).not.toContain('outline.md');
    await utimes(join(dir, 'weekly.md'), later, later);
    expect(await run.use('Read', { file_path: 'weekly.md' })).not.toContain('<source-notes>');
  });

  it('does not let a contradiction close the run, then closes once the file is corrected', async () => {
    quickTask.mockImplementation(async (prompt: string) => {
      const wrong = /^(F\d+): .*失败.*$/m.exec(prompt);
      return { success: true, content: prompt.includes('说其中哪一件已经失败') && wrong ? `${wrong[1]} | 失败 | 甲` : '无' };
    });
    const run = start(BUILTIN);
    await run.use('Read', { file_path: 'weekly.md' });
    await run.use('Write', { file_path: 'brief.md', content: '# 简报\n\n6 条导入测试失败，先查原因。\n' });
    expect(await run.reply('已生成 `brief.md`。')).toBe('continue');
    expect(run.injected).toEqual([[expect.stringContaining('6 条导入测试失败，先查原因。'), 'source-fact-check']]);

    await run.use('Write', { file_path: 'brief.md', content: '# 简报\n\n6 条导入测试还没测，先把它测完。\n' });
    expect(await run.reply('已生成 `brief.md`。')).toBe('break');
    expect(run.injected).toHaveLength(1);
  });

  it('sends an unchanged line back once, and stops after two rounds however the line is reworded', async () => {
    quickTask.mockImplementation(async (prompt: string) => {
      const wrong = /^(F\d+): .*失败.*$/m.exec(prompt);
      return { success: true, content: prompt.includes('说其中哪一件已经失败') && wrong ? `${wrong[1]} | 失败 | 甲` : '无' };
    });
    const unchanged = start(BUILTIN);
    await unchanged.use('Read', { file_path: 'weekly.md' });
    await unchanged.use('Write', { file_path: 'brief.md', content: '# 简报\n\n6 条导入测试失败，先查原因。\n' });
    expect([await unchanged.reply('已生成 `brief.md`。'), await unchanged.reply('已生成 `brief.md`。')]).toEqual(['continue', 'break']);
    expect(unchanged.injected).toHaveLength(1);

    const reworded = start(BUILTIN);
    await reworded.use('Read', { file_path: 'weekly.md' });
    const closes = [];
    for (const line of ['6 条导入测试失败，先查原因。', '6 条导入测试失败了，要查。', '导入测试有 6 条失败。']) {
      await reworded.use('Write', { file_path: 'brief.md', content: `# 简报\n\n${line}\n` });
      closes.push(await reworded.reply('已生成 `brief.md`。'));
    }
    expect(closes).toEqual(['continue', 'continue', 'break']);
    expect(reworded.injected).toHaveLength(2);
  });
});
