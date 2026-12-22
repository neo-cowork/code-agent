// ADR-072 K1C：遥测轮来源字段 turn_source 端到端（contract → collector → storage
// DDL/迁移 → parser → upload row）。委托轮记 'delegation'，普通轮 NULL。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applyTestTelemetrySchema } from '../../utils/telemetrySchema';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import type { TelemetryTurn } from '../../../src/shared/contract/telemetry';

const storageMocks = vi.hoisted(() => ({
  storage: {
    dbOverride: null,
    getSession: vi.fn(() => null),
    insertSession: vi.fn(),
    updateSession: vi.fn(),
    insertTurn: vi.fn(),
    batchInsert: vi.fn(),
    pruneRawPayloads: vi.fn(),
    insertDiagnosticBundle: vi.fn(),
    getToolUsageStats: vi.fn(() => []),
    getToolCallsBySession: vi.fn(() => []),
    dispose: vi.fn(),
  },
}));

vi.mock('../../../src/host/telemetry/telemetryStorage', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/telemetry/telemetryStorage')>(
    '../../../src/host/telemetry/telemetryStorage',
  );
  return {
    ...actual,
    getTelemetryStorage: () => storageMocks.storage,
  };
});

import { TelemetryCollector } from '../../../src/host/telemetry/telemetryCollector';
import { TelemetryStorage } from '../../../src/host/telemetry/telemetryStorage';
import { rowToTurn } from '../../../src/host/telemetry/telemetryStorageParsers';
import { buildTelemetryTurnUploadRow } from '../../../src/host/telemetry/telemetryUploadRow';
import { applyTelemetryTurnsMigrations } from '../../../src/host/services/core/database/migrations';

function turnFixture(overrides: Partial<TelemetryTurn> = {}): TelemetryTurn {
  return {
    id: 'turn-src-1',
    sessionId: 'session-turn-source',
    turnNumber: 1,
    startTime: 1_000,
    endTime: 2_000,
    durationMs: 1_000,
    userPrompt: '把这份对比表补完',
    userPromptTokens: 8,
    hasAttachments: false,
    attachmentCount: 0,
    agentMode: 'normal',
    effortLevel: 'high',
    modelCalls: [],
    toolCalls: [],
    assistantResponse: 'done',
    assistantResponseTokens: 4,
    totalInputTokens: 10,
    totalOutputTokens: 4,
    events: [],
    intent: { primary: 'code_generation', confidence: 0.9, method: 'rule', keywords: [] },
    outcome: {
      status: 'success',
      confidence: 0.9,
      method: 'rule',
      signals: {
        toolSuccessRate: 1, toolCallCount: 0, retryCount: 0, errorCount: 0,
        errorRecovered: 0, compactionTriggered: false, circuitBreakerTripped: false, nudgesInjected: 0,
      },
    },
    compactionOccurred: false,
    iterationCount: 1,
    turnType: 'user',
    ...overrides,
  };
}

