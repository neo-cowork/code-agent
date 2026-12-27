// ============================================================================
// searchSessions — FTS 主路径测试
// ============================================================================
// 用 in-memory better-sqlite3 + 真实 triggers 驱动 SessionRepository，
// 包装成 SessionSearchFtsSource 验证：
//   - 只存在于 DB、不在 LRU 缓存中的老会话能被搜到（上下文片段/高亮/轮次）
//   - 缓存命中路径（内存回落）结果与排序不退化
//   - 候选触顶时 totalMatches / truncated 用 FTS COUNT 反映全量
//   - 短查询 / caseSensitive / DB 未就绪时回落内存搜索
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import {
  searchSessions,
  type SessionSearchFtsSource,
} from '../../../src/host/session/search';
import { SessionLocalCache } from '../../../src/host/session/localCache';
import { repairFtsTable } from '../../../src/host/services/core/database/ftsRepair';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { SESSION_SEARCH } from '../../../src/shared/constants';
import type { Message } from '../../../src/shared/contract';
import { createHostReason, HostReasonCode, type AgentEvent } from '../../../src/shared/contract';
import { GoalNoticeJournal } from '../../../src/host/agent/runtime/goalNoticeJournal';

// ----------------------------------------------------------------------------
// Schema helper — 与 tests/unit/repositories/sessionRepositoryFts.test.ts 同源：
// messages 表 + FTS 虚拟表 + 自动同步 triggers
// ----------------------------------------------------------------------------

function createSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT NOT NULL,
      model_provider TEXT NOT NULL,
      model_name TEXT NOT NULL,
      working_directory TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      synced_at INTEGER,
      status TEXT DEFAULT 'idle',
      workspace TEXT,
      last_token_usage TEXT,
      git_branch TEXT
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      tool_calls TEXT,
      tool_results TEXT,
      responses_output TEXT,
      attachments TEXT,
      thinking TEXT,
      effort_level TEXT,
      synced_at INTEGER,
      content_parts TEXT,
      metadata TEXT,
      is_meta INTEGER NOT NULL DEFAULT 0,
      compaction TEXT,
      visibility TEXT NOT NULL DEFAULT 'active',
      hidden_by_rewind_id TEXT,
      hidden_at INTEGER
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_rewinds (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      anchor_message_id TEXT NOT NULL,
      anchor_prompt TEXT NOT NULL,
      anchor_timestamp INTEGER NOT NULL,
      checkpoint_message_id TEXT,
      hidden_message_count INTEGER NOT NULL DEFAULT 0,
      hidden_message_ids TEXT,
      files_restored INTEGER NOT NULL DEFAULT 0,
      files_deleted INTEGER NOT NULL DEFAULT 0,
      errors_json TEXT,
      idempotency_key TEXT,
      request_digest TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      restored_at INTEGER,
      created_at INTEGER NOT NULL
    );
  `);
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS session_messages_fts USING fts5(
      message_id UNINDEXED,
      session_id UNINDEXED,
      role UNINDEXED,
      content,
      timestamp UNINDEXED,
      tokenize = 'trigram'
    );
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS messages_ai_fts AFTER INSERT ON messages BEGIN
      INSERT INTO session_messages_fts (message_id, session_id, role, content, timestamp)
      SELECT new.id, new.session_id, new.role, COALESCE(new.content, ''), new.timestamp
      WHERE COALESCE(new.is_meta, 0) = 0
        AND COALESCE(new.content, '') NOT LIKE '%【循环模式 · 第%轮】%'
        AND COALESCE(new.content, '') NOT LIKE '%[[LOOP_WAIT]]%';
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS messages_ad_fts AFTER DELETE ON messages BEGIN
      DELETE FROM session_messages_fts WHERE message_id = old.id;
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS messages_au_fts AFTER UPDATE OF content, is_meta ON messages BEGIN
      DELETE FROM session_messages_fts WHERE message_id = old.id;
      INSERT INTO session_messages_fts (message_id, session_id, role, content, timestamp)
      SELECT new.id, new.session_id, new.role, COALESCE(new.content, ''), new.timestamp
      WHERE COALESCE(new.is_meta, 0) = 0
        AND COALESCE(new.content, '') NOT LIKE '%【循环模式 · 第%轮】%'
        AND COALESCE(new.content, '') NOT LIKE '%[[LOOP_WAIT]]%';
    END;
  `);
}

