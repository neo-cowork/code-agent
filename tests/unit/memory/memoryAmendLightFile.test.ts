// ============================================================================
// memory_amend update on a light-file mirror（N-MEM-JOURNAL-SOURCEJUMP-FU1-FU1-FIX ②）
// ============================================================================
// 手动添加的记忆真源是 light 文件，DB 行只是镜像。角色唤醒里 memory_amend 改的是
// 镜像行 id：只改镜像的话，统一列表（memoryEntries API / 设置页）照旧读文件旧文，
// 下次镜像重建还会把镜像覆盖回旧文。这里从生产入口驱动：真 handler + 真 sqlite +
// 临时目录里的真 light 文件，amend 后读 listUnifiedMemoryEntries，再跑一次镜像重建。
// ============================================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type { CanUseToolFn, Logger, ToolContext } from '../../../src/host/protocol/tools';

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));

vi.unmock('better-sqlite3');

vi.mock('../../../src/host/services/core/database/nativeLoader', async () => {
  const module = await import('better-sqlite3');
  return { loadBetterSqlite3: () => module.default };
});

// 工具 handler 与 memoryJournalActor 直连 databaseService：只把 getDatabase 指向本测试的真 DatabaseService
vi.mock('../../../src/host/services/core/databaseService', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/core/databaseService')>(
    '../../../src/host/services/core/databaseService',
  );
  return {
    ...actual,
    getDatabase: () => {
      if (!dbHolder.current) throw new Error('Database not initialized');
      return dbHolder.current as ReturnType<typeof actual.getDatabase>;
    },
  };
});