describe('telemetry turn_source（ADR-072 K1C）', () => {
  describe('collector：startTurn 收 turnSource，落库带出', () => {
    let collector: TelemetryCollector | null = null;

    afterEach(async () => {
      await collector?.dispose();
      collector = null;
    });

    function startSessionAndTurn(turnSource?: 'delegation'): void {
      collector = new TelemetryCollector();
      collector.startSession('session-turn-source', {
        title: 'turn source',
        modelProvider: 'test',
        modelName: 'test-model',
        workingDirectory: '/tmp/workbench',
      });
      collector.startTurn('session-turn-source', 'turn-src-1', 1, '把这份对比表补完', 'main', undefined, turnSource);
    }

    it('委托轮 startTurn(…, turnSource) → endTurn 落库的 turn 带 turnSource=delegation', () => {
      startSessionAndTurn('delegation');
      collector!.endTurn('session-turn-source', 'turn-src-1', 'done', undefined, undefined);
      expect(storageMocks.storage.insertTurn).toHaveBeenCalledWith(expect.objectContaining({
        id: 'turn-src-1',
        turnSource: 'delegation',
      }));
    });

    it('普通轮不设 turnSource（落库 NULL，不是空串）', () => {
      startSessionAndTurn(undefined);
      collector!.endTurn('session-turn-source', 'turn-src-1', 'done', undefined, undefined);
      const turn = storageMocks.storage.insertTurn.mock.calls.at(-1)![0] as TelemetryTurn;
      expect('turnSource' in turn && turn.turnSource !== undefined).toBe(false);
    });

    it('adapter.onTurnStart 第 5 参透传 turnSource（conversationRuntime → collector）', () => {
      collector = new TelemetryCollector();
      collector.startSession('session-turn-source', {
        title: 'adapter passthrough',
        modelProvider: 'test',
        modelName: 'test-model',
        workingDirectory: '/tmp/workbench',
      });
      const adapter = collector.createAdapter('session-turn-source', 'main');
      adapter.onTurnStart('turn-src-1', 1, '委托正文', undefined, 'delegation');
      adapter.onTurnEnd('turn-src-1', 'done');
      expect(storageMocks.storage.insertTurn).toHaveBeenCalledWith(expect.objectContaining({
        id: 'turn-src-1',
        turnSource: 'delegation',
      }));
    });

    it('detached 后台轮（并发于其他会话）经 adapter.onTurnStart 同样持久化 turnSource=background_task', () => {
      collector = new TelemetryCollector();
      collector.startSession('other-active-session', {
        title: 'other',
        modelProvider: 'test',
        modelName: 'test-model',
        workingDirectory: '/tmp/workbench',
      });
      const adapter = collector.createAdapter('session-bg-detached', 'main');
      adapter.onTurnStart('turn-bg-1', 1, '后台任务指令正文', undefined, 'background_task');
      adapter.onTurnEnd('turn-bg-1', 'done');
      expect(storageMocks.storage.insertTurn).toHaveBeenCalledWith(expect.objectContaining({
        id: 'turn-bg-1',
        sessionId: 'session-bg-detached',
        turnSource: 'background_task',
      }));
    });
  });

  describe('storage：turn_source 列端到端', () => {
    let sqlite: BetterSqlite3.Database;
    let database: ReturnType<typeof getDatabase>;
    let originalGetDb: typeof database.getDb;
    let storage: TelemetryStorage;

    beforeEach(() => {
      sqlite = new Database(':memory:');
      applyTestTelemetrySchema(sqlite);
      database = getDatabase();
      originalGetDb = database.getDb.bind(database);
      vi.spyOn(database, 'isReady', 'get').mockReturnValue(true);
      database.getDb = () => sqlite as never;
      storage = new TelemetryStorage();
    });

    afterEach(() => {
      database.getDb = originalGetDb;
      vi.restoreAllMocks();
      sqlite.close();
    });

    it('insertTurn 写 turn_source，rowToTurn 读回；普通轮 NULL/undefined', () => {
      storage.insertTurn(turnFixture({ turnSource: 'delegation' }));
      storage.insertTurn(turnFixture({ id: 'turn-src-plain', turnSource: undefined }));

      const delegatedRow = sqlite
        .prepare('SELECT turn_source FROM telemetry_turns WHERE id = ?')
        .get('turn-src-1') as { turn_source: string | null };
      const plainRow = sqlite
        .prepare('SELECT turn_source FROM telemetry_turns WHERE id = ?')
        .get('turn-src-plain') as { turn_source: string | null };
      expect(delegatedRow.turn_source).toBe('delegation');
      expect(plainRow.turn_source).toBeNull();

      const parsed = sqlite
        .prepare('SELECT * FROM telemetry_turns WHERE id = ?')
        .get('turn-src-1') as Record<string, unknown>;
      expect(rowToTurn(parsed).turnSource).toBe('delegation');
      const parsedPlain = sqlite
        .prepare('SELECT * FROM telemetry_turns WHERE id = ?')
        .get('turn-src-plain') as Record<string, unknown>;
      expect(rowToTurn(parsedPlain).turnSource).toBeUndefined();
    });

    it('存量库（无 turn_source 列）经 turns 迁移补列，老行读回 NULL', () => {
      const legacy = new Database(':memory:');
      // 旧形状 = 现行 schema 去掉 turn_source（不手抄 DDL，drift guard 会抓）
      applyTestTelemetrySchema(legacy);
      legacy.exec('ALTER TABLE telemetry_turns DROP COLUMN turn_source');
      legacy.prepare(`INSERT INTO telemetry_turns (id, session_id, turn_number, start_time, end_time, duration_ms)
        VALUES ('legacy-1', 's', 1, 1000, 2000, 1000)`).run();
      applyTelemetryTurnsMigrations(legacy, { info: () => {}, warn: () => {}, error: () => {} } as never);
      const columns = (legacy.prepare('PRAGMA table_info(telemetry_turns)').all() as Array<{ name: string }>)
        .map((column) => column.name);
      expect(columns).toContain('turn_source');
      const legacyRow = legacy
        .prepare('SELECT turn_source FROM telemetry_turns WHERE id = ?')
        .get('legacy-1') as { turn_source: string | null };
      expect(legacyRow.turn_source).toBeNull();
      legacy.close();
    });
  });

  describe('upload row：turn_source 随上传行输出', () => {
    it('委托轮输出 turn_source=delegation；普通轮输出 null', () => {
      expect(buildTelemetryTurnUploadRow(turnFixture({ turnSource: 'delegation' }), 's', 'u', '/home/leo'))
        .toMatchObject({ id: 'turn-src-1', turn_source: 'delegation' });
      expect(buildTelemetryTurnUploadRow(turnFixture(), 's', 'u', '/home/leo'))
        .toMatchObject({ id: 'turn-src-1', turn_source: null });
    });
  });

  describe('I3: telemetryTurnSource 写入来源解析（user vs background/delegated/wake/meta）', () => {
    it('stamps explicit turn_source for user, background_task, delegated_task, wake, meta and delegation turns', async () => {
      const {
        resolveRuntimeTelemetryTurnSource,
        withOrchestratorTelemetryTurnSource,
      } = await import('../../../src/host/agent/runtime/telemetryTurnSource');

      expect(withOrchestratorTelemetryTurnSource({ mode: 'normal' }, '帮我画一张海报', undefined, undefined).telemetryTurnSource).toBe('user');
      expect(withOrchestratorTelemetryTurnSource(
        { mode: 'normal', runRegistration: 'auxiliary', historyVisibility: 'meta' },
        '执行后台构建',
        { relayedInput: { source: 'delegated-task', taskId: 'session-work-1' } },
        'session-work-1',
      ).telemetryTurnSource).toBe('delegated_task');
      expect(withOrchestratorTelemetryTurnSource(
        { mode: 'normal', runRegistration: 'auxiliary', historyVisibility: 'meta' },
        '执行后台巡检',
        undefined,
        'session-work-2',
      ).telemetryTurnSource).toBe('background_task');
      expect(withOrchestratorTelemetryTurnSource(
        { mode: 'normal', inputHistoryVisibility: 'meta', runRegistration: 'auxiliary' },
        '后台任务 作品制作 已完成，结果摘要：已完成。',
        { relayedInput: { source: 'background-wake', taskId: 'session-work-1' } },
        undefined,
      ).telemetryTurnSource).toBe('wake');

      expect(resolveRuntimeTelemetryTurnSource({}, '普通用户提问')).toBe('user');
      expect(resolveRuntimeTelemetryTurnSource({}, '')).toBe('meta');
      expect(resolveRuntimeTelemetryTurnSource({ auxiliaryRun: true }, '后台任务指令')).toBe('background_task');
      expect(resolveRuntimeTelemetryTurnSource({ historyVisibility: 'meta' }, '隐藏元轮')).toBe('meta');
      expect(resolveRuntimeTelemetryTurnSource(
        { delegationOrigin: { delegationId: 'd-1' } as never, telemetryTurnSource: 'user' },
        '委托任务',
      )).toBe('delegation');
    });

    it('never leaves turn_source NULL on empty-prompt, detached, concurrent, or subagent turns', async () => {
      const collector = new TelemetryCollector();
      try {
        collector.startSession('session-no-null-source', {
          title: 'no null source',
          modelProvider: 'test',
          modelName: 'test-model',
          workingDirectory: '/tmp/workbench',
        });

        // 1) Empty-prompt active turn without explicit turnSource -> defaults to 'meta'
        collector.startTurn('session-no-null-source', 'turn-empty-active', 1, '', 'main');
        collector.endTurn('session-no-null-source', 'turn-empty-active', 'ok');
        expect(storageMocks.storage.insertTurn).toHaveBeenLastCalledWith(expect.objectContaining({
          id: 'turn-empty-active',
          turnSource: 'meta',
        }));

        // 2) Detached turn created without onTurnStart (orphan onModelCall + onTurnEnd) -> defaults to 'meta'
        const adapter = collector.createAdapter('session-no-null-source', 'main');
        adapter.onTurnEnd('turn-orphan-detached', 'orphan response');
        expect(storageMocks.storage.insertTurn).toHaveBeenLastCalledWith(expect.objectContaining({
          id: 'turn-orphan-detached',
          turnSource: 'meta',
        }));

        // 3) Concurrent turn in same session: turn A started as 'user', turn B replaces activeTurn and ends,
        //    then turn A finishes via detached fallback -> retains 'user' instead of NULL
        adapter.onTurnStart('turn-concurrent-a', 2, '做一个离线小游戏', undefined, 'user');
        const bgAdapter = collector.createAdapter('session-no-null-source', 'main');
        bgAdapter.onTurnStart('turn-concurrent-b', 3, '后台任务执行', undefined, 'delegated_task');
        bgAdapter.onTurnEnd('turn-concurrent-b', 'bg done');
        adapter.onTurnEnd('turn-concurrent-a', 'fg done');
        expect(storageMocks.storage.insertTurn).toHaveBeenLastCalledWith(expect.objectContaining({
          id: 'turn-concurrent-a',
          turnSource: 'user',
        }));

        // 4) Subagent detached turn -> persists 'background_task'
        const { recordSubagentTelemetryTurn } = await import('../../../src/host/agent/subagentExecutorTelemetry');
        recordSubagentTelemetryTurn(collector, {
          sessionId: 'session-no-null-source',
          turnId: 'turn-subagent-1',
          turnNumber: 1,
          prompt: '子代理检查任务',
          assistantResponse: 'done',
          agentId: 'subagent-verifier',
          startTime: 1_000,
          modelCall: {
            id: 'mc-sub-1',
            timestamp: 1_000,
            provider: 'test',
            model: 'test-model',
            inputTokens: 10,
            outputTokens: 5,
            latencyMs: 20,
            responseType: 'text',
            toolCallCount: 0,
            truncated: false,
          },
          toolCalls: [],
          toolDefinitions: [],
        });
        expect(storageMocks.storage.insertTurn).toHaveBeenLastCalledWith(expect.objectContaining({
          id: 'turn-subagent-1',
          turnSource: 'background_task',
        }));
      } finally {
        await collector.dispose();
      }
    });
  });
});