function insertSession(db: BetterSqlite3.Database, id: string): void {
  const now = Date.now();
  db.prepare(
    `
    INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    `
  ).run(id, `test-${id}`, 'moonshot', 'kimi-k2.5', '/tmp/test', now, now);
}

function makeMessage(
  id: string,
  content: string,
  role: 'user' | 'assistant' = 'user',
  timestamp = Date.now()
): Message {
  return { id, role, content, timestamp } as unknown as Message;
}

function createFtsSource(repo: SessionRepository): SessionSearchFtsSource {
  return {
    isReady: true,
    searchSessionMessagesFts: (query, options) => repo.searchSessionMessagesFts(query, options),
    countSessionMessagesFts: (query, options) => repo.countSessionMessagesFts(query, options),
    getMessages: (sessionId, limit) => repo.getMessages(sessionId, limit),
  };
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------

describe('searchSessions — FTS 主路径', () => {
  let db: BetterSqlite3.Database;
  let repo: SessionRepository;
  let ftsSource: SessionSearchFtsSource;
  let cache: SessionLocalCache;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    createSchema(db);
    repo = new SessionRepository(db);
    ftsSource = createFtsSource(repo);
    cache = new SessionLocalCache();
  });

  afterEach(() => {
    repairFtsTable.resetStateForTests();
    db.close();
  });

  it('FTS5 语法错误查询返回空结果而不抛错（跨会话搜索框基线 UX）', () => {
    insertSession(db, 'sess-syntax');
    repo.addMessage('sess-syntax', makeMessage('m1', '语法错误测试的 needle 内容', 'user', 1));

    // 未闭合引号(normalizeFtsQuery 契约下不转义)→ fts5 syntax error。
    // 仓储层上抛给工具链 FTS_ERROR;跨会话搜索链路兜成空结果,不许抛穿 IPC。
    let result: ReturnType<typeof searchSessions> | undefined;
    expect(() => {
      result = searchSessions('"unclosed', {}, cache, ftsSource);
    }).not.toThrow();
    expect(result).toMatchObject({
      totalMatches: 0,
      sessionsWithMatches: 0,
      results: [],
      truncated: false,
    });

    // 语法错误不影响后续正常查询
    const normal = searchSessions('needle', {}, cache, ftsSource);
    expect(normal.results).toHaveLength(1);
  });

  it('FTS 损坏降级时跨会话搜索仍走 LIKE 兜底出结果', () => {
    insertSession(db, 'sess-degraded');
    repo.addMessage('sess-degraded', makeMessage('m1', '降级态里的 needle 目标', 'user', 1));

    repairFtsTable.markDisabledForTests('session_messages_fts');
    const result = searchSessions('needle', {}, cache, ftsSource);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].sessionId).toBe('sess-degraded');
  });

  it('能搜到只存在于 DB、不在 LRU 缓存中的老会话', () => {
    insertSession(db, 'sess-old');
    repo.addMessage('sess-old', makeMessage('m1', '第一条任务', 'user', 1));
    repo.addMessage('sess-old', makeMessage('m2', '第一条回答', 'assistant', 2));
    repo.addMessage('sess-old', makeMessage('m3', '第二条任务', 'user', 3));
    repo.addMessage('sess-old', makeMessage('m4', '这里藏着历史会话的 needle 关键词', 'assistant', 4));

    const result = searchSessions('needle', {}, cache, ftsSource);

    expect(result.results).toHaveLength(1);
    expect(result.totalMatches).toBe(1);
    expect(result.sessionsWithMatches).toBe(1);
    expect(result.truncated).toBe(false);

    const hit = result.results[0];
    expect(hit.sessionId).toBe('sess-old');
    expect(hit.message.id).toBe('m4');
    expect(hit.messageIndex).toBe(3);
    expect(hit.turnNumber).toBe(2);
    expect(hit.matches[0].start).toBeGreaterThanOrEqual(0);
    expect(hit.matches[0].context).toContain('needle');
    // 命中高亮（** 标记）与上下文片段保持现有 UI 契约
    expect(hit.snippet).toContain('**needle**');
  });

  // trigram 至少 3 字符，中文 2 字词（最高频搜索输入）在 FTS 里恒为空召回。
  // 短查询必须走全库 LIKE 兜底，否则退回只覆盖 LRU 缓存的老行为。
  it('2 字中文短查询能搜到只存在于 DB 的老会话（LIKE 兜底）', () => {
    insertSession(db, 'sess-short');
    repo.addMessage('sess-short', makeMessage('s1', '这轮验收结论是通过', 'assistant', 1));

    const result = searchSessions('验收', {}, cache, ftsSource);

    expect(result.results).toHaveLength(1);
    expect(result.results[0].sessionId).toBe('sess-short');
    expect(result.totalMatches).toBe(1);
    expect(result.sessionsWithMatches).toBe(1);
    // UI 契约同样要保住：高亮与上下文片段不能因为走 LIKE 就没了
    expect(result.results[0].snippet).toContain('**验收**');
  });

  it('短查询的 LIKE 兜底同样排除 is_meta 元消息', () => {
    insertSession(db, 'sess-short-meta');
    repo.addMessage('sess-short-meta', { ...makeMessage('sm1', '元消息里的验收字样', 'assistant', 1), isMeta: true });

    expect(searchSessions('验收', {}, cache, ftsSource).results).toHaveLength(0);
  });

  // N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标卡（开始卡 / 回执）是只供展示的落库行，校验引用、
  // 原因码这些内部字段只在 metadata 里、正文恒空。会话搜索按正文匹配，搜这些词不许把卡片行翻出来。
  it('搜 evidence_… 或原因码不会命中目标卡行，只命中正文里真写了这个词的消息', async () => {
    insertSession(db, 'sess-goal-cards');
    const opening = makeMessage('u-1', '/goal 把项目周报.md 整理成三条要点', 'user', 1);
    repo.addMessage('sess-goal-cards', opening);
    const journal = new GoalNoticeJournal({
      goal: '把项目周报.md 整理成三条要点',
      visible: true,
      resumed: false,
      resumedElapsedMs: undefined,
      messages: [opening],
      persist: async (message) => { repo.addMessage('sess-goal-cards', message); },
      emit: () => {},
    });
    await journal.open(opening.content);
    journal.observe({
      type: 'goal_gate',
      data: {
        gate: 1,
        pass: true,
        verificationCard: {
          status: 'not_run',
          summary: 'No verification command was executed.',
          counts: { passed: 0, failed: 0, notRun: 1, total: 1 },
          requiredStatus: 'not_run',
          commands: [],
          evidenceRefIds: ['evidence_568c5052'],
          skippedChecks: [],
        },
      },
    } satisfies AgentEvent);
    journal.observe({
      type: 'goal_complete',
      data: {
        status: 'aborted',
        turns: 2,
        tokensUsed: 30,
        reason: createHostReason(HostReasonCode.GoalAbortTurnLimit, '轮次用尽，目标未达成'),
      },
    } satisfies AgentEvent);
    await journal.settle();
    repo.addMessage('sess-goal-cards', makeMessage('u-2', 'evidence_568c5052 这个引用是哪来的', 'user', 9));
    expect(repo.getMessages('sess-goal-cards').filter((message) => message.metadata?.goalNotice)).toHaveLength(2);

    const hits = (query: string) => searchSessions(query, {}, cache, ftsSource).results.map((hit) => hit.message.id);
    expect(hits('evidence_')).toEqual(['u-2']);
    expect(hits('evidence_568c5052')).toEqual(['u-2']);
    expect(hits('GOAL_ABORT')).toEqual([]);
  });

  it('FTS 结果回填进缓存后，二次搜索走同一形状', () => {
    insertSession(db, 'sess-rehydrate');
    repo.addMessage('sess-rehydrate', makeMessage('m1', '重复检索的 needle 目标', 'user', 1));

    const first = searchSessions('needle', {}, cache, ftsSource);
    expect(first.results).toHaveLength(1);
    expect(cache.getSession('sess-rehydrate')).toBeDefined();

    const second = searchSessions('needle', {}, cache, ftsSource);
    expect(second.results[0].message.id).toBe('m1');
    expect(second.results[0].relevance).toBe(first.results[0].relevance);
  });

  it('缓存命中路径的搜索结果与排序不退化（FTS 与内存结果一致）', () => {
    insertSession(db, 'sess-A');
    repo.addMessage('sess-A', makeMessage('a1', 'needle 出现在开头，needle 重复一次', 'user', 10));
    repo.addMessage('sess-A', makeMessage('a2', '无关内容', 'assistant', 20));
    repo.addMessage('sess-A', makeMessage('a3', 'needle 只在末尾出现一次，前面都是很长的无关铺垫内容', 'assistant', 30));
    insertSession(db, 'sess-B');
    repo.addMessage('sess-B', makeMessage('b1', '另一个会话的 needle', 'user', 40));

    // 两个会话都进缓存（模拟 hydrateCrossSessionSearchCache 后的状态）
    cache.setSession({
      sessionId: 'sess-A',
      startedAt: 10,
      lastActivityAt: 30,
      totalTokens: 0,
      messages: [
        { id: 'a1', role: 'user', content: 'needle 出现在开头，needle 重复一次', timestamp: 10 },
        { id: 'a2', role: 'assistant', content: '无关内容', timestamp: 20 },
        { id: 'a3', role: 'assistant', content: 'needle 只在末尾出现一次，前面都是很长的无关铺垫内容', timestamp: 30 },
      ],
    });
    cache.setSession({
      sessionId: 'sess-B',
      startedAt: 40,
      lastActivityAt: 40,
      totalTokens: 0,
      messages: [
        { id: 'b1', role: 'user', content: '另一个会话的 needle', timestamp: 40 },
      ],
    });

    const memoryResult = searchSessions('needle', {}, cache);
    const ftsResult = searchSessions('needle', {}, cache, ftsSource);

    expect(ftsResult.totalMatches).toBe(memoryResult.totalMatches);
    expect(ftsResult.sessionsWithMatches).toBe(memoryResult.sessionsWithMatches);
    expect(ftsResult.truncated).toBe(memoryResult.truncated);
    expect(
      ftsResult.results.map((r) => ({ id: r.message.id, relevance: r.relevance, snippet: r.snippet }))
    ).toEqual(
      memoryResult.results.map((r) => ({ id: r.message.id, relevance: r.relevance, snippet: r.snippet }))
    );
  });

  it('候选触顶时 totalMatches / truncated 反映全量（FTS COUNT）', () => {
    insertSession(db, 'sess-bulk');
    const extraBeyondCap = 20;
    const total = SESSION_SEARCH.FTS_CANDIDATE_LIMIT + extraBeyondCap;
    for (let i = 0; i < total; i++) {
      repo.addMessage('sess-bulk', makeMessage(`bulk-${i}`, `bulkneedle 命中第 ${i} 条`, 'user', i + 1));
    }

    const result = searchSessions('bulkneedle', { limit: 30 }, cache, ftsSource);

    // 候选按 500 触顶截断，但计数必须反映全量 520
    expect(result.results).toHaveLength(30);
    expect(result.totalMatches).toBe(total);
    expect(result.sessionsWithMatches).toBe(1);
    expect(result.truncated).toBe(true);
  });

  it('命中消息超出回填窗口时兜底返回（messageIndex=-1，跳转走 messageId）', () => {
    insertSession(db, 'sess-long');
    const windowSize = SESSION_SEARCH.HYDRATE_MESSAGE_LIMIT;
    for (let i = 0; i < windowSize; i++) {
      repo.addMessage('sess-long', makeMessage(`pad-${i}`, `普通内容 ${i}`, 'user', i + 1));
    }
    // 第 windowSize+1 条：在 FTS 索引里，但不在前 windowSize 条回填窗口内
    repo.addMessage('sess-long', makeMessage('tail-hit', '窗口之外的 windowtail needle', 'user', windowSize + 1));

    const result = searchSessions('windowtail', {}, cache, ftsSource);

    expect(result.results).toHaveLength(1);
    const hit = result.results[0];
    expect(hit.message.id).toBe('tail-hit');
    expect(hit.messageIndex).toBe(-1);
    expect(hit.turnNumber).toBeUndefined();
    expect(hit.message.content).toContain('windowtail');
    expect(hit.snippet).toContain('**windowtail**');
  });

  it('role 过滤经 FTS 下推生效', () => {
    insertSession(db, 'sess-role');
    repo.addMessage('sess-role', makeMessage('u1', 'rolecheck needle 问题', 'user', 1));
    repo.addMessage('sess-role', makeMessage('a1', 'rolecheck needle 回答', 'assistant', 2));

    const assistantOnly = searchSessions('rolecheck', { role: 'assistant' }, cache, ftsSource);
    expect(assistantOnly.results.map((r) => r.message.id)).toEqual(['a1']);
    expect(assistantOnly.totalMatches).toBe(1);

    const userOnly = searchSessions('rolecheck', { role: 'user' }, cache, ftsSource);
    expect(userOnly.results.map((r) => r.message.id)).toEqual(['u1']);
  });

  it('sessionIds 作用域经 FTS 下推生效', () => {
    insertSession(db, 'sess-scope-A');
    insertSession(db, 'sess-scope-B');
    repo.addMessage('sess-scope-A', makeMessage('sa1', 'scopecheck needle from A', 'user', 1));
    repo.addMessage('sess-scope-B', makeMessage('sb1', 'scopecheck needle from B', 'user', 2));

    const scoped = searchSessions('scopecheck', { sessionIds: ['sess-scope-B'] }, cache, ftsSource);
    expect(scoped.results.map((r) => r.sessionId)).toEqual(['sess-scope-B']);
    expect(scoped.totalMatches).toBe(1);
  });

  // 2026-08-06 行为变更：短查询原本回落内存搜索（只覆盖 LRU 缓存），
  // 现改为走全库 LIKE 兜底——DB-only 的老会话也必须能命中。
  it('短查询（低于 trigram 最小长度）走全库 LIKE，DB-only 会话可达', () => {
    insertSession(db, 'sess-short-db');
    repo.addMessage('sess-short-db', makeMessage('d1', '包含 ab 的 DB 会话', 'user', 1));
    cache.setSession({
      sessionId: 'sess-short-cache',
      startedAt: 1,
      lastActivityAt: 1,
      totalTokens: 0,
      messages: [{ id: 'c1', role: 'user', content: '包含 ab 的缓存会话', timestamp: 1 }],
    });

    const result = searchSessions('ab', {}, cache, ftsSource);

    expect(result.results.map((r) => r.sessionId)).toContain('sess-short-db');
  });

  it('caseSensitive 回落内存搜索', () => {
    insertSession(db, 'sess-case-db');
    repo.addMessage('sess-case-db', makeMessage('d1', 'db casecheck NEEDLE', 'user', 1));
    cache.setSession({
      sessionId: 'sess-case-cache',
      startedAt: 1,
      lastActivityAt: 1,
      totalTokens: 0,
      messages: [{ id: 'c1', role: 'user', content: 'cache casecheck NEEDLE', timestamp: 1 }],
    });

    const result = searchSessions('NEEDLE', { caseSensitive: true }, cache, ftsSource);

    expect(result.results.map((r) => r.sessionId)).toEqual(['sess-case-cache']);
  });

  it('DB 未就绪时回落内存搜索', () => {
    insertSession(db, 'sess-notready');
    repo.addMessage('sess-notready', makeMessage('d1', 'notready needle in db', 'user', 1));
    cache.setSession({
      sessionId: 'sess-notready-cache',
      startedAt: 1,
      lastActivityAt: 1,
      totalTokens: 0,
      messages: [{ id: 'c1', role: 'user', content: 'notready needle in cache', timestamp: 1 }],
    });

    const notReadySource: SessionSearchFtsSource = { ...ftsSource, isReady: false };
    const result = searchSessions('notready', {}, cache, notReadySource);

    expect(result.results.map((r) => r.sessionId)).toEqual(['sess-notready-cache']);
  });

  // 数据源是 IPC 层惰性注入的结构接口，运行时可能拿到只实现旧接口的
  // DatabaseService 子集（CLI / web 等形态）。缺方法必须回落而不是抛。
  it('数据源 isReady 但缺 FTS 方法时回落内存搜索，不抛异常', () => {
    insertSession(db, 'sess-partial');
    repo.addMessage('sess-partial', makeMessage('d1', 'partial needle in db', 'user', 1));
    cache.setSession({
      sessionId: 'sess-partial-cache',
      startedAt: 1,
      lastActivityAt: 1,
      totalTokens: 0,
      messages: [{ id: 'c1', role: 'user', content: 'partial needle in cache', timestamp: 1 }],
    });

    // 两个方法各缺一个单独成例，保证两条守卫都被独立钉住：
    // 只写一个「两者都缺」的用例时，摘掉任一守卫另一条仍会拦住，变异验证不转红。
    const missingSearch = {
      isReady: true,
      countSessionMessagesFts: ftsSource.countSessionMessagesFts,
    } as unknown as SessionSearchFtsSource;
    const missingCount = {
      isReady: true,
      searchSessionMessagesFts: ftsSource.searchSessionMessagesFts,
    } as unknown as SessionSearchFtsSource;

    for (const source of [missingSearch, missingCount]) {
      expect(() => searchSessions('partial', {}, cache, source)).not.toThrow();
      expect(searchSessions('partial', {}, cache, source).results.map((r) => r.sessionId))
        .toEqual(['sess-partial-cache']);
    }
  });

  // 旧组队配方行：用户消息以「【组队 · 配方名】」开头（气泡已剥掉前缀，legacyTeamRecipeDisplay.ts）。
  // SQL 层按库内原文召回；内存里的定位 / 相关度 / 摘要只看剥掉前缀后的用户原话。
  describe('旧组队配方前缀', () => {
    const STRIPPED = '会员增长方案';
    const RAW = `【组队 · 产品规格】${STRIPPED}`;

    it('摘要只含用户原话，偏移按剥掉前缀后的文本计（DB-only 首搜回填 + 缓存命中二搜）', () => {
      insertSession(db, 'sess-legacy');
      repo.addMessage('sess-legacy', makeMessage('legacy-1', RAW, 'user', 1));

      for (const cached of [false, true]) {
        const result = searchSessions('增长方案', {}, cache, ftsSource);
        expect(cache.getSession('sess-legacy')?.messages[0].content, `cached=${cached}`).toBe(RAW);
        expect(result.results, `cached=${cached}`).toHaveLength(1);
        expect(result.results[0], `cached=${cached}`).toMatchObject({
          sessionId: 'sess-legacy',
          messageIndex: 0,
          turnNumber: 1,
          snippet: '会员**增长方案**',
        });
        expect(result.results[0].message.content, `cached=${cached}`).toBe(RAW);
        expect(result.results[0].matches[0].start, `cached=${cached}`).toBe(STRIPPED.indexOf('增长方案'));
      }
    });

    it('2 字中文短查询（LIKE 兜底召回）同样按剥掉前缀后的文本定位', () => {
      insertSession(db, 'sess-legacy-short');
      repo.addMessage('sess-legacy-short', makeMessage('legacy-short-1', RAW, 'user', 1));

      const result = searchSessions('增长', {}, cache, ftsSource);

      expect(result.results).toHaveLength(1);
      expect(result.results[0].snippet).toBe('会员**增长**方案');
      expect(result.results[0].matches[0].start).toBe(STRIPPED.indexOf('增长'));
    });

    // 组队 = 2 字词走 LIKE 兜底；产品规格 = 4 字走 trigram MATCH：两条召回都被覆盖
    it.each(['组队', '产品规格'])('查询词只出现在前缀里时不返回该消息（%s：SQL 已召回，内存定位零命中）', (query) => {
      insertSession(db, 'sess-legacy-prefix');
      repo.addMessage('sess-legacy-prefix', makeMessage('legacy-prefix-1', RAW, 'user', 1));

      // 前提：这一行在 SQL 层确实被召回，零结果来自内存定位这一步
      expect(repo.searchSessionMessagesFts(query, { shortQueryFallback: true }).map((hit) => hit.messageId))
        .toEqual(['legacy-prefix-1']);

      const result = searchSessions(query, {}, cache, ftsSource);

      expect(result.results).toEqual([]);
      expect(result.totalMatches).toBe(0);
      expect(result.sessionsWithMatches).toBe(0);
    });

    it('命中消息超出回填窗口（FTS 行兜底构造结果）时同样剥掉前缀', () => {
      insertSession(db, 'sess-legacy-long');
      const windowSize = SESSION_SEARCH.HYDRATE_MESSAGE_LIMIT;
      for (let i = 0; i < windowSize; i++) {
        repo.addMessage('sess-legacy-long', makeMessage(`pad-${i}`, `普通内容 ${i}`, 'user', i + 1));
      }
      repo.addMessage('sess-legacy-long', makeMessage('tail-legacy', RAW, 'user', windowSize + 1));

      const result = searchSessions('增长方案', {}, cache, ftsSource);

      expect(result.results).toHaveLength(1);
      expect(result.results[0].message.id).toBe('tail-legacy');
      expect(result.results[0].messageIndex).toBe(-1);
      expect(result.results[0].snippet).toBe('会员**增长方案**');
      expect(result.results[0].matches[0].start).toBe(STRIPPED.indexOf('增长方案'));
      expect(searchSessions('产品规格', {}, cache, ftsSource).results).toEqual([]);
    });

    it('整段旧编排 brief 行不返回结果', () => {
      insertSession(db, 'sess-brief');
      repo.addMessage('sess-brief', makeMessage('brief-1', `你是主理人。主题是 ${STRIPPED}\n执行铁律：第一步必须调用 spawn_agent；\nagents JSON：[{"role":"溯真"}]`, 'user', 1));

      const result = searchSessions('会员增长', {}, cache, ftsSource);

      expect(result.results).toEqual([]);
      expect(result.totalMatches).toBe(0);
    });
  });
});
