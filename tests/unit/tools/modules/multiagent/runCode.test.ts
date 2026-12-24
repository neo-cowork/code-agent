// N-PTC-02B2: the synchronous program on its production chain.
//
// The entry is the engine, reached exactly as a model response reaches it: the request
// plan binds the live call object, executeToolsWithHooks dispatches it, the executor
// admits it, the handler starts the isolated process, and every child RPC returns
// through the nested chain to the same executor. Nothing in between is replaced.
//
// Stand-ins sit only on the outermost I/O:
// - the approval handler (the person answering the card);
// - telemetry, citation, file-watcher and git services;
// - a wrapper around the real process spawner that records the real processes;
// - where a test needs a child to stay in flight, a gate in front of the real Read
//   handler standing for a slow disk.
// Hooks are the real HookManager reading a real hooks.json from a temporary home. The
// database is the host's own SQLite in a private data directory, so what a program
// leaves behind is read back from the real ledger.

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ spawned: [] as ChildProcessWithoutNullStreams[] }));
const dbHolder = vi.hoisted(() => ({ current: null as unknown }));

// The host's own SQLite ledger, real, in a private data directory.
vi.unmock('better-sqlite3');
vi.mock('../../../../../src/host/services/core/database/nativeLoader', async () => {
  const module = await import('better-sqlite3');
  return { loadBetterSqlite3: () => module.default };
});
vi.mock('../../../../../src/host/services/core/databaseService', async () => {
  const actual = await vi.importActual<typeof import('../../../../../src/host/services/core/databaseService')>(
    '../../../../../src/host/services/core/databaseService',
  );
  return {
    ...actual,
    getDatabase: () => {
      if (!dbHolder.current) throw new Error('Database not initialized');
      return dbHolder.current as ReturnType<typeof actual.getDatabase>;
    },
  };
});

vi.mock('../../../../../src/host/agent/scriptRuntime/processKernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/agent/scriptRuntime/processKernel')>();
  return {
    ...actual,
    spawnSandboxProcess: (...args: Parameters<typeof actual.spawnSandboxProcess>) => {
      const child = actual.spawnSandboxProcess(...args);
      boundary.spawned.push(child);
      return child;
    },
  };
});

vi.mock('../../../../../src/host/services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../src/host/services')>()),
  getLangfuseService: () => ({ startNestedSpan: vi.fn(), endSpan: vi.fn() }),
}));

vi.mock('../../../../../src/host/services/citation/citationService', () => ({
  getCitationService: () => ({ extractAndStore: vi.fn().mockReturnValue([]) }),
}));

vi.mock('../../../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({ getRecentExternalChanges: vi.fn().mockReturnValue([]), markAsAgentModified: vi.fn() }),
}));

vi.mock('../../../../../src/host/services/git/gitStatusService', () => ({
  getGitStatusService: () => ({ onPostToolUse: vi.fn() }),
}));

import { ToolExecutionEngine } from '../../../../../src/host/agent/runtime/toolExecutionEngine';
import type { RuntimeContext } from '../../../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../../../src/host/agent/runtime/turnState';
import { ensureUniqueToolCallIds } from '../../../../../src/host/agent/runtime/toolCallIdUniqueness';
import { ControlState } from '../../../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../../../src/host/agent/runtime/artifactState';
import { AntiPatternDetector } from '../../../../../src/host/agent/antiPattern/detector';
import { beginToolPlanning, programCallFor } from '../../../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan';
import type { ContextAssemblyCtx } from '../../../../../src/host/agent/runtime/contextAssembly/shared';
import { InteractiveTurn } from '../../../../../src/host/agent/scriptRuntime/interactiveTurn';
import { NestedToolQueue } from '../../../../../src/host/agent/toolExecution/parallelStrategy';
import { HookManager } from '../../../../../src/host/hooks/hookManager';
import type { HooksConfig } from '../../../../../src/host/hooks/configParser';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../../../src/host/tools/protocolRegistry';
import { getAllToolDefinitions, getToolDefinitionWithCloudMeta } from '../../../../../src/host/tools/dispatch/toolDefinitions';
import { pageAdapters } from '../../../../../src/host/tools/programmaticDeclaration';
import { getPtcProjectedTools } from '../../../../../src/host/tools/modules/multiagent/workflow.schema';
import { readSchema } from '../../../../../src/host/tools/modules/file/read.schema';
import { ToolExecutor, type ToolExecutorConfig } from '../../../../../src/host/tools/toolExecutor';
import { getToolLedgerSink } from '../../../../../src/host/tools/toolLedgerSink';
import { getToolCache } from '../../../../../src/host/services/infra/toolCache';
import { DatabaseService } from '../../../../../src/host/services/core/databaseService';
import { fileReadTracker } from '../../../../../src/host/tools/fileReadTracker';
import { clearApprovalWait } from '../../../../../src/host/tools/toolExecutionTelemetry';
import { getDenialRegistry } from '../../../../../src/host/security/denialRegistry';
import { terminateSandbox } from '../../../../../src/host/agent/scriptRuntime/processKernel';
import { CONFIG_DIR_NEW } from '../../../../../src/shared/constants/configDir';
import { INTERACTIVE_SCRIPT as limits } from '../../../../../src/shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../../../src/shared/constants/scriptRuntime';
import { AgentFailureCode } from '../../../../../src/shared/contract';
import type { ToolCall, ToolResult } from '../../../../../src/shared/contract';
import type { PermissionAskResult } from '../../../../../src/shared/contract/permission';
import type { ToolContext, ToolSchema } from '../../../../../src/host/protocol/tools';

const NAME = SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
// Raw page content that only the program may see.
const MARK = 'PAGE-ONLY-7f3a91';
const readAlpha = "tools.Read({file_path:'alpha.txt'})";
const readBeta = "tools.Read({file_path:'beta.txt'})";
const twoReads = `await ${readAlpha}; await ${readBeta}; return true`;

const program = (id: string, code: string, extra: Record<string, unknown> = {}): ToolCall =>
  ({ id, name: NAME, arguments: { code, purpose: 'Count the two fixture files', ...extra } });
const call = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: NAME, arguments: args });
const reaped = (pid: number) => expect(() => process.kill(-pid, 0), `process group ${pid} still alive`).toThrow(/ESRCH/);
const until = (condition: () => boolean, timeout = 8000) =>
  vi.waitFor(() => expect(condition(), 'condition').toBe(true), { timeout, interval: 20 });
// Every program is a real sandboxed process, started, sampled and reaped, which costs
// seconds each on a loaded shared runner. A test's time follows the number of programs
// it starts; each wait inside a program keeps its own short bound above.
const timeFor = (programs: number) => 20_000 + programs * 10_000;
// Raw stdout lines for the evidence file. Values only, never paths, and every value is
// read back from the run, not written in here.
const evidence = (name: string, data: Record<string, unknown>) =>
  process.stdout.write(`[run_code] ${JSON.stringify({ name, ...data })}\n`);

let home: string;
let work: string[];
let sessions = 0;
// Private to this file: the data directory holds the database and is also where the
// emergency sentinel is read from, so one created here is never seen by another file.
let dataDir = '';
let previousDataDir: string | undefined;
let database: DatabaseService | null = null;

beforeAll(async () => {
  previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'run-code-data-')));
  process.env.CODE_AGENT_DATA_DIR = dataDir;
  database = new DatabaseService(dataDir);
  dbHolder.current = database;
  try {
    await database.initialize();
  } catch (error) {
    database.close();
    dbHolder.current = null;
    database = null;
    throw error;
  }
}, 30_000);

afterAll(() => {
  dbHolder.current = null;
  database?.close();
  database = null;
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
  else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
});

beforeEach(() => {
  boundary.spawned.length = 0;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'run-code-home-')));
  work = [];
  // Hooks, permission rules and policies are read from this empty home, never from
  // the real one.
  vi.stubEnv('HOME', home);
  vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test');
  // Built under the opt-in, so the program's executable side exists.
  resetProtocolRegistry();
  restoreAdapters();
  getDenialRegistry().clearAll();
  getToolCache().clear();
  fileReadTracker.clear();
});

