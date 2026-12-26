// Space-level Memory Policy tests (default | space_only | isolated)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../src/host/services/core/database/indexes';
import { ProjectRepository } from '../../../src/host/services/core/repositories/ProjectRepository';
import { ProjectService } from '../../../src/host/services/project/projectService';
import { UNSORTED_PROJECT_ID, type Project } from '../../../src/shared/contract/project';
import type { MemoryEntry } from '../../../src/shared/contract/memory';
import { scopeMatches } from '../../../src/host/memory/memoryEntryScoring';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }),
  logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ getTodos: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('../../../src/host/utils/seedMemoryInjector', () => ({
  buildPackedManualPreferences: vi.fn().mockResolvedValue(null),
  buildPackedSeedMemory: vi.fn().mockResolvedValue(null),
  buildPackedUserDirectives: vi.fn().mockResolvedValue(null),
  buildSeedMemoryBlock: vi.fn().mockReturnValue(null),
}));
vi.mock('../../../src/host/lightMemory/sessionMetadata', () => ({
  recordSessionStart: vi.fn().mockResolvedValue(undefined),
  recordSessionEnd: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/host/lightMemory/recentConversations', () => ({
  buildRecentConversationsBlock: vi.fn().mockResolvedValue(null),
  appendConversationSummary: vi.fn().mockResolvedValue(undefined),
  isLoopAutomationSummaryText: () => false,
}));
vi.mock('../../../src/host/lightMemory/durableFactWriter', () => ({
  writeDurableFacts: vi.fn().mockResolvedValue({ written: 0, skipped: 0, files: [], active: 0, dropped: 0 }),
}));
vi.mock('../../../src/host/lightMemory/failureJournal', () => ({
  recordFailurePatterns: vi.fn().mockResolvedValue(0),
  buildFailurePatternKey: (tool: string, cat: string, err: string) => `${tool}:${cat}:${err}`,
  normalizeErrorMessage: (err: string) => err,
}));
vi.mock('../../../src/host/agent/sessionRecovery', () => ({
  getSessionRecoveryService: () => ({ checkPreviousSession: vi.fn().mockResolvedValue(null) }),
}));

import { runStartupContextAssembly } from '../../../src/host/agent/runtime/conversationRuntimeContextBootstrap';
import {
  buildPackedManualPreferences,
  buildPackedSeedMemory,
  buildPackedUserDirectives,
  buildSeedMemoryBlock,
} from '../../../src/host/utils/seedMemoryInjector';
import { recordSessionEnd, recordSessionStart } from '../../../src/host/lightMemory/sessionMetadata';
import { buildRecentConversationsBlock } from '../../../src/host/lightMemory/recentConversations';
import { writeDurableFacts } from '../../../src/host/lightMemory/durableFactWriter';
import { recordFailurePatterns } from '../../../src/host/lightMemory/failureJournal';
import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import { LearningPipeline } from '../../../src/host/agent/runtime/learningPipeline';

const noopLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Parameters<typeof applySchema>[1];

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: 'entry-1',
    schemaVersion: 2,
    status: 'active',
    kind: 'user',
    scope: 'global',
    title: 'Test memory',
    summary: 'Test summary',
    content: 'Test content',
    source: { kind: 'manual', sourceOfTruth: 'light_file' },
    evidence: [],
    confidence: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('ProjectMemoryPolicy persistence (DB + Repository + Service)', () => {
  let db: BetterSqlite3.Database;
  let repo: ProjectRepository;
  let service: ProjectService;
  const NOW = 1_700_000_000_000;

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, noopLogger);
    applySessionsMigrations(db, noopLogger);
    applyIndexes(db);
    repo = new ProjectRepository(db);
    service = new ProjectService(() => repo);
  });

  afterEach(() => db.close());

  it('adds memory_policy column defaulting to default and persists updates with explicit timestamp', () => {
    const cols = (db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('memory_policy');

    const proj: Project = {
      id: 'proj_policy_1',
      name: 'Alpha',
      workspacePath: '/work/alpha',
      workspaceKey: 'key_alpha',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
    };
    repo.upsertProject(proj);
    expect(service.getProjectMemoryPolicy(proj.id)).toBe('default');

    const spaceOnly = service.setProjectMemoryPolicy(proj.id, 'space_only', NOW + 50);
    expect(spaceOnly?.memoryPolicy).toBe('space_only');
    expect(spaceOnly?.updatedAt).toBe(NOW + 50);
    expect(service.getProjectMemoryPolicy(proj.id)).toBe('space_only');

    const isolated = service.setProjectMemoryPolicy(proj.id, 'isolated', NOW + 100);
    expect(isolated?.memoryPolicy).toBe('isolated');
    expect(isolated?.updatedAt).toBe(NOW + 100);
    expect(service.getProjectMemoryPolicy(proj.id)).toBe('isolated');

    expect(service.setProjectMemoryPolicy(UNSORTED_PROJECT_ID, 'isolated', NOW + 200)).toBeUndefined();
    expect(service.getProjectMemoryPolicy(UNSORTED_PROJECT_ID)).toBe('default');
    expect(service.getProjectMemoryPolicy(null)).toBe('default');
  });
});

