// ============================================================================
// N-FIX-OFFICE-PLACEHOLDER-EXHAUSTION-FALSE-COMPLETION
//
// Proves through production entry points (MessageProcessor.handleTextResponse ->
// RunFinalizer.emitTaskComplete / finalizeRun -> persistTaskManagerEvent):
//   1. Real PPTX with leftover [TODO] after the bounded repair round is used up
//      replaces the final reply with host copy (zh / en), stamps metadata.taskOutcome
//      as partial, persists and broadcasts session status 'error', and emits no
//      task_complete notification.
//   2. Fixed PPTX after the repair round completes normally with one task_complete
//      notification; failed replacement write still ends delivery_failure/write_failed.
//   3. Sibling Office formats (DOCX placeholder, XLSX placeholder, DOCX markdown_residue)
//      take the same error path; user-approved-write exemption and user-requested
//      placeholders keep today's behavior; forced-final passes stay untouched.
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import PptxGenJS from 'pptxgenjs';

const { mockGetApiKey, mockRecordUsage, mockCheckBudget, mockUiLanguage } = vi.hoisted(() => ({
  mockGetApiKey: vi.fn(() => 'mock-key'),
  mockRecordUsage: vi.fn(),
  mockCheckBudget: vi.fn(() => ({ alertLevel: 'none', usagePercentage: 0 })),
  mockUiLanguage: { current: 'zh' as 'zh' | 'en' },
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../../src/host/services', async (original) => ({
  ...await original<typeof import('../../../../src/host/services')>(),
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: mockGetApiKey,
    getSettings: () => ({ ui: { language: mockUiLanguage.current } }),
  }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({ startGenerationInSpan: vi.fn(), endGeneration: vi.fn() }),
  getBudgetService: () => ({ recordUsage: mockRecordUsage, checkBudget: mockCheckBudget }),
  BudgetAlertLevel: { NONE: 'none', SILENT: 'silent', WARNING: 'warning', BLOCKED: 'blocked' },
}));

vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/core/configService')>();
  return {
    ...actual,
    getConfigService: () => ({
      onSettingsUpdated: vi.fn(),
      getApiKey: () => 'mock-key',
      getServiceApiKey: () => undefined,
      getSettings: () => ({ ui: { language: mockUiLanguage.current } }),
    }),
  };
});

vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), browser: vi.fn() },
}));

vi.mock('../../../../src/host/tools/media/officeRaster', () => ({
  isLibreOfficeAvailable: () => false,
}));

import * as platform from '../../../../src/host/platform';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { MessageProcessor } from '../../../../src/host/agent/runtime/messageProcessor';
import { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import { resolveStoredRunTerminalConclusion } from '../../../../src/host/task/runTerminalConclusion';
import { resolveBackgroundRunTerminal } from '../../../../src/host/task/backgroundRunOutcome';
import { TASK_OUTCOME_MARKER, withoutTaskOutcomeMarker } from '../../../../src/host/task/taskOutcomeMarkerStrip';
import { persistTaskManagerEvent } from '../../../../src/host/task/taskManagerEventPersistence';
import { MessageDeltaAccumulator } from '../../../../src/host/protocol/messageDeltaAccumulator';
import { getSessionManager } from '../../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../../src/host/services/infra/notificationService';
import { writeModule } from '../../../../src/host/tools/modules/file/write';
import { parseFileActionHref } from '../../../../src/renderer/components/features/chat/MessageBubble/fileActionHref';
import { writeMarkdownResidueDocx } from './artifactRenderReview.fixtures';

const CLEAN_TEXT = 'East 1250, West 750, total 2000';
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'office-exhaustion-'));
  tempDirs.push(dir);
  return dir;
}

async function writeRealPptx(filePath: string, slideText: string): Promise<void> {
  const pres = new PptxGenJS();
  pres.addSlide().addText(slideText, { x: 1, y: 1, w: 8, h: 1 });
  await pres.writeFile({ fileName: filePath });
}