afterEach(() => {
  clearApprovalWait('parent');
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  restoreAdapters();
  resetProtocolRegistry();
  for (const dir of [home, ...work]) rmSync(dir, { recursive: true, force: true });
});

// The page adapters the host installs for Read and Glob are the real ones. A case that
// needs one missing or of another version puts the real set back afterwards.
const adapters = pageAdapters as Map<ToolSchema, number>;
const installed = [...adapters];
const restoreAdapters = () => {
  adapters.clear();
  for (const [schema, version] of installed) adapters.set(schema, version);
};
// Puts the adapters and the registry back for the next harness of the same test.
const restoreRegistry = () => {
  restoreAdapters();
  resetProtocolRegistry();
};
// The emergency sentinel, in this file's own data directory.
const sentinelPath = () => join(dataDir, 'ESTOP');

async function open(options: {
  approve?: ToolExecutorConfig['requestPermission'];
  hooks?: HooksConfig;
  // Runs when a child's real read has returned; `index` counts from zero.
  afterChild?: (index: number) => void;
} = {}) {
  // A previous harness in the same test left nothing spied.
  vi.restoreAllMocks();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'run-code-work-')));
  work.push(dir);
  // A fresh session per harness: a refusal recorded for one never reaches another.
  const session = `run-code-session-${++sessions}`;
  writeFileSync(join(dir, 'alpha.txt'), `alpha one\n${MARK}\nalpha three\n`);
  writeFileSync(join(dir, 'beta.txt'), 'beta one\n');

  // A real hooks.json in the temporary home: every tool event appends one line.
  const hookLog = join(dir, 'hooks.log');
  const recorder = join(home, 'record-hook.sh');
  writeFileSync(recorder, '#!/bin/sh\nprintf \'%s %s\\n\' "$HOOK_EVENT" "$HOOK_TOOL_NAME" >> "$1"\n');
  mkdirSync(join(home, CONFIG_DIR_NEW, 'hooks'), { recursive: true });
  const record = { hooks: [{ type: 'command' as const, command: `sh '${recorder}' '${hookLog}'` }] };
  writeFileSync(join(home, CONFIG_DIR_NEW, 'hooks', 'hooks.json'), JSON.stringify(options.hooks ?? {
    PreToolUse: [record], PostToolUse: [record],
  } satisfies HooksConfig));
  const hookManager = new HookManager({ workingDirectory: dir });
  await hookManager.initialize();

  const ask = vi.fn(options.approve ?? (async (): Promise<PermissionAskResult> => ({ approved: true })));
  const executor = new ToolExecutor({ workingDirectory: dir, requestPermission: ask });
  executor.setAuditEnabled(false);
  const runAbortController = new AbortController();
  const onEvent = vi.fn();
  const injectSystemMessage = vi.fn();
  const ctx: RuntimeContext = {
    systemPrompt: '',
    modelConfig: { provider: 'custom', model: 'fixture' } as never,
    toolExecutor: executor,
    messages: [],
    onEvent,
    modelRouter: {} as never,
    maxIterations: 10,
    runId: 'run-1',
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
    turn: TurnState.forTest({ currentIterationSpanId: 'iteration-1', currentTurnId: 'turn-1', turnStartTime: Date.now(), effortLevel: 'medium' as never }),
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
  const ledger = vi.spyOn(getToolLedgerSink(), 'appendToolExecutionComplete');

  // The request's tool face: the runtime's own full enumeration, the one inference.ts
  // hands to the plan when deferred loading is off. It lists the registered entry itself.
  const registry = getProtocolRegistry();
  const tools = getAllToolDefinitions();
  const planning = beginToolPlanning({ runtime: ctx } as unknown as ContextAssemblyCtx, tools);
  const request = { requestId: 'request', provider: 'custom', model: 'fixture', messages: [], tools, supportsTool: true };
  // What the model was sent, and its answer bound to that request's live call objects.
  // One observation of the request, as the runtime opens one per provider attempt.
  const observe = () => {
    const sent = planning.plan(request);
    // Read and Glob, the two children the host has page adapters for. The entry travels
    // once, at the end of the face; the enumerated copy of it is not sent.
    expect(sent.diagnostics).toMatchObject({ mode: 'test', parentAllowed: true, sent: true, executableCount: 2, offReason: 'test' });
    expect(sent.tools.filter(tool => tool.name === NAME)).toHaveLength(1);
    expect(sent.tools.at(-1)?.name).toBe(NAME);
    return planning.observe(request);
  };
  const send = (calls: ToolCall[]) => observe().bind(calls);
  const answer = async (calls: ToolCall[]): Promise<ToolResult[]> => {
    send(calls);
    return engine.executeToolsWithHooks(calls);
  };

  // Children reaching the real Read handler, and an optional hold in front of it.
  const gate: { wait?: Promise<void> } = {};
  const children: ToolContext[] = [];
  const handler = await registry.resolve('Read');
  const realRead = handler.execute.bind(handler);
  vi.spyOn(handler, 'execute').mockImplementation(async (args, context, onProgress) => {
    children.push(context);
    if (gate.wait) await gate.wait;
    const output = await realRead(args, context, onProgress);
    options.afterChild?.(children.length - 1);
    return output;
  });
  // Every reservation the nested chain makes for a child, entered and released for real.
  const slots: Array<{ enter: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> }> = [];
  const reserve = NestedToolQueue.prototype.reserve;
  vi.spyOn(NestedToolQueue.prototype, 'reserve').mockImplementation(function (this: NestedToolQueue) {
    const slot = reserve.call(this);
    const traced = { enter: vi.fn(slot.enter), release: vi.fn(slot.release) };
    slots.push(traced);
    return traced;
  });

  const lines = () => readFileSync(hookLog, 'utf8').split('\n').filter(Boolean);
  return { dir, session, ctx, engine, executor, ask, onEvent, injectSystemMessage, runAbortController, ledger, send, observe, answer, gate, children, slots, lines };
}

type App = Awaited<ReturnType<typeof open>>;
// One observation of the request a harness binds through: its callbacks are the ones
// the model layer fires on a redispatch or a retry inside that observation.
type Observation = ReturnType<App['observe']>;
type Move = (app: App, observation?: Observation) => void | Promise<void>;

// What the model and the person finally receive for the parent.
const terminal = (result: ToolResult | undefined) =>
  ({
    success: result?.success, error: result?.error, code: result?.metadata?.code,
    terminal: (result?.metadata?.program as { terminal?: string } | undefined)?.terminal,
  });
const ended = (app: App) => app.onEvent.mock.calls.map(([event]) => event.type).filter(type => type === 'tool_call_end');
// Ledger closes for the parent in this harness's session only: a program of an earlier
// harness that ends late is not this one's.
const ledgerFor = (app: App) => app.ledger.mock.calls.map(([record]) => record)
  .filter(record => record.toolName === NAME && record.sessionId === app.session).map(record => record.status);
const readHooks = (app: App) => app.lines().filter(line => line.includes('Read'));
const spawnCount = () => boundary.spawned.length;
// Every file under a directory, as paths relative to it.
const tree = (root: string, base = root): string[] => readdirSync(root, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? tree(join(root, entry.name), base) : [relative(base, join(root, entry.name))])
  .sort();
