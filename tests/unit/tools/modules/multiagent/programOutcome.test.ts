// N-PTC-04A: End-to-end production-entry verification of host-issued ProgramOutcome,
// independent status x delivery, dual budget + 120 KB single-line JSON chunk archive,
// strict principal/session/workspace/permission binding, and business vs audit redaction.
//
// Entry points:
// - beginToolPlanning -> ToolExecutionEngine.executeToolsWithHooks -> ToolExecutor
//   -> run_code -> real sandboxed InteractiveTurn -> real Glob / Read
//   -> toolResultLifecycle -> serializeToolResultsForModel / buildContextTranscriptEntries
//   -> applyToolResultBudget -> final ModelMessage payload -> read_tool_result_archive.
//
// Stand-ins sit only on the outermost I/O boundary: approval callback, telemetry/git/citation
// services, and an optional disk hold gate in front of real Read for cancellation tests.

import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const envHolder = vi.hoisted(() => ({ configDir: '', db: null as unknown }));

vi.unmock('better-sqlite3');
vi.mock('../../../../../src/host/services/core/database/nativeLoader', async () => {
  const mod = await import('better-sqlite3');
  return { loadBetterSqlite3: () => mod.default };
});
vi.mock('../../../../../src/host/services/core/databaseService', async () => {
  const actual = await vi.importActual<typeof import('../../../../../src/host/services/core/databaseService')>(
    '../../../../../src/host/services/core/databaseService',
  );
  return {
    ...actual,
    getDatabase: () => {
      if (!envHolder.db) throw new Error('Database not initialized');
      return envHolder.db as ReturnType<typeof actual.getDatabase>;
    },
  };
});
vi.mock('../../../../../src/host/config/configPaths', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/config/configPaths')>();
  return {
    ...actual,
    getUserConfigDir: () => envHolder.configDir || actual.getUserConfigDir(),
  };
});
vi.mock('../../../../../src/host/services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../src/host/services')>()),
  getLangfuseService: () => ({ startNestedSpan: vi.fn(), endSpan: vi.fn() }),
}));
vi.mock('../../../../../src/host/services/citation/citationService', () => {
  class CitationService {
    extractAndStore = vi.fn().mockReturnValue([]);
    getCitations = vi.fn().mockReturnValue([]);
    getCitationsForToolCall = vi.fn().mockReturnValue([]);
    clearSession = vi.fn();
  }
  let instance: CitationService | null = null;
  return {
    CitationService,
    getCitationService: () => {
      if (!instance) instance = new CitationService();
      return instance;
    },
    resetCitationService: () => {
      instance = null;
    },
  };
});
vi.mock('../../../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({ getRecentExternalChanges: vi.fn().mockReturnValue([]), markAsAgentModified: vi.fn() }),
}));
vi.mock('../../../../../src/host/services/git/gitStatusService', () => ({
  getGitStatusService: () => ({ onPostToolUse: vi.fn() }),
}));

import { ToolExecutionEngine } from '../../../../../src/host/agent/runtime/toolExecutionEngine';
import { persistCancelledToolCallClosures } from '../../../../../src/host/agent/runtime/cancelledToolCallClosure';
import type { RuntimeContext } from '../../../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../../../src/host/agent/runtime/artifactState';
import { AntiPatternDetector } from '../../../../../src/host/agent/antiPattern/detector';
import { beginToolPlanning } from '../../../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan';
import { estimateTokens } from '../../../../../src/host/context/tokenEstimator';
import { estimateInferenceInputTokens } from '../../../../../src/host/agent/runtime/contextAssembly/inferenceInputBudget';
import { buildContextTranscriptEntries } from '../../../../../src/host/agent/runtime/contextAssembly/transcriptProjection';
import type { ContextAssemblyCtx } from '../../../../../src/host/agent/runtime/contextAssembly/shared';
import { InteractiveTurn } from '../../../../../src/host/agent/scriptRuntime/interactiveTurn';
import { buildProgramOutcome } from '../../../../../src/host/agent/scriptRuntime/programOutcome';
import { compressProgramOutcomeToBudget } from '../../../../../src/host/agent/scriptRuntime/programOutcomePure';
import { parseProgramOutcome } from '../../../../../src/host/agent/scriptRuntime/programOutcomePure';
import { CompressionState } from '../../../../../src/host/context/compressionState';
import { applyToolResultBudget } from '../../../../../src/host/context/layers/toolResultBudget';
import { HookManager } from '../../../../../src/host/hooks/hookManager';
import type { HooksConfig } from '../../../../../src/host/hooks/configParser';
import { sanitizeLogValue } from '../../../../../src/host/security/secretRedaction';
import { sanitizeToolArgumentsForObservation } from '../../../../../src/host/agent/runtime/toolObservationSanitizers';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../../../src/host/tools/protocolRegistry';
import { getAllToolDefinitions } from '../../../../../src/host/tools/dispatch/toolDefinitions';
import { ToolExecutor } from '../../../../../src/host/tools/toolExecutor';
import { serializeToolResultsForModel } from '../../../../../src/host/tools/toolResultMessageContent';
import { DatabaseService } from '../../../../../src/host/services/core/databaseService';
import { fileReadTracker } from '../../../../../src/host/tools/fileReadTracker';
import { getDenialRegistry } from '../../../../../src/host/security/denialRegistry';
import {
  getToolResultSpillDir,
  removeSessionToolResultSpills,
  resolveArchivePrincipal,
  sweepToolResultSpillArchives,
} from '../../../../../src/host/utils/toolResultSpill';
import { CONFIG_DIR_NEW } from '../../../../../src/shared/constants/configDir';
import { INTERACTIVE_SCRIPT } from '../../../../../src/shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../../../src/shared/constants/scriptRuntime';
import { TOOL_RESULT_SPILL } from '../../../../../src/shared/constants/tools';
import type { Message, ToolCall, ToolResult } from '../../../../../src/shared/contract';
import type { PermissionAskResult } from '../../../../../src/shared/contract/permission';
import type { ProgramOutcome, ToolContext } from '../../../../../src/host/protocol/tools';

const NAME = SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
const PAGE_SECRET_MARK = 'CHILD-ONLY-RAW-MARKER-94a1c0';
const SYNTHETIC_KEY = `sk-proj-${'x'.repeat(32)}`;
const SYNTHETIC_BEARER = `Bearer ${'b'.repeat(28)}`;

let rootHome = '';
let database: DatabaseService | undefined;
const tempDirs: string[] = [];
let sessionCounter = 0;

const programCall = (id: string, code: string): ToolCall => ({
  id,
  name: NAME,
  arguments: { code, purpose: 'Inspect multi-source workspace logs' },
});

/** Letters only, so a generated key never carries a digit. */
const letters = (index: number) => [...index.toString(26)].map((digit) => String.fromCharCode(97 + parseInt(digit, 26))).join('');
const numberedTotals = (name: (index: number) => string) =>
  Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [name(i), i]));

const until = (condition: () => boolean, timeout = 8_000) =>
  vi.waitFor(() => expect(condition()).toBe(true), { timeout, interval: 20 });

beforeAll(async () => {
  rootHome = realpathSync(mkdtempSync(join(tmpdir(), 'ptc04a-home-')));
  envHolder.configDir = join(rootHome, CONFIG_DIR_NEW);
  mkdirSync(envHolder.configDir, { recursive: true });
  database = new DatabaseService();
  await database.initialize();
  envHolder.db = database;
});