async function writeRealDocx(filePath: string, text: string): Promise<void> {
  const doc = new Document({
    sections: [{ children: [new Paragraph({ children: [new TextRun({ text })] })] }],
  });
  await fs.writeFile(filePath, await Packer.toBuffer(doc));
}

async function writeRealXlsx(filePath: string, value: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Sales').addRows([['Region', 'Revenue'], ['East', value]]);
  await wb.xlsx.writeFile(filePath);
}

interface HarnessOptions {
  prompt: string;
  locale?: 'zh' | 'en';
  forceFinalReason?: string;
}

async function createHarness(options: HarnessOptions) {
  mockUiLanguage.current = options.locale ?? 'zh';
  const dir = await makeTempDir();
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  notificationService.clearRecentNotifications();

  const sessionId = randomUUID();
  const runId = randomUUID();
  const events: AgentEvent[] = [];
  const stored: Message[] = [];

  const broadcasts = vi.spyOn(platform, 'broadcastToRenderer');
  const sessions = getSessionManager();
  vi.spyOn(sessions, 'getSession').mockImplementation(async (id) => (
    id === sessionId
      ? { id, title: 'Sales', workingDirectory: dir, messages: [], todos: [], messageCount: stored.length } as never
      : null
  ));
  vi.spyOn(sessions, 'getMessages').mockImplementation(async (id) => (
    id === sessionId ? structuredClone(stored) : []
  ));
  vi.spyOn(sessions, 'getSessionTitle').mockReturnValue('Sales');
  const updates = vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);

  const control = ControlState.forTest(
    options.forceFinalReason ? { forceFinalResponseReason: options.forceFinalReason } : {},
  );

  const runtime = {
    sessionId,
    runId,
    workingDirectory: dir,
    maxIterations: 10,
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'mock-key', temperature: 0, maxTokens: 4096 },
    stats: RunStatsState.forTest({ traceId: 'trace-exhaustion' } as never),
    turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
    control,
    contextHealth: ContextHealthState.forTest(),
    artifact: ArtifactState.forTest(),
    persistLongTermMemory: false,
    agentId: 'default',
    turnQualityState: {},
    messages: [] as Message[],
    turnTrace: { record: vi.fn() },
    circuitBreaker: { isTripped: () => false },
    onEvent: (event: AgentEvent) => events.push(event),
    persistMessage: async (message: Message) => {
      stored.push(structuredClone(message));
    },
    nudgeManager: {
      runNudgeChecks: () => false,
      runOutputValidation: () => false,
      getModifiedFiles: () => new Set<string>(),
      getModifiedFilesSince: () => [] as string[],
    },
  };

  const ca = new ContextAssembly(runtime as never);
  const finalizer = new RunFinalizer(runtime as never);
  ca.setModules(finalizer);
  finalizer.setModules(ca, {} as never);
  const processor = new MessageProcessor(runtime as never, ca, finalizer, {} as never);
  const trace = { endSpan: vi.fn(), endTrace: vi.fn(), flush: async () => {} };

  vi.spyOn(ca, 'checkAndAutoCompress').mockResolvedValue(undefined as never);
  vi.spyOn(ca, 'updateContextHealth').mockImplementation(vi.fn());
  const injectSpy = vi.spyOn(ca, 'injectSystemMessage');

  runtime.turn.beginRun(options.prompt);
  runtime.stats.beginRun();

  const save = (role: Message['role'], content: string, rest: Partial<Message> = {}) =>
    ca.addAndPersistMessage({ role, content, id: randomUUID(), timestamp: Date.now(), ...rest });

  await save('user', options.prompt);

  async function recordProducedFile(
    filePath: string,
    opts: { userApproved?: boolean; toolName?: 'Write' | 'Bash' } = {},
  ) {
    const id = randomUUID();
    const toolName = opts.toolName ?? 'Write';
    const metadata: Record<string, unknown> = { outputPath: filePath };
    if (opts.userApproved !== undefined) metadata.userApproved = opts.userApproved;
    const args = toolName === 'Bash'
      ? { command: `node generate.js ${filePath}` }
      : { file_path: filePath };
    await save('assistant', '', {
      toolCalls: [{ id, name: toolName, arguments: args }],
    });
    runtime.turn.recordToolUse(toolName);
    runtime.stats.addToolCalls(1);
    await save('tool', `wrote ${path.basename(filePath)}`, {
      toolResults: [{ toolCallId: id, success: true, output: `wrote ${path.basename(filePath)}`, metadata }],
    });
  }

  async function respond(iteration: number, content: string) {
    runtime.turn.beginTurn(`turn-${iteration}`, `span-${iteration}`);
    return processor.handleTextResponse(
      {
        type: 'text',
        content,
        contentParts: [{ type: 'text', text: content }],
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 20 },
      },
      false,
      iteration,
      true,
      trace as never,
    );
  }

  async function finalizeAndPersist(iterations: number) {
    await finalizer.finalizeRun(iterations, options.prompt, trace as never, 1);
    const terminalEvents = events.filter((event) =>
      ['task_complete', 'agent_complete', 'agent_cancelled', 'error'].includes(event.type),
    );
    const deps = {
      turnStateBySession: new Map(),
      backgroundPermissionOwners: new Map(),
      backgroundRunTerminalErrors: new Map(),
      messageDeltaAccumulator: new MessageDeltaAccumulator(),
      primaryRunId: runId,
    };
    broadcasts.mockClear();
    for (const event of terminalEvents) {
      await persistTaskManagerEvent(deps, sessionId, event);
    }
    const conclusion = await resolveStoredRunTerminalConclusion(sessionId, runId);
    const notices = notificationService.getRecentNotifications().filter((notice) => notice.sessionId === sessionId);
    const persistedStatus = updates.mock.calls.at(-1)?.[1]?.status;
    const sessionUpdatedBroadcast = broadcasts.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.SESSION_UPDATED)
      .map(([, payload]) => payload as { sessionId: string; updates: { status?: string } });
    return {
      terminalEvents,
      conclusion,
      notices,
      persistedStatus,
      sessionUpdatedBroadcast,
      finalMessage: stored.at(-1),
    };
  }

  return {
    dir,
    sessionId,
    runId,
    runtime,
    processor,
    save,
    recordProducedFile,
    respond,
    finalizeAndPersist,
    injectSpy,
    stored,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  notificationService.clearRecentNotifications();
  mockUiLanguage.current = 'zh';
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('deliverable content exhaustion terminal outcome', () => {
  it('① real PPTX with leftover [TODO] after repair exhaustion → replaces reply, stamps partial outcome, persists & broadcasts error, no completion notice (zh)', async () => {
    const h = await createHarness({
      prompt: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
      locale: 'zh',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = 'I saved the finished PowerPoint sales summary as [office-sales.pptx](office-sales.pptx).';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(h.processor.guardStateForTest.deliverableRepairCount).toBe(1);
    expect(h.injectSpy.mock.calls.at(-1)?.[1]).toBe('deliverable-disk-check');

    // Second pass: repair budget exhausted, [TODO] still on slide 1.
    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.terminalEvents.map((e) => e.type)).toEqual(['task_complete', 'agent_complete']);
    expect(result.conclusion.status).toBe('error');
    expect(result.conclusion.code).toBe('delivery_failure');
    expect(result.conclusion.detail).toBe('deliverable_incomplete');
    expect(result.persistedStatus).toBe('error');
    expect(result.sessionUpdatedBroadcast.at(-1)).toMatchObject({
      sessionId: h.sessionId,
      updates: { status: 'error' },
    });
    expect(result.notices).toEqual([]);

    const finalMsg = result.finalMessage!;
    expect(finalMsg.metadata?.taskOutcome).toEqual({
      status: 'partial',
      reason: 'office-sales.pptx 第 1 页仍有未替换内容',
    });
    expect(finalMsg.content).toContain('office-sales.pptx');
    expect(finalMsg.content).toContain('第 1 页');
    expect(finalMsg.content).toContain('[TODO]');
    expect(finalMsg.content).toContain('没有按成品交付');
    expect(finalMsg.content).not.toContain('I saved the finished PowerPoint');
    expect(finalMsg.content).not.toContain('deliverable-disk-check');
    expect(finalMsg.content.toLowerCase()).not.toContain('placeholder');
    expect(finalMsg.content).not.toContain(h.dir);
    expect(finalMsg.contentParts).toEqual([{ type: 'text', text: finalMsg.content }]);
  });

  it('① real PPTX exhaustion in English UI localizes page location with no Chinese or internal terms', async () => {
    const h = await createHarness({
      prompt: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
      locale: 'en',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = 'I saved the finished PowerPoint sales summary as office-sales.pptx.';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
    const finalMsg = result.finalMessage!;
    expect(finalMsg.metadata?.taskOutcome).toEqual({
      status: 'partial',
      reason: 'office-sales.pptx slide 1 still has unfinished text',
    });
    expect(finalMsg.content).toContain('office-sales.pptx');
    expect(finalMsg.content).toContain('slide 1');
    expect(finalMsg.content).toContain('"[TODO]"');
    expect(finalMsg.content).toMatch(/^Delivery is incomplete\./);
    expect(finalMsg.content).toContain('reply to let me try once more');
    expect(finalMsg.content).not.toContain('I saved the finished PowerPoint');
    expect(finalMsg.content).toContain('still contains placeholder text');
    expect(finalMsg.content).not.toContain('deliverable-disk-check');
    expect(finalMsg.content).not.toContain(h.dir);
    expect(/[\u4e00-\u9fff]/.test(finalMsg.content)).toBe(false);
  });

  it('② fixed PPTX after repair round completes with one task_complete notice', async () => {
    const h = await createHarness({
      prompt: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = 'I saved the finished PowerPoint sales summary as [office-sales.pptx](office-sales.pptx).';
    expect(await h.respond(1, claimReply)).toBe('continue');

    // Repair round replaces [TODO] with real sales numbers.
    await writeRealPptx(deckPath, CLEAN_TEXT);
    await h.recordProducedFile(deckPath);

    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.conclusion.status).toBe('completed');
    expect(result.persistedStatus).toBe('completed');
    expect(result.sessionUpdatedBroadcast.at(-1)).toMatchObject({
      sessionId: h.sessionId,
      updates: { status: 'completed' },
    });
    expect(result.notices.map((n) => n.type)).toEqual(['task_complete']);
    expect(result.finalMessage?.metadata?.taskOutcome).toBeUndefined();
    expect(result.finalMessage?.content).toContain('I saved the finished PowerPoint');
  });

  it('② failed replacement write during repair round still ends delivery_failure / write_failed', async () => {
    const h = await createHarness({
      prompt: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath, { toolName: 'Bash' });

    const claimReply = 'I saved the finished PowerPoint sales summary as office-sales.pptx.';
    expect(await h.respond(1, claimReply)).toBe('continue');

    // Attempt binary write via real Write tool handler (fails with write_failed).
    const args = { file_path: 'office-sales.pptx', content: CLEAN_TEXT };
    const callId = randomUUID();
    await h.save('assistant', '', { toolCalls: [{ id: callId, name: 'Write', arguments: args }] });
    const writeHandler = await writeModule.createHandler();
    const writeResult = await writeHandler.execute(
      args,
      { agentId: h.runtime.agentId, sessionId: h.sessionId, workingDir: h.dir, abortSignal: new AbortController().signal, logger: console } as never,
      async () => ({ allow: true }),
    );
    expect(writeResult.ok).toBe(false);
    h.runtime.turn.recordToolUse('Write');
    h.runtime.stats.addToolCalls(1);
    if (!writeResult.ok) {
      await h.save('tool', writeResult.error, {
        toolResults: [{ toolCallId: callId, success: false, error: writeResult.error, metadata: { code: writeResult.code } }],
      });
    }

    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.conclusion).toMatchObject({ status: 'error', code: 'delivery_failure', detail: 'write_failed' });
    expect(result.persistedStatus).toBe('error');
    expect(result.sessionUpdatedBroadcast.at(-1)).toMatchObject({
      sessionId: h.sessionId,
      updates: { status: 'error' },
    });
    expect(result.notices).toEqual([]);
    const finalMsg = result.finalMessage!;
    expect(finalMsg.content).toContain('office-sales.pptx');
    expect(finalMsg.content).toContain('第 1 页');
    expect(finalMsg.content).toContain('[TODO]');
    expect(finalMsg.content).toContain('没有按成品交付');
    expect(finalMsg.content).not.toContain('I saved the finished PowerPoint');
  });

  it('③ sibling DOCX placeholder at exhaustion ends error with no task_complete notice', async () => {
    const h = await createHarness({ prompt: 'Write the quarterly summary into summary.docx', locale: 'zh' });
    const docxPath = path.join(h.dir, 'summary.docx');
    await writeRealDocx(docxPath, '核心结论：待补充');
    await h.recordProducedFile(docxPath);

    const claimReply = '已生成 `summary.docx`，请查收。';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.conclusion).toMatchObject({ status: 'error', code: 'delivery_failure', detail: 'deliverable_incomplete' });
    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
    expect(result.finalMessage?.metadata?.taskOutcome?.status).toBe('partial');
    expect(result.finalMessage?.content).toContain('summary.docx');
    expect(result.finalMessage?.content).toContain('待补充');
    expect(result.finalMessage?.content).not.toContain('请查收');
  });

  it('③ sibling XLSX placeholder at exhaustion ends error with no task_complete notice', async () => {
    const h = await createHarness({ prompt: 'Build the sales spreadsheet and save it as sales.xlsx', locale: 'en' });
    const xlsxPath = path.join(h.dir, 'sales.xlsx');
    await writeRealXlsx(xlsxPath, '[TODO]');
    await h.recordProducedFile(xlsxPath);

    const claimReply = 'Saved the finished spreadsheet as sales.xlsx.';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.conclusion).toMatchObject({ status: 'error', code: 'delivery_failure', detail: 'deliverable_incomplete' });
    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
    expect(result.finalMessage?.metadata?.taskOutcome).toEqual({
      status: 'partial',
      reason: 'sales.xlsx Sales row 2 still has unfinished text',
    });
    expect(result.finalMessage?.content).toContain('sales.xlsx');
    expect(result.finalMessage?.content).toContain('Sales row 2');
    expect(result.finalMessage?.content).toContain('[TODO]');
    expect(/[\u4e00-\u9fff]/.test(result.finalMessage?.content ?? '')).toBe(false);
  });

  it('③ sibling DOCX markdown_residue at exhaustion ends error with no task_complete notice', async () => {
    const h = await createHarness({ prompt: 'Generate meeting notes as meeting.docx', locale: 'zh' });
    const docxPath = path.join(h.dir, 'meeting.docx');
    await writeMarkdownResidueDocx(docxPath);
    await h.recordProducedFile(docxPath);

    const claimReply = '已生成 `meeting.docx`，请查收。';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(await h.respond(2, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(2);

    expect(result.conclusion).toMatchObject({ status: 'error', code: 'delivery_failure', detail: 'deliverable_incomplete' });
    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
    expect(result.finalMessage?.metadata?.taskOutcome).toEqual({
      status: 'partial',
      reason: 'meeting.docx 正文仍有未转换的格式符号',
    });
    expect(result.finalMessage?.content).toContain('meeting.docx');
    expect(result.finalMessage?.content).toContain('未转换的格式符号');
    expect(result.finalMessage?.content).not.toContain('请查收');
    expect(result.finalMessage?.content).not.toContain('**');
  });

  it('③ user-approved-write exemption keeps today’s completed behavior', async () => {
    const h = await createHarness({ prompt: '整理笔记到 本周周报.md', locale: 'zh' });
    const mdPath = path.join(h.dir, '本周周报.md');
    await fs.writeFile(mdPath, '# 本周周报\n\n待补充\n');
    await h.recordProducedFile(mdPath, { userApproved: true });

    const claimReply = '已生成 `本周周报.md`，请查收。';
    expect(await h.respond(1, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(1);

    expect(result.conclusion.status).toBe('completed');
    expect(result.persistedStatus).toBe('completed');
    expect(result.notices.map((n) => n.type)).toEqual(['task_complete']);
    expect(result.finalMessage?.metadata?.taskOutcome).toBeUndefined();
    expect(result.finalMessage?.content).toContain('已生成');
    expect(result.finalMessage?.content).toContain('⚠️ 交付物核对说明');
  });

  it('③ user-requested template placeholders keep today’s completed behavior', async () => {
    const h = await createHarness({ prompt: '帮我做一个带占位符的 PPT 模板，存成 deck-template.pptx', locale: 'zh' });
    const deckPath = path.join(h.dir, 'deck-template.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = '已生成 `deck-template.pptx`，请查收。';
    expect(await h.respond(1, claimReply)).toBe('break');
    const result = await h.finalizeAndPersist(1);

    expect(result.conclusion.status).toBe('completed');
    expect(result.persistedStatus).toBe('completed');
    expect(result.notices.map((n) => n.type)).toEqual(['task_complete']);
    expect(result.finalMessage?.metadata?.taskOutcome).toBeUndefined();
  });

  it('forced-final pass skips deliverable close gates and does not stamp partial outcome', async () => {
    const h = await createHarness({
      prompt: 'Save sales deck as office-sales.pptx',
      forceFinalReason: 'test forced final',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = 'Saved office-sales.pptx.';
    expect(await h.respond(1, claimReply)).toBe('break');
    expect(h.stored.at(-1)?.metadata?.taskOutcome).toBeUndefined();
    expect(h.stored.at(-1)?.content).toBe(claimReply);
  });

  it('background task outcome marker is preserved/upgraded to partial so resolveBackgroundRunTerminal returns task_error', async () => {
    const h = await createHarness({
      prompt: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
      locale: 'zh',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath, { toolName: 'Bash' });

    const bgClaim = `${TASK_OUTCOME_MARKER} {"status":"partial","reason":"still TODO"}\nI saved the finished PowerPoint sales summary as office-sales.pptx.`;
    expect(await h.respond(1, bgClaim)).toBe('continue');
    expect(await h.respond(2, bgClaim)).toBe('break');

    const rawFinal = h.stored.at(-1)!;
    const bgTerminal = resolveBackgroundRunTerminal({
      messages: h.stored,
      finalText: rawFinal.content,
      artifactCount: 1,
      sessionId: h.sessionId,
      workingDirectory: h.dir,
      locale: 'zh',
    });
    expect(bgTerminal.type).toBe('task_error');

    const stripped = withoutTaskOutcomeMarker(rawFinal);
    expect(stripped.content).not.toContain(TASK_OUTCOME_MARKER);
    expect(stripped.content).toContain('office-sales.pptx');
    expect(stripped.content).toContain('第 1 页');
    expect(stripped.content).toContain('[TODO]');
    expect(stripped.content).not.toContain('I saved the finished PowerPoint');
    expect(stripped.metadata?.taskOutcome?.status).toBe('partial');
  });

  it('keeps a reply-only report link and card when the deck fails its last check', async () => {
    const h = await createHarness({
      prompt: 'Save office-sales.pptx and report.html',
      locale: 'en',
    });
    const deck = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deck, '[TODO]');
    await h.recordProducedFile(deck);
    const report = path.join(h.dir, 'report.html');
    await fs.writeFile(report, '<h1>Sales</h1>');

    const blocks = '<cron_summary>outcome: not_done</cron_summary>\n<cron_alert>Deck unfinished</cron_alert>';
    const reply = `Finished [deck](office-sales.pptx) and [report.html](report.html).\n${blocks}`;
    expect(await h.respond(1, reply)).toBe('continue');
    expect(await h.respond(2, reply)).toBe('break');
    const result = await h.finalizeAndPersist(2);
    const message = result.finalMessage!;
    expect.soft(message.content).toContain('[report.html](!preview:report.html)');
    expect.soft(message.metadata?.replyFileArtifacts).toEqual([expect.objectContaining({ path: report })]);
    expect(message.content).toContain('[TODO]');
    expect(message.content.split(blocks)).toHaveLength(2);
    expect(message.content).not.toContain('](office-sales.pptx)');
    expect(message.content).not.toContain('!preview:office-sales.pptx');
    expect(message.content).not.toContain('Finished');
    expect(message.content).not.toContain(h.dir);
    expect(message.contentParts).toEqual([{ type: 'text', text: message.content }]);
    expect(message.metadata?.taskOutcome?.status).toBe('partial');
    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
  });

  it('routes verified sibling links through chat preview with exact workspace paths', async () => {
    const h = await createHarness({ prompt: 'Save office-sales.pptx and the supporting sales files' });
    const deck = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deck, '[TODO]');
    await h.recordProducedFile(deck);
    await fs.mkdir(path.join(h.dir, 'Q1'));
    const dashboard = '销售 看板.html';
    const sheet = 'Q1/Revenue + 10% (final).xlsx';
    await fs.writeFile(path.join(h.dir, dashboard), '<h1>Sales</h1>');
    await writeRealXlsx(path.join(h.dir, sheet), CLEAN_TEXT);

    const reply = `Finished [deck](office-sales.pptx) with \`${dashboard}\` and \`${sheet}\`.`;
    expect(await h.respond(1, reply)).toBe('continue');
    expect(await h.respond(2, reply)).toBe('break');
    const result = await h.finalizeAndPersist(2);
    const message = result.finalMessage!;
    const links = [...message.content.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    expect(links.map(([, label, href]) => ({ label, ...parseFileActionHref(href) }))).toEqual([
      { label: dashboard, action: 'preview', target: dashboard },
      { label: path.basename(sheet), action: 'preview', target: sheet },
    ]);
    expect(message.metadata?.replyFileArtifacts?.map(file => file.path)).toEqual([
      path.join(h.dir, dashboard), path.join(h.dir, sheet),
    ]);
    expect(message.content).not.toContain(h.dir);
    expect(result.persistedStatus).toBe('error');
    expect(result.notices).toEqual([]);
  });

  it('simultaneous missing file note is preserved alongside unfinished content reply', async () => {
    const h = await createHarness({
      prompt: 'Save sales deck as office-sales.pptx and summary as ghost.html',
      locale: 'zh',
    });
    const deckPath = path.join(h.dir, 'office-sales.pptx');
    await writeRealPptx(deckPath, '[TODO]');
    await h.recordProducedFile(deckPath);

    const claimReply = '已生成 `office-sales.pptx` 和 `ghost.html`，请查收。';
    expect(await h.respond(1, claimReply)).toBe('continue');
    expect(await h.respond(2, claimReply)).toBe('break');

    const finalMsg = h.stored.at(-1)!;
    expect(finalMsg.content).toContain('office-sales.pptx');
    expect(finalMsg.content).toContain('第 1 页');
    expect(finalMsg.content).toContain('ghost.html（文件不存在）');
    expect(finalMsg.content).not.toContain('请查收');
  });
});