// What this file's real database holds for one session: { table: rows }, for the tables
// that carry a session column. Read-only, plain SQL.
function sessionRows(session: string): Record<string, number> {
  const db = database!.getDb()!;
  const counts: Record<string, number> = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
  for (const { name } of tables) {
    const columns = (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(column => column.name);
    if (!columns.includes('session_id')) continue;
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${name} WHERE session_id = ?`).get(session) as { n: number };
    if (n) counts[name] = n;
  }
  return counts;
}
// The tool ledger for one session: tool, phase, status and whether a crash recovery
// may repeat the call.
type LedgerRow = { tool_name: string; phase: string; status: string | null; replay_safety: string | null };
const ledgerRows = (session: string): Array<[string, string, string | null, string | null]> =>
  (database!.getDb()!.prepare(
    'SELECT tool_name, phase, status, replay_safety FROM tool_execution_events WHERE session_id = ? ORDER BY id',
  ).all(session) as LedgerRow[]).map(row => [row.tool_name, row.phase, row.status, row.replay_safety]);
// The permission decisions recorded for one session: tool and outcome.
const decided = (session: string): Array<[string, string]> =>
  (database!.getDb()!.prepare('SELECT tool_name, final_outcome FROM permission_decisions WHERE session_id = ? ORDER BY id')
    .all(session) as Array<{ tool_name: string; final_outcome: string }>).map(row => [row.tool_name, row.final_outcome]);
const pidOf = (result: ToolResult) => (result.metadata!.program as { stats: { pid: number } }).stats.pid;
const refusedByExecutor = (error: string) => ({ success: false, error, code: error, terminal: undefined });
const refusedBeforeDispatch = (error: string) => ({ success: false, error, code: undefined, terminal: undefined });
const DISABLED = { success: false, error: 'TOOL_DISABLED_FOR_RUN', metadata: { code: 'TOOL_DISABLED_FOR_RUN' } };

// Parks the first child in front of the real read, moves the world, waits for the
// kernel to withdraw that child, then lets it go.
async function parked(move: Move, extra: Record<string, unknown> = {}) {
  const app = await open();
  let release!: () => void;
  app.gate.wait = new Promise<void>(resolve => { release = resolve; });
  const call = program('parent', twoReads, extra);
  const observation = app.observe();
  observation.bind([call]);
  const running = app.engine.executeToolsWithHooks([call]);
  await until(() => app.children.length === 1);
  try {
    await move(app, observation);
    await until(() => app.children[0].abortSignal.aborted);
  } catch (error) {
    // The program was not ended. Let what is left of it finish before the failure is
    // reported, so that nothing of it runs on into the next test.
    app.gate.wait = undefined;
    release();
    await running.catch(() => undefined);
    throw error;
  } finally {
    app.gate.wait = undefined;
    release();
  }
  const results = await running;
  return { app, result: results[0], observation };
}

// The kernel needs the macOS seatbelt or a Linux bubblewrap: the same condition as the
// kernel's own tests, and the same CI job (the darwin job of swarm-ci.yml).
describe.runIf(process.platform === 'darwin' || (process.platform === 'linux' && InteractiveTurn.supported()))('run_code on the production chain', () => {
  it('returns one parent result for the whole program and nothing else', async () => {
    const app = await open();
    const results = await app.answer([program('parent', `
      const a = await ${readAlpha};
      const b = await ${readBeta};
      return { rows: a.data.rows.map(row => row.text.length), size: a.data.rows.length + b.data.rows.length };`)]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ toolCallId: 'parent', success: true });
    // Rows come back as the file has them: the second row is as long as the marker,
    // and the last row is the empty one after the file's last newline.
    expect(JSON.parse(results[0].output as string)).toEqual({ rows: [9, MARK.length, 11, 0], size: 6 });
    expect(results[0].metadata).toMatchObject({ fromCache: false, program: { terminal: 'completed', stats: { calls: 2, peakActive: 1 } } });
    // The host's own record of what the program read: both files whole, nothing left
    // open. It names no path and quotes no text.
    const coverage = results[0].metadata?.programEvidence as { calls: number; unresolved: unknown[]; checked: Array<{ complete: boolean }> };
    expect(coverage).toMatchObject({ calls: 2, unresolved: [] });
    expect(coverage.checked).toHaveLength(2);
    for (const item of coverage.checked) expect(item.complete).toBe(true);
    expect(JSON.stringify(results[0].metadata)).not.toContain(app.dir);
    // The program had already ended when the one result came back.
    expect(boundary.spawned).toHaveLength(1);
    expect(boundary.spawned[0].exitCode === null && boundary.spawned[0].signalCode === null, 'process still running').toBe(false);
    reaped(pidOf(results[0]));
    // One parent result at the ledger sink, in the events and in what the model reads:
    // no background receipt and no second delivery.
    expect(ledgerFor(app)).toEqual(['success']);
    expect(ended(app)).toHaveLength(1);
    expect(results[0].metadata?.background).toBeUndefined();
    expect(getToolCache().isCacheable(NAME)).toBe(false);
    // Raw child text is not repeated into anything the model reads back: only the
    // value the program returned leaves the chain.
    const seen = JSON.stringify([app.ctx.messages, app.onEvent.mock.calls, app.injectSystemMessage.mock.calls, results[0].metadata]);
    expect(seen).not.toContain(MARK);
    // The host's own records, read back from a real database: the parent asked once,
    // each child and the parent left an open row and a terminal row, and nothing else
    // exists for this session. No workflow journal, no run, no task, no receipt. An
    // open program is never repeated by a crash recovery; its row says so.
    expect(sessionRows(app.session)).toEqual({ permission_decisions: 1, tool_execution_events: 6 });
    // The one decision is the parent's: a read-only child never asks.
    expect(decided(app.session).map(([tool]) => tool)).toEqual([NAME]);
    expect(ledgerRows(app.session)).toEqual([
      [NAME, 'begin', null, 'unknown'],
      ['Read', 'begin', null, 'automatic'], ['Read', 'complete', 'success', null],
      ['Read', 'begin', null, 'automatic'], ['Read', 'complete', 'success', null],
      [NAME, 'complete', 'success', null],
    ]);
    // The home's config directory holds nothing but the hooks file this harness wrote.
    expect(tree(join(home, CONFIG_DIR_NEW))).toEqual([join('hooks', 'hooks.json')]);
    evidence('sync-return', {
      output: results[0].output, stats: (results[0].metadata!.program as { stats: unknown }).stats, hooks: app.lines(),
      approvals: app.ask.mock.calls.length, queueSlots: app.slots.length, processes: spawnCount(),
      toolCallEndEvents: ended(app).length, ledger: ledgerFor(app),
      database: sessionRows(app.session), decisions: decided(app.session), ledgerRows: ledgerRows(app.session),
      coverage: { calls: coverage.calls, unresolved: coverage.unresolved, checked: coverage.checked.map(item => item.complete) },
      rawPageInHistory: seen.includes(MARK), configDirFiles: tree(join(home, CONFIG_DIR_NEW)),
    });
  });

  it('runs the first program of a response and defers every call after it', async () => {
    const app = await open();
    const results = await app.answer([
      program('first', 'return 1'),
      program('second', 'return 2'),
      { id: 'direct', name: 'Read', arguments: { file_path: 'alpha.txt' } },
    ]);
    expect(terminal(results[0])).toMatchObject({ success: true });
    expect(results[0].output).toBe('1');
    for (const result of results.slice(1)) expect(result).toMatchObject({ success: false, metadata: { skipped: true, code: 'BATCH_TERMINATED' } });
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(spawnCount()).toBe(1);
    expect(app.children).toHaveLength(0);
    evidence('barrier', {
      results: results.map(result => ({ id: result.toolCallId, ...terminal(result), skipped: result.metadata?.skipped === true })),
      approvals: app.ask.mock.calls.length, processes: spawnCount(),
    });
  });

  it('takes only a body, a purpose and an optional timeout; the host owns everything else', async () => {
    // Refused before anything is asked or started. The runtime's own validator rejects
    // missing, mistyped and undeclared fields; the executor rejects the rest.
    // `INVALID_ARGS` is the executor's own bound on the purpose, ahead of the approval.
    const invalid: Array<[string, Record<string, unknown>, 'runtime' | 'executor' | 'INVALID_ARGS']> = [
      ['no-purpose', { code: 'return 1' }, 'runtime'],
      ['no-code', { purpose: 'fixture' }, 'runtime'],
      ['text-timeout', { code: 'return 1', purpose: 'fixture', timeoutMs: '300' }, 'runtime'],
      ['numeric-code', { code: 42, purpose: 'fixture' }, 'runtime'],
      // The model's own lists, switches and plans are not parameters.
      ['own-children', { code: 'return 1', purpose: 'fixture', children: ['Bash'] }, 'runtime'],
      ['own-names', { code: 'return 1', purpose: 'fixture', names: ['Write'] }, 'runtime'],
      ['background', { code: 'return 1', purpose: 'fixture', background: true }, 'runtime'],
      ['own-plan', { code: 'return 1', purpose: 'fixture', programCall: { parentCallId: 'parent' } }, 'runtime'],
      ['empty-purpose', { code: 'return 1', purpose: '' }, 'executor'],
      ['long-purpose', { code: 'return 1', purpose: 'x'.repeat(limits.purposeChars + 1) }, 'INVALID_ARGS'],
      ['zero-timeout', { code: 'return 1', purpose: 'fixture', timeoutMs: 0 }, 'executor'],
      ['negative-timeout', { code: 'return 1', purpose: 'fixture', timeoutMs: -5 }, 'executor'],
      ['fractional-timeout', { code: 'return 1', purpose: 'fixture', timeoutMs: 1.5 }, 'executor'],
    ];
    // A program is a barrier, so each refusal is one response; four in a row at most.
    const refused: Record<string, unknown>[] = [];
    for (const group of [invalid.slice(0, 4), invalid.slice(4, 8), invalid.slice(8)]) {
      const app = await open();
      for (const [id, args, layer] of group) {
        const [result] = await app.answer([call(id, args)]);
        expect(result.toolCallId, id).toBe(id);
        expect(result.success, id).toBe(false);
        if (layer === 'runtime') expect(result.metadata, id).toMatchObject({ validationFailed: true });
        else expect(terminal(result), id).toMatchObject({ code: layer === 'executor' ? 'ARG_VALIDATION_FAILED' : layer });
        expect(app.ask, id).not.toHaveBeenCalled();
        refused.push({ case: id, layer, code: layer === 'runtime' ? 'TOOL_ARGS_INVALID' : terminal(result).code });
      }
    }
    expect(spawnCount()).toBe(0);

    const app = await open();
    // What is left after the refusals is the host's: only its children exist.
    const [chosen] = await app.answer([program('chosen', "return ['Read','Bash','Write','workflow'].map(name => typeof tools[name])")]);
    expect(JSON.parse(chosen.output as string)).toEqual(['function', 'undefined', 'undefined', 'undefined']);
    // One async function body: `return` delivers, `await` works, nothing else does.
    const bodies: Array<[string, string, string | null]> = [
      ['import', 'return import("node:fs")', 'INVALID_PROGRAM'],
      ['eval', 'return eval("1")', 'SCRIPT_FAILED'],
      ['background-child', "return tools.Read({file_path:'alpha.txt',background:true})", 'TOOL_FAILED'],
    ];
    const ran: Record<string, unknown>[] = [{ body: 'chosen', ...terminal(chosen) }];
    for (const [id, code, expected] of bodies) {
      const [result] = await app.answer([program(id, code)]);
      expect(terminal(result), id).toMatchObject({ success: false, error: expected, code: expected, terminal: expected });
      ran.push({ body: id, ...terminal(result) });
    }
    const later = await open();
    for (const [id, code, output] of [['no-return-value', 'function wrapped() { return 1 }', null], ['returned', 'return await 1', '1']] as const) {
      const [result] = await later.answer([program(id, code)]);
      expect(terminal(result), id).toMatchObject(output === null
        ? { success: false, error: 'SCRIPT_FAILED', code: 'SCRIPT_FAILED', terminal: 'SCRIPT_FAILED' }
        : { success: true });
      expect(result.output, id).toBe(output ?? undefined);
      ran.push({ body: id, ...terminal(result), output: result.output });
    }
    evidence('parameters', { refused, bodies: ran, processes: spawnCount() });
  }, timeFor(5));

  it('asks for the parent on its own; a refused parent starts nothing', async () => {
    const app = await open({ approve: async () => ({ approved: false, denialSource: 'user' }) });
    // A pre-approval held by a child says nothing about the program that would run it.
    app.ctx.control.preApprovedTools.add('Read');
    const [result] = await app.answer([program('parent', `return await ${readAlpha}`)]);
    expect(result).toMatchObject({ success: false, metadata: { executionStarted: false, failureCode: AgentFailureCode.PermissionDenied } });
    expect(terminal(result).terminal).toBeUndefined();
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(app.ask.mock.calls[0][0]).toMatchObject({ type: 'command', tool: NAME });
    expect(app.children).toHaveLength(0);
    expect(readHooks(app)).toEqual([]);
    expect(spawnCount()).toBe(0);
    evidence('parent-approval', {
      asked: app.ask.mock.calls.length, processes: spawnCount(), children: app.children.length,
      failureCode: result.metadata?.failureCode, executionStarted: result.metadata?.executionStarted,
    });
  });

  it('refuses a plan that current authorization no longer admits, before asking', async () => {
    const sentinel = sentinelPath();
    const cases: Array<[string, Move, ReturnType<typeof terminal>]> = [
      ['Read denied', app => { Object.assign(app.ctx, { deniedToolNames: ['Read'] }); }, refusedByExecutor('PROGRAM_REVOKED')],
      ['emergency stop', () => { writeFileSync(sentinel, ''); }, refusedByExecutor('PROGRAM_REVOKED')],
      ['allowlist without Read', app => { Object.assign(app.ctx, { allowedToolNames: ['Glob'] }); }, refusedBeforeDispatch('TOOL_DISABLED_FOR_RUN')],
    ];
    for (const [name, move, expected] of cases) {
      const app = await open();
      const live = program('parent', `return await ${readAlpha}`);
      app.send([live]);
      await move(app);
      const [result] = await app.engine.executeToolsWithHooks([live]);
      expect(terminal(result), name).toEqual(expected);
      expect(app.ask, name).not.toHaveBeenCalled();
      expect(app.children, name).toHaveLength(0);
      expect(spawnCount(), name).toBe(0);
      rmSync(sentinel, { force: true });
    }
    // A run allowlist that names only the program admits no child, so nothing is sent.
    const narrow = await open();
    Object.assign(narrow.ctx, { allowedToolNames: [NAME] });
    const [unsent] = await narrow.engine.executeToolsWithHooks([program('parent', `return await ${readAlpha}`)]);
    expect(terminal(unsent)).toEqual(refusedByExecutor('TOOL_DISABLED_FOR_RUN'));
    expect(narrow.ask).not.toHaveBeenCalled();
    expect(spawnCount()).toBe(0);
    evidence('authorization', { cases: cases.map(([name, , expected]) => ({ case: name, ...expected })), processes: spawnCount() });
  });

  it('refuses a plan whose identity, workspace or registry moved before the start', async () => {
    const moves: Array<[string, Move]> = [
      ['session', app => { Object.assign(app.ctx, { sessionId: 'another-session' }); }],
      ['turn', app => app.ctx.turn.beginTurn('turn-2', 'iteration-2')],
      ['workspace', app => { Object.assign(app.ctx, { workingDirectory: join(app.dir, 'moved') }); }],
      ['adapter version', () => adapters.set(readSchema, SCRIPT_RUNTIME.PROGRAMMATIC_VERSION + 1)],
      ['adapter removed', () => adapters.delete(readSchema)],
      ['registry', () => { getProtocolRegistry().unregister('Read'); }],
      ['newer request', app => beginToolPlanning({ runtime: app.ctx } as unknown as ContextAssemblyCtx, [])],
      // The provider is asked again inside the same observation: session, turn, workspace
      // and permissions all stay as they were. Only the request moves.
      ['provider retry', (_app, observation) => observation!.options.onInferenceRetry(
        { provider: 'custom', attempt: 1, maxRetries: 2, delayMs: 0, kind: 'timeout', error: 'fixture' })],
      ['provider redispatch', (_app, observation) => observation!.options.onToolDispatch('custom', 'fixture', true, [])],
    ];
    const refused: Array<[string, string | undefined]> = [];
    let asked = 0;
    for (const [name, move] of moves) {
      const app = await open();
      const live = program('parent', `return await ${readAlpha}`);
      const observation = app.observe();
      observation.bind([live]);
      await move(app, observation);
      const [result] = await app.engine.executeToolsWithHooks([live]);
      expect(terminal(result), name).toEqual(refusedByExecutor('PROGRAM_DRIFT'));
      expect(app.ask, name).not.toHaveBeenCalled();
      expect(spawnCount(), name).toBe(0);
      refused.push([name, result.error]);
      asked += app.ask.mock.calls.length;
      restoreRegistry();
    }
    evidence('drift-before-start', { cases: refused, asked, processes: spawnCount() });
  });

  it('retires what a superseded request bound; the request that replaced it still runs', async () => {
    const retry = { provider: 'custom', attempt: 1, maxRetries: 2, delayMs: 0, kind: 'timeout', error: 'fixture' } as const;
    // The engine comes to the old call after the retry: refused before anyone is asked.
    const late = await open();
    const first = late.observe();
    const stale = program('stale', `return await ${readAlpha}`);
    first.bind([stale]);
    first.options.onInferenceRetry(retry);
    expect(terminal((await late.engine.executeToolsWithHooks([stale]))[0])).toEqual(refusedByExecutor('PROGRAM_DRIFT'));
    expect(late.ask).not.toHaveBeenCalled();
    expect(spawnCount()).toBe(0);
    // Execution already holds a handle from the old request, as it does between reading
    // the binding and asking: the handle itself has gone stale.
    const held = await open();
    const second = held.observe();
    const earlier = program('earlier', `return await ${readAlpha}`);
    second.bind([earlier]);
    const handle = programCallFor(earlier)!;
    expect(handle.state()).toBe('valid');
    second.options.onToolDispatch('custom', 'fixture', true, []);
    expect(handle.state()).toBe('drift');
    expect(handle.take()).toBeUndefined();
    expect(await held.executor.execute(NAME, earlier.arguments,
      { programCall: handle, currentToolCallId: 'earlier', sessionId: held.ctx.sessionId })).toMatchObject(
      { success: false, error: 'PROGRAM_DRIFT', metadata: { code: 'PROGRAM_DRIFT' } });
    expect(held.ask).not.toHaveBeenCalled();
    // The call of the request that replaced the old one is asked for once and runs once.
    const fresh = program('fresh', `return await ${readAlpha}`);
    second.bind([fresh]);
    expect(terminal((await held.engine.executeToolsWithHooks([fresh]))[0])).toMatchObject({ success: true, terminal: 'completed' });
    expect(held.ask).toHaveBeenCalledTimes(1);
    expect(spawnCount()).toBe(1);
    evidence('superseded-request', { engineFirst: 'PROGRAM_DRIFT', handed: handle.state(), fresh: 'completed', processes: spawnCount() });
  }, timeFor(2));

  it('starts one program per live call: never a copy, a replay or another id', async () => {
    const app = await open();
    const live = program('parent', `return await ${readAlpha}`);
    // The runtime's only step between a model response and the engine hands a fresh id
    // through as the same object, and a repeated id on as another object.
    const arrived = ensureUniqueToolCallIds([live], app.ctx.messages).toolCalls;
    expect(arrived[0]).toBe(live);
    expect(ensureUniqueToolCallIds([live, { ...live }], app.ctx.messages).toolCalls[1]).not.toBe(live);
    app.send(arrived);
    const plan = programCallFor(live)!;
    const args = live.arguments;
    const borrowed = { programCall: plan, currentToolCallId: 'legacy:nested:1', sessionId: app.ctx.sessionId, turnId: 'turn-1' };
    // The legacy workflow's nested path hands a plan it borrowed: refused, plan intact.
    expect(await app.executor.execute(NAME, args, { ...borrowed, nestedToolCall: true })).toMatchObject(DISABLED);
    // The same plan under another parent id: refused the same way.
    expect(await app.executor.execute(NAME, args, borrowed)).toMatchObject(DISABLED);
    // Nested while naming the parent's own id: an inner call is never the outermost
    // one, whoever signs it. Refused before anyone is asked.
    expect(await app.executor.execute(NAME, args, { ...borrowed, nestedToolCall: true, currentToolCallId: 'parent' })).toMatchObject(DISABLED);
    expect(plan.state()).toBe('valid');
    expect(app.ask).not.toHaveBeenCalled();
    // What was stored for the model and replayed: another object with the same id and
    // arguments carries nothing.
    expect(terminal((await app.engine.executeToolsWithHooks([{ ...live }]))[0])).toEqual(refusedByExecutor('TOOL_DISABLED_FOR_RUN'));
    expect(app.ask).not.toHaveBeenCalled();
    expect(spawnCount()).toBe(0);
    // The live call itself runs once.
    expect(terminal((await app.engine.executeToolsWithHooks([live]))[0])).toMatchObject({ success: true, terminal: 'completed' });
    expect(programCallFor(live)).toBeUndefined();
    // The same live object again after it ran starts nothing and asks nothing.
    expect(plan.spent()).toBe(true);
    const againResult = (await app.engine.executeToolsWithHooks([live]))[0];
    expect(terminal(againResult)).toEqual(refusedByExecutor('TOOL_DISABLED_FOR_RUN'));
    expect(await app.executor.execute(NAME, args, { programCall: plan, currentToolCallId: 'parent', sessionId: app.ctx.sessionId }))
      .toMatchObject(DISABLED);
    expect(app.ask).toHaveBeenCalledTimes(1);
    expect(spawnCount()).toBe(1);
    evidence('single-take', { approvals: app.ask.mock.calls.length, processes: spawnCount() });
  });

  it('starts nothing in the handler either, without a plan the host issued', async () => {
    const app = await open();
    const handler = (await getProtocolRegistry().resolve(NAME))!;
    const base = {
      currentToolCallId: 'parent', sessionId: app.session, turnId: 'turn-1', workingDir: app.dir,
      abortSignal: new AbortController().signal, executeTool: async () => { throw Error('a child was asked for'); },
    } as unknown as ToolContext;
    const args = { code: `return await ${readAlpha}`, purpose: 'fixture' };
    // The handler's own gate comes first: nothing below reaches the outer approval.
    const approve = async (): Promise<never> => { throw Error('asked before checking'); };
    // No plan at all.
    const unbound = await handler.execute(args, base, approve);
    expect(unbound).toEqual({ ok: false, error: 'PROGRAM_UNBOUND', code: 'PROGRAM_UNBOUND' });
    // A plan-shaped object that was not issued by the host: nothing to take, so closed.
    const idle = { parentCallId: 'parent', state: () => 'valid' as const, spent: () => false, take: () => undefined };
    const planShaped = await handler.execute(args, { ...base, programCall: idle }, approve);
    expect(planShaped).toEqual({ ok: false, error: 'PROGRAM_REVOKED', code: 'PROGRAM_REVOKED' });
    // With a plan in hand the handler still checks for itself what it was given. A
    // stand-in plan counts every attempt to start a program; none may reach it.
    let starts = 0;
    const scope = { sessionId: app.session, turnId: 'turn-1', workspace: app.dir };
    const issuing = () => ({
      parentCallId: 'parent', state: () => 'valid' as const, spent: () => false,
      take: () => ({ children: ['Read'], scope, turn: { run: async () => { starts++; return { ok: false, error: 'STOPPED' } as const; } } }),
    });
    const refused: Array<[string, ToolContext, Record<string, unknown>, string]> = [
      ['extra key', base, { ...args, children: ['Bash'] }, 'INVALID_ARGS'],
      ['long purpose', base, { ...args, purpose: 'x'.repeat(limits.purposeChars + 1) }, 'INVALID_ARGS'],
      ['zero timeout', base, { ...args, timeoutMs: 0 }, 'INVALID_ARGS'],
      ['fractional timeout', base, { ...args, timeoutMs: 1.5 }, 'INVALID_ARGS'],
      ['code not text', base, { ...args, code: 42 }, 'INVALID_ARGS'],
      ['another session', { ...base, sessionId: 'another-session' } as ToolContext, args, 'PROGRAM_DRIFT'],
      ['another turn', { ...base, turnId: 'turn-2' } as ToolContext, args, 'PROGRAM_DRIFT'],
      ['another workspace', { ...base, workingDir: join(app.dir, 'moved') } as ToolContext, args, 'PROGRAM_DRIFT'],
    ];
    const seen: Array<[string, string]> = [];
    for (const [name, context, input, expected] of refused) {
      const outcome = await handler.execute(input, { ...context, programCall: issuing() }, approve);
      expect(outcome, name).toEqual({ ok: false, error: expected, code: expected });
      seen.push([name, expected]);
    }
    expect(starts).toBe(0);
    expect(app.ask).not.toHaveBeenCalled();
    expect(app.children).toHaveLength(0);
    expect(spawnCount()).toBe(0);
    evidence('handler-refusal', { noPlan: unbound, planShaped, refused: seen, programsStarted: starts });
  });

  it('refuses recursion and indirect relaunch on its own, at every layer', async () => {
    const app = await open();
    // Inside the sandbox there is no program, orchestration, search or write surface.
    const names = ['run_code', 'workflow', 'ToolSearch', 'delegate_task', 'spawn_agent', 'Agent', 'Bash', 'Write', 'Read'];
    const [surface] = await app.answer([program('surface', `return ${JSON.stringify(names)}.map(name => typeof tools[name])`)]);
    expect(JSON.parse(surface.output as string)).toEqual([...names.slice(0, -1).map(() => 'undefined'), 'function']);
    // Calling what is not there fails the script.
    const direct = terminal((await app.answer([program('direct', "return await tools.run_code({code:'return 1',purpose:'again'})")]))[0]);
    expect(direct).toEqual({ success: false, error: 'SCRIPT_FAILED', code: 'SCRIPT_FAILED', terminal: 'SCRIPT_FAILED' });
    // A nested call is refused whatever name shape and valid plan it carries, even
    // when it names the parent's own id: only the refusal of inner calls stands there.
    const live = program('parent', `return await ${readAlpha}`);
    app.send([live]);
    const plan = programCallFor(live)!;
    const before = app.ask.mock.calls.length;
    const nestedRefusals: Array<[string, string | undefined]> = [];
    for (const shape of [NAME, 'RUN_CODE', ' Run_Code ']) {
      const refused = await app.executor.execute(shape, live.arguments, { nestedToolCall: true, programCall: plan, currentToolCallId: live.id, sessionId: app.ctx.sessionId });
      expect(refused).toMatchObject(DISABLED);
      nestedRefusals.push([shape, refused.error]);
    }
    expect(plan.state()).toBe('valid');
    expect(app.ask.mock.calls.length).toBe(before);
    expect(terminal((await app.engine.executeToolsWithHooks([live]))[0])).toMatchObject({ success: true });
    expect(spawnCount()).toBe(3);
    // The legacy workflow's own SDK never lists the program.
    const projected = getPtcProjectedTools().map(tool => tool.name);
    expect(projected).not.toContain(NAME);
    evidence('no-recursion', {
      surface: JSON.parse(surface.output as string), direct, nested: nestedRefusals, legacySdkLists: projected.includes(NAME),
    });
  }, timeFor(3));

  it('re-checks every child; a refused child ends the program without success', async () => {
    // A real PreToolUse hook refuses the second file only.
    const blocker = join(home, 'block-beta.sh');
    const blockedLog = join(home, 'blocked.log');
    writeFileSync(blocker, [
      '#!/bin/sh',
      `printf '%s %s\\n' "$HOOK_EVENT" "$HOOK_TOOL_NAME" >> "$1"`,
      'if [ "$HOOK_TOOL_NAME" = "Read" ] && printf \'%s\' "$HOOK_TOOL_INPUT" | grep -q beta; then',
      '  echo \'fixture policy refuses beta\' >&2; exit 2',
      'fi',
      '',
    ].join('\n'));
    const app = await open({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `sh '${blocker}' '${blockedLog}'` }] }] } });
    const [refused] = await app.answer([program('parent', twoReads)]);
    expect(terminal(refused)).toEqual({ success: false, error: 'TOOL_FAILED', code: 'TOOL_FAILED', terminal: 'TOOL_FAILED' });
    expect(readFileSync(blockedLog, 'utf8').split('\n').filter(Boolean)).toEqual(['PreToolUse run_code', 'PreToolUse Read', 'PreToolUse Read']);
    // The first child ran; the refused one never reached its handler.
    expect(app.children).toHaveLength(1);
    expect(ledgerFor(app)).toEqual(['error']);
    reaped(pidOf(refused));

    // Authorization withdrawn as soon as the first child returned: the next child is
    // re-checked and the program ends. It does not skip to another tool.
    const later = await open({ afterChild: index => { if (index === 0) Object.assign(later.ctx, { deniedToolNames: ['Read'] }); } });
    const [withdrawn] = await later.answer([program('parent', twoReads)]);
    expect(terminal(withdrawn)).toEqual({ success: false, error: 'PROGRAM_REVOKED', code: 'PROGRAM_REVOKED', terminal: 'PROGRAM_REVOKED' });
    expect(later.children).toHaveLength(1);
    expect(readHooks(later)).toEqual(['PreToolUse Read', 'PostToolUse Read']);
    expect(ledgerFor(later)).toEqual(['error']);
    evidence('child-recheck', { hookRefusal: terminal(refused), withdrawn: terminal(withdrawn) });
  }, timeFor(2));

  it('hands the script a child that ran and failed as a value to branch on, and keeps it unresolved', async () => {
    const app = await open();
    const [branched] = await app.answer([program('parent', `
      const missing = await tools.Read({file_path:'missing.txt'});
      const found = await ${readAlpha};
      return { missing: missing.ok, code: missing.code, retryable: missing.retryable, execution: missing.execution, lines: found.data.rows.length };`)]);
    expect(terminal(branched)).toMatchObject({ success: true, terminal: 'completed' });
    expect(JSON.parse(branched.output as string))
      .toEqual({ missing: false, code: 'ENOENT', retryable: false, execution: 'completed', lines: 4 });
    // The chain stayed open: the second read ran after the first failed.
    expect(app.children).toHaveLength(2);
    // The host's record says one source was never read, whoever reads the returned
    // value. It names no path and quotes no text.
    const coverage = branched.metadata?.programEvidence as { unresolved: Array<{ code: string }>; checked: Array<{ complete: boolean }> };
    expect(coverage.unresolved).toMatchObject([{ code: 'ENOENT' }]);
    expect(coverage.checked).toHaveLength(1);
    expect(coverage.checked[0].complete).toBe(true);
    expect(JSON.stringify(branched.metadata)).not.toMatch(/missing\.txt|alpha one/);
    expect(ledgerFor(app)).toEqual(['success']);
    evidence('child-failure-value', {
      output: branched.output, unresolved: coverage.unresolved, checkedWhole: coverage.checked.map(item => item.complete),
    });
  });

  it('carries the declared child arguments to the real handlers: cursors, scans, encodings and listings', async () => {
    const app = await open();
    // Longer than one page, with a marker every 500 lines; and two GBK characters.
    const lines = Array.from({ length: 2500 }, (_, index) => `line ${index + 1}${index % 500 === 499 ? ' ERROR' : ''}`);
    writeFileSync(join(app.dir, 'long.log'), `${lines.join('\n')}\n`);
    writeFileSync(join(app.dir, 'gbk.txt'), Buffer.from([0xd6, 0xd0, 0x0a, 0xce, 0xc4]));
    const [paged] = await app.answer([program('parent', `
      const first = await tools.Read({file_path:'long.log'});
      const rest = await tools.Read({file_path:'long.log', cursor: first.coverage.next});
      const hits = await tools.Read({file_path:'long.log', scan: {literal: 'ERROR'}});
      const decoded = await tools.Read({file_path:'gbk.txt', encoding: 'gbk'});
      const listed = await tools.Glob({pattern: '*.txt', sort: 'name', respect_gitignore: false});
      return { first: first.data.rows.length, more: first.coverage.state, rest: rest.data.rows.length, end: rest.coverage.state,
        hits: hits.data.hits.map(hit => hit.line), decoded: decoded.data.rows.map(row => row.text), listed: listed.data.paths };`)]);
    expect(terminal(paged)).toMatchObject({ success: true, terminal: 'completed' });
    expect(JSON.parse(paged.output as string)).toEqual({
      first: 2000, more: 'more', rest: 501, end: 'complete', hits: [500, 1000, 1500, 2000, 2500],
      decoded: ['\u4e2d', '\u6587'], listed: ['alpha.txt', 'beta.txt', 'gbk.txt'],
    });
    // Four reads reached the real handler; the listing went to Glob.
    expect(app.children).toHaveLength(4);
    // A wrong shape stops at the kernel, before any child is dispatched.
    const before = app.children.length;
    const wrongShapes: Array<[string, string | undefined]> = [];
    for (const [id, call] of [
      ['encoding', "tools.Read({file_path:'alpha.txt', encoding:'latin1'})"],
      ['scan', "tools.Read({file_path:'alpha.txt', scan:{literal:'a', extra:1}})"],
      ['sort', "tools.Glob({pattern:'*', sort:'owner'})"],
    ] as const) {
      const outcome = terminal((await app.answer([program(id, `return await ${call}`)]))[0]);
      expect(outcome, id).toEqual({ success: false, error: 'TOOL_FAILED', code: 'TOOL_FAILED', terminal: 'TOOL_FAILED' });
      wrongShapes.push([id, outcome.error]);
    }
    expect(app.children.length).toBe(before);
    evidence('declared-arguments', {
      output: paged.output, children: app.children.length, wrongShapes, childrenDispatchedForWrongShapes: app.children.length - before,
    });
  }, timeFor(4));

  it('ends a running program the moment authorization is withdrawn', async () => {
    const sentinel = sentinelPath();
    const moves: Array<[string, Move]> = [
      ['Read denied', app => { Object.assign(app.ctx, { deniedToolNames: ['Read'] }); }],
      ['emergency stop', () => { writeFileSync(sentinel, ''); }],
      // The opt-in is read again on every recheck. Withdrawn while a child is in flight, to
      // shadow (the registry is left as it is) or altogether, it ends the program the same way.
      ['opt-in to shadow', () => { vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'shadow'); }],
      ['opt-in withdrawn', () => { vi.stubEnv('CODE_AGENT_PTC_ENABLED', undefined); }],
    ];
    const refused: Array<Record<string, unknown>> = [];
    for (const [name, move] of moves) {
      try {
        const { app, result } = await parked(move);
        expect(terminal(result), name).toEqual({ success: false, error: 'PROGRAM_REVOKED', code: 'PROGRAM_REVOKED', terminal: 'PROGRAM_REVOKED' });
        // One child went in flight and was withdrawn; the second was never scheduled.
        expect(app.children, name).toHaveLength(1);
        expect(app.slots, name).toHaveLength(1);
        expect(ended(app), name).toHaveLength(1);
        expect(ledgerFor(app), name).toEqual(['error']);
        reaped(pidOf(result));
        refused.push({
          case: name, ...terminal(result), childrenInFlight: app.children.length,
          withdrawn: app.children.filter(child => child.abortSignal.aborted).length,
          slots: app.slots.length, toolCallEndEvents: ended(app).length, ledger: ledgerFor(app),
        });
      } finally {
        // Whatever a case left behind goes before the next one: the stop file and the opt-in.
        rmSync(sentinel, { force: true });
        vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test');
      }
    }
    evidence('withdrawn-while-running', { cases: refused });
  }, timeFor(4));

  it('ends a running program the moment identity, workspace or version drifts', async () => {
    const moves: Array<[string, Move]> = [
      ['session', app => { Object.assign(app.ctx, { sessionId: 'another-session' }); }],
      ['turn', app => app.ctx.turn.beginTurn('turn-2', 'iteration-2')],
      ['workspace', app => { Object.assign(app.ctx, { workingDirectory: join(app.dir, 'moved') }); }],
      ['adapter version', () => adapters.set(readSchema, SCRIPT_RUNTIME.PROGRAMMATIC_VERSION + 1)],
      ['registry', () => { getProtocolRegistry().unregister('Read'); }],
      ['newer request', app => beginToolPlanning({ runtime: app.ctx } as unknown as ContextAssemblyCtx, [])],
      // Asked of the provider again inside the same observation; nothing else moved.
      ['provider retry', (_app, observation) => observation!.options.onInferenceRetry(
        { provider: 'custom', attempt: 1, maxRetries: 2, delayMs: 0, kind: 'timeout', error: 'fixture' })],
      ['provider redispatch', (_app, observation) => observation!.options.onToolDispatch('custom', 'fixture', true, [])],
    ];
    const refused: Array<Record<string, unknown>> = [];
    for (const [name, move] of moves) {
      const { app, result } = await parked(move);
      expect(terminal(result), name).toEqual({ success: false, error: 'PROGRAM_DRIFT', code: 'PROGRAM_DRIFT', terminal: 'PROGRAM_DRIFT' });
      expect(app.children, name).toHaveLength(1);
      expect(app.slots, name).toHaveLength(1);
      expect(ended(app), name).toHaveLength(1);
      expect(ledgerFor(app), name).toEqual(['error']);
      reaped(pidOf(result));
      refused.push({
        case: name, ...terminal(result), childrenInFlight: app.children.length,
        withdrawn: app.children.filter(child => child.abortSignal.aborted).length,
        slots: app.slots.length, toolCallEndEvents: ended(app).length, ledger: ledgerFor(app),
      });
      restoreRegistry();
    }
    evidence('drift-while-running', { cases: refused });
  }, timeFor(8));

  it('gives each cause one terminal state and never reports an unfinished child as success', async () => {
    const settled: Array<[string, string, string]> = [
      ['script error', "throw Error('fixture')", 'SCRIPT_FAILED'],
      ['missing return value', `const a = await ${readAlpha}; a.length`, 'SCRIPT_FAILED'],
      ['unawaited child', `${readAlpha}; return 1`, 'UNFINISHED'],
      ['unawaited child in a value', `return { page: ${readAlpha} }`, 'UNFINISHED'],
    ];
    const seen: Record<string, unknown>[] = [];
    for (const [name, code, expected] of settled) {
      const app = await open();
      const [result] = await app.answer([program('parent', code)]);
      expect(terminal(result), name).toEqual({ success: false, error: expected, code: expected, terminal: expected });
      expect(ended(app), name).toHaveLength(1);
      expect(ledgerFor(app), name).toEqual(['error']);
      // A child left in flight by an ended program is withdrawn, not delivered.
      for (const child of app.children) expect(child.abortSignal.aborted, name).toBe(true);
      seen.push({ cause: name, ...terminal(result), children: app.children.length });
    }
    // Time limit: the program's own limit, counted from the moment its process starts.
    // A program that keeps waiting ends there, whatever starting the process cost.
    const limited = await open();
    const [timedOut] = await limited.answer([program('parent', 'await new Promise(() => {})', { timeoutMs: 600 })]);
    expect(terminal(timedOut)).toEqual({ success: false, error: 'TIME_LIMIT', code: 'TIME_LIMIT', terminal: 'TIME_LIMIT' });
    expect(ledgerFor(limited)).toEqual(['error']);
    expect(ended(limited)).toHaveLength(1);
    expect(limited.children).toHaveLength(0);
    reaped(pidOf(timedOut));
    seen.push({ cause: 'TIME_LIMIT', ...terminal(timedOut), children: 0 });
    // The process itself goes away, with a child in flight.
    // The kernel's own group kill stands in for the process going away.
    const exited = await parked(() => { void terminateSandbox(boundary.spawned.at(-1)!); });
    expect(terminal(exited.result)).toEqual({ success: false, error: 'PROCESS_EXIT', code: 'PROCESS_EXIT', terminal: 'PROCESS_EXIT' });
    expect(ledgerFor(exited.app)).toEqual(['error']);
    expect(ended(exited.app)).toHaveLength(1);
    expect(exited.app.children).toHaveLength(1);
    expect(readHooks(exited.app)[0]).toBe('PreToolUse Read');
    reaped(pidOf(exited.result));
    seen.push({ cause: 'PROCESS_EXIT', ...terminal(exited.result), children: 1 });
    evidence('terminals', { cases: seen });
  }, timeFor(7));

  it('passes real RPC through hooks, queue, limits and cancel', async () => {
    const app = await open();
    // Five reads asked for together: the kernel stops at the fifth; four went in.
    const [five] = await app.answer([program('five', `return await Promise.all([${Array(5).fill(readAlpha).join(',')}])`)]);
    expect(terminal(five)).toEqual({ success: false, error: 'CONCURRENCY_LIMIT', code: 'CONCURRENCY_LIMIT', terminal: 'CONCURRENCY_LIMIT' });
    expect((five.metadata!.program as { stats: Record<string, number> }).stats).toMatchObject({ calls: 5, peakActive: 4 });
    // Reserved in submission order before their hooks; none was entered after the stop.
    const slotsForFive = app.slots.length;
    expect(slotsForFive).toBe(4);
    for (const slot of app.slots) {
      expect(slot.enter.mock.calls.length).toBeLessThanOrEqual(1);
      expect(slot.release).toHaveBeenCalledTimes(1);
    }
    expect(app.children.length).toBeLessThanOrEqual(4);
    for (const child of app.children) expect(child.abortSignal.aborted).toBe(true);
    // Hooks ran for each child that went in. The fifth never reached a hook: the
    // kernel stopped it before dispatch, so no slot was reserved for it either.
    expect(app.lines().filter(line => line === 'PreToolUse Read')).toHaveLength(4);
    reaped(pidOf(five));
    // Sixty-four reads fit one program. A sixty-fifth is refused before dispatch.
    // The count is the subject of these two, so they run without hooks.
    const loop = (count: number) => `for (let i = 0; i < ${count}; i++) await ${readAlpha}; return true`;
    const counted = await open({ hooks: {} });
    const [full] = await counted.answer([program('full', loop(limits.calls))]);
    expect(terminal(full)).toMatchObject({ success: true, terminal: 'completed' });
    const [over] = await counted.answer([program('over', loop(limits.calls + 1))]);
    expect(terminal(over)).toEqual({ success: false, error: 'CALL_LIMIT', code: 'CALL_LIMIT', terminal: 'CALL_LIMIT' });
    expect(counted.children.length).toBe(2 * limits.calls);
    // Cancelling the run ends the process and withdraws the child in flight; the
    // runtime suppresses the observation of a cancelled call.
    const cancelled = await open();
    let release!: () => void;
    cancelled.gate.wait = new Promise<void>(resolve => { release = resolve; });
    const running = cancelled.answer([program('parent', twoReads)]);
    await until(() => cancelled.children.length === 1);
    cancelled.ctx.control.markCancelled();
    await until(() => cancelled.children[0].abortSignal.aborted);
    cancelled.gate.wait = undefined;
    release();
    const observed = await running;
    expect(observed).toEqual([]);
    // One process each for the five reads, the full program, the long program and this one.
    expect(boundary.spawned).toHaveLength(4);
    reaped(boundary.spawned.at(-1)!.pid!);
    expect(cancelled.children).toHaveLength(1);
    expect(readHooks(cancelled)[0]).toBe('PreToolUse Read');
    evidence('limits', {
      five: terminal(five), slotsForFive, full: terminal(full), over: terminal(over),
      childrenForSixtyFive: counted.children.length - limits.calls,
      cancelObserved: observed.length, cancelWithdrawn: cancelled.children.filter(child => child.abortSignal.aborted).length,
      cancelProcesses: boundary.spawned.length,
    });
  }, timeFor(4));

  it('shares one budget across the programs of a run and renews it per run', async () => {
    const loop = (count: number) => `for (let i = 0; i < ${count}; i++) await ${readAlpha}; return true`;
    // Two full programs spend the run's calls; a third has nothing left.
    const calls = await open({ hooks: {} });
    const a = terminal((await calls.answer([program('a', loop(limits.calls))]))[0]);
    const b = terminal((await calls.answer([program('b', loop(limits.calls))]))[0]);
    const c = terminal((await calls.answer([program('c', loop(1))]))[0]);
    expect(a).toMatchObject({ success: true });
    expect(b).toMatchObject({ success: true });
    expect(c).toEqual({ success: false, error: 'TURN_LIMIT', code: 'TURN_LIMIT', terminal: 'TURN_LIMIT' });
    expect(spawnCount()).toBe(2);
    // Splitting failing work into more programs buys no further attempt. A program
    // refused before it starts counts the same as one that ran and failed.
    const failures = await open({ hooks: {} });
    const attempts: Array<[string, string]> = [
      ['ok-1', loop(1)], ['fail-1', 'return import("node:fs")'], ['ok-2', loop(1)],
      ['fail-2', "throw Error('fixture')"], ['ok-3', loop(1)], ['fail-3', 'return import("node:fs")'],
      ['after', loop(1)], ['again', "throw Error('fixture')"],
    ];
    const trace: Array<[string, boolean | undefined, string | undefined]> = [];
    for (const [id, code] of attempts) {
      const [result] = await failures.answer([program(id, code)]);
      trace.push([id, terminal(result).success, terminal(result).terminal]);
    }
    expect(trace).toEqual([
      ['ok-1', true, 'completed'], ['fail-1', false, 'INVALID_PROGRAM'], ['ok-2', true, 'completed'],
      ['fail-2', false, 'SCRIPT_FAILED'], ['ok-3', true, 'completed'], ['fail-3', false, 'INVALID_PROGRAM'],
      ['after', false, 'TURN_LIMIT'], ['again', false, 'TURN_LIMIT'],
    ]);
    // Four of these started: ok-1, fail-2, ok-2 and ok-3. The refusals, and every
    // program after the third failure, start nothing.
    expect(spawnCount()).toBe(2 + 4);
    // A new run starts with a full budget.
    failures.ctx.turn.beginRun('next request');
    failures.ctx.turn.beginTurn('turn-2', 'iteration-2');
    const fresh = terminal((await failures.answer([program('fresh', loop(1))]))[0]);
    expect(fresh).toMatchObject({ success: true, terminal: 'completed' });
    evidence('budget', { callsPerRun: limits.turnCalls, thirdProgram: c.terminal, failures: trace, newRun: fresh });
  }, timeFor(7));

  it('closes the moment the opt-in is withdrawn, even for a bound plan', async () => {
    const app = await open();
    const live = program('parent', `return await ${readAlpha}`);
    app.send([live]);
    const handle = programCallFor(live)!;
    expect(handle.state()).toBe('valid');
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'shadow');
    // The handle itself no longer stands: the opt-in is read on every check, before the start too.
    expect(handle.state()).toBe('revoked');
    expect(handle.take()).toBeUndefined();
    const withdrawn = terminal((await app.engine.executeToolsWithHooks([live]))[0]);
    expect(withdrawn).toEqual(refusedByExecutor('TOOL_DISABLED_FOR_RUN'));
    expect(app.ask).not.toHaveBeenCalled();
    expect(spawnCount()).toBe(0);
    evidence('opt-in-withdrawn', { ...withdrawn, standing: handle.state(), approvals: app.ask.mock.calls.length, processes: spawnCount() });
  });
});

describe('deployment modes', () => {
  it('has no entry and no SDK outside the isolated test run', async () => {
    let registered = 0;
    for (const mode of [undefined, '0', '1', 'shadow']) {
      vi.stubEnv('CODE_AGENT_PTC_ENABLED', mode);
      resetProtocolRegistry();
      const labelled = String(mode);
      if (getProtocolRegistry().has(NAME)) registered++;
      expect(getToolDefinitionWithCloudMeta(NAME), labelled).toBeUndefined();
      expect(getPtcProjectedTools().map(tool => tool.name), labelled).not.toContain(NAME);
      // Even a plan-shaped object in the options starts nothing.
      let taken = 0;
      const forged = { parentCallId: 'parent', state: () => 'valid' as const, spent: () => false, take: () => { taken++; return undefined; } };
      const executor = new ToolExecutor({ workingDirectory: home, requestPermission: async () => true });
      expect(await executor.execute(NAME, { code: 'return 1', purpose: 'fixture' }, { programCall: forged, currentToolCallId: 'parent', sessionId: 'deployment-session' }))
        .toMatchObject(DISABLED);
      expect(taken, labelled).toBe(0);
      const kernel = await new InteractiveTurn().run({
        code: 'return 1', parentId: 'parent', depth: 0, signal: new AbortController().signal,
        deadlineAt: Date.now() + 1000, names: ['Read'], read: async () => 'page',
      });
      expect(kernel, labelled).toEqual({ ok: false, error: 'UNAVAILABLE' });
    }
    expect(spawnCount()).toBe(0);
    evidence('deployment-modes', { modes: ['unset', '0', '1', 'shadow'], registered, processes: spawnCount() });
  });
});