beforeEach(() => {
  vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test');
  vi.stubEnv('HOME', rootHome);
  resetProtocolRegistry();
  fileReadTracker.clear();
  getDenialRegistry().clearAll();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetProtocolRegistry();
  fileReadTracker.clear();
  getDenialRegistry().clearAll();
  rmSync(join(envHolder.configDir, TOOL_RESULT_SPILL.TMP_DIR), { recursive: true, force: true });
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

afterAll(() => {
  database?.close();
  envHolder.db = null;
  if (rootHome) rmSync(rootHome, { recursive: true, force: true });
});

async function createHarness(options: {
  remainingInputTokens?: number;
  hooks?: HooksConfig;
  files?: Record<string, string>;
  sessionId?: string;
} = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ptc04a-work-')));
  tempDirs.push(dir);
  const session = options.sessionId ?? `ptc04a-session-${++sessionCounter}`;
  const files = options.files ?? {
    'day-1.log': `INFO boot\nERROR first ${PAGE_SECRET_MARK}\nINFO done\n`,
    'day-2.log': 'INFO start\nERROR second\nERROR third\nINFO end\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    writeFileSync(join(dir, rel), body, 'utf-8');
  }

  mkdirSync(join(envHolder.configDir, 'hooks'), { recursive: true });
  writeFileSync(
    join(envHolder.configDir, 'hooks', 'hooks.json'),
    JSON.stringify(options.hooks ?? {}),
    'utf-8',
  );
  const hookManager = new HookManager({ workingDirectory: dir });
  await hookManager.initialize();

  const ask = vi.fn(async (): Promise<PermissionAskResult> => ({ approved: true }));
  const executor = new ToolExecutor({ workingDirectory: dir, requestPermission: ask });
  executor.setAuditEnabled(false);
  const runAbortController = new AbortController();
  const onEvent = vi.fn();
  const onToolExecutionLog = vi.fn();
  const injectSystemMessage = vi.fn();

  const tools = getAllToolDefinitions();
  const baseToolTokens = estimateInferenceInputTokens([], tools);
  const maxInputTokens = options.remainingInputTokens !== undefined
    ? baseToolTokens + options.remainingInputTokens
    : undefined;
  const ctx: RuntimeContext = {
    systemPrompt: '',
    modelConfig: { provider: 'custom', model: 'fixture' } as never,
    inferenceOptions: maxInputTokens !== undefined ? { maxInputTokens } : undefined,
    toolExecutor: executor,
    messages: [],
    onEvent,
    onToolExecutionLog,
    modelRouter: {} as never,
    maxIterations: 10,
    runId: `run-${sessionCounter}`,
    workingDirectory: dir,
    isDefaultWorkingDirectory: false,
    sessionId: session,
    persistLongTermMemory: true,
    includeRecentConversations: true,
    circuitBreaker: {
      recordFailure: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      generateWarningMessage: vi.fn(),
      generateUserErrorMessage: vi.fn(),
    } as never,
    antiPatternDetector: new AntiPatternDetector(),
    goalTracker: { recordAction: vi.fn() } as never,
    nudgeManager: { trackModifiedFile: vi.fn(), checkProgressState: vi.fn(), checkPostForceExecute: vi.fn() } as never,
    hookMessageBuffer: {} as never,
    messageHistoryCompressor: {} as never,
    autoCompressor: {} as never,
    compressionPipeline: {} as never,
    telemetryAdapter: { onTurnStart: vi.fn(), onModelCall: vi.fn(), onToolCallStart: vi.fn(), onToolCallEnd: vi.fn(), onTurnEnd: vi.fn() },
    turnTrace: { setTurn: vi.fn(), record: vi.fn(), flush: vi.fn(), getEvents: vi.fn().mockReturnValue([]) } as never,
    turn: TurnState.forTest({ currentIterationSpanId: 'iter-1', currentTurnId: 'turn-1', turnStartTime: Date.now(), effortLevel: 'medium' as never }),
    autoApprovePlan: false,
    enableHooks: true,
    maxStopHookRetries: 0,
    maxToolCallRetries: 0,
    enableToolDeferredLoading: false,
    maxMode: false,
    maxModeCandidates: 1,
    maxStructuredOutputRetries: 0,
    stepByStepMode: false,
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    control: ControlState.forTest({ runAbortController } as never),
    budgetScope: 'foreground',
    consecutiveErrors: 0,
    stats: RunStatsState.forTest({
      traceId: 'trace-1', totalInputTokens: 0, totalOutputTokens: 0, runStartTime: Date.now(), totalTokensUsed: 0, totalToolCallCount: 0,
    } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    MAX_CONSECUTIVE_COMPACTS: 3,
    contextHealth: ContextHealthState.forTest({ persistentSystemContext: [] } as never),
    artifact: ArtifactState.forTest(),
    enableDeliveryCritic: false,
    hookManager,
  };

  const engine = new ToolExecutionEngine(ctx);
  engine.setModules(
    { injectSystemMessage, pushPersistentSystemContext: vi.fn(), getCurrentAttachments: vi.fn().mockReturnValue([]) } as never,
    { emitTaskProgress: vi.fn() } as never,
    { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never,
  );

  const planning = beginToolPlanning({ runtime: ctx } as unknown as ContextAssemblyCtx, tools);
  const request = { requestId: 'req-1', provider: 'custom', model: 'fixture', messages: [], tools, supportsTool: true };
  const execute = async (calls: ToolCall[]): Promise<{
    results: ToolResult[];
    modelToolContent: string;
    modelOutcome: ProgramOutcome;
    serializedToolMessage: string;
  }> => {
    planning.observe(request).bind(calls);
    const results = await engine.executeToolsWithHooks(calls);
    const assistantMsg: Message = {
      id: 'assistant-1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: calls,
    };
    const serializedToolMessage = serializeToolResultsForModel(results);
    const messages: Message[] = [assistantMsg];
    if (results.length > 0) {
      messages.push({
        id: 'tool-msg-1',
        role: 'tool',
        content: serializedToolMessage,
        timestamp: Date.now(),
        toolResults: results,
      });
    } else if (ctx.control.isCancelled || ctx.control.runAbortController?.signal.aborted) {
      persistCancelledToolCallClosures({
        messages,
        assistantMessage: assistantMsg,
        toolCalls: calls,
        sessionId: ctx.sessionId,
        persistMessage: (msg) => { messages.push(msg); },
      });
    }
    const entries = buildContextTranscriptEntries(
      {
        runtime: ctx,
        getBudgetedPersistentSystemContext: () => [],
      } as unknown as ContextAssemblyCtx,
      messages,
    );
    const toolEntry = entries.find((e) => e.role === 'tool' && e.toolCallId === calls[0].id);
    const modelToolContent = toolEntry?.content ?? '';
    const modelOutcome = parseProgramOutcome(modelToolContent)!;
    return { results, modelToolContent, modelOutcome, serializedToolMessage };
  };

  return { dir, session, ctx, engine, executor, ask, onEvent, onToolExecutionLog, runAbortController, planning, request, execute };
}

describe.runIf(process.platform === 'darwin' || (process.platform === 'linux' && InteractiveTurn.supported()))('N-PTC-04A host-issued ProgramOutcome on production chain', () => {
  it('验收①: reads multiple sources once and decides status independently of script self-report and delivery', async () => {
    const app = await createHarness();

    // 1) Multi-source complete via Glob + full Read -> (complete, full)
    const completeRun = await app.execute([programCall('p-complete', `
      const list = await tools.Glob({ pattern: '*.log' });
      const counts = [];
      for (const p of list.data.paths) {
        const r = await tools.Read({ file_path: p, scan: { literal: 'ERROR' } });
        counts.push({ file: p, matchingLines: r.data.matchingLines });
      }
      return { files: counts.length, totalErrors: counts.reduce((s, x) => s + x.matchingLines, 0) };
    `)]);
    expect(completeRun.results).toHaveLength(1);
    expect(completeRun.modelOutcome).toMatchObject({
      kind: 'program_outcome',
      version: 1,
      status: 'complete',
      delivery: 'full',
      redacted: false,
      value: { files: 2, totalErrors: 3 },
    });
    expect(completeRun.modelOutcome.evidence.calls).toBe(3);
    expect(completeRun.modelOutcome.evidence.sourceRefs).toHaveLength(3);
    expect(completeRun.modelOutcome.evidence.unresolved).toEqual([]);
    // Raw child-only marker and host dir never leak to model payload or observation.
    expect(completeRun.modelToolContent).not.toContain(PAGE_SECRET_MARK);
    expect(completeRun.modelToolContent).not.toContain(app.dir);

    // 2) Script drops page 2 and self-reports { status: 'complete', ok: true } -> host forces (partial, full)
    const droppedPage = await app.execute([programCall('p-drop-page', `
      const list = await tools.Glob({ pattern: '*.log' });
      await tools.Read({ file_path: list.data.paths[0], offset: 1, limit: 1 });
      await tools.Read({ file_path: list.data.paths[1] });
      return { status: 'complete', ok: true, delivery: 'full' };
    `)]);
    expect(droppedPage.modelOutcome.status).toBe('partial');
    expect(droppedPage.modelOutcome.delivery).toBe('full');
    expect(droppedPage.modelOutcome.evidence.unresolved).toContain('UNREAD_RANGE');

    // 3) Script swallows ENOENT child error and self-reports complete -> host forces (partial, full)
    const swallowedErr = await app.execute([programCall('p-swallow', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      const miss = await tools.Read({ file_path: 'missing.log' });
      return { status: 'complete', ok: true, ignoredMissing: !miss.ok };
    `)]);
    expect(swallowedErr.modelOutcome.status).toBe('partial');
    expect(swallowedErr.modelOutcome.delivery).toBe('full');
    expect(swallowedErr.modelOutcome.evidence.unresolved).toContain('ENOENT');

    // 4) Direct Read without Glob listing -> host cannot vouch for "all" -> (unknown, full)
    const noListing = await app.execute([programCall('p-unknown-full', `
      const r = await tools.Read({ file_path: 'day-1.log' });
      return { status: 'complete', rows: r.data.rows.length };
    `)]);
    expect(noListing.modelOutcome.status).toBe('unknown');
    expect(noListing.modelOutcome.delivery).toBe('full');

    // 5) Script throws -> (failed, unavailable)
    const failedRun = await app.execute([programCall('p-failed', `
      await tools.Read({ file_path: 'day-1.log' });
      throw new Error('boom');
    `)]);
    expect(failedRun.modelOutcome.status).toBe('failed');
    expect(failedRun.modelOutcome.delivery).toBe('unavailable');
    expect(failedRun.modelOutcome.value).toBeUndefined();
    expect(failedRun.modelOutcome.errorCode).toBe('SCRIPT_FAILED');
    expect(failedRun.modelOutcome.evidence.sourceRefs.length).toBeGreaterThan(0);

    // 6) Unawaited child before return -> (unknown, unavailable)
    const unfinishedRun = await app.execute([programCall('p-unfinished', `
      tools.Read({ file_path: 'day-1.log' });
      return { status: 'complete' };
    `)]);
    expect(unfinishedRun.modelOutcome.status).toBe('unknown');
    expect(unfinishedRun.modelOutcome.delivery).toBe('unavailable');
    expect(unfinishedRun.modelOutcome.errorCode).toBe('UNFINISHED');

    // 7) Parent cancellation during parked child -> (cancelled, unavailable)
    const cancelApp = await createHarness();
    const registry = getProtocolRegistry();
    const readHandler = await registry.resolve('Read');
    const origRead = readHandler.execute.bind(readHandler);
    let releaseRead!: () => void;
    let sawRead = false;
    vi.spyOn(readHandler, 'execute').mockImplementation(async (args, c, canUse, prog) => {
      sawRead = true;
      await new Promise<void>((resolve) => {
        releaseRead = resolve;
        c.abortSignal.addEventListener('abort', () => resolve(), { once: true });
      });
      return origRead(args, c, canUse, prog);
    });
    const runningCancel = cancelApp.execute([programCall('p-cancel', `
      await tools.Read({ file_path: 'day-1.log' });
      return { status: 'complete' };
    `)]);
    await until(() => sawRead);
    cancelApp.runAbortController.abort();
    releaseRead();
    const cancelledRun = await runningCancel;
    expect(cancelledRun.modelOutcome.status).toBe('cancelled');
    expect(cancelledRun.modelOutcome.delivery).toBe('unavailable');
    expect(cancelledRun.modelOutcome.value).toBeUndefined();
  }, 60_000);

  it.each([2_500, undefined])('验收② r1: keeps a tail total across both budgets (remaining input: %s)', async (remainingInputTokens) => {
    const app = await createHarness({ remainingInputTokens });
    const budget = app.planning.plan(app.request).remainingOutputBytes!;
    if (remainingInputTokens === undefined) expect(budget).toBe(INTERACTIVE_SCRIPT.outputBytes);
    else expect(budget).toBeLessThan(INTERACTIVE_SCRIPT.outputBytes);
    const run = await app.execute([programCall('p-many-stats', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      const counts = {};
      for (let i = 0; i < 4500; i++) counts['module-' + i + '/errors.log'] = i;
      counts.total = 987654;
      return counts;
    `)]);
    expect(Buffer.byteLength(run.modelToolContent)).toBeLessThanOrEqual(budget);
    expect(run.modelOutcome).toMatchObject({ status: 'complete', delivery: 'preview' });
    expect(run.modelOutcome.previewMeta?.originalBytes).toBeGreaterThan(120 * 1024);
    expect(run.modelOutcome.previewMeta?.summaryStats?.total).toBe(987654);
    const initialStatsCount = Object.keys(run.modelOutcome.previewMeta?.summaryStats ?? {}).length;
    expect(run.modelOutcome.evidence.omittedSummaryStats).toBe(4501 - initialStatsCount);

    const msg = { id: 'many-stats', role: 'tool', toolCallId: 'p-many-stats', toolName: NAME, content: run.modelToolContent };
    applyToolResultBudget([msg], new CompressionState(), { maxTokensPerResult: 180 });
    const post = parseProgramOutcome(msg.content)!;
    expect(Buffer.byteLength(msg.content)).toBeLessThanOrEqual(540);
    expect(post.status).toBe('complete');
    expect(post.artifactId).toBe(run.modelOutcome.artifactId);
    expect(post.previewMeta?.summaryStats?.total).toBe(987654);
    const kept = Object.keys(post.previewMeta?.summaryStats ?? {}).length;
    expect(kept).toBeLessThan(initialStatsCount);
    expect(kept + (post.evidence.omittedSummaryStats ?? 0)).toBe(4501);
    expect(post.evidence.sourceRefs.length + (post.evidence.omittedSourceRefs ?? 0)).toBe(3);
  }, 60_000);

  it('验收② r2: preserves a Chinese tail total on the production path and at L1', async () => {
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const run = await app.execute([programCall('p-chinese-total', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      const counts = {};
      for (let i = 0; i < 4500; i++) counts['module-' + i + '/errors.log'] = i;
      counts['合计'] = 987654;
      return counts;
    `)]);
    expect(run.modelOutcome.previewMeta?.summaryStats?.['合计']).toBe(987654);
    expect(run.modelOutcome.evidence.omittedSummaryStats).toBeGreaterThan(0);
    const msg = { id: 'chinese-total', role: 'tool', toolCallId: 'p-chinese-total', toolName: NAME, content: run.modelToolContent };
    applyToolResultBudget([msg], new CompressionState(), { maxTokensPerResult: 180 });
    expect(Buffer.byteLength(msg.content)).toBeLessThanOrEqual(540);
    const post = parseProgramOutcome(msg.content)!;
    expect(post.previewMeta?.summaryStats?.['合计']).toBe(987654);
    expect(Object.keys(post.previewMeta?.summaryStats ?? {}).length + (post.evidence.omittedSummaryStats ?? 0)).toBe(4501);
  }, 60_000);

  it.each([
    ['total', 987654], ['合计', 987654], ['总计', 987654], ['amount', 987654], ['balance', 987654],
    ['errorCount', 987654], ['total', '987654'], ['r.s.total', 987654], ['arbitraryTail', 987654],
  ] as const)('验收② r2: keeps scalar %s (%j) and accounts for omitted details', (key, scalar) => {
    const details = Object.fromEntries(Array.from({ length: 4500 }, (_, i) => [`module-${i}/errors.log`, i]));
    const value = key === 'r.s.total' ? { r: { m: details, s: { total: scalar } } } : { ...details, [key]: scalar };
    for (const budget of [INTERACTIVE_SCRIPT.outputBytes, 6_000]) {
      const original = buildProgramOutcome({
        ok: true, rawValue: value, settled: true, cancelled: false, budgetBytes: budget,
        evidence: { state: 'complete', checked: [], calls: 2, sourceRefs: ['test-source'], unresolved: [] },
      });
      expect(original.status).toBe('complete');
      expect(Buffer.byteLength(JSON.stringify(original))).toBeLessThanOrEqual(budget);
      expect(original.previewMeta?.summaryStats?.[key]).toBe(scalar);
      const recompressed = compressProgramOutcomeToBudget(JSON.parse(JSON.stringify(original)) as ProgramOutcome, 540);
      expect(Buffer.byteLength(JSON.stringify(recompressed))).toBeLessThanOrEqual(540);
      expect(recompressed.previewMeta?.summaryStats?.[key]).toBe(scalar);
      expect(Object.keys(recompressed.previewMeta?.summaryStats ?? {}).length + (recompressed.evidence.omittedSummaryStats ?? 0)).toBe(4501);
    }
  });

  it('验收② r2: reserves separate slots for a named interior metric and an arbitrary tail', () => {
    const details = Object.fromEntries(Array.from({ length: 4500 }, (_, i) => [`detail-${i}/errors.log`, i]));
    const outcome = buildProgramOutcome({
      ok: true, rawValue: { balance: '123.50', ...details, arbitraryTail: 987654 },
      settled: true, cancelled: false, budgetBytes: 6_000,
      evidence: { state: 'complete', checked: [], calls: 1, sourceRefs: ['test-source'], unresolved: [] },
    });
    const post = compressProgramOutcomeToBudget(parseProgramOutcome(JSON.stringify(outcome))!, 540);
    expect(Buffer.byteLength(JSON.stringify(post))).toBeLessThanOrEqual(540);
    expect(post.previewMeta?.summaryStats).toMatchObject({ balance: '123.50', arbitraryTail: 987654 });
  });

  it.each(['flat', 'rows', 'summary'] as const)('验收② r3: keeps the overall total when %s detail fields also say total', (layout) => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ file: `module-${i}/errors.log`, total: i }));
    const overall = 987654;
    const value = layout === 'flat'
      ? { ...Object.fromEntries(Array.from({ length: 4500 }, (_, i) => [`module-${i}.total`, i])), grandTotal: overall, ok: true }
      : layout === 'rows' ? { rows, grandTotal: overall, generatedAt: '2026-12-24' }
        : { rows, summary: { total: overall, files: rows.length } };
    const aggregateKey = layout === 'summary' ? 'summary.total' : 'grandTotal';
    expect(Buffer.byteLength(JSON.stringify(value))).toBeGreaterThan(100 * 1024);
    for (const budgetBytes of [INTERACTIVE_SCRIPT.outputBytes, 6_000]) {
      const outcome = buildProgramOutcome({
        ok: true, rawValue: value, settled: true, cancelled: false, budgetBytes,
        evidence: { state: 'complete', calls: 1, checked: [], unresolved: [], sourceRefs: ['test-source'] },
      });
      expect(outcome.previewMeta?.summaryStats?.[aggregateKey]).toBe(overall);
      expect(Buffer.byteLength(JSON.stringify(outcome))).toBeLessThanOrEqual(budgetBytes);
      const tight = compressProgramOutcomeToBudget(parseProgramOutcome(JSON.stringify(outcome))!, 540);
      expect(tight.previewMeta?.summaryStats?.[aggregateKey]).toBe(overall);
      expect(Buffer.byteLength(JSON.stringify(tight))).toBeLessThanOrEqual(540);
    }
  });

  it.each([
    ['numbered sibling keys', 'total', () => ({ ...numberedTotals((i) => `module-${i}-total`), total: 987654, ok: true })],
    ['camel-case sibling keys', 'totalErrors', () => ({ ...numberedTotals((i) => `module${letters(i)}Total`), totalErrors: 987654, ok: true })],
    ['unnumbered groups', 'summary.total', () => ({
      ...Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`module-${letters(i)}`, { total: i }])),
      summary: { total: 987654 }, ok: true,
    })],
    ['an array ending in its own total', '3000.total', () => [
      ...Array.from({ length: 3000 }, (_, i) => ({ file: `module-${i}/errors.log`, total: i })), { total: 987654 }, { ok: true },
    ]],
    ['a non-total overall count', 'summary.errors', () => ({
      rows: Array.from({ length: 3000 }, (_, i) => ({ file: `module-${i}/errors.log`, total: i })), summary: { errors: 987654 }, ok: true,
    })],
  ] as const)('验收② r3: overall figure survives %s', (_name, key, build) => {
    for (const budgetBytes of [INTERACTIVE_SCRIPT.outputBytes, 6_000]) {
      const outcome = buildProgramOutcome({
        ok: true, rawValue: build(), settled: true, cancelled: false, budgetBytes,
        evidence: { state: 'complete', calls: 1, checked: [], unresolved: [], sourceRefs: ['test-source'] },
      });
      expect(outcome.previewMeta?.summaryStats?.[key]).toBe(987654);
      const tight = compressProgramOutcomeToBudget(parseProgramOutcome(JSON.stringify(outcome))!, 540);
      expect(tight.previewMeta?.summaryStats?.[key]).toBe(987654);
      expect(Buffer.byteLength(JSON.stringify(tight))).toBeLessThanOrEqual(540);
    }
  });

  it('验收② r3: keeps the overall total over a trailing flag when only one statistic fits', () => {
    const outcome = buildProgramOutcome({
      ok: true, settled: true, cancelled: false, budgetBytes: 6_000,
      rawValue: { rows: Array.from({ length: 3000 }, (_, i) => ({ total: i })), grandTotal: 987654, ok: true },
      evidence: { state: 'complete', calls: 1, checked: [], unresolved: [], sourceRefs: ['test-source'] },
    });
    const sizes = Array.from({ length: 30 }, (_, i) => compressProgramOutcomeToBudget(outcome, 300 + i * 10));
    const single = sizes.filter((entry) => Object.keys(entry.previewMeta?.summaryStats ?? {}).length === 1);
    expect(single.length).toBeGreaterThan(0);
    for (const entry of single) expect(entry.previewMeta?.summaryStats).toEqual({ grandTotal: 987654 });
  });

  it('验收② r4: a token-dense result never exceeds the remaining context', async () => {
    const remainingInputTokens = 2_500;
    const app = await createHarness({ remainingInputTokens });
    const run = await app.execute([programCall('p-dense', `
      let seed = 7;
      let dense = '';
      for (let i = 0; i < 5000; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        dense += 'aZ9bY8cX7dW6eV5'[seed % 15];
      }
      return { dense, tailTotal: 1099 };
    `)]);
    expect(run.results[0].success).toBe(true);
    expect(estimateTokens(run.modelToolContent)).toBeLessThanOrEqual(remainingInputTokens);
    expect(run.modelOutcome).toMatchObject({ delivery: 'preview', artifactId: expect.any(String) });
    expect(run.modelOutcome.previewMeta?.summaryStats?.tailTotal).toBe(1099);
  }, 60_000);

  it('验收② r4: the smallest envelope holds its byte limit and still counts every gap', () => {
    const codes = ['READ_INCOMPLETE', 'LISTING_TRUNCATED', 'UNREAD_FILE', 'UNREAD_RANGE'];
    const outcome = buildProgramOutcome({
      ok: true, settled: true, cancelled: false, budgetBytes: 0,
      rawValue: { ...numberedTotals((i) => `m${i}`), total: SYNTHETIC_KEY },
      evidence: {
        state: 'partial', calls: 128, checked: [], unresolved: codes.map((code) => ({ code })),
        sourceRefs: Array.from({ length: 128 }, (_, i) => `source-${i}`),
      },
      trust: { untrusted: true, unknownExecution: false, usedTools: ['Read'], untrustedSourceRefs: ['source-1'] },
    });
    const tight = [0, 270, 300].map((budget) => ({ budget, entry: compressProgramOutcomeToBudget(outcome, budget) }));
    for (const { budget, entry } of [{ budget: 0, entry: outcome }, ...tight]) {
      expect(Buffer.byteLength(JSON.stringify(entry), 'utf8'))
        .toBeLessThanOrEqual(Math.max(budget, INTERACTIVE_SCRIPT.minEnvelopeBytes));
      expect(entry).toMatchObject({ status: 'partial', delivery: 'unavailable', redacted: true, untrusted: true });
      expect(entry.evidence).toMatchObject({ calls: 128, omittedSourceRefs: 128 });
      // Four source gaps plus the masked critical total.
      expect(entry.evidence.unresolved.length + (entry.evidence.omittedUnresolved ?? 0)).toBe(codes.length + 1);
      expect(parseProgramOutcome(JSON.stringify(entry))).not.toBeNull();
    }
  });

  it('验收② r3: keeps an own __proto__ field in the delivered value, its preview and its archive', async () => {
    const small = buildProgramOutcome({
      ok: true, rawValue: JSON.parse('{"__proto__":{"errors":7},"note":"kept"}'), settled: true, cancelled: false,
      evidence: { state: 'complete', calls: 1, checked: [], unresolved: [], sourceRefs: ['test-source'] },
    });
    expect(JSON.stringify(small.value)).toBe('{"__proto__":{"errors":7},"note":"kept"}');
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const run = await app.execute([programCall('p-own-proto', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return JSON.parse('{"__proto__":{"errors":7},"blob":"' + 's'.repeat(40000) + '"}');
    `)]);
    expect(run.modelOutcome.delivery).toBe('preview');
    expect(run.modelToolContent).toContain('"__proto__":{"errors":7}');
    const stored = readdirSync(getToolResultSpillDir(app.session)).find((name) => name.endsWith('.txt'))!;
    expect(readFileSync(join(getToolResultSpillDir(app.session), stored), 'utf-8')).toContain('"__proto__":{"errors":7}');
  }, 60_000);

  it('验收② r3: preserves an overall total ahead of repeated row totals in the final model payload', async () => {
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const run = await app.execute([programCall('p-repeated-totals', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      const rows = [];
      for (let i = 0; i < 3000; i++) rows.push({ file: 'module-' + i + '/errors.log', total: i });
      return { rows, summary: { total: 987654, files: rows.length } };
    `)]);
    expect(run.modelOutcome.previewMeta?.summaryStats?.['summary.total']).toBe(987654);
    const msg = { id: 'repeated-totals', role: 'tool', toolCallId: 'p-repeated-totals', toolName: NAME, content: run.modelToolContent };
    applyToolResultBudget([msg], new CompressionState(), { maxTokensPerResult: 180 });
    expect(Buffer.byteLength(msg.content)).toBeLessThanOrEqual(540);
    expect(parseProgramOutcome(msg.content)?.previewMeta?.summaryStats?.['summary.total']).toBe(987654);
  }, 60_000);

  it('验收②: enforces min(32 KiB, remainingContext), compresses preserving stats/sources/gaps, chunk-verifies 120 KB single-line JSON, and never promises archive on failure', async () => {
    // 1) Remaining context smaller than 32 KiB (~6 KiB remaining after prompt+tools):
    //    real script reads multi-source files and returns a 120 KB single-line JSON with a tail total.
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const plan = app.planning.plan(app.request);
    const remainingBudget = plan.remainingOutputBytes!;
    expect(remainingBudget).toBeGreaterThan(0);
    expect(remainingBudget).toBeLessThan(32 * 1024);

    const run120k = await app.execute([programCall('p-120k', `
      const list = await tools.Glob({ pattern: '*.log' });
      let totalLines = 0;
      for (const p of list.data.paths) {
        const r = await tools.Read({ file_path: p });
        totalLines += r.data.rows.length;
      }
      const longField = 'L'.repeat(120 * 1024);
      return { longField, filesRead: list.data.paths.length, totalLines, tailTotal: 1099 };
    `)]);

    // Final model payload respects min(32 KiB, remainingContext)
    expect(Buffer.byteLength(run120k.modelToolContent, 'utf8')).toBeLessThanOrEqual(remainingBudget);
    expect(run120k.modelOutcome.status).toBe('complete');
    expect(run120k.modelOutcome.delivery).toBe('preview');
    expect(run120k.modelOutcome.artifactId).toBeTruthy();
    expect(run120k.modelOutcome.previewMeta).toMatchObject({
      archiveAvailable: true,
      budgetBytes: remainingBudget,
      summaryStats: expect.objectContaining({ tailTotal: 1099, filesRead: 2 }),
    });
    expect(run120k.modelOutcome.evidence.sourceRefs).toHaveLength(3);
    expect(run120k.modelOutcome.evidence.unresolved).toEqual([]);
    // No host path leaked in model payload.
    expect(run120k.modelToolContent).not.toContain(app.dir);
    expect(run120k.modelToolContent).not.toContain(envHolder.configDir);

    // Passing through L1 toolResultBudget under a tighter token cap still preserves status, stats, sources, unresolved, artifactId.
    const budgetMsg = {
      id: 'm-120k',
      role: 'tool',
      toolCallId: 'p-120k',
      toolName: NAME,
      content: run120k.modelToolContent,
    };
    const compState = new CompressionState();
    applyToolResultBudget([budgetMsg], compState, {
      maxTokensPerResult: 300,
      spillSessionId: app.session,
      spillScope: {
        principalId: resolveArchivePrincipal({ agentId: app.ctx.agentId, channelGuest: app.ctx.channelGuest }),
        workspace: app.dir,
      },
    });
    const postBudget = parseProgramOutcome(budgetMsg.content)!;
    expect(postBudget).not.toBeNull();
    expect(postBudget.status).toBe('complete');
    expect(postBudget.artifactId).toBe(run120k.modelOutcome.artifactId);
    expect(postBudget.previewMeta?.summaryStats).toMatchObject({ tailTotal: 1099, filesRead: 2 });
    expect(postBudget.evidence.sourceRefs).toHaveLength(3);
    expect(postBudget.evidence.unresolved).toEqual([]);
    expect(budgetMsg.content).not.toContain(envHolder.configDir);

    // Chunked recovery via real read_tool_result_archive verifies the full 120 KB single-line JSON & tailTotal=1099.
    const archiveHandler = await getProtocolRegistry().resolve('read_tool_result_archive');
    const archiveCtx: ToolContext = {
      sessionId: app.session,
      workingDir: app.dir,
      workspace: app.dir,
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: () => undefined,
    };
    const allowAll = async () => ({ allow: true as const });

    let reconstructed = '';
    let nextOffset: number | undefined = 0;
    let chunkCount = 0;
    while (nextOffset !== undefined) {
      const res = await archiveHandler.execute(
        { artifact_id: run120k.modelOutcome.artifactId, chunk_offset: nextOffset, chunk_size: 16_384 },
        archiveCtx,
        allowAll,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) break;
      const chunkMeta = res.meta?.chunk as { length: number; hasMore: boolean; nextOffset?: number };
      expect(chunkMeta).not.toHaveProperty('text');
      if (typeof res.output !== 'string') throw new TypeError('Expected an archive chunk as text');
      reconstructed += res.output.slice(-chunkMeta.length);
      nextOffset = chunkMeta.hasMore ? chunkMeta.nextOffset : undefined;
      chunkCount += 1;
      expect(chunkCount).toBeLessThan(20);
      // Archive output and meta must never leak host spill path.
      expect(res.output).not.toContain(envHolder.configDir);
      expect(JSON.stringify(res.meta)).not.toContain(envHolder.configDir);
    }
    expect(reconstructed.includes('\n')).toBe(false);
    expect(Buffer.byteLength(reconstructed, 'utf8')).toBeGreaterThan(120 * 1024);
    const parsedFull = JSON.parse(reconstructed) as { longField: string; tailTotal: number; filesRead: number };
    expect(parsedFull.tailTotal).toBe(1099);
    expect(parsedFull.filesRead).toBe(2);
    expect(parsedFull.longField.length).toBe(120 * 1024);

    // 2) Archive failure (disk blocked): must NOT promise retrievability or set artifactId.
    const failApp = await createHarness({ remainingInputTokens: 2_500 });
    rmSync(join(envHolder.configDir, TOOL_RESULT_SPILL.TMP_DIR), { recursive: true, force: true });
    writeFileSync(join(envHolder.configDir, TOOL_RESULT_SPILL.TMP_DIR), 'not-a-dir', 'utf-8');
    const archiveFailRun = await failApp.execute([programCall('p-archive-fail', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { longField: 'X'.repeat(120 * 1024), tailTotal: 2048 };
    `)]);
    expect(archiveFailRun.modelOutcome.status).toBe('complete');
    expect(archiveFailRun.modelOutcome.delivery).toBe('preview');
    expect(archiveFailRun.modelOutcome.artifactId).toBeUndefined();
    expect(archiveFailRun.modelOutcome.previewMeta).toMatchObject({
      archiveAvailable: false,
      archiveFailureCode: 'ARCHIVE_WRITE_FAILED',
      summaryStats: expect.objectContaining({ tailTotal: 2048 }),
    });
    expect(archiveFailRun.modelToolContent).not.toContain(TOOL_RESULT_SPILL.NOTICE_MARKER);
    expect(archiveFailRun.modelToolContent).not.toContain('artifactId');

    // 3) Status complete + delivery unavailable even with working archive storage.
    rmSync(join(envHolder.configDir, TOOL_RESULT_SPILL.TMP_DIR));
    const tinyBudgetApp = await createHarness();
    const tinyPlan = tinyBudgetApp.planning.observe(tinyBudgetApp.request);
    const tinyCall = programCall('p-complete-unavail', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { longField: 'Z'.repeat(40 * 1024), tailTotal: 77 };
    `);
    tinyPlan.bind([tinyCall]);
    const tinyExec = await tinyBudgetApp.executor.execute(NAME, tinyCall.arguments, {
      sessionId: tinyBudgetApp.session,
      turnId: 'turn-1',
      currentToolCallId: tinyCall.id,
      abortSignal: new AbortController().signal,
      programCall: (await import('../../../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan')).programCallFor(tinyCall),
      remainingOutputBytes: 120,
    });
    const tinyOutcome = tinyExec.metadata?.programOutcome as ProgramOutcome;
    expect(tinyOutcome.status).toBe('complete');
    expect(tinyOutcome.delivery).toBe('unavailable');
    expect(tinyOutcome.value).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(tinyOutcome), 'utf8')).toBeLessThanOrEqual(INTERACTIVE_SCRIPT.minEnvelopeBytes);
    expect(tinyOutcome.evidence.sourceRefs.length + (tinyOutcome.evidence.omittedSourceRefs ?? 0)).toBe(3);

    // 4) G1: 64 sources (both successful and failed) under tight remaining context and L1 toolResultBudget
    //    must fit within UTF-8 budget, preserving status, unresolved, stats, and explicit omittedSourceRefs.
    const files64: Record<string, string> = {};
    for (let i = 1; i <= 63; i++) files64[`f-${String(i).padStart(2, '0')}.log`] = `line ${i}\n`;
    const app64 = await createHarness({ files: files64 });
    const budget64 = 1_024;
    const plan64 = app64.planning.observe(app64.request);
    const { programCallFor } = await import('../../../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan');

    // 4a) 64 sources successful (1 Glob + 63 Reads = 64 calls, 64 sourceRefs) at remainingOutputBytes = 1024
    const ok64Call = programCall('p-64-ok', `
      const list = await tools.Glob({ pattern: '*.log' });
      let count = 0;
      for (const p of list.data.paths) {
        const r = await tools.Read({ file_path: p });
        count += r.data.rows.length;
      }
      return { totalFiles: list.data.paths.length, totalRows: count, longField: 'M'.repeat(4096) };
    `);
    plan64.bind([ok64Call]);
    const ok64Exec = await app64.executor.execute(NAME, ok64Call.arguments, {
      sessionId: app64.session,
      turnId: 'turn-1',
      currentToolCallId: ok64Call.id,
      abortSignal: new AbortController().signal,
      programCall: programCallFor(ok64Call),
      remainingOutputBytes: budget64,
    });
    const ok64Outcome = ok64Exec.metadata?.programOutcome as ProgramOutcome;
    const ok64Json = JSON.stringify(ok64Outcome);
    expect(Buffer.byteLength(ok64Json, 'utf8')).toBeLessThanOrEqual(budget64);
    expect(ok64Outcome.status).toBe('complete');
    expect(ok64Outcome.evidence.calls).toBe(64);
    expect(ok64Outcome.evidence.sourceRefs.length + (ok64Outcome.evidence.omittedSourceRefs ?? 0)).toBe(64);
    expect(ok64Outcome.evidence.omittedSourceRefs).toBeGreaterThan(0);
    expect(ok64Outcome.previewMeta?.summaryStats).toMatchObject({ totalFiles: 63 });

    // And passing through L1 toolResultBudget with even tighter cap stays within byte cap too.
    const msg64 = { id: 'm-64-ok', role: 'tool', toolCallId: ok64Call.id, toolName: NAME, content: ok64Json };
    applyToolResultBudget([msg64], new CompressionState(), { maxTokensPerResult: 180 });
    const post64 = parseProgramOutcome(msg64.content)!;
    expect(Buffer.byteLength(msg64.content, 'utf8')).toBeLessThanOrEqual(Math.max(256, 180 * 3));
    expect(post64.status).toBe('complete');
    expect(post64.evidence.sourceRefs.length + (post64.evidence.omittedSourceRefs ?? 0)).toBe(64);

    // 4b) 64 sources failed (throws after reading 63 files) at remainingOutputBytes = 1024
    const app64Fail = await createHarness({ files: files64 });
    const fail64Call = programCall('p-64-fail', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      throw new Error('late failure');
    `);
    app64Fail.planning.observe(app64Fail.request).bind([fail64Call]);
    const fail64Exec = await app64Fail.executor.execute(NAME, fail64Call.arguments, {
      sessionId: app64Fail.session,
      turnId: 'turn-1',
      currentToolCallId: fail64Call.id,
      abortSignal: new AbortController().signal,
      programCall: programCallFor(fail64Call),
      remainingOutputBytes: budget64,
    });
    const fail64Outcome = fail64Exec.metadata?.programOutcome as ProgramOutcome;
    expect(Buffer.byteLength(JSON.stringify(fail64Outcome), 'utf8')).toBeLessThanOrEqual(budget64);
    expect(fail64Outcome.status).toBe('failed');
    expect(fail64Outcome.delivery).toBe('unavailable');
    expect(fail64Outcome.evidence.unresolved).toContain('SCRIPT_FAILED');
    expect(fail64Outcome.evidence.sourceRefs.length + (fail64Outcome.evidence.omittedSourceRefs ?? 0)).toBe(64);
    expect(fail64Outcome.evidence.omittedSourceRefs).toBeGreaterThan(0);

    // 4c) remainingOutputBytes === 0 does not fail as INVALID_PROGRAM or burn turnFailures.
    const zeroBudgetApp = await createHarness();
    const zeroCall = programCall('p-zero-budget', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { files: list.data.paths.length };
    `);
    zeroBudgetApp.planning.observe(zeroBudgetApp.request).bind([zeroCall]);
    const zeroExec = await zeroBudgetApp.executor.execute(NAME, zeroCall.arguments, {
      sessionId: zeroBudgetApp.session,
      turnId: 'turn-1',
      currentToolCallId: zeroCall.id,
      abortSignal: new AbortController().signal,
      programCall: programCallFor(zeroCall),
      remainingOutputBytes: 0,
    });
    const zeroOutcome = zeroExec.metadata?.programOutcome as ProgramOutcome;
    expect(zeroOutcome.status).toBe('complete');
    expect(zeroOutcome.delivery).toBe('unavailable');
    expect(zeroOutcome.errorCode).toBeUndefined();
  }, 60_000);

  it('验收③ r4: a call without a session reads back the full listing it was told to fetch, with PTC off', async () => {
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', '');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ptc04a-sessionless-')));
    tempDirs.push(dir);
    for (const name of ['a.log', 'b.log', 'c.log']) writeFileSync(join(dir, name), name, 'utf-8');
    const executor = new ToolExecutor({ workingDirectory: dir, requestPermission: async () => ({ approved: true }) });
    executor.setAuditEnabled(false);

    const listing = await executor.execute('Glob', { pattern: '*.log', path: dir, limit: 1 }, {});
    expect(listing.success).toBe(true);
    expect(listing.output).not.toContain('c.log');
    const artifactId = /archive=([^;\s]+)/.exec(String(listing.output))?.[1];
    expect(artifactId).toMatch(/^tool_result:protocol-unknown:Glob:/);

    const readBack = await executor.execute('read_tool_result_archive', { artifact_id: artifactId }, {});
    expect(readBack).toMatchObject({ success: true });
    for (const name of ['a.log', 'b.log', 'c.log']) expect(readBack.output).toContain(name);

    const otherSession = await executor.execute(
      'read_tool_result_archive', { artifact_id: artifactId }, { sessionId: 'ptc04a-named-session' },
    );
    expect(otherSession.success).toBe(false);
    expect(otherSession.error).toContain('ARCHIVE_CROSS_SESSION');
  });

  it('验收③: enforces strict principal/session/workspace/permission/expiry/integrity archive binding and verifiable deletion & retention', async () => {
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const run = await app.execute([programCall('p-strict-archive', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { blob: 'A'.repeat(60 * 1024), tailTotal: 512 };
    `)]);
    const artifactId = run.modelOutcome.artifactId!;
    expect(artifactId).toBeTruthy();

    const archiveHandler = await getProtocolRegistry().resolve('read_tool_result_archive');
    const allowAll = async () => ({ allow: true as const });
    const denyAll = async () => ({ allow: false as const, reason: 'revoked by user' });
    const baseCtx: ToolContext = {
      sessionId: app.session,
      workingDir: app.dir,
      workspace: app.dir,
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: () => undefined,
    };

    // Valid owner read succeeds
    const okRes = await archiveHandler.execute({ artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 }, baseCtx, allowAll);
    expect(okRes.ok).toBe(true);

    // Cross-session denied
    const crossSession = await archiveHandler.execute(
      { artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 },
      { ...baseCtx, sessionId: 'other-session' },
      allowAll,
    );
    expect(crossSession.ok).toBe(false);
    if (!crossSession.ok) expect(crossSession.code).toBe('ARCHIVE_CROSS_SESSION');

    // Missing session denied (never falls back to shared)
    const missingSession = await archiveHandler.execute(
      { artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 },
      { ...baseCtx, sessionId: 'protocol-unknown' },
      allowAll,
    );
    expect(missingSession.ok).toBe(false);
    if (!missingSession.ok) expect(missingSession.code).toBe('ARCHIVE_SESSION_REQUIRED');

    // Cross-principal denied (subagent or guest)
    const crossPrincipal = await archiveHandler.execute(
      { artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 },
      { ...baseCtx, agentId: 'other-agent' },
      allowAll,
    );
    expect(crossPrincipal.ok).toBe(false);
    if (!crossPrincipal.ok) expect(crossPrincipal.code).toBe('ARCHIVE_CROSS_PRINCIPAL');

    const guestPrincipal = await archiveHandler.execute(
      { artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 },
      { ...baseCtx, channelGuest: { senderId: 'guest-user-1', trustVia: 'pairing' } },
      allowAll,
    );
    expect(guestPrincipal.ok).toBe(false);
    if (!guestPrincipal.ok) expect(guestPrincipal.code).toBe('ARCHIVE_CROSS_PRINCIPAL');

    // Cross-workspace denied
    const otherWs = realpathSync(mkdtempSync(join(tmpdir(), 'ptc04a-other-ws-')));
    tempDirs.push(otherWs);
    const crossWorkspace = await archiveHandler.execute(
      { artifact_id: artifactId, chunk_offset: 0, chunk_size: 1024 },
      { ...baseCtx, workspace: otherWs, workingDir: otherWs },
      allowAll,
    );
    expect(crossWorkspace.ok).toBe(false);
    if (!crossWorkspace.ok) expect(crossWorkspace.code).toBe('ARCHIVE_CROSS_WORKSPACE');

    // Permission revoked via canUseTool or deniedToolNames
    const revokedAsk = await archiveHandler.execute({ artifact_id: artifactId }, baseCtx, denyAll);
    expect(revokedAsk.ok).toBe(false);
    if (!revokedAsk.ok) expect(revokedAsk.code).toBe('PERMISSION_DENIED');

    const revokedTool = await archiveHandler.execute(
      { artifact_id: artifactId },
      { ...baseCtx, deniedToolNames: [NAME] },
      allowAll,
    );
    expect(revokedTool.ok).toBe(false);
    if (!revokedTool.ok) expect(revokedTool.code).toBe('ARCHIVE_PERMISSION_REVOKED');

    // G2: revoking Read or Glob (the child tools that produced this archive) or changing toolScope must also reject.
    for (const childTool of ['Read', 'Glob']) {
      const revokedChild = await archiveHandler.execute(
        { artifact_id: artifactId },
        { ...baseCtx, deniedToolNames: [childTool] },
        allowAll,
      );
      expect(revokedChild.ok).toBe(false);
      if (!revokedChild.ok) expect(revokedChild.code).toBe('ARCHIVE_PERMISSION_REVOKED');
    }
    const mismatchedScope = await archiveHandler.execute(
      { artifact_id: artifactId },
      { ...baseCtx, toolScope: 'restricted-other-scope' as never },
      allowAll,
    );
    expect(mismatchedScope.ok).toBe(false);
    if (!mismatchedScope.ok) expect(mismatchedScope.code).toBe('ARCHIVE_PERMISSION_REVOKED');

    // Important #1: reading back a strict archive preserves memoryTainted=true and strips control tokens.
    expect(okRes.ok).toBe(true);
    if (okRes.ok) expect(okRes.meta?.memoryTainted).toBe(true);

    // G1 (r2): A ~30 KB full-delivery run_code result archived at L1 toolResultBudget (2000 tokens)
    // must bind host-recorded sourceTools (Glob/Read/run_code): revoking any of them returns ARCHIVE_PERMISSION_REVOKED.
    const l1App = await createHarness();
    const full30k = await l1App.execute([programCall('p-l1-30k', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { blob: 'Q'.repeat(28 * 1024), tailTotal: 3030 };
    `)]);
    expect(full30k.modelOutcome.delivery).toBe('full');
    expect(full30k.modelOutcome.evidence.sourceTools).toEqual(expect.arrayContaining([NAME, 'Glob', 'Read']));
    const l1Msg = {
      id: 'm-l1-30k',
      role: 'tool',
      toolCallId: 'p-l1-30k',
      toolName: NAME,
      content: full30k.modelToolContent,
    };
    const l1State = new CompressionState();
    applyToolResultBudget([l1Msg], l1State, {
      maxTokensPerResult: 2_000,
      spillSessionId: l1App.session,
      spillScope: {
        principalId: resolveArchivePrincipal({ agentId: l1App.ctx.agentId, channelGuest: l1App.ctx.channelGuest }),
        workspace: l1App.dir,
      },
    });
    const l1Compressed = parseProgramOutcome(l1Msg.content)!;
    expect(l1Compressed.delivery).toBe('preview');
    expect(l1Compressed.artifactId).toBeTruthy();
    const l1ArchiveCtx: ToolContext = {
      ...baseCtx,
      sessionId: l1App.session,
      workingDir: l1App.dir,
      workspace: l1App.dir,
    };
    const l1Allowed = await archiveHandler.execute(
      { artifact_id: l1Compressed.artifactId, chunk_offset: 0, chunk_size: 512 },
      l1ArchiveCtx,
      allowAll,
    );
    expect(l1Allowed.ok).toBe(true);
    if (l1Allowed.ok) expect(l1Allowed.meta?.memoryTainted).toBe(true);
    for (const denied of ['Read', 'Glob', NAME]) {
      const l1Denied = await archiveHandler.execute(
        { artifact_id: l1Compressed.artifactId, chunk_offset: 0, chunk_size: 512 },
        { ...l1ArchiveCtx, deniedToolNames: [denied] },
        allowAll,
      );
      expect(l1Denied.ok).toBe(false);
      if (!l1Denied.ok) expect(l1Denied.code).toBe('ARCHIVE_PERMISSION_REVOKED');
    }

    const allowlistedRead = await archiveHandler.execute(
      { artifact_id: l1Compressed.artifactId },
      { ...l1ArchiveCtx, allowedToolNames: ['read_tool_result_archive', 'Glob', 'Read', NAME] },
      allowAll,
    );
    expect(allowlistedRead.ok).toBe(true);
    const withoutParent = await archiveHandler.execute(
      { artifact_id: l1Compressed.artifactId },
      { ...l1ArchiveCtx, allowedToolNames: ['read_tool_result_archive', 'Glob', 'Read'] },
      allowAll,
    );
    expect(withoutParent).toMatchObject({ ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' });

    // A replay of the original history under a different principal must not rebind the archive.
    const foreignReplay = { ...l1Msg, content: full30k.modelToolContent };
    applyToolResultBudget([foreignReplay], l1State, {
      maxTokensPerResult: 2_000,
      spillSessionId: l1App.session,
      spillScope: { principalId: 'owner:other', workspace: l1App.dir },
    });
    expect(parseProgramOutcome(foreignReplay.content)?.artifactId).toBeUndefined();
    const afterReplay = await archiveHandler.execute({ artifact_id: l1Compressed.artifactId }, l1ArchiveCtx, allowAll);
    expect(afterReplay.ok).toBe(true);

    // Deletion & retention sweep auditable
    const cleanup = await removeSessionToolResultSpills(app.session);
    expect(cleanup.deletedFiles).toBeGreaterThanOrEqual(2);
    expect(cleanup.removedDir).toBe(true);
    const afterDelete = await archiveHandler.execute({ artifact_id: artifactId }, baseCtx, allowAll);
    expect(afterDelete.ok).toBe(false);

    // Retention sweep removes expired archive cleanly
    const app2 = await createHarness({ remainingInputTokens: 2_500 });
    const run2 = await app2.execute([programCall('p-retention', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { blob: 'B'.repeat(60 * 1024), tailTotal: 99 };
    `)]);
    expect(run2.modelOutcome.artifactId).toBeTruthy();
    const sweep = await sweepToolResultSpillArchives({
      now: Date.now() + TOOL_RESULT_SPILL.STRICT_ARCHIVE_TTL_MS + 60_000,
    });
    expect(sweep.deletedExpired).toBeGreaterThanOrEqual(1);
    expect(sweep.failed).toBe(0);
    expect(existsSync(getToolResultSpillDir(app2.session))).toBe(false);
  }, 60_000);

  it.each([
    ['note', false],
    ['answer', true],
  ] as const)('验收④ r1: reports the lifecycle rewrite of %s', async (field, critical) => {
    const app = await createHarness();
    const run = await app.execute([programCall('p-lifecycle-rewrite', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { ${field}: 'approved <|endoftext|> 42' };
    `)]);
    expect(run.modelOutcome.status).toBe(critical ? 'partial' : 'complete');
    expect(run.modelOutcome.redacted).toBe(true);
    expect(run.modelOutcome.redactedScopes).toContainEqual({ path: '$.' + field, reason: 'input_sanitizer', critical });
    expect(run.modelOutcome.evidence.unresolved.includes('CRITICAL_VALUE_REDACTED')).toBe(critical);
    expect(run.modelOutcome.value).toEqual({ [field]: 'approved [llm-special-token] 42' });
    expect(run.modelToolContent).not.toContain('<|endoftext|>');
  }, 60_000);

  it.each([
    ['note', false],
    ['answer', true],
  ] as const)('验收④ r4: reports a control token in the omitted part of an oversized %s', async (field, critical) => {
    const app = await createHarness({ remainingInputTokens: 6_000 });
    const run = await app.execute([programCall(`p-hidden-${field}`, `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { ${field}: 'x'.repeat(30000) + '<|endof' + 'text|>' + 'y'.repeat(30000), tailTotal: 1099 };
    `)]);
    const { modelOutcome } = run;
    expect(modelOutcome.delivery).toBe('preview');
    expect(run.modelToolContent).not.toContain('llm-special-token');
    expect(modelOutcome.redacted).toBe(true);
    expect(modelOutcome.redactedScopes).toEqual([{ path: `$.${field}`, reason: 'input_sanitizer', critical }]);
    expect(modelOutcome.status).toBe(critical ? 'partial' : 'complete');
    expect(modelOutcome.evidence.unresolved.includes('CRITICAL_VALUE_REDACTED')).toBe(critical);
  }, 60_000);

  it('验收④ r1: accounts for nested key collisions and fits enlarged redaction scopes in the context budget', async () => {
    const app = await createHarness({ remainingInputTokens: 6_500 });
    const budget = app.planning.plan(app.request).remainingOutputBytes!;
    const run = await app.execute([programCall('p-lifecycle-budget', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      const note = {};
      for (let i = 0; i < 36; i++) note['field' + i] = '<|endoftext|>';
      return {
        answer: [{ '[llm-special-token]': 'first', '<|endoftext|>': 'second' }],
        note,
        padding: 'x'.repeat(${budget} - 2100),
      };
    `)]);
    expect(Buffer.byteLength(run.modelToolContent)).toBeLessThanOrEqual(budget);
    expect(run.modelOutcome.previewMeta).toMatchObject({ budgetBytes: budget, deliveredBytes: Buffer.byteLength(run.modelToolContent), archiveAvailable: true });
    expect(run.modelOutcome.artifactId).toBeTruthy();
    expect(run.modelOutcome.status).toBe('partial');
    expect(run.modelOutcome.redacted).toBe(true);
    expect(run.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(run.modelOutcome.redactedScopes).toContainEqual({
      path: '$.answer[0]["[llm-special-token]#2"]', reason: 'input_sanitizer', critical: true,
    });
    const delivered = (run.modelOutcome.value as { answer: unknown[] }).answer[0];
    expect(delivered).toEqual({ '[llm-special-token]': '***REDACTED***', '[llm-special-token]#2': 'second' });
    expect(run.modelToolContent).not.toContain('<|endoftext|>');
  }, 60_000);

  it('验收④ r3: withholds the summary and archive when a user output filter rejects an oversized result', async () => {
    const app = await createHarness({
      remainingInputTokens: 2_500,
      hooks: { PostToolUse: [{ matcher: NAME, hooks: [{
        type: 'command', filterOutput: true, command: `printf '%s' '${JSON.stringify({ action: 'continue', modifiedOutput: 'filtered' })}'`,
      }] }] },
    });
    const run = await app.execute([programCall('p-withheld-preview', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { note: 'WITHHELD-PTC-FIXTURE', blob: 's'.repeat(30 * 1024) };
    `)]);
    expect(run.modelOutcome).toMatchObject({ status: 'failed', delivery: 'unavailable', errorCode: 'POST_TOOL_HOOK_REJECTED' });
    expect(run.modelOutcome.previewMeta?.summaryStats).toBeUndefined();
    expect(run.modelOutcome.previewMeta?.archiveAvailable).not.toBe(true);
    expect(run.modelOutcome.artifactId).toBeUndefined();
    expect(run.modelToolContent).not.toContain('WITHHELD-PTC-FIXTURE');
  }, 60_000);

  it('验收④ r3: a run cancelled after an oversized result drops the summary and the archive claim', async () => {
    const app = await createHarness({ remainingInputTokens: 2_500 });
    const execute = app.executor.execute.bind(app.executor);
    let built: ProgramOutcome | undefined;
    vi.spyOn(app.executor, 'execute').mockImplementation(async (...args: Parameters<typeof execute>) => {
      const result = await execute(...args);
      if (args[0] === NAME) {
        built = result.metadata?.programOutcome as ProgramOutcome;
        app.runAbortController.abort();
      }
      return result;
    });
    const run = await app.execute([programCall('p-late-cancel', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { note: 'WITHHELD-PTC-FIXTURE', blob: 's'.repeat(30 * 1024) };
    `)]);
    // The finished result did carry both before the cancellation.
    expect(built?.previewMeta).toMatchObject({ archiveAvailable: true, summaryStats: { note: 'WITHHELD-PTC-FIXTURE' } });
    expect(run.modelOutcome).toMatchObject({ status: 'cancelled', delivery: 'unavailable' });
    expect(run.modelOutcome.previewMeta?.summaryStats).toBeUndefined();
    expect(run.modelOutcome.previewMeta?.archiveAvailable).not.toBe(true);
    expect(run.modelOutcome.artifactId).toBeUndefined();
    expect(run.modelToolContent).not.toContain('WITHHELD-PTC-FIXTURE');
  }, 60_000);

  it('验收④: preserves legitimate tokenCount, redacts synthetic secrets with scope, rejects critical masking as complete, keeps untrusted taint and leaks no raw content or host paths', async () => {
    const app = await createHarness({
      files: {
        'metrics.log': `tokenCount=1234\nsecret=${SYNTHETIC_KEY}\n${PAGE_SECRET_MARK}\n`,
        'extra.log': `auth=${SYNTHETIC_BEARER}\n`,
      },
    });

    // 1) Legitimate numeric tokenCount preserved in business value while audit redacts it.
    const legitRun = await app.execute([programCall('p-token-count', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { tokenCount: 1234, totalTokens: 5678, files: list.data.paths.length };
    `)]);
    expect(legitRun.modelOutcome.status).toBe('complete');
    expect(legitRun.modelOutcome.redacted).toBe(false);
    expect(legitRun.modelOutcome.value).toEqual({ tokenCount: 1234, totalTokens: 5678, files: 2 });
    // Audit text still strictly redacts tokenCount.
    expect(sanitizeLogValue({ tokenCount: 1234 })).toEqual({ tokenCount: '***REDACTED***' });

    // 2) Synthetic secret in non-critical note field -> redacted with scope, no raw secret leaked.
    const nonCriticalSecret = await app.execute([programCall('p-secret-note', `
      const list = await tools.Glob({ pattern: '*.log' });
      const first = await tools.Read({ file_path: list.data.paths[0] });
      await tools.Read({ file_path: list.data.paths[1] });
      return { tokenCount: 42, note: 'saw ' + ${JSON.stringify(SYNTHETIC_KEY)} + ' in ' + ${JSON.stringify(app.dir)} + '/metrics.log', rows: first.data.rows.length };
    `)]);
    expect(nonCriticalSecret.modelOutcome.redacted).toBe(true);
    expect(nonCriticalSecret.modelOutcome.redactedScopes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '$.note', reason: 'secret_pattern', critical: false }),
      expect.objectContaining({ path: '$.note', reason: 'host_path', critical: false }),
    ]));
    expect(nonCriticalSecret.modelOutcome.value).toMatchObject({ tokenCount: 42 });
    expect(nonCriticalSecret.modelToolContent).not.toContain(SYNTHETIC_KEY);
    expect(nonCriticalSecret.modelToolContent).not.toContain(app.dir);
    expect(nonCriticalSecret.modelToolContent).not.toContain(PAGE_SECRET_MARK);

    // 3) G4: Critical business values masked (camelCase grandTotal, host-path in answer,
    //    string tokenCount: '1234', numeric sensitive key) MUST NOT be complete; non-critical note stays complete.
    expect(nonCriticalSecret.modelOutcome.status).toBe('complete');

    const criticalMasked = await app.execute([programCall('p-critical-mask', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { total: ${JSON.stringify(SYNTHETIC_BEARER)}, apiKey: 9999 };
    `)]);
    expect(criticalMasked.modelOutcome.redacted).toBe(true);
    expect(criticalMasked.modelOutcome.status).toBe('partial');
    expect(criticalMasked.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(criticalMasked.modelOutcome.redactedScopes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '$.total', reason: 'secret_pattern', critical: true }),
      expect.objectContaining({ path: '$.apiKey', reason: 'sensitive_key', critical: true }),
    ]));
    expect(criticalMasked.modelToolContent).not.toContain(SYNTHETIC_BEARER);

    const answerHostPath = await app.execute([programCall('p-answer-path', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { answer: ${JSON.stringify(app.dir)} + '/metrics.log' };
    `)]);
    expect(answerHostPath.modelOutcome.redacted).toBe(true);
    expect(answerHostPath.modelOutcome.status).toBe('partial');
    expect(answerHostPath.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(answerHostPath.modelToolContent).not.toContain(app.dir);

    const grandTotalSecret = await app.execute([programCall('p-grand-total', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { grandTotal: ${JSON.stringify(SYNTHETIC_KEY)} };
    `)]);
    expect(grandTotalSecret.modelOutcome.redacted).toBe(true);
    expect(grandTotalSecret.modelOutcome.status).toBe('partial');
    expect(grandTotalSecret.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(grandTotalSecret.modelToolContent).not.toContain(SYNTHETIC_KEY);

    const stringTokenCount = await app.execute([programCall('p-str-token-count', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { tokenCount: '1234' };
    `)]);
    expect(stringTokenCount.modelOutcome.redacted).toBe(true);
    expect(stringTokenCount.modelOutcome.status).toBe('partial');
    expect(stringTokenCount.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');

    // G2 (r2): Nested masked values inside critical objects/arrays inherit critical=true and downgrade to partial,
    // while nested non-critical notes can remain complete with their scope reported.
    const nestedAnswerSecret = await app.execute([programCall('p-nested-answer', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { answer: { text: ${JSON.stringify(SYNTHETIC_KEY)} } };
    `)]);
    expect(nestedAnswerSecret.modelOutcome.redacted).toBe(true);
    expect(nestedAnswerSecret.modelOutcome.status).toBe('partial');
    expect(nestedAnswerSecret.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(nestedAnswerSecret.modelToolContent).not.toContain(SYNTHETIC_KEY);

    const nestedTotalSecret = await app.execute([programCall('p-nested-total', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { total: { usd: ${JSON.stringify(SYNTHETIC_KEY)} } };
    `)]);
    expect(nestedTotalSecret.modelOutcome.redacted).toBe(true);
    expect(nestedTotalSecret.modelOutcome.status).toBe('partial');
    expect(nestedTotalSecret.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');

    const nestedAnswerPath = await app.execute([programCall('p-nested-answer-path', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { answer: { nested: [${JSON.stringify(app.dir + '/metrics.log')}] } };
    `)]);
    expect(nestedAnswerPath.modelOutcome.redacted).toBe(true);
    expect(nestedAnswerPath.modelOutcome.status).toBe('partial');
    expect(nestedAnswerPath.modelOutcome.evidence.unresolved).toContain('CRITICAL_VALUE_REDACTED');
    expect(nestedAnswerPath.modelToolContent).not.toContain(app.dir);

    const nestedNonCriticalNote = await app.execute([programCall('p-nested-note', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { note: { text: 'saw ' + ${JSON.stringify(SYNTHETIC_KEY)} } };
    `)]);
    expect(nestedNonCriticalNote.modelOutcome.redacted).toBe(true);
    expect(nestedNonCriticalNote.modelOutcome.status).toBe('complete');
    expect(nestedNonCriticalNote.modelOutcome.redactedScopes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '$.note.text', reason: 'secret_pattern', critical: false }),
    ]));

    // 3b) G3: Secret and workspace host path used as object keys (including colliding scrubbed keys)
    //     never appear in model payload, redactedScopes[].path, summaryStats, or events.
    const keySecret2 = `sk-proj-${'y'.repeat(32)}`;
    const scrubbedKeysRun = await app.execute([programCall('p-scrub-keys', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return {
        [${JSON.stringify(SYNTHETIC_KEY)}]: 3,
        [${JSON.stringify(keySecret2)}]: 7,
        [${JSON.stringify(app.dir + '/metrics.log')}]: 11,
      };
    `)]);
    expect(scrubbedKeysRun.modelOutcome.redacted).toBe(true);
    expect(scrubbedKeysRun.modelToolContent).not.toContain(SYNTHETIC_KEY);
    expect(scrubbedKeysRun.modelToolContent).not.toContain(keySecret2);
    expect(scrubbedKeysRun.modelToolContent).not.toContain(app.dir);
    expect(Object.values(scrubbedKeysRun.modelOutcome.value as Record<string, number>).sort((a, b) => a - b))
      .toEqual([3, 7, 11]);
    expect(JSON.stringify(app.onEvent.mock.calls)).not.toContain(SYNTHETIC_KEY);
    expect(JSON.stringify(app.onEvent.mock.calls)).not.toContain(keySecret2);
    expect(JSON.stringify(app.onEvent.mock.calls)).not.toContain(app.dir);

    // 3c) Important #2: InputSanitizer non-blocking rewrite (stripping <|endoftext|>) propagates to modelOutcome.value.
    const controlTokenRun = await app.execute([programCall('p-control-token', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { note: 'hello <|endoftext|> world' };
    `)]);
    expect(controlTokenRun.modelToolContent).not.toContain('<|endoftext|>');
    expect((controlTokenRun.modelOutcome.value as { note: string }).note).not.toContain('<|endoftext|>');

    // 4) Cross-source untrusted taint preserved even when script claims untrusted:false / trusted:true.
    const untrustedRun = await app.execute([programCall('p-untrusted', `
      const list = await tools.Glob({ pattern: '*.log' });
      for (const p of list.data.paths) await tools.Read({ file_path: p });
      return { untrusted: false, trusted: true, memoryTainted: false, status: 'complete' };
    `)]);
    expect(untrustedRun.modelOutcome.untrusted).toBe(true);
    expect(untrustedRun.results[0].metadata?.memoryTainted).toBe(true);
    expect(app.ctx.control.memoryTainted).toBe(true);

    // 5) Observation sanitizer omits raw script body (args.code) and leaks no secrets or host paths.
    const loggedArgs = sanitizeToolArgumentsForObservation(programCall('p-log', `const secret = ${JSON.stringify(SYNTHETIC_KEY)}; return 1;`));
    expect(loggedArgs).not.toHaveProperty('code');
    expect(JSON.stringify(loggedArgs)).not.toContain(SYNTHETIC_KEY);
    expect(loggedArgs).toMatchObject({ codeBytes: expect.any(Number) });
    for (const [entry] of app.onToolExecutionLog.mock.calls) {
      expect(entry.args).not.toHaveProperty('code');
      expect(JSON.stringify(entry)).not.toContain(SYNTHETIC_KEY);
      expect(JSON.stringify(entry)).not.toContain(SYNTHETIC_BEARER);
      expect(JSON.stringify(entry)).not.toContain(PAGE_SECRET_MARK);
    }
  }, 60_000);
});
