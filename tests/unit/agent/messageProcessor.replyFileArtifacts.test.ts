// ============================================================================
// MessageProcessor 收尾：最终回复链接到的新文件挂到这条消息上
// （N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// 派出去的后台任务在别的记录里跑，文件路径只随结果摘要回到这条回复里（141 批后台唤醒轮：
// 「Excel 已经做好了，就在原来那个文件夹里：[11月流水.xlsx](/…/11月流水.xlsx)」）。
// 本轮工具结果没报过这个文件，右栏产物就列不出它。宿主在盘上核对过（存在、非空、不早于
// 用户那条请求）才挂 metadata.replyFileArtifacts；只是被文字提到、盘上没有或早于本轮的不挂。
// ============================================================================
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import type { Message } from '../../../src/shared/contract';

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessage: vi.fn(), addMessageToSession: vi.fn() }),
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

let workRoot: string;
let ledgerDir: string;
let turnStart: number;

const ORIGINAL_REQUEST = '放到后台帮我把 ~/work/tmp/rr141/记账/11月流水.csv 导出成一份 Excel 表格：一页按类别汇总金额，一页放明细，存到同一个文件夹。导完通知我一声。';
const WAKE = '后台任务 转把11 已完成，结果摘要：Excel 已经做好了，就在原来那个文件夹里：`{xlsx}`\n\n里面两页。没有成功时，只说哪一步没做成。';

function buildCtx(messages: Message[]) {
  return {
    sessionId: 'runtime-session-1',
    workingDirectory: workRoot,
    artifact: ArtifactState.forTest(),
    messages,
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

function buildContextAssembly(ctx: { messages: Message[] }) {
  return {
    stripInternalFormatMimicry: vi.fn((content: string) => content),
    generateId: vi.fn().mockReturnValue('assistant-message-1'),
    addAndPersistMessage: vi.fn(async (message: Message) => {
      ctx.messages.push(message);
    }),
    injectSystemMessage: vi.fn(),
    updateContextHealth: vi.fn(),
  };
}

function createProcessor(ctx: ReturnType<typeof buildCtx>, contextAssembly: ReturnType<typeof buildContextAssembly>): MessageProcessor {
  return new MessageProcessor(
    ctx as unknown as RuntimeContext,
    contextAssembly as unknown as ContextAssembly,
    { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() } as unknown as RunFinalizer,
    {} as ToolExecutionEngine,
  );
}

/** 后台任务在自己的记录里写了脚本；主会话这一轮的工具结果里没有那个 xlsx。 */
function scriptWrite(): Message {
  return {
    id: 'script-1', role: 'assistant', content: '', timestamp: turnStart + 1,
    toolCalls: [{ id: 'write-1', name: 'Write', arguments: { file_path: path.join(workRoot, 'make_xlsx.py') } }],
    toolResults: [{ toolCallId: 'write-1', success: true, output: 'ok', metadata: { outputPath: path.join(workRoot, 'make_xlsx.py') } }],
  };
}

function finalReply(): string {
  return `Excel 已经做好了，就在原来那个文件夹里：[11月流水.xlsx](${path.join(ledgerDir, '11月流水.xlsx')})，共两页。`;
}

/** 收尾最多两遍：第一遍若触发一轮补轮（continue），模型补完再收一次尾。 */
async function runTurn(messages: Message[], reply: string) {
  const ctx = buildCtx(messages);
  const contextAssembly = buildContextAssembly(ctx);
  const processor = createProcessor(ctx, contextAssembly);
  let action: string = 'continue';
  for (let pass = 0; pass < 2 && action === 'continue'; pass += 1) {
    action = await processor.handleTextResponse(
      { type: 'text', content: reply, finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 50 } },
      false,
      2,
      false,
      { endSpan: vi.fn() },
    );
  }
  const persisted = contextAssembly.addAndPersistMessage.mock.calls.map(([message]) => message as Message);
  return { action, persisted };
}

beforeEach(() => {
  turnStart = Date.now() - 60_000;
  workRoot = mkdtempSync(path.join(os.tmpdir(), 'mp-reply-files-ws-'));
  mkdirSync(workRoot, { recursive: true });
  ledgerDir = path.join(mkdtempSync(path.join(os.homedir(), '.neo-mp-reply-files-')), '记账');
  mkdirSync(ledgerDir, { recursive: true });
});

afterEach(() => {
  rmSync(workRoot, { recursive: true, force: true });
  rmSync(path.dirname(ledgerDir), { recursive: true, force: true });
});

describe('MessageProcessor final message carries the files its reply links to', () => {
  it('a fresh file outside the working directory that no tool reported → attached to the final message, no note', async () => {
    const xlsx = path.join(ledgerDir, '11月流水.xlsx');
    writeFileSync(xlsx, 'PK fake workbook');
    const wake: Message = { id: 'wake', role: 'user', isMeta: true, timestamp: turnStart + 3_600_000, content: WAKE.replace('{xlsx}', xlsx) };
    const { action, persisted } = await runTurn([
      { id: 'user-1', role: 'user', content: ORIGINAL_REQUEST, timestamp: turnStart },
      scriptWrite(),
      wake,
    ], finalReply());

    expect(action).toBe('break');
    expect(persisted).toHaveLength(1);
    expect(persisted[0].content).toBe(finalReply());
    expect(persisted[0].content).not.toContain('本轮实际未交付');
    expect(persisted[0].metadata?.replyFileArtifacts).toEqual([
      expect.objectContaining({ path: xlsx, role: 'deliverable', sizeBytes: 16 }),
    ]);
    expect(persisted[0].metadata?.replyFileArtifacts?.[0].sha256).toBeTruthy();
  });

  it('a file a tool result already reported is not attached twice', async () => {
    const xlsx = path.join(ledgerDir, '11月流水.xlsx');
    writeFileSync(xlsx, 'PK fake workbook');
    const bash: Message = {
      id: 'bash-1', role: 'assistant', content: '', timestamp: turnStart + 20_000,
      toolResults: [{
        toolCallId: 'bash-1', success: true, output: `saved: ${xlsx}`,
        metadata: { artifacts: [{ artifactId: 'a1', kind: 'spreadsheet', role: 'deliverable', sourceTool: 'Bash', path: xlsx }] },
      }],
    };
    const { persisted } = await runTurn([
      { id: 'user-1', role: 'user', content: ORIGINAL_REQUEST, timestamp: turnStart },
      bash,
    ], finalReply());
    expect(persisted[0].metadata?.replyFileArtifacts).toBeUndefined();
  });

  it('a reply link to a file from before the request is not attached, and the missing Excel is still named', async () => {
    const xlsx = path.join(ledgerDir, '11月流水.xlsx');
    writeFileSync(xlsx, 'stale');
    const earlier = new Date(turnStart - 3_600_000);
    utimesSync(xlsx, earlier, earlier);
    const { persisted } = await runTurn([
      { id: 'user-1', role: 'user', content: ORIGINAL_REQUEST, timestamp: turnStart },
      scriptWrite(),
    ], finalReply());
    expect(persisted[0].metadata?.replyFileArtifacts).toBeUndefined();
    expect(persisted[0].content).toContain('xlsx 文件没有生成');
  });

  it('a reply that only mentions a file that is not on disk attaches nothing', async () => {
    const { persisted } = await runTurn([
      { id: 'user-1', role: 'user', content: ORIGINAL_REQUEST, timestamp: turnStart },
    ], finalReply());
    expect(persisted[0].metadata?.replyFileArtifacts).toBeUndefined();
  });
});
