// ============================================================================
// N-FIX-WF-STALL-SPAWN-AGENT-ZERO-TOOL-ANCHOR
// 单发后台子代理（waitForCompletion:false / run_in_background:true / 前台预算超时收养）
// 零工具调用时也把 SubagentExecutor 真实发出的 contextSnapshot 转发到 swarm 流：
// - 起步即有活锚点，静默 > N_SOFT_MS（120_001 ms）行级进入 quiet，完成即回 none；
// - r4 护栏：每 30 s 调一次工具推进快照，在 T0 + 150 s 仍为 none；纯账本行仍 fail-closed；
// - 终态护栏：promise 收口后迟到的快照不会把已结束行翻回 running/working。
// ============================================================================

import { rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sandbox = await vi.hoisted(async () => {
  // Top-level imports read CODE_AGENT_* once on module load; create the isolated dir first.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'spawn-zero-tool-anchor-'));
  const work = nodePath.join(dir, 'work');
  fs.mkdirSync(nodePath.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  process.env.CODE_AGENT_HOME = dir;
  process.env.CODE_AGENT_DATA_DIR = nodePath.join(dir, 'data');
  process.env.CODE_AGENT_LOG_DIR = nodePath.join(dir, 'logs');
  return { root: dir, cwd: work };
});

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

vi.mock('../../../src/host/agent/backgroundSubagentIdleWake', () => ({
  scheduleBackgroundSubagentIdleWake: vi.fn(),
}));

import { WORKFLOW_STALL_THRESHOLDS } from '../../../src/shared/constants';
import type { SwarmAgentContextSnapshot, SwarmEvent } from '../../../src/shared/contract/swarm';
import type { ToolContext } from '../../../src/host/protocol/tools';
import { readSchema } from '../../../src/host/tools/modules/file/read.schema';
import { spawnAgentModule } from '../../../src/host/tools/modules/multiagent/spawnAgent';
import { executeSpawnAgent } from '../../../src/host/agent/multiagentTools/spawnAgent';
import { SubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import type { LegacySubagentContextInput } from '../../../src/host/agent/subagentExecutorLegacyAdapter';
import type { SubagentConfig, SubagentExecutionRequest } from '../../../src/host/agent/subagentExecutorTypes';
import { getSpawnGuard, resetSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import { resetSingleSpawnVisibilityRegistry } from '../../../src/host/agent/singleSpawnVisibilityRegistry';
import { SwarmTraceWriter } from '../../../src/host/agent/swarmTraceWriter';
import { SwarmTraceRepository } from '../../../src/host/services/core/repositories/SwarmTraceRepository';
import { getEventBus } from '../../../src/host/services/eventing/bus';
import { agentRowStallLevel } from '../../../src/renderer/utils/agentRowStall';
import { buildAgentRows, type AgentRow } from '../../../src/renderer/utils/agentRows';
import { memberProgressAnchor } from '../../../src/renderer/utils/memberProgressAnchor';
import { swarmRunAgentRecordToState } from '../../../src/renderer/components/features/expert/SessionMemberBar';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';

interface ModelReply {
  kind: 'text';
  content: string;
}

interface ModelToolCall {
  kind: 'tool';
  name: string;
  args: Record<string, unknown>;
}

type ScriptedDecision = ModelReply | ModelToolCall;

interface GatedScriptedModel {
  url: string;
  waitForTurn(turn: number): Promise<void>;
  releaseTurn(turn: number, decision: ScriptedDecision): void;
  close(): Promise<void>;
}

function startGatedScriptedModel(): Promise<GatedScriptedModel> {
  let seenTurns = 0;
  const turnArrived = new Map<number, () => void>();
  const pendingResolvers = new Map<number, (decision: ScriptedDecision) => void>();
  const preQueuedDecisions = new Map<number, ScriptedDecision>();

  return new Promise((resolve) => {
    const server: Server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += String(chunk); });
      req.on('end', () => {
        void body;
        const turn = ++seenTurns;
        turnArrived.get(turn)?.();
        turnArrived.delete(turn);

        const respond = (decision: ScriptedDecision): void => {
          const message = decision.kind === 'tool'
            ? {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: `call_${turn}`,
                  type: 'function',
                  function: { name: decision.name, arguments: JSON.stringify(decision.args) },
                }],
              }
            : { role: 'assistant', content: decision.content };
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({
            id: `scripted-${turn}`,
            object: 'chat.completion',
            created: 1,
            model: 'glm-5.3',
            choices: [{ index: 0, message, finish_reason: decision.kind === 'tool' ? 'tool_calls' : 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          }));
        };

        const preQueued = preQueuedDecisions.get(turn);
        if (preQueued) {
          preQueuedDecisions.delete(turn);
          respond(preQueued);
          return;
        }
        pendingResolvers.set(turn, respond);
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('no port');
      resolve({
        url: `http://127.0.0.1:${address.port}/v4`,
        waitForTurn(turn: number): Promise<void> {
          if (seenTurns >= turn) return Promise.resolve();
          return new Promise<void>((notify) => { turnArrived.set(turn, notify); });
        },
        releaseTurn(turn: number, decision: ScriptedDecision): void {
          const pending = pendingResolvers.get(turn);
          if (pending) {
            pendingResolvers.delete(turn);
            pending(decision);
          } else {
            preQueuedDecisions.set(turn, decision);
          }
        },
        close(): Promise<void> {
          return new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          });
        },
      });
    });
  });
}

function createSwarmTraceSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE swarm_runs (
      id TEXT PRIMARY KEY, session_id TEXT, coordinator TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER, total_agents INTEGER NOT NULL DEFAULT 0,
      completed_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0,
      parallel_peak INTEGER NOT NULL DEFAULT 0, total_tokens_in INTEGER NOT NULL DEFAULT 0,
      total_tokens_out INTEGER NOT NULL DEFAULT 0, total_tool_calls INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0, trigger TEXT NOT NULL DEFAULT 'unknown',
      error_summary TEXT, aggregation_json TEXT, tags_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE swarm_run_agents (
      run_id TEXT NOT NULL, agent_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL, start_time INTEGER, end_time INTEGER, duration_ms INTEGER,
      tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      tool_calls INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, error TEXT, failure_category TEXT,
      files_changed_json TEXT NOT NULL DEFAULT '[]', dispatched_task TEXT, dispatched_task_truncated INTEGER,
      dispatched_task_archive_item_id TEXT, final_output TEXT, final_output_truncated INTEGER,
      final_output_archive_item_id TEXT,
      PRIMARY KEY (run_id, agent_id),
      FOREIGN KEY (run_id) REFERENCES swarm_runs(id) ON DELETE CASCADE
    );
    CREATE TABLE swarm_run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, seq INTEGER NOT NULL, timestamp INTEGER NOT NULL,
      event_type TEXT NOT NULL, agent_id TEXT, level TEXT NOT NULL DEFAULT 'info', title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '', payload_json TEXT,
      FOREIGN KEY (run_id) REFERENCES swarm_runs(id) ON DELETE CASCADE
    );
  `);
}

const T0 = 1_700_000_000_000;
const { root, cwd } = sandbox;
let sampleNotePath: string;

beforeAll(async () => {
  sampleNotePath = path.join(cwd, 'notes.md');
  await writeFile(sampleNotePath, '# Weekly Notes\nLine 2\nLine 3\nLine 4\nLine 5\nAll milestones on track.\n', 'utf8');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('single-spawn background zero-tool progress anchor', { concurrent: false }, () => {
  const sessionId = 'session-zero-tool';
  let testIndex = 0;
  let startAt = T0;
  let clockNow = T0;
  let db: BetterSqlite3.Database;
  let repo: InstanceType<typeof SwarmTraceRepository>;
  let writer: InstanceType<typeof SwarmTraceWriter>;
  let unsubscribeBus: (() => void) | undefined;

  function makeResolver() {
    return {
      getDefinition: (name: string) => {
        if (name !== readSchema.name) return undefined;
        return {
          name: readSchema.name,
          description: readSchema.description,
          inputSchema: readSchema.inputSchema,
          outputSchema: readSchema.outputSchema,
          requiresPermission: readSchema.requiresPermission ?? false,
          permissionLevel: readSchema.permissionLevel === 'dangerous' ? 'execute' : readSchema.permissionLevel,
          readOnly: readSchema.readOnly,
          touchesWorkDirectory: readSchema.touchesWorkDirectory,
        };
      },
    };
  }

  function makeToolContext(modelBaseUrl: string): ToolContext {
    return {
      sessionId,
      runId: 'native-parent-run',
      workingDir: cwd,
      workspace: cwd,
      abortSignal: new AbortController().signal,
      modelConfig: {
        provider: 'zhipu',
        model: 'glm-5.3',
        apiKey: 'scripted-test-key',
        baseUrl: modelBaseUrl,
        temperature: 0,
      },
      resolver: makeResolver(),
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      emit: () => {},
    } as unknown as ToolContext;
  }

  /**
   * 生产装配链路：持久化账本记录（无 contextSnapshot）经 swarmRunAgentRecordToState
   * + 同 id 的 useSwarmStore 流状态经 memberProgressAnchor 出 lastActivityAt，
   * 再经 buildAgentRows 产出专家行。
   */
  function buildProductionMemberRow(agentId: string): AgentRow {
    const runs = repo.listRuns(10);
    const detail = runs.map((run) => repo.getRunDetail(run.id)).find((d) => d?.agents.some((a) => a.agentId === agentId));
    const record = detail?.agents.find((a) => a.agentId === agentId);
    expect(record).toBeDefined();

    const persistedState = swarmRunAgentRecordToState(record!);
    const liveAgent = useSwarmStore.getState().agents.find((a) => a.id === agentId);
    const lastActivityAt = memberProgressAnchor(persistedState, liveAgent);
    const rows = buildAgentRows({
      members: [{
        key: persistedState.id,
        roleId: persistedState.role || persistedState.id,
        name: persistedState.name || persistedState.id,
        status: persistedState.status === 'running'
          ? 'running'
          : persistedState.status === 'completed'
            ? 'completed'
            : persistedState.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
        isLead: false,
        lastActivityAt,
        agent: persistedState,
        record,
      }],
      nodes: [],
      tasks: [],
    });
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  beforeEach(() => {
    testIndex += 1;
    startAt = T0 + testIndex * 10_000_000;
    clockNow = startAt;
    vi.spyOn(Date, 'now').mockImplementation(() => clockNow);
    resetSpawnGuard();
    getBackgroundSubagentRegistry().drainCompletionNotifications();
    resetSingleSpawnVisibilityRegistry();
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope(sessionId);

    db = new Database(':memory:');
    createSwarmTraceSchema(db);
    repo = new SwarmTraceRepository(db);
    writer = new SwarmTraceWriter(repo, { defaultTrigger: 'llm-spawn', defaultCoordinator: 'hybrid' });
    writer.install();

    unsubscribeBus = getEventBus().subscribe('swarm', (event: { data?: unknown }) => {
      if (event.data) {
        useSwarmStore.getState().handleEvent(event.data as SwarmEvent);
      }
    }) as unknown as () => void;
  });

  afterEach(async () => {
    unsubscribeBus?.();
    await writer.dispose();
    db.close();
    useSwarmStore.getState().reset();
    resetSingleSpawnVisibilityRegistry();
    getBackgroundSubagentRegistry().drainCompletionNotifications();
    resetSpawnGuard();
    vi.restoreAllMocks();
  });

  it('spawn_agent(waitForCompletion:false) zero-tool thinking forwards initial snapshot -> quiet at start+120_001 ms -> none on completion', async () => {
    const model = await startGatedScriptedModel();
    try {
      const handler = await spawnAgentModule.createHandler();
      const spawned = await handler.execute(
        { role: 'explore', task: 'Draft an essay on movable type purely from memory.', waitForCompletion: false },
        makeToolContext(model.url),
        async () => ({ allow: true }),
      );
      expect(spawned.ok).toBe(true);
      const agentId = (spawned.meta as { agentId?: string } | undefined)?.agentId;
      expect(typeof agentId).toBe('string');

      await model.waitForTurn(1);
      await writer.drain();

      const workingRow = buildProductionMemberRow(agentId!);
      expect(workingRow.status).toBe('working');
      expect(agentRowStallLevel(workingRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS)).toBe('none');
      expect(agentRowStallLevel(workingRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('quiet');

      const live = useSwarmStore.getState().agents.find((a) => a.id === agentId);
      expect(live?.contextSnapshot?.lastUpdated).toBe(startAt);

      model.releaseTurn(1, { kind: 'text', content: 'Gutenberg introduced mechanical movable type in Europe.' });
      await getSpawnGuard().waitFor([agentId!]);
      await Promise.resolve();
      await writer.drain();

      const completedRow = buildProductionMemberRow(agentId!);
      expect(completedRow.status).toBe('done');
      expect(agentRowStallLevel(completedRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('none');
    } finally {
      resetSpawnGuard();
      await model.close();
    }
  });

  it('spawn_agent(run_in_background:true) zero-tool thinking forwards initial snapshot -> quiet at start+120_001 ms -> none on completion', async () => {
    const model = await startGatedScriptedModel();
    try {
      const handler = await spawnAgentModule.createHandler();
      const spawned = await handler.execute(
        { role: 'explore', task: 'Summarize the history of woodblock printing from memory.', run_in_background: true },
        makeToolContext(model.url),
        async () => ({ allow: true }),
      );
      expect(spawned.ok).toBe(true);
      const agentId = (spawned.meta as { agentId?: string } | undefined)?.agentId;
      expect(agentId).toMatch(/^subagent-bg-/);

      await model.waitForTurn(1);
      await writer.drain();

      const workingRow = buildProductionMemberRow(agentId!);
      expect(workingRow.status).toBe('working');
      expect(agentRowStallLevel(workingRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('quiet');

      const live = useSwarmStore.getState().agents.find((a) => a.id === agentId);
      expect(live?.contextSnapshot?.lastUpdated).toBe(startAt);

      model.releaseTurn(1, { kind: 'text', content: 'Woodblock printing flourished during the Tang and Song dynasties.' });
      await getBackgroundSubagentRegistry().await(agentId!);
      await Promise.resolve();
      await writer.drain();

      const completedRow = buildProductionMemberRow(agentId!);
      expect(completedRow.status).toBe('done');
      expect(agentRowStallLevel(completedRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('none');
    } finally {
      getBackgroundSubagentRegistry().cancelSession(sessionId, false);
      resetSpawnGuard();
      await model.close();
    }
  });

  it('foreground-budget adopt path (adoptForegroundSubagent) flushes buffered initial snapshot -> quiet at start+120_001 ms -> none on completion', async () => {
    const model = await startGatedScriptedModel();
    try {
      const handler = await spawnAgentModule.createHandler();
      const spawned = await handler.execute(
        {
          role: 'explore',
          task: 'Outline three centuries of typography from memory.',
          waitForCompletion: true,
          foregroundBlockingBudgetMs: 25,
        },
        makeToolContext(model.url),
        async () => ({ allow: true }),
      );
      expect(spawned.ok).toBe(true);
      const resultMeta = (spawned.meta as { result?: { transferredToBackground?: boolean }; agentId?: string } | undefined);
      expect(resultMeta?.result?.transferredToBackground).toBe(true);
      const agentId = resultMeta?.agentId;
      expect(typeof agentId).toBe('string');

      await model.waitForTurn(1);
      await writer.drain();

      const workingRow = buildProductionMemberRow(agentId!);
      expect(workingRow.status).toBe('working');
      expect(agentRowStallLevel(workingRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('quiet');

      const live = useSwarmStore.getState().agents.find((a) => a.id === agentId);
      expect(live?.contextSnapshot?.lastUpdated).toBe(startAt);

      model.releaseTurn(1, { kind: 'text', content: 'Caslon, Baskerville, and Bodoni reshaped serif proportions.' });
      await getSpawnGuard().waitFor([agentId!]);
      await Promise.resolve();
      await writer.drain();

      const completedRow = buildProductionMemberRow(agentId!);
      expect(completedRow.status).toBe('done');
      expect(agentRowStallLevel(completedRow, startAt + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('none');
    } finally {
      getBackgroundSubagentRegistry().cancelSession(sessionId, false);
      resetSpawnGuard();
      await model.close();
    }
  });

  it('r4 guard: background member calling tools every 30 s advances anchor and stays none at start+150 s; ledger-only row stays fail-closed', async () => {
    const model = await startGatedScriptedModel();
    try {
      const handler = await spawnAgentModule.createHandler();
      const spawned = await handler.execute(
        { role: 'explore', task: `Inspect ${sampleNotePath} thoroughly.`, waitForCompletion: false },
        makeToolContext(model.url),
        async () => ({ allow: true }),
      );
      expect(spawned.ok).toBe(true);
      const agentId = (spawned.meta as { agentId?: string } | undefined)?.agentId ?? '';
      expect(agentId).not.toBe('');

      for (let turn = 1; turn <= 4; turn++) {
        await model.waitForTurn(turn);
        clockNow = startAt + turn * 30_000;
        model.releaseTurn(turn, { kind: 'tool', name: 'Read', args: { file_path: sampleNotePath, offset: turn, limit: 1 } });
      }

      await model.waitForTurn(5);
      await writer.drain();

      const busyRow = buildProductionMemberRow(agentId);
      expect(busyRow.status).toBe('working');
      expect(agentRowStallLevel(busyRow, startAt + 150_000)).toBe('none');
      expect(agentRowStallLevel(busyRow, startAt + 120_000 + WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS + 1)).toBe('quiet');

      const live = useSwarmStore.getState().agents.find((a) => a.id === agentId);
      expect(live?.contextSnapshot?.lastUpdated).toBe(startAt + 120_000);

      // 模拟历史账本重开（无流状态）：依然 fail-closed 不误报
      useSwarmStore.getState().reset();
      const ledgerOnlyRow = buildProductionMemberRow(agentId);
      expect(ledgerOnlyRow.member?.lastActivityAt).toBeUndefined();
      expect(agentRowStallLevel(ledgerOnlyRow, startAt + 300_000)).toBe('none');

      useSwarmStore.getState().activateScope(sessionId);
      model.releaseTurn(5, { kind: 'text', content: 'All milestones verified.' });
      await getSpawnGuard().waitFor([agentId]);
      await Promise.resolve();
      await writer.drain();
    } finally {
      resetSpawnGuard();
      await model.close();
    }
  });

  it('late-snapshot guard & chaining: snapshot arriving after promise settlement never flips terminal row back to running', async () => {
    const model = await startGatedScriptedModel();
    const chainedSnapshots: SwarmAgentContextSnapshot[] = [];
    let capturedExecutorSnapshotCallback: ((snapshot: SwarmAgentContextSnapshot) => void) | undefined;

    const origExecute = SubagentExecutor.prototype.execute;
    const callRequestExecute = origExecute as (
      this: SubagentExecutor,
      request: SubagentExecutionRequest,
    ) => ReturnType<SubagentExecutor['execute']>;
    vi.spyOn(SubagentExecutor.prototype, 'execute').mockImplementation(function (
      this: InstanceType<typeof SubagentExecutor>,
      requestOrPrompt: SubagentExecutionRequest | string,
      legacyConfig?: SubagentConfig,
      legacyContext?: LegacySubagentContextInput,
    ) {
      if (typeof requestOrPrompt !== 'string') {
        capturedExecutorSnapshotCallback = requestOrPrompt.context.onContextSnapshot;
        return callRequestExecute.call(this, requestOrPrompt);
      }
      if (!legacyConfig || !legacyContext) {
        throw new Error('Missing legacy subagent arguments');
      }
      return origExecute.call(this, requestOrPrompt, legacyConfig, legacyContext);
    });

    try {
      model.releaseTurn(1, { kind: 'text', content: 'Completed cleanly.' });
      const spawned = await executeSpawnAgent(
        { role: 'explore', task: 'Quick check from memory.', waitForCompletion: false },
        {
          sessionId,
          runId: 'native-parent-run',
          cwd,
          workspace: cwd,
          modelConfig: {
            provider: 'zhipu',
            model: 'glm-5.3',
            apiKey: 'scripted-test-key',
            baseUrl: model.url,
            temperature: 0,
          },
          resolver: makeResolver(),
          permission: { request: async () => true },
          events: { emit: () => {} },
          abortSignal: new AbortController().signal,
          onContextSnapshot: (snapshot) => { chainedSnapshots.push(snapshot); },
        },
      );
      expect(spawned.success).toBe(true);
      const agentId = spawned.metadata?.agentId as string;
      await getSpawnGuard().waitFor([agentId]);
      await Promise.resolve();
      await writer.drain();

      expect(chainedSnapshots.length).toBeGreaterThanOrEqual(1);
      expect(useSwarmStore.getState().agents.find((a) => a.id === agentId)?.status).toBe('completed');
      expect(buildProductionMemberRow(agentId).status).toBe('done');

      // 终态后迟到的快照：chained 调用方仍可观测，但绝不再向 swarm 流发 status='running'
      const lateSnapshot: SwarmAgentContextSnapshot = {
        ...chainedSnapshots[0],
        lastUpdated: startAt + 999_000,
      };
      expect(capturedExecutorSnapshotCallback).toBeTypeOf('function');
      capturedExecutorSnapshotCallback!(lateSnapshot);
      await writer.drain();

      const afterLate = useSwarmStore.getState().agents.find((a) => a.id === agentId);
      expect(afterLate?.status).toBe('completed');
      expect(afterLate?.contextSnapshot?.lastUpdated).toBe(startAt);
      expect(buildProductionMemberRow(agentId).status).toBe('done');
    } finally {
      await model.close();
    }
  });
});