describe('scopeMatches with allowedScopes (space_only)', () => {
  it('blocks global entries when allowedScopes excludes global while permitting matching project/session entries', () => {
    const globalEntry = makeEntry({ id: 'g1', scope: 'global' });
    const projectEntry = makeEntry({ id: 'p1', scope: 'project', projectPath: '/repo/a' });
    const sessionEntry = makeEntry({ id: 's1', scope: 'session', sessionId: 'sess-1' });
    const match = {
      requestKey: 'repo-a',
      entryKeys: new Map([['p1', 'repo-a']]),
    };

    expect(scopeMatches(globalEntry, { sessionId: 'sess-1' }, match)).toBe(true);
    expect(scopeMatches(globalEntry, { sessionId: 'sess-1', allowedScopes: ['project', 'session'] }, match)).toBe(false);
    expect(scopeMatches(projectEntry, { sessionId: 'sess-1', allowedScopes: ['project', 'session'] }, match)).toBe(true);
    expect(scopeMatches(sessionEntry, { sessionId: 'sess-1', allowedScopes: ['project', 'session'] }, match)).toBe(true);
    expect(scopeMatches(sessionEntry, { sessionId: 'sess-2', allowedScopes: ['project', 'session'] }, match)).toBe(false);
  });
});

describe('Runtime enforcement for space_only and isolated policies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeRuntimeCtx(overrides: Partial<RuntimeContext>): RuntimeContext {
    return {
      sessionId: 'sess-policy',
      projectId: 'proj_1',
      messages: [{ id: 'u1', role: 'user', content: 'Review the spec', timestamp: 1 }],
      workingDirectory: '/work/alpha',
      onEvent: vi.fn(),
      memoryMode: 'auto',
      projectMemoryPolicy: 'default',
      persistLongTermMemory: true,
      includeRecentConversations: true,
      modelConfig: { provider: 'test', model: 'test-model' },
      systemPrompt: '',
      control: ControlState.forTest(),
      stats: RunStatsState.forTest(),
      turn: TurnState.forTest(),
      turnQualityState: {},
      ...overrides,
    } as unknown as RuntimeContext;
  }

  it('space_only passes allowedScopes=[project, session], disables global fallback on recent conversations, and skips global session stats', async () => {
    const ctx = makeRuntimeCtx({ projectMemoryPolicy: 'space_only', memoryMode: 'auto', persistLongTermMemory: true });
    await runStartupContextAssembly(ctx, { injectSystemMessage: vi.fn() }, {
      userMessage: 'Review the spec',
      isSimpleTask: true,
      injectActivityContext: vi.fn().mockResolvedValue(undefined),
      bootstrapDesktopDerivedContext: vi.fn().mockResolvedValue(undefined),
    });

    expect(buildPackedManualPreferences).toHaveBeenCalledWith(expect.objectContaining({
      allowedScopes: ['project', 'session'],
    }));
    expect(buildPackedUserDirectives).toHaveBeenCalledWith(expect.objectContaining({
      allowedScopes: ['project', 'session'],
    }));
    expect(buildPackedSeedMemory).toHaveBeenCalledWith(expect.objectContaining({
      allowedScopes: ['project', 'session'],
    }));
    expect(buildSeedMemoryBlock).toHaveBeenCalledWith('/work/alpha', [], { allowedScopes: ['project', 'session'] });
    expect(buildRecentConversationsBlock).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'proj_1',
      allowGlobalFallback: false,
    }));
    expect(recordSessionStart).not.toHaveBeenCalled();
  });

  it('isolated policy (effective memoryMode=off) skips all memory reads and stamps project_memory_isolated', async () => {
    const ctx = makeRuntimeCtx({
      projectMemoryPolicy: 'isolated',
      memoryMode: 'off',
      persistLongTermMemory: false,
      includeRecentConversations: false,
    });
    const injectSystemMessage = vi.fn();
    await runStartupContextAssembly(ctx, { injectSystemMessage }, {
      userMessage: 'Review the spec',
      isSimpleTask: true,
      injectActivityContext: vi.fn().mockResolvedValue(undefined),
      bootstrapDesktopDerivedContext: vi.fn().mockResolvedValue(undefined),
    });

    expect(buildPackedManualPreferences).not.toHaveBeenCalled();
    expect(buildPackedUserDirectives).not.toHaveBeenCalled();
    expect(buildPackedSeedMemory).not.toHaveBeenCalled();
    expect(buildRecentConversationsBlock).not.toHaveBeenCalled();
    expect(recordSessionStart).not.toHaveBeenCalled();
    expect(ctx.turnQualityState.memory?.offReason).toBe('project_memory_isolated');
  });

  it('space_only skips global writeback in RunFinalizer and LearningPipeline', async () => {
    const ctx = makeRuntimeCtx({ projectMemoryPolicy: 'space_only', persistLongTermMemory: true });
    class TestFinalizer extends RunFinalizer {
      runPersist() {
        this.persistSessionEndMemory();
      }
    }
    const finalizer = new TestFinalizer(ctx);
    finalizer.runPersist();
    await finalizer.whenSessionEndMemoryWorkSettled();
    expect(recordSessionEnd).not.toHaveBeenCalled();
    expect(writeDurableFacts).not.toHaveBeenCalled();

    const pipeline = new LearningPipeline(ctx);
    await pipeline.runErrorPatternLearning([
      { name: 'Bash', success: false, error: 'ENOENT', errorCategory: 'fs', timestamp: 1 } as never,
      { name: 'Bash', success: false, error: 'ENOENT', errorCategory: 'fs', timestamp: 2 } as never,
      { name: 'Bash', success: false, error: 'ENOENT', errorCategory: 'fs', timestamp: 3 } as never,
    ]);
    expect(recordFailurePatterns).not.toHaveBeenCalled();
  });
});