vi.mock('../../../src/host/services/infra/logger', () => ({
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';
import { memoryAmendModule } from '../../../src/host/tools/modules/lightMemory/memoryAmend';
import { memorySearchModule } from '../../../src/host/tools/modules/lightMemory/memorySearch';
import { createManualMemoryEntry } from '../../../src/host/memory/memoryEntryCreate';
import { writeLightMemoryFile } from '../../../src/host/lightMemory/lightMemoryIpc';
import {
  listUnifiedMemoryEntries,
  rebuildMemoryMirrorFromLightFiles,
} from '../../../src/host/memory/memoryEntryRuntime';

const allow: CanUseToolFn = async () => ({ allow: true });
const OLD_TEXT = 'Dispatch deadline: 12 December 17:00, keep the blue label gate';
const NEW_TEXT = 'Dispatch deadline: 18 December 17:00, keep the blue label gate';
const WAKE_SESSION = 'session_wake_amend_light_file';

function makeCtx(sessionId: string, workingDir: string, logger: Logger): ToolContext {
  return {
    sessionId,
    workingDir,
    abortSignal: new AbortController().signal,
    logger,
    emit: () => undefined,
  } as ToolContext;
}

describe('memory_amend update on a light-file mirror (FIX ②)', () => {
  let previousDataDir: string | undefined;
  let dataDir = '';
  let workspace = '';
  let database: DatabaseService | null = null;

  function db(): DatabaseService {
    if (!database) throw new Error('database not ready');
    return database;
  }

  beforeAll(async () => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mem-amend-light-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'memory'), { recursive: true });
    workspace = path.join(dataDir, 'workspace');
    await fs.mkdir(workspace, { recursive: true });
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

  afterAll(async () => {
    dbHolder.current = null;
    database?.close();
    database = null;
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
  });

  it('writes the light file, so the unified entries read and a later mirror rebuild show the amended content', async () => {
    // 与 wakeRole（roleProactivity.ts）同款 origin：kind=cron + name=role-cadence
    db().createSessionWithId(WAKE_SESSION, {
      title: 'Dispatch Handover · 主动巡检',
      modelConfig: { provider: 'openai', model: 'gpt-4o-mini' },
      type: 'schedule',
      origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'Dispatch Handover', trigger: 'cadence' } },
    });

    // 设置页「添加记忆」同一入口：写真 light 文件 + DB 镜像行
    const created = await createManualMemoryEntry(db(), { kind: 'project', content: OLD_TEXT, projectPath: workspace }, { actor: 'user_manual' });
    expect(created.created).toBe(true);
    const entryId = created.entry.id;
    const filename = created.entry.source.filePath;
    expect(filename).toBeTruthy();
    const mirror = db().findMemoryByEntryId(entryId);
    expect(mirror?.metadata?.memoryEntry).toMatchObject({ id: entryId, sourceOfTruth: 'light_file' });

    // 唤醒会话里的模型拿到的是镜像行 id（Stored Memories 里的 [#mem_...] 句柄）
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as Logger;
    const handler = await memoryAmendModule.createHandler();
    const result = await handler.execute(
      { id: mirror!.id, action: 'update', content: NEW_TEXT },
      makeCtx(WAKE_SESSION, workspace, logger),
      allow,
    );
    expect(result).toMatchObject({ ok: true, meta: { action: 'update', id: mirror!.id, content: NEW_TEXT } });

    // memoryEntries API 读的就是这条：新内容（列表标题也跟着换），来源仍是手动添加
    const after = (await listUnifiedMemoryEntries(db())).entries.find((entry) => entry.id === entryId);
    expect(after).toMatchObject({ content: NEW_TEXT, title: NEW_TEXT, source: { kind: 'manual', sourceOfTruth: 'light_file' } });
    expect(after?.lastChange).toMatchObject({ actor: 'role_wake', operation: 'update' });

    // 真源文件已改
    const fileText = await fs.readFile(path.join(dataDir, 'memory', filename!), 'utf-8');
    expect(fileText).toContain(NEW_TEXT);
    expect(fileText).not.toContain(OLD_TEXT);

    // journal：唤醒归因 + 唤醒会话 id（设置页历史行的跳转目标）
    const journal = db().listMemoryJournal({ entryId });
    expect(journal[0]).toMatchObject({ operation: 'update', actor: 'role_wake', sessionId: WAKE_SESSION, memoryId: mirror!.id });
    expect(journal[0].beforeContent).toContain('12 December');
    expect(journal[0].afterContent).toContain('18 December');
    expect(journal.at(-1)).toMatchObject({ operation: 'create', actor: 'user_manual' });

    // 之后的镜像重建以文件为准，不会把镜像改回旧文
    await rebuildMemoryMirrorFromLightFiles(db(), { journal: { actor: 'user_manual' } });
    expect(db().getMemory(mirror!.id)?.content).toBe(NEW_TEXT);
    const rebuilt = (await listUnifiedMemoryEntries(db())).entries.find((entry) => entry.id === entryId);
    expect(rebuilt?.content).toBe(NEW_TEXT);
    expect(db().listMemoryJournal({ entryId })).toHaveLength(journal.length);

    // 走的是 light 文件分支（真跑时日志里同一行可证分支）
    expect(logger.info).toHaveBeenCalledWith('memory_amend update done', expect.objectContaining({ id: mirror!.id, entryId }));
  });

  // rework r1 I1：update 走 updateMemoryEntry 会全量重建镜像。forget 若只归档镜像行，
  // 这次重建会按 light 文件把被遗忘的条目恢复成 active、清掉替代关系，重新进 memory_search。
  it('keeps a forgotten light-file entry archived when memory_amend later updates another entry (rework r1 I1)', async () => {
    const wakeSession = 'session_wake_forget_then_update';
    db().createSessionWithId(wakeSession, {
      title: 'Dispatch Handover · 主动巡检',
      modelConfig: { provider: 'openai', model: 'gpt-4o-mini' },
      type: 'schedule',
      origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'Dispatch Handover', trigger: 'cadence' } },
    });
    const forgotten = await createManualMemoryEntry(db(), { kind: 'project', content: 'Courier for blue-label pallets: Kestrel Freight', projectPath: workspace }, { actor: 'user_manual' });
    const kept = await createManualMemoryEntry(db(), { kind: 'project', content: 'Courier for blue-label pallets: Heron Logistics from 1 December', projectPath: workspace }, { actor: 'user_manual' });
    const mirrorA = db().findMemoryByEntryId(forgotten.entry.id);
    const mirrorB = db().findMemoryByEntryId(kept.entry.id);
    expect(mirrorA?.metadata?.memoryEntry).toMatchObject({ sourceOfTruth: 'light_file' });
    expect(mirrorB?.metadata?.memoryEntry).toMatchObject({ sourceOfTruth: 'light_file' });

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as Logger;
    const ctx = makeCtx(wakeSession, workspace, logger);
    const handler = await memoryAmendModule.createHandler();
    const forget = await handler.execute({ id: mirrorA!.id, action: 'forget', deprecated_by: mirrorB!.id }, ctx, allow);
    expect(forget).toMatchObject({ ok: true, meta: { action: 'forget', id: mirrorA!.id, status: 'archived', deprecatedBy: mirrorB!.id } });
    expect(db().getMemory(mirrorA!.id)).toMatchObject({ status: 'archived', deprecatedBy: mirrorB!.id });

    const update = await handler.execute({ id: mirrorB!.id, action: 'update', content: 'Courier for blue-label pallets: Heron Logistics from 3 December' }, ctx, allow);
    expect(update).toMatchObject({ ok: true });

    // 更新 B 之后 A 仍是 archived，替代关系还在
    expect(db().getMemory(mirrorA!.id)).toMatchObject({ status: 'archived', deprecatedBy: mirrorB!.id });
    // memory_search 默认只检索 active：找不回被遗忘的 A
    const search = await (await memorySearchModule.createHandler()).execute({ query: 'Kestrel' }, ctx, allow);
    expect(search).toMatchObject({ ok: true, meta: { count: 0 } });
    // 设置页统一列表与 light 文件真源同样是 archived；B 是新内容
    const entries = (await listUnifiedMemoryEntries(db())).entries;
    expect(entries.find((entry) => entry.id === forgotten.entry.id)).toMatchObject({ status: 'archived', deprecatedBy: mirrorB!.id });
    expect(entries.find((entry) => entry.id === kept.entry.id)?.content).toBe('Courier for blue-label pallets: Heron Logistics from 3 December');
    const fileA = await fs.readFile(path.join(dataDir, 'memory', forgotten.entry.source.filePath!), 'utf-8');
    expect(fileA).toMatch(/^status: archived$/m);
    // 遗忘记在唤醒会话名下（设置页历史行的跳转目标）
    expect(db().listMemoryJournal({ entryId: forgotten.entry.id })[0]).toMatchObject({
      operation: 'update', actor: 'role_wake', sessionId: wakeSession, memoryId: mirrorA!.id,
    });

    // 之后任何一次全量镜像重建（面板编辑、dream 整理）也不会把它恢复
    await rebuildMemoryMirrorFromLightFiles(db(), { journal: { actor: 'user_manual' } });
    expect(db().getMemory(mirrorA!.id)).toMatchObject({ status: 'archived', deprecatedBy: mirrorB!.id });
    expect(logger.info).toHaveBeenCalledWith('memory_amend forget archived', expect.objectContaining({ id: mirrorA!.id, entryId: forgotten.entry.id }));
  });

  // directive 只能由用户移除：forget 写真源时撞上 directive 确认门，明确失败；
  // 不再像只改镜像时那样报「已归档」而 directive 照样生效
  it('refuses to forget a directive light-file entry and leaves the file and the mirror active', async () => {
    const file = await writeLightMemoryFile({
      filename: 'directive-outbound-email.md',
      name: 'Ask before outbound email',
      description: 'Ask before outbound email',
      type: 'directive',
      content: 'Never send outbound email without asking me first',
      entryId: 'mem_entry_directive_outbound',
      status: 'active',
      directiveConfirmedByUser: true,
    });
    await rebuildMemoryMirrorFromLightFiles(db(), { journal: { actor: 'user_manual' } });
    const mirror = db().findMemoryByEntryId('mem_entry_directive_outbound');
    expect(mirror).toMatchObject({ status: 'active' });

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as Logger;
    const handler = await memoryAmendModule.createHandler();
    await expect(handler.execute({ id: mirror!.id, action: 'forget' }, makeCtx(WAKE_SESSION, workspace, logger), allow))
      .rejects.toThrow('Directive memory requires explicit user confirmation.');
    expect(db().getMemory(mirror!.id)?.status).toBe('active');
    expect(await fs.readFile(path.join(dataDir, 'memory', file.filename), 'utf-8')).toMatch(/^status: active$/m);
  });

  // rework r2 I2：镜像重建只在 updated_at 最新 1000 行里认已有镜像。桌面活动摘要这类自动写入
  // 会把手动记忆的镜像行挤出窗口：重建另建一条镜像、点名的行原样留着——forget 报成功，
  // 这行仍 active、仍被 memory_search 默认检出；update 同理留着旧文。放在最后：1000 条填充行
  // 会把本文件前面用例的镜像也挤出窗口，正好一并核对它们没被另建镜像。
  it('amends the named mirror row in place after 1000 newer rows pushed it out of the rebuild window (rework r2 I2)', async () => {
    const wakeSession = 'session_wake_window_push_out';
    db().createSessionWithId(wakeSession, {
      title: 'Dispatch Handover · 主动巡检',
      modelConfig: { provider: 'openai', model: 'gpt-4o-mini' },
      type: 'schedule',
      origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'Dispatch Handover', trigger: 'cadence' } },
    });
    const forgotten = await createManualMemoryEntry(db(), { kind: 'project', content: 'Pallet wrap supplier: Ptarmigan Packaging', projectPath: workspace }, { actor: 'user_manual' });
    const kept = await createManualMemoryEntry(db(), { kind: 'project', content: 'Pallet wrap reorder point: 40 rolls, call Lindqvist depot', projectPath: workspace }, { actor: 'user_manual' });
    const mirrorA = db().findMemoryByEntryId(forgotten.entry.id)!;
    const mirrorB = db().findMemoryByEntryId(kept.entry.id)!;

    // 之后写入的 1000 条桌面活动摘要（desktopActivityUnderstandingService 同款形状），更新时间都更晚
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let i = 0; i < 1000; i++) {
      db().createMemory({
        type: 'desktop_activity',
        category: 'activity_summary',
        content: `Desktop activity slice ${i}: edited the weekly roster spreadsheet`,
        summary: `Desktop activity slice ${i}`,
        source: 'session_extracted',
        confidence: 0.6,
        metadata: { kind: 'activity_summary', sliceKey: `slice-${i}` },
      });
    }
    // 前提：两条镜像都已不在重建扫描的窗口里（与重建同一查询）
    const scanWindow = db().listMemories({ includeArchived: true, includeCandidates: true, limit: 1000, orderBy: 'updated_at', orderDir: 'DESC' })
      .map((row) => row.id);
    expect(scanWindow).not.toContain(mirrorA.id);
    expect(scanWindow).not.toContain(mirrorB.id);
    const mirrorIdsOf = (entryId: string) => db().listMemories({ includeArchived: true, includeCandidates: true, limit: 5000 })
      .filter((row) => (row.metadata?.memoryEntry as { id?: unknown } | undefined)?.id === entryId)
      .map((row) => row.id);

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as Logger;
    const ctx = makeCtx(wakeSession, workspace, logger);
    const handler = await memoryAmendModule.createHandler();
    const search = await memorySearchModule.createHandler();

    const forget = await handler.execute({ id: mirrorA.id, action: 'forget', deprecated_by: mirrorB.id }, ctx, allow);
    expect(forget).toMatchObject({ ok: true, meta: { status: 'archived' } });
    // 点名的这一行就地归档，memory_search 默认检索找不回它，也没有另建一条镜像
    expect(db().getMemory(mirrorA.id)).toMatchObject({ status: 'archived', deprecatedBy: mirrorB.id });
    expect(await search.execute({ query: 'Ptarmigan' }, ctx, allow)).toMatchObject({ ok: true, meta: { count: 0 } });
    expect(mirrorIdsOf(forgotten.entry.id)).toEqual([mirrorA.id]);
    expect(db().listMemoryJournal({ entryId: forgotten.entry.id })[0]).toMatchObject({
      operation: 'update', actor: 'role_wake', sessionId: wakeSession, memoryId: mirrorA.id,
    });

    // 同一次唤醒接着改 B（r1 真跑里模型就是先 forget 再 update），B 的镜像同样在窗口外
    const update = await handler.execute({ id: mirrorB.id, action: 'update', content: 'Pallet wrap reorder point: 60 rolls, call Sandpiper depot' }, ctx, allow);
    expect(update).toMatchObject({ ok: true });
    expect(db().getMemory(mirrorB.id)?.content).toBe('Pallet wrap reorder point: 60 rolls, call Sandpiper depot');
    expect(await search.execute({ query: 'Lindqvist' }, ctx, allow)).toMatchObject({ ok: true, meta: { count: 0 } });
    expect(mirrorIdsOf(kept.entry.id)).toEqual([mirrorB.id]);

    // 两次全量重建也没给其他被挤出窗口的 light 条目另建镜像：每条仍恰好一行镜像
    const lightEntries = (await listUnifiedMemoryEntries(db())).entries.filter((entry) => entry.source.sourceOfTruth === 'light_file');
    expect(lightEntries.length).toBeGreaterThanOrEqual(6);
    for (const entry of lightEntries) expect(mirrorIdsOf(entry.id), entry.id).toHaveLength(1);
  }, 60_000);

  // 镜像重建改用 SQL 认镜像后，一行坏 metadata（例如外部写入时被截断）不能让 json_extract 报错、
  // 拖垮每一次重建；原窗口扫描用 JS 安全解析，是跳过这种行的。
  it('still amends a light-file entry when some row carries malformed metadata (rework r2 I2)', async () => {
    const entry = await createManualMemoryEntry(db(), { kind: 'project', content: 'Stretch film supplier: Godwit Wraps', projectPath: workspace }, { actor: 'user_manual' });
    const mirror = db().findMemoryByEntryId(entry.entry.id)!;
    const now = Date.now();
    db().getDb()!.prepare(
      `INSERT INTO memories (id, type, category, content, summary, source, confidence, metadata, status, access_count, created_at, updated_at)
       VALUES (?, 'project_knowledge', 'imported_note', ?, NULL, 'import', 1, ?, 'active', 0, ?, ?)`,
    ).run('mem_truncated_metadata', 'Imported note whose metadata was cut off', '{"memoryEntry": {"sourceOfTruth": "light_file"', now, now);

    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as Logger;
    const handler = await memoryAmendModule.createHandler();
    const result = await handler.execute({ id: mirror.id, action: 'update', content: 'Stretch film supplier: Godwit Wraps, 23 micron rolls' }, makeCtx(WAKE_SESSION, workspace, logger), allow);
    expect(result).toMatchObject({ ok: true });
    expect(db().getMemory(mirror.id)?.content).toBe('Stretch film supplier: Godwit Wraps, 23 micron rolls');
    expect(db().getMemory('mem_truncated_metadata')?.status).toBe('active');
  });
});
