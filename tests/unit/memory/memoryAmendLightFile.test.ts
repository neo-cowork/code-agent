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
import { createManualMemoryEntry } from '../../../src/host/memory/memoryEntryCreate';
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
});
