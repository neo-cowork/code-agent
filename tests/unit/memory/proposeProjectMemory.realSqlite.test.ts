import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

vi.unmock('better-sqlite3');

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockDb = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => {
    if (!mockDb.current) throw new Error('Database not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../../src/host/services', () => ({
  getDatabase: () => {
    if (!mockDb.current) throw new Error('Database not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../../src/host/model/quickModel', () => ({
  memoryTask: vi.fn(async () => ({
    success: true,
    content: '{"actions":[],"conflicts":[]}',
  })),
}));

import { applySchema } from '../../../src/host/services/core/database/schema';
import { MemoryRepository } from '../../../src/host/services/core/repositories/MemoryRepository';
import { batchReviewMemoryEntries } from '../../../src/host/memory/memoryEntryReview';
import { clearMemoryInjectionFlag, flagMemoryInjection } from '../../../src/host/memory/memoryInjectionFeedback';
import { consolidateLightMemory } from '../../../src/host/lightMemory/consolidation';
import { writeDurableFacts } from '../../../src/host/lightMemory/durableFactWriter';
import { writeLightMemoryFile } from '../../../src/host/lightMemory/lightMemoryIpc';
import { listUnifiedMemoryEntries, rebuildMemoryMirrorFromLightFiles } from '../../../src/host/memory/memoryEntryRuntime';
import { proposeProjectMemoryModule } from '../../../src/host/tools/modules/lightMemory/proposeProjectMemory';
import { buildPackedSeedMemory, buildSeedMemoryBlock } from '../../../src/host/utils/seedMemoryInjector';
import type { CanUseToolFn, Logger, ToolContext } from '../../../src/host/protocol/tools';

import {
  applyImportMemoryBundleV2,
  deleteMemoryEntry,
  dryRunImportMemoryBundleV2,
  storedMemoryToEntry,
  updateMemoryEntry,
} from '../../../src/host/memory/memoryEntryRuntime';
import type { MemoryExportV2Bundle } from '../../../src/shared/contract/memory';

const schemaLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as never;

function createDb(): BetterSqlite3.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      summary TEXT,
      source TEXT NOT NULL,
      project_path TEXT,
      session_id TEXT,
      confidence REAL NOT NULL DEFAULT 1.0,
      metadata TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      deprecated_by TEXT,
      access_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_accessed_at INTEGER
    );
  `);
  applySchema(db, schemaLogger);
  return db;
}

it('imports, edits, and archives SQLite memories outside the listing window', async () => {
  const db = createDb();
  const repo = new MemoryRepository(db);
  try {
    const base = {
      type: 'user_preference' as const, category: 'preference', source: 'user_defined' as const,
      content: 'Old memory', confidence: 1, metadata: {},
    };
    const oldest = [
      repo.createMemory({ ...base, metadata: { memoryEntry: { id: 'old-entry' } } }),
      repo.createMemory({ ...base, content: 'Legacy memory' }),
      repo.createMemory({ ...base, content: 'Candidate memory', status: 'candidate' }),
    ];
    db.exec(`WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i < 1001)
      INSERT INTO memories (id, type, category, content, source, created_at, updated_at)
      SELECT 'new-' || i, 'user_preference', 'preference', 'New memory', 'user_defined',
        9999999999999, 9999999999999 FROM ids`);
    const entries = oldest.map(storedMemoryToEntry);
    const bundle: MemoryExportV2Bundle = {
      schemaVersion: 2, exportedAt: 1, entries, index: { path: '', content: null },
      evidenceManifest: [], sourceCounts: { light_file: 0, db_memory: entries.length },
    };
    const count = () => db.prepare('SELECT count(*) AS count FROM memories').pluck().get();
    expect((await dryRunImportMemoryBundleV2(bundle, repo)).items.map((item) => item.reason))
      .toEqual(['same-content', 'same-content', 'same-content']);
    expect((await applyImportMemoryBundleV2(bundle, repo)).applied).toBe(0);
    const changed = { ...bundle, entries: entries.map((entry) => ({ ...entry, content: entry.content + ' changed' })) };
    expect((await dryRunImportMemoryBundleV2(changed, repo)).items.map((item) => item.status))
      .toEqual(['update', 'update', 'update']);
    expect((await applyImportMemoryBundleV2(changed, repo)).created).toBe(0);
    expect(count()).toBe(1004);
    for (const [index, item] of oldest.entries()) {
      expect(repo.getMemory(item.id)?.content).toBe(changed.entries[index]!.content);
      const entryId = index === 0 ? entries[index]!.id : item.id;
      expect((await updateMemoryEntry(repo, { entryId, title: 'Edited' })).entry.title).toBe('Edited');
      expect((await deleteMemoryEntry(repo, { entryId })).deleted).toBe(true);
    }
  } finally {
    db.close();
  }
});

const allow: CanUseToolFn = async () => ({ allow: true });

function toolContext(workingDir: string): ToolContext {
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return {
    sessionId: 'real-shape-test-session',
    workingDir,
    abortSignal: new AbortController().signal,
    logger,
  } as ToolContext;
}

async function invoke(handler: Awaited<ReturnType<typeof proposeProjectMemoryModule.createHandler>>, projectDir: string, topic: 'purpose' | 'key-files' | 'conventions') {
  return handler.execute({
    topic,
    summary: 'Household notes',
    content: 'This folder stores ordinary household notes.',
    sources: ['notes.md'],
  }, toolContext(projectDir), allow);
}

describe('ProposeProjectMemory real light-file and SQLite shapes', () => {
  let configDir: string;
  let projectDir: string;
  let db: BetterSqlite3.Database;
  let repo: MemoryRepository;

  beforeEach(async () => {
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-real-'));
    projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-real-project-'));
    mockConfigDir.dir = configDir;
    await fs.writeFile(path.join(projectDir, 'notes.md'), 'Ordinary household notes.\n', 'utf8');
    db = createDb();
    repo = Object.assign(new MemoryRepository(db), { isReady: true });
    mockDb.current = repo;
  });

  afterEach(async () => {
    mockDb.current = null;
    db.close();
    await fs.rm(configDir, { recursive: true, force: true });
    await fs.rm(projectDir, { recursive: true, force: true });
  });

  it('excludes unbound project memories from fallback and refuses to approve unbound candidates', async () => {
    const record = repo.createMemory({
      type: 'project_knowledge', category: 'context', source: 'user_defined', confidence: 1,
      content: 'The weekly report is due Thursday.',
      metadata: { memoryEntry: { scope: 'project' } },
    });
    expect(buildSeedMemoryBlock() ?? '').not.toContain(record.content);
    expect(buildSeedMemoryBlock(projectDir) ?? '').not.toContain(record.content);
    const candidate = repo.createMemory({
      type: 'project_knowledge', category: 'context', source: 'session_extracted', confidence: 1,
      content: 'The monthly report is due Friday.', status: 'candidate',
      metadata: { memoryEntry: { scope: 'project' } },
    });
    expect(await batchReviewMemoryEntries(repo, { decision: 'approve', entryIds: [`db:${candidate.id}`] }))
      .toEqual({ updated: [], skipped: [{ entryId: `db:${candidate.id}`, reason: 'project-binding-required' }] });
    await updateMemoryEntry(repo, { entryId: `db:${record.id}`, projectPath: projectDir });
    expect(buildSeedMemoryBlock(projectDir)).toContain(record.content);
    expect(buildSeedMemoryBlock(configDir) ?? '').not.toContain(record.content);
  });

  it('reproduces candidate status through CLI, SQLite mirror rebuild, and consolidation', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    const cliProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'propose-memory-cli-project-'));
    try {
      await fs.writeFile(path.join(cliProjectDir, 'notes.md'), 'CLI-shaped notes.\n', 'utf8');
      mockDb.current = {
        listMemories: () => {
          throw new Error('Database not initialized');
        },
      };
      const cliFirst = await invoke(handler, cliProjectDir, 'purpose');
      const cliSecond = await invoke(handler, cliProjectDir, 'purpose');
      expect(cliFirst.meta).toMatchObject({ outcome: 'written', status: 'candidate' });
      expect(cliSecond.meta).toMatchObject({ outcome: 'exists', status: 'candidate' });
      if (cliSecond.ok) {
        expect(cliSecond.output).toContain('「用途」草稿已存在，未覆盖。');
        expect(cliSecond.output).toContain('仍待确认，需在设置→记忆页确认才生效');
      }

      mockDb.current = repo;
      const first = await invoke(handler, projectDir, 'key-files');
      const second = await invoke(handler, projectDir, 'key-files');
      expect(first.meta).toMatchObject({ outcome: 'written', status: 'candidate' });
      expect(second.meta).toMatchObject({ outcome: 'exists', status: 'candidate' });
      if (!second.ok) throw new Error(second.error);
      console.log('REAL_REPRO_DB_SECOND_OUTPUT\n' + second.output);
      expect(second.output).toContain('「关键文件」草稿已存在，未覆盖。');
      expect(second.output).toContain('仍待确认，需在设置→记忆页确认才生效');

      const listedBeforeRebuild = await listUnifiedMemoryEntries(repo);
      const draftBeforeRebuild = listedBeforeRebuild.entries.find((entry) => entry.id === second.meta?.id);
      expect(draftBeforeRebuild?.status).toBe('candidate');

      const rebuild = await import('../../../src/host/memory/memoryEntryRuntime')
        .then(({ rebuildMemoryMirrorFromLightFiles }) => rebuildMemoryMirrorFromLightFiles(repo));
      expect(rebuild.skipped).toEqual([]);
      const afterRebuild = await invoke(handler, projectDir, 'key-files');
      expect(afterRebuild.meta).toMatchObject({ outcome: 'exists', status: 'candidate' });

      const consolidation = await consolidateLightMemory({ force: true, db: repo, instructionFiles: [] });
      expect(consolidation.error).toBeUndefined();
      const afterConsolidation = await invoke(handler, projectDir, 'key-files');
      expect(afterConsolidation.meta).toMatchObject({ outcome: 'exists', status: 'candidate' });
      const listedAfterConsolidation = await listUnifiedMemoryEntries(repo);
      expect(listedAfterConsolidation.entries.find((entry) => entry.id === second.meta?.id)?.status).toBe('candidate');
    } finally {
      await fs.rm(cliProjectDir, { recursive: true, force: true });
    }
  });

  it('keeps the candidate until the Settings -> Memory batch review confirms it', async () => {
    const handler = await proposeProjectMemoryModule.createHandler();
    const first = await invoke(handler, projectDir, 'conventions');
    expect(first.meta).toMatchObject({ outcome: 'written', status: 'candidate' });
    const id = String(first.meta?.id);

    const second = await invoke(handler, projectDir, 'conventions');
    expect(second.meta).toMatchObject({ outcome: 'exists', status: 'candidate' });
    if (!second.ok) throw new Error(second.error);
    expect(second.output).toContain('待确认');
    expect(second.output).toContain('仍待确认，需在设置→记忆页确认才生效');
    expect(second.output).not.toContain('已生效');

    const review = await batchReviewMemoryEntries(repo, { entryIds: [id], decision: 'approve' });
    expect(review.skipped).toEqual([]);
    expect(review.updated).toHaveLength(1);
    expect(review.updated[0]?.status).toBe('active');

    const afterConfirm = await invoke(handler, projectDir, 'conventions');
    expect(afterConfirm.meta).toMatchObject({ outcome: 'exists', status: 'active' });
    if (!afterConfirm.ok) throw new Error(afterConfirm.error);
    console.log('REAL_CONFIRM_ACTIVE_OUTPUT\n' + afterConfirm.output);
    expect(afterConfirm.output).toContain('「约定」草稿已存在，未覆盖。');
    expect(afterConfirm.output).toContain('已生效');
    expect(afterConfirm.output).not.toContain('待确认');
  });

  it('does not inject candidate drafts before confirmation, and injects full confirmed project facts without draft labels after confirmation', async () => {
    await fs.writeFile(path.join(projectDir, 'budget.md'), 'Q1 budget approved by Lin Wei, cap 48,000 RMB.\n', 'utf8');
    await fs.writeFile(path.join(projectDir, 'clients.md'), 'Nimbus Quill Ltd, Cedar Pocket Co, Vellum Kite Studio.\n', 'utf8');
    await fs.writeFile(path.join(projectDir, 'process.md'), 'Deliver every Thursday before 16:00 into Glass-Orchard with WO- prefix.\n', 'utf8');

    const handler = await proposeProjectMemoryModule.createHandler();
    const p1 = await handler.execute({
      topic: 'purpose',
      summary: 'Business reference notes for a client delivery operation.',
      content: 'This folder is not a software project. It is a lightweight notes workspace recording operating facts for a small client-delivery business: budget approved by Lin Wei up to 48,000 RMB, clients Nimbus Quill Ltd, Cedar Pocket Co, and Vellum Kite Studio, and the weekly Thursday Glass-Orchard WO- delivery rule.',
      sources: ['budget.md', 'clients.md', 'process.md'],
    }, toolContext(projectDir), allow);
    const p2 = await handler.execute({
      topic: 'key-files',
      summary: 'Three Markdown notes: budget.md, clients.md, process.md.',
      content: [
        '- budget.md — states that the Q1 budget was approved by Lin Wei with a cap of 48,000 RMB, plus the approval code that goes with it.',
        '- clients.md — names the three current clients: Nimbus Quill Ltd, Cedar Pocket Co, and Vellum Kite Studio.',
        '- process.md — every Thursday before 16:00, put the weekly pack into Glass-Orchard with filenames starting with WO-.',
      ].join('\n'),
      sources: ['budget.md', 'clients.md', 'process.md'],
    }, toolContext(projectDir), allow);
    const p3 = await handler.execute({
      topic: 'conventions',
      summary: 'One topic per short Markdown file; named facts written out in full.',
      content: 'Observed habits: one subject per file, people and organisations written in full (Lin Wei, Nimbus Quill Ltd, Cedar Pocket Co, Vellum Kite Studio), amounts carry currency (48,000 RMB), and deliverables use prefix WO- into Glass-Orchard.',
      sources: ['budget.md', 'clients.md', 'process.md'],
    }, toolContext(projectDir), allow);

    expect(p1.ok && p2.ok && p3.ok).toBe(true);
    const ids = [String(p1.meta?.id), String(p2.meta?.id), String(p3.meta?.id)];

    const query = 'From what you remember about this project: who approves the budget and who are our clients?';
    const beforePacked = await buildPackedSeedMemory({ projectPath: projectDir, query });
    expect(beforePacked?.packed.items ?? []).toHaveLength(0);
    expect(beforePacked?.block ?? '').toBe('');
    expect(buildSeedMemoryBlock(projectDir)).toBeNull();

    const review = await batchReviewMemoryEntries(repo, { entryIds: ids, decision: 'approve' });
    expect(review.skipped).toEqual([]);
    expect(review.updated).toHaveLength(3);
    for (const entry of review.updated) {
      expect(entry.status).toBe('active');
      expect(entry.title).not.toContain('init-memory');
      expect(entry.title).not.toContain('草稿');
      expect(entry.title).not.toMatch(/draft/i);
    }

    const afterPacked = await buildPackedSeedMemory({ projectPath: projectDir, query });
    expect(afterPacked).not.toBeNull();
    expect(afterPacked!.packed.items).toHaveLength(3);
    expect(afterPacked!.packed.items.every((item) => !item.truncated)).toBe(true);
    expect(afterPacked!.block).toContain('status: active (user-confirmed)');
    expect(afterPacked!.block).not.toContain('init-memory 草稿');
    expect(afterPacked!.block).toContain('Lin Wei');
    expect(afterPacked!.block).toContain('48,000 RMB');
    expect(afterPacked!.block).toContain('Nimbus Quill Ltd');
    expect(afterPacked!.block).toContain('Cedar Pocket Co');
    expect(afterPacked!.block).toContain('Vellum Kite Studio');
  });

  it('attributes user-confirmed status only to user-approved/manual active entries, not background auto-extracted or auto-consolidated active entries', async () => {
    await fs.writeFile(path.join(projectDir, 'budget.md'), 'Q1 budget approved by Lin Wei, cap 48,000 RMB.\n', 'utf8');
    const handler = await proposeProjectMemoryModule.createHandler();
    const proposed = await handler.execute({
      topic: 'purpose',
      summary: 'Budget approval reference note.',
      content: 'Q1 budget is approved by Lin Wei up to 48,000 RMB.',
      sources: ['budget.md'],
    }, toolContext(projectDir), allow);
    expect(proposed.ok).toBe(true);
    const confirmedId = String(proposed.meta?.id);

    const consolidatedEntry = {
      filename: 'consolidated-budget-digest.md',
      name: 'Consolidated budget digest',
      description: 'Background dream merge',
      type: 'reference',
      content: 'Consolidated background summary of earlier budget chat notes.',
      entryId: 'mem_entry_dream_budget',
      status: 'active',
      source: 'consolidation',
      schemaVersion: 2,
    } as const;
    await writeLightMemoryFile(consolidatedEntry);
    await rebuildMemoryMirrorFromLightFiles(repo, { journal: { actor: 'dream' } });
    await writeLightMemoryFile({
      ...consolidatedEntry,
      content: 'Refreshed background summary of earlier budget chat notes.',
    });

    await writeDurableFacts([{
      filename: 'auto-inferred-budget-note.md',
      name: 'Auto-inferred budget hint',
      description: 'Inferred from chat without user review',
      type: 'reference',
      content: 'Auto-extracted background guess: Q1 budget reserve might include 5,000 RMB travel buffer.',
      confidence: 0.9,
    }]);

    // The approval refreshes a stale background mirror and creates a missing one.
    const autoExtractedId = 'light:auto-inferred-budget-note.md';
    expect(repo.listMemoryJournal({ entryId: autoExtractedId })).toEqual([]);
    await batchReviewMemoryEntries(repo, { entryIds: [confirmedId], decision: 'approve' });

    const autoDb = repo.createMemory({
      type: 'project_knowledge',
      category: 'context',
      content: 'Background DB auto-review budget inference without user review.',
      summary: 'Auto-reviewed DB budget inference',
      source: 'auto_learned',
      projectPath: projectDir,
      confidence: 0.85,
      status: 'active',
      metadata: {},
    }, { actor: 'auto_review' });

    const packed = await buildPackedSeedMemory({
      projectPath: projectDir,
      query: 'Who approves the Q1 budget and what budget notes do you remember?',
    });
    expect(packed).not.toBeNull();
    const block = packed!.block;

    expect(block).not.toContain('status: active 为用户已确认');
    expect(block).toContain('user-confirmed');
    expect(block).toContain('自动提炼');

    const sectionFor = (entryId: string, packedBlock = block): string => {
      const lines = packedBlock.split('\n');
      const idx = lines.findIndex((line) => line === `  id: ${entryId}`);
      expect(idx).toBeGreaterThan(0);
      let start = idx;
      while (start > 0 && !lines[start].startsWith('- [')) start -= 1;
      let end = idx + 1;
      while (end < lines.length && !lines[end].startsWith('- [') && lines[end] !== '</memory-pack>') end += 1;
      return lines.slice(start, end).join('\n');
    };

    expect(sectionFor(confirmedId)).toContain('status: active (user-confirmed)');
    const autoExtractedSection = sectionFor(autoExtractedId);
    expect(autoExtractedSection).toContain('status: active;');
    expect(autoExtractedSection).not.toContain('confirmed');
    expect(repo.listMemoryJournal({ entryId: autoExtractedId })[0]).toMatchObject({
      operation: 'create',
      actor: 'unknown',
    });
    expect(repo.listMemoryJournal({ entryId: confirmedId })[0]).toMatchObject({
      operation: 'update',
      actor: 'user_manual',
    });
    const consolidatedSection = sectionFor(consolidatedEntry.entryId);
    expect(consolidatedSection).toContain('Refreshed background summary');
    expect(consolidatedSection).toContain('status: active;');
    expect(consolidatedSection).not.toContain('confirmed');
    expect(repo.listMemoryJournal({ entryId: consolidatedEntry.entryId })[0]).toMatchObject({
      operation: 'update',
      actor: 'unknown',
    });
    const autoDbSection = sectionFor(`db:${autoDb.id}`);
    expect(autoDbSection).toContain('status: active;');
    expect(autoDbSection).not.toContain('confirmed');

    for (const entryId of [autoExtractedId, confirmedId]) {
      expect(await flagMemoryInjection(repo, entryId, 'outdated')).toBe(true);
      expect(clearMemoryInjectionFlag(repo, entryId)).toBe(true);
      expect(repo.listMemoryJournal({ entryId })[0]).toMatchObject({
        operation: 'update',
        actor: 'user_manual',
      });
    }
    const afterFeedback = await buildPackedSeedMemory({
      projectPath: projectDir,
      query: 'Who approves the Q1 budget and what budget notes do you remember?',
    });
    expect(afterFeedback).not.toBeNull();
    expect(sectionFor(autoExtractedId, afterFeedback!.block)).toContain('status: active;');
    expect(sectionFor(confirmedId, afterFeedback!.block)).toContain('status: active (user-confirmed)');
  });
});
