import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as SQLiteDatabase } from 'better-sqlite3';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { getDatabase, type StoredSession } from '../../../src/host/services/core/databaseService';
import { AgentWakeRepository } from '../../../src/host/services/core/repositories/AgentWakeRepository';
import { WakeService } from '../../../src/host/services/wake/wakeService';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { AGENT_WAKE } from '../../../src/shared/constants/agent';

vi.unmock('better-sqlite3');

/** 与 schema.ts 的 agent_wakes 建表语句同形；schema 漂了这里会先红。 */
function createSchema(db: SQLiteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_wakes (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      due_at INTEGER,
      job_id TEXT,
      event_name TEXT,
      reason TEXT NOT NULL DEFAULT '',
      tool_scope_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      fired_at INTEGER
    )
  `);
}

const id = 'wake-runtime-ready';
const sessionId = 'wake-session-1';
const jobId = 'wake-job-1';
const sendMessage = vi.fn(async () => undefined);
const orchestrator = { sendMessage, setExecutionTopology: vi.fn(), setMessages: vi.fn(), getMessages: () => [] } as unknown as AgentOrchestrator;

let db: SQLiteDatabase;
let repo: AgentWakeRepository;
let service: WakeService;

beforeAll(async () => {
  // Resolve the production dynamic import before advancing fake time.
  await import('../../../src/host/task');
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  db = new Database(':memory:');
  createSchema(db);
  repo = new AgentWakeRepository(db);
  service = new WakeService(repo);
  const database = getDatabase();
  vi.spyOn(database, 'isReady', 'get').mockReturnValue(true);
  vi.spyOn(database, 'isDegradedMode').mockReturnValue(true);
  vi.spyOn(database, 'getSession').mockReturnValue({ id: sessionId } as StoredSession);
  vi.spyOn(database, 'getMessages').mockReturnValue([]);
  initTaskManager();
  // Spy through to the real lookup until initialize installs the runtime dependencies.
  vi.spyOn(getTaskManager(), 'getOrCreateCurrentOrchestrator');
});

afterEach(() => {
  resetTaskManager();
  db.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('WakeService startup readiness', () => {
  it('(a) delivers once after initialization when two ticks see the same wake', async () => {
    service.park({ id, sessionId, kind: 'time', dueAt: Date.now(), reason: 'continue after startup' });
    const ticks = Promise.all([service.tick(), service.tick()]);

    await vi.advanceTimersByTimeAsync(1);
    expect(repo.get(id)).toMatchObject({ status: 'pending', firedAt: null });
    expect(getTaskManager().getOrCreateCurrentOrchestrator).not.toHaveBeenCalled();

    getTaskManager().initialize({ configService: {} as never, onAgentEvent: () => undefined });
    vi.mocked(getTaskManager().getOrCreateCurrentOrchestrator).mockReturnValue(orchestrator);

    expect((await ticks).sort()).toEqual([0, 1]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(repo.get(id)?.status).toBe('fired');
  });

  it.each(['time', 'job'] as const)(
    'keeps a %s wake pending when the runtime never becomes ready',
    async (kind) => {
      const stderr = vi.spyOn(console, 'error');
      service.park({ id, sessionId, kind, dueAt: Date.now(), jobId, reason: 'continue after startup' });
      const quotaUsed = repo.countBySession(sessionId);
      const delivery = kind === 'time' ? service.tick() : service.onJobCompleted(jobId);

      let settled = false;
      void delivery.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(AGENT_WAKE.RUNTIME_READY_WAIT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(await delivery).toBe(0);
      expect(repo.get(id)).toMatchObject({ status: 'pending', firedAt: null });
      expect(repo.countBySession(sessionId)).toBe(quotaUsed);
      expect(getTaskManager().getOrCreateCurrentOrchestrator).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(stderr.mock.calls.filter(([message]) => String(message).includes(' WARN [WakeService] ')))
        .toEqual([[
          expect.stringContaining('Wake deferred: agent runtime not ready'),
          { ids: [id], count: 1, waitedMs: AGENT_WAKE.RUNTIME_READY_WAIT_MS },
        ]]);
    },
  );
});
