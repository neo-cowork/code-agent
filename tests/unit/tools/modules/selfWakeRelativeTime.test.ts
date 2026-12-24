// ============================================================================
// N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS：「两小时后叫我」由宿主换算时间。
//
// 普通聊天轮的模型只知道日期不知道几点；真跑里它为了算「两小时后」去调 date，
// 普通聊天没有 Bash，整轮被交给后台、唤醒没设上。sleep_until 收 ISO 8601 时长
// （PT2H），宿主按自己的时钟落 due_at，结果里带本地时间给模型照着告诉用户。
// 走 sleepUntilModule 的公开入口 + 真 SQLite 台账（与 wakeService.test.ts 同一张表）。
// ============================================================================

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { Database as SQLiteDatabase } from 'better-sqlite3';
import { AgentWakeRepository } from '../../../../src/host/services/core/repositories/AgentWakeRepository';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';

const state = vi.hoisted(() => ({ repo: undefined as unknown }));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getAgentWakeRepo: () => state.repo }),
}));

import { sleepUntilModule, wakeOnEventModule, wakeOnModule } from '../../../../src/host/tools/modules/selfwake/selfWake';

const NOW = Date.parse('2026-12-04T23:20:00.000Z');
const SESSION = 'session-relative-wake';
let db: SQLiteDatabase;

function createSchema(target: SQLiteDatabase): void {
  target.exec(`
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

const ctx = {
  sessionId: SESSION,
  abortSignal: new AbortController().signal,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
} as unknown as ToolContext;
const allow: CanUseToolFn = async () => ({ allow: true });

async function park(until: string) {
  return (await sleepUntilModule.createHandler()).execute({ until, reason: '回来继续做周销售汇总' }, ctx, allow);
}

function pendingDueAt(): number[] {
  return (db.prepare('SELECT due_at FROM agent_wakes WHERE session_id = ? AND status = ?').all(SESSION, 'pending') as Array<{ due_at: number }>)
    .map((row) => row.due_at);
}

// getWakeService() 是进程单例，首次调用就缓存仓库：整个文件共用一张表，每条用例前清空。
beforeAll(() => {
  db = new Database(':memory:');
  createSchema(db);
  state.repo = new AgentWakeRepository(db);
});

afterAll(() => {
  db.close();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db.exec('DELETE FROM agent_wakes');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sleep_until 的相对时间由宿主换算', () => {
  it.each([
    ['PT2H', 2 * 60 * 60 * 1000],
    ['PT30M', 30 * 60 * 1000],
    ['PT1H30M', 90 * 60 * 1000],
    ['P1DT2H', 26 * 60 * 60 * 1000],
  ])('%s 落成「现在 + 时长」的待唤醒记录，结果带本地时间', async (until, offsetMs) => {
    const result = await park(until);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const dueAt = NOW + offsetMs;
    expect(pendingDueAt()).toEqual([dueAt]);
    // 本地墙钟用另一条路径（sv-SE 格式即 YYYY-MM-DD HH:mm:ss）算期望值
    const local = new Date(dueAt).toLocaleString('sv-SE').slice(0, 16);
    expect(result.ok && result.output).toContain(`(${local} local time)`);
    expect(result.ok && result.output).toContain(new Date(dueAt).toISOString());
    // 回执直接给出要对用户说的话：大约几点（Neo 开着的时候）+ 再发消息会取消这次定时唤醒；
    // 不带时区名（真跑里模型把回执里的时区 id 原样说给了用户）
    expect(result.ok && result.output).toContain(`that you will be back around ${local} while Neo is running`);
    expect(result.ok && result.output).toContain('no time-zone name');
    expect(result.ok && result.output).not.toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(result.ok && result.output).toContain('a new message from them in this conversation before then cancels this wake');
  });

  it('绝对时间照旧按时间戳落库', async () => {
    const result = await park('2026-12-05T09:00:00-08:00');
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(pendingDueAt()).toEqual([Date.parse('2026-12-05T17:00:00.000Z')]);
  });

  it.each(['in two hours', 'PT', 'P', '2小时后'])('认不出的「%s」不落库，报错里给出时长写法', async (until) => {
    const result = await park(until);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe('INVALID_ARGS');
    expect(!result.ok && result.error).toContain('PT2H');
    expect(pendingDueAt()).toEqual([]);
  });

  it('超过 30 天的时长同样拒绝', async () => {
    const result = await park('P31D');
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain('more than 30 days out');
    expect(pendingDueAt()).toEqual([]);
  });
});

// 与 services/wake/userReturn.ts 同口径：用户回来只取消定时唤醒。真跑里模型曾把
// 「再发消息会取消」也说给了等自动化的唤醒，回执里写明它们会保留。
describe('等自动化的唤醒回执写明用户再发消息不会取消', () => {
  it.each([
    ['wake_on', async () => (await wakeOnModule.createHandler()).execute({ job_id: 'job-sales-export', reason: '导出跑完后补汇总' }, ctx, allow), 'job'],
    ['wake_on_event', async () => (await wakeOnEventModule.createHandler()).execute({ event: '每日销售导出', reason: '导出跑完后补汇总' }, ctx, allow), 'event'],
  ] as const)('%s', async (_name, call, kind) => {
    const result = await call();
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.ok && result.output).toContain('A new message from the user does not cancel this wait.');
    expect(result.ok && result.output).not.toContain('cancels this wake');
    const rows = db.prepare('SELECT kind, status FROM agent_wakes WHERE session_id = ?').all(SESSION);
    expect(rows).toEqual([{ kind, status: 'pending' }]);
  });
});
