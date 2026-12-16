// ============================================================================
// Scoped Manual Guard Integration Tests (Real SQLite + Production Entry Points)
// ============================================================================
// Covers:
// - runRoleWriteBack (role, project, project-to-role fallback, ordinary writes)
// - MemoryWriteHandler (role + project scopes, wake + normal sessions)
// - Same-body retry preserving user_manual provenance
// - Conflict candidate deduplication & rejected-candidate protection
// - Scoped isolation (roleA vs roleB, projectA vs projectB, role vs project)
// - Interleaved manual edit coordination & stale-base rejection
// - Deliberate scoped approve/reject & blocking generic status activation
// ============================================================================

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';

const holder = vi.hoisted(() => ({
  database: null as unknown,
  quickTask: vi.fn(),
  failNextReadMatch: null as string | null,
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readFile: ((filePath: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      if (holder.failNextReadMatch && String(filePath).includes(holder.failNextReadMatch)) {
        holder.failNextReadMatch = null;
        return Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
      }
      return actual.readFile(filePath, options as never);
    }) as typeof actual.readFile,
  };
});
vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readFile: ((filePath: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      if (holder.failNextReadMatch && String(filePath).includes(holder.failNextReadMatch)) {
        holder.failNextReadMatch = null;
        return Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
      }
      return actual.readFile(filePath, options as never);
    }) as typeof actual.readFile,
  };
});

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/core/database/nativeLoader', async () => {
  const module = await import('better-sqlite3');
  return { loadBetterSqlite3: () => module.default };
});
vi.mock('../../../src/host/services/core/databaseService', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/core/databaseService')>(
    '../../../src/host/services/core/databaseService',
  );
  return {
    ...actual,
    getDatabase: () => holder.database as InstanceType<typeof actual.DatabaseService>,
  };
});
vi.mock('../../../src/host/model/quickModel', () => ({
  quickTask: holder.quickTask,
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { DatabaseService } from '../../../src/host/services/core/databaseService';
import {
  deleteProjectScopedMemoryEntry,
  overlayProjectScopedEntries,
  updateProjectScopedMemoryEntry,
} from '../../../src/host/memory/projectScopedMemoryEntries';
import {
  buildScopedMemoryEntryId,
  listRoleMemoryCandidates,
  recordManualScopedMemorySave,
  reviewMemoryEntriesWithScopedSupport,
  reviewRoleMemoryCandidate,
  withScopedMemoryLock,
} from '../../../src/host/memory/scopedManualGuard';
import {
  getProjectCandidatesDir,
  getProjectKey,
  getProjectMemoryIndexPath,
  getRoleCandidatesDir,
  getRoleMemoryIndexPath,
} from '../../../src/host/services/roleAssets/roleAssetPaths';
import {
  buildRoleContextBlock,
  ensureRoleAssetDirs,
  listScopedMemories,
  loadRoleHistory,
  readScopedMemory,
  writeScopedMemory,
} from '../../../src/host/services/roleAssets/roleAssetService';
import { runRoleWriteBack } from '../../../src/host/services/roleAssets/roleWriteBack';
import { memoryWriteModule } from '../../../src/host/tools/modules/lightMemory/memoryWrite';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';

const ALLOW: CanUseToolFn = async () => ({ allow: true });
const EMPTY_LIST = () => ({ entries: [], sourceCounts: { light_file: 0, db_memory: 0 } });

const FILENAME = 'client-meeting.md';
const NAME = 'Client meeting preference';
const DESCRIPTION = 'Recurring client meeting day';
const TUESDAY_BODY = 'Client preference: we meet on Tuesday every week.';
const WEDNESDAY_BODY = 'Client preference: we meet on Wednesday every week.';
const THURSDAY_BODY = 'Client preference: we meet on Thursday every week.';

describe('scopedManualGuard — real SQLite & production callers', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;
  let database: DatabaseService;
  let seq = 0;

  function makeSession(wake = false): string {
    const sessionId = `scoped-guard-session-${++seq}`;
    database.createSessionWithId(sessionId, {
      title: 'Client meeting handoff',
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      ...(wake ? { origin: { kind: 'cron' as const, name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'coord' } } } : {}),
    });
    return sessionId;
  }

  function mockWriteBackProposal(layer: 'role' | 'project', content = TUESDAY_BODY, filename = FILENAME) {
    holder.quickTask.mockResolvedValue({
      success: true,
      content: JSON.stringify({
        memories: [
          {
            layer,
            filename,
            name: NAME,
            description: DESCRIPTION,
            content,
          },
        ],
        historySummary: 'Prepared scheduling handoff for client meeting.',
      }),
    });
  }

  async function manualEditRoleMemory(roleId: string, content: string, filename = FILENAME): Promise<string> {
    const entryId = buildScopedMemoryEntryId({ scope: 'role', roleId }, filename);
    return withScopedMemoryLock(entryId, async () => {
      const before = await readScopedMemory({ scope: 'role', roleId }, filename);
      const writtenPath = await writeScopedMemory(
        { scope: 'role', roleId },
        { filename, name: NAME, description: DESCRIPTION, content },
      );
      await recordManualScopedMemorySave({
        entryId,
        filePath: writtenPath,
        beforeRaw: before,
        afterRaw: await fs.readFile(writtenPath, 'utf-8'),
      });
      return entryId;
    });
  }

  beforeAll(async () => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scoped-manual-guard-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    database = new DatabaseService(dataDir);
    holder.database = database;
    await database.initialize();
  }, 30_000);

  afterAll(async () => {
    holder.database = null;
    database?.close();
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
  });

  beforeEach(() => {
    holder.quickTask.mockReset();
  });

  it('protects manually edited role memory during runRoleWriteBack and journals ordinary write, manual edit, and candidate separately', async () => {
    const roleId = `coord-role-${++seq}`;
    await ensureRoleAssetDirs(roleId);

    // 1. Ordinary unprotected write via runRoleWriteBack
    const firstSession = makeSession(false);
    mockWriteBackProposal('role', TUESDAY_BODY);
    const firstRun = await runRoleWriteBack({
      roleId,
      taskPrompt: 'Record client meeting day',
      finalOutput: TUESDAY_BODY,
      sessionId: firstSession,
    });
    expect(firstRun.executed).toBe(true);
    expect(firstRun.written).toBe(1);

    const roleEntryId = `role:${roleId}:${FILENAME}`;
    const afterOrdinary = database.listMemoryJournal({ entryId: roleEntryId });
    expect(afterOrdinary).toHaveLength(1);
    expect(afterOrdinary[0]).toMatchObject({ actor: 'auto_review', operation: 'create', sessionId: firstSession });
    expect(JSON.parse(afterOrdinary[0].afterContent!).content).toBe(TUESDAY_BODY);

    // 2. Manual edit Tuesday -> Wednesday
    await manualEditRoleMemory(roleId, WEDNESDAY_BODY);
    const afterManual = database.listMemoryJournal({ entryId: roleEntryId });
    expect(afterManual).toHaveLength(2);
    expect(afterManual[0]).toMatchObject({ actor: 'user_manual', operation: 'update' });
    expect(JSON.parse(afterManual[0].beforeContent!).content).toBe(TUESDAY_BODY);
    expect(JSON.parse(afterManual[0].afterContent!).content).toBe(WEDNESDAY_BODY);

    // 3. Conflicting Tuesday proposal from runRoleWriteBack -> diverted to candidate
    const secondSession = makeSession(false);
    mockWriteBackProposal('role', TUESDAY_BODY);
    const secondRun = await runRoleWriteBack({
      roleId,
      taskPrompt: 'Write a short scheduling handoff for next week.',
      finalOutput: TUESDAY_BODY,
      sessionId: secondSession,
    });
    // Active role memory still says Wednesday; index has only active memory
    const activeRaw = await readScopedMemory({ scope: 'role', roleId }, FILENAME);
    expect(activeRaw).toContain(WEDNESDAY_BODY);
    expect(activeRaw).not.toContain(TUESDAY_BODY);
    expect(secondRun.executed).toBe(true);
    expect(secondRun.written).toBe(0);
    expect(secondRun.diverted).toBe(1);
    const activeList = await listScopedMemories({ scope: 'role', roleId });
    expect(activeList.map((m) => m.filename)).toEqual([FILENAME]);
    const roleIndex = await fs.readFile(getRoleMemoryIndexPath(roleId), 'utf-8');
    expect(roleIndex).toContain(FILENAME);
    expect(roleIndex).not.toContain('-pending-');

    // Original journal untouched (still 2 rows, latest user_manual)
    expect(database.listMemoryJournal({ entryId: roleEntryId })).toHaveLength(2);

    // Candidate exists in same scope and has its own journal row
    const candidatesMap = await listRoleMemoryCandidates(roleId);
    const candidates = candidatesMap.get(FILENAME) ?? [];
    expect(candidates).toHaveLength(1);
    expect(candidates[0].content).toBe(TUESDAY_BODY);
    expect(candidates[0].stale).toBe(false);

    const candJournal = database.listMemoryJournal({ entryId: candidates[0].candidateId });
    expect(candJournal).toHaveLength(1);
    expect(candJournal[0]).toMatchObject({
      entryId: candidates[0].candidateId,
      actor: 'auto_review',
      operation: 'create',
      sessionId: secondSession,
      beforeContent: null,
    });
    expect(JSON.parse(candJournal[0].afterContent!)).toMatchObject({
      summary: NAME,
      status: 'candidate',
      content: TUESDAY_BODY,
    });

    // 4. Retry same conflicting body -> no duplicate candidate or second journal row
    mockWriteBackProposal('role', '  client preference:   we meet on TUESDAY every week. ');
    const retryRun = await runRoleWriteBack({
      roleId,
      taskPrompt: 'Retry handoff',
      finalOutput: TUESDAY_BODY,
      sessionId: secondSession,
    });
    expect(retryRun.written).toBe(0);
    expect(retryRun.diverted).toBeUndefined();
    expect((await listRoleMemoryCandidates(roleId)).get(FILENAME)).toHaveLength(1);
    expect(database.listMemoryJournal({ entryId: candidates[0].candidateId })).toHaveLength(1);
  });

  it('protects project memory via runRoleWriteBack, overlays candidate in Settings > Memory, blocks generic activation, and enforces scoped review', async () => {
    const roleId = `coord-proj-${++seq}`;
    const workspacePath = path.join(dataDir, `ws-proj-${seq}`);
    await fs.mkdir(workspacePath, { recursive: true });
    await ensureRoleAssetDirs(roleId);
    const projectKey = getProjectKey(workspacePath);
    const projectEntryId = `project:${projectKey}:${FILENAME}`;

    // Seed project memory with Tuesday using existing scoped writer
    await writeScopedMemory(
      { scope: 'project', workspacePath },
      { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY },
    );

    // Edit to Wednesday via Settings > Memory path
    await updateProjectScopedMemoryEntry({
      entryId: projectEntryId,
      title: NAME,
      summary: DESCRIPTION,
      content: WEDNESDAY_BODY,
    });
    const manualRows = database.listMemoryJournal({ entryId: projectEntryId });
    expect(manualRows).toHaveLength(1);
    expect(manualRows[0]).toMatchObject({ actor: 'user_manual', operation: 'update' });
    expect(JSON.parse(manualRows[0].beforeContent!).content).toBe(TUESDAY_BODY);
    expect(JSON.parse(manualRows[0].afterContent!).content).toBe(WEDNESDAY_BODY);

    // Replay conflicting Tuesday project candidate through runRoleWriteBack
    const sessionId = makeSession(false);
    mockWriteBackProposal('project', TUESDAY_BODY);
    const wbResult = await runRoleWriteBack({
      roleId,
      workspacePath,
      taskPrompt: 'Project handoff',
      finalOutput: TUESDAY_BODY,
      sessionId,
    });
    // Active project memory still says Wednesday; index excludes candidate
    const activeRaw = await readScopedMemory({ scope: 'project', workspacePath }, FILENAME);
    expect(activeRaw).toContain(WEDNESDAY_BODY);
    expect(wbResult.executed).toBe(true);
    expect(wbResult.written).toBe(0);
    expect(wbResult.diverted).toBe(1);
    const projectIndex = await fs.readFile(getProjectMemoryIndexPath(workspacePath), 'utf-8');
    expect(projectIndex).toContain(FILENAME);
    expect(projectIndex).not.toContain('-pending-');

    // Original journal still has only the 1 manual row
    expect(database.listMemoryJournal({ entryId: projectEntryId })).toHaveLength(1);

    // Settings > Memory overlay shows original active + pending candidate
    const overlaid = await overlayProjectScopedEntries(EMPTY_LIST(), database);
    const original = overlaid.entries.find((e) => e.id === projectEntryId);
    const candidate = overlaid.entries.find((e) => e.scopedCandidate?.targetEntryId === projectEntryId);
    expect(original?.status).toBe('active');
    expect(original?.content).toBe(WEDNESDAY_BODY);
    expect(candidate?.status).toBe('candidate');
    expect(candidate?.content).toBe(TUESDAY_BODY);
    expect(candidate?.scopedCandidate?.stale).toBe(false);

    // Candidate journal row recorded with auto_review + sessionId
    const candRows = database.listMemoryJournal({ entryId: candidate!.id });
    expect(candRows).toHaveLength(1);
    expect(candRows[0]).toMatchObject({ actor: 'auto_review', operation: 'create', sessionId });

    // Generic editor update/delete MUST NOT activate or mutate the candidate
    await expect(updateProjectScopedMemoryEntry({
      entryId: candidate!.id,
      status: 'active',
    })).rejects.toThrow(/scoped review/i);
    await expect(deleteProjectScopedMemoryEntry({ entryId: candidate!.id })).rejects.toThrow(/scoped review/i);
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);

    // Reject via explicit scoped batch review -> original stays Wednesday, candidate becomes rejected
    const rejectResult = await reviewMemoryEntriesWithScopedSupport(database, {
      entryIds: [candidate!.id],
      decision: 'reject',
    });
    expect(rejectResult.skipped).toEqual([]);
    expect(rejectResult.updated).toHaveLength(1);
    expect(rejectResult.updated[0].status).toBe('rejected');
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);

    // Attempting to approve the rejected candidate cannot change the original
    const approveRejected = await reviewMemoryEntriesWithScopedSupport(database, {
      entryIds: [candidate!.id],
      decision: 'approve',
    });
    expect(approveRejected.updated).toEqual([]);
    expect(approveRejected.skipped).toEqual([{ entryId: candidate!.id, reason: 'not-candidate' }]);
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);

    // Ordinary unprotected project write to another filename still writes and journals normally
    mockWriteBackProposal('project', 'Sprint demos happen on Friday afternoon.', 'sprint-demo.md');
    const ordinaryProj = await runRoleWriteBack({
      roleId,
      workspacePath,
      taskPrompt: 'Record sprint demo day',
      finalOutput: 'Sprint demos happen on Friday afternoon.',
      sessionId,
    });
    expect(ordinaryProj.written).toBe(1);
    const ordinaryRows = database.listMemoryJournal({ entryId: `project:${projectKey}:sprint-demo.md` });
    expect(ordinaryRows).toHaveLength(1);
    expect(ordinaryRows[0]).toMatchObject({ actor: 'auto_review', operation: 'create', sessionId });
  });

  it('guards no-workspace project-to-role fallback, equivalent retries, scoped isolation, interleaved edits, and stale/fresh approve', async () => {
    const roleA = `role-a-${++seq}`;
    const roleB = `role-b-${++seq}`;
    const ws1 = path.join(dataDir, `ws-iso-1-${seq}`);
    const ws2 = path.join(dataDir, `ws-iso-2-${seq}`);
    await Promise.all([
      ensureRoleAssetDirs(roleA),
      ensureRoleAssetDirs(roleB),
      fs.mkdir(ws1, { recursive: true }),
      fs.mkdir(ws2, { recursive: true }),
    ]);

    // Manual edit on roleA
    await manualEditRoleMemory(roleA, WEDNESDAY_BODY);
    const roleAEntryId = `role:${roleA}:${FILENAME}`;

    // 1. Same-body equivalent retry preserves manual provenance without adding a journal row
    mockWriteBackProposal('role', '  client preference: we meet on   WEDNESDAY every week.\n');
    const eqRun = await runRoleWriteBack({
      roleId: roleA,
      taskPrompt: 'Confirm meeting day',
      finalOutput: WEDNESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(eqRun.written).toBe(0);
    expect(eqRun.diverted).toBeUndefined();
    expect(database.listMemoryJournal({ entryId: roleAEntryId })).toHaveLength(1);
    expect(database.listMemoryJournal({ entryId: roleAEntryId })[0].actor).toBe('user_manual');

    // 2. No-workspace project-to-role fallback is also guarded on roleA!
    mockWriteBackProposal('project', TUESDAY_BODY);
    const fallbackRun = await runRoleWriteBack({
      roleId: roleA,
      // workspacePath intentionally omitted -> falls back to roleA
      taskPrompt: 'Fallback test',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(fallbackRun.written).toBe(0);
    expect(fallbackRun.diverted).toBe(1);
    expect(await readScopedMemory({ scope: 'role', roleId: roleA }, FILENAME)).toContain(WEDNESDAY_BODY);
    const roleACandidates = (await listRoleMemoryCandidates(roleA)).get(FILENAME) ?? [];
    expect(roleACandidates).toHaveLength(1);

    // 3. Scoped isolation: roleB and ws1/ws2 are unaffected by roleA's manual edit
    mockWriteBackProposal('role', TUESDAY_BODY);
    const roleBRun = await runRoleWriteBack({
      roleId: roleB,
      taskPrompt: 'Role B unprotected write',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(roleBRun.written).toBe(1);
    expect(await readScopedMemory({ scope: 'role', roleId: roleB }, FILENAME)).toContain(TUESDAY_BODY);

    mockWriteBackProposal('project', TUESDAY_BODY);
    const ws1Run = await runRoleWriteBack({
      roleId: roleA,
      workspacePath: ws1,
      taskPrompt: 'Project ws1 unprotected write',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(ws1Run.written).toBe(1);
    expect(await readScopedMemory({ scope: 'project', workspacePath: ws1 }, FILENAME)).toContain(TUESDAY_BODY);
    expect(await readScopedMemory({ scope: 'project', workspacePath: ws2 }, FILENAME)).toBeNull();

    // Cross-role candidate review is rejected
    const crossReview = await reviewRoleMemoryCandidate({
      roleId: roleB,
      candidateId: roleACandidates[0].candidateId,
      decision: 'approve',
    });
    expect(crossReview).toEqual({ ok: false, reason: 'invalid-id', candidateEntryId: roleACandidates[0].candidateId });

    // 4. Stale candidate check: edit roleA from Wednesday -> Thursday, old candidate becomes stale & cannot overwrite Thursday
    await manualEditRoleMemory(roleA, THURSDAY_BODY);
    const staleList = (await listRoleMemoryCandidates(roleA)).get(FILENAME) ?? [];
    expect(staleList[0].stale).toBe(true);
    const staleApprove = await reviewRoleMemoryCandidate({
      roleId: roleA,
      candidateId: staleList[0].candidateId,
      decision: 'approve',
    });
    expect(staleApprove).toEqual({ ok: false, reason: 'stale-base', candidateEntryId: staleList[0].candidateId });
    expect(await readScopedMemory({ scope: 'role', roleId: roleA }, FILENAME)).toContain(THURSDAY_BODY);

    // 5. Fresh candidate against Thursday -> deliberate approve updates original to Tuesday and records user_manual
    mockWriteBackProposal('role', TUESDAY_BODY);
    const freshDivert = await runRoleWriteBack({
      roleId: roleA,
      taskPrompt: 'Fresh Tuesday conflict against Thursday',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(freshDivert.diverted).toBe(1);
    const freshCandidate = ((await listRoleMemoryCandidates(roleA)).get(FILENAME) ?? []).find((c) => !c.stale);
    expect(freshCandidate).toBeDefined();

    const approved = await reviewRoleMemoryCandidate({
      roleId: roleA,
      candidateId: freshCandidate!.candidateId,
      decision: 'approve',
    });
    expect(approved).toMatchObject({ ok: true, decision: 'approve', targetEntryId: roleAEntryId });
    expect(await readScopedMemory({ scope: 'role', roleId: roleA }, FILENAME)).toContain(TUESDAY_BODY);
    expect(database.listMemoryJournal({ entryId: roleAEntryId })[0].actor).toBe('user_manual');

    // 6. Interleaved manual edit while write-back judgment is in flight -> manual edit wins
    const roleInterleave = `role-interleave-${++seq}`;
    await ensureRoleAssetDirs(roleInterleave);
    await writeScopedMemory(
      { scope: 'role', roleId: roleInterleave },
      { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY },
    );

    let releaseJudge!: () => void;
    const judgeStarted = new Promise<void>((resolve) => {
      holder.quickTask.mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((done) => { releaseJudge = done; });
        return {
          success: true,
          content: JSON.stringify({
            memories: [{ layer: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }],
            historySummary: 'Interleaved write-back',
          }),
        };
      });
    });

    const wbPromise = runRoleWriteBack({
      roleId: roleInterleave,
      taskPrompt: 'Interleaved task',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    await judgeStarted;
    // Manual edit happens while write-back is in flight
    await manualEditRoleMemory(roleInterleave, WEDNESDAY_BODY);
    releaseJudge();

    const interleavedResult = await wbPromise;
    expect(interleavedResult.written).toBe(0);
    expect(interleavedResult.diverted).toBe(1);
    expect(await readScopedMemory({ scope: 'role', roleId: roleInterleave }, FILENAME)).toContain(WEDNESDAY_BODY);
  });

  it('MemoryWriteHandler diverts same-name role and project writes against manually edited entries without double-updating original', async () => {
    const roleId = `mw-role-${++seq}`;
    const workspacePath = path.join(dataDir, `mw-ws-${seq}`);
    await ensureRoleAssetDirs(roleId);
    await fs.mkdir(workspacePath, { recursive: true });

    const handler = await memoryWriteModule.createHandler();

    // Seed + manual edit both role and project entries to Wednesday
    await manualEditRoleMemory(roleId, WEDNESDAY_BODY);
    const roleEntryId = `role:${roleId}:${FILENAME}`;

    const projectKey = getProjectKey(workspacePath);
    const projectEntryId = `project:${projectKey}:${FILENAME}`;
    await writeScopedMemory(
      { scope: 'project', workspacePath },
      { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY },
    );
    await updateProjectScopedMemoryEntry({
      entryId: projectEntryId,
      title: NAME,
      summary: DESCRIPTION,
      content: WEDNESDAY_BODY,
    });

    // Replay conflicting Tuesday via registered MemoryWriteHandler (role scope in wake session)
    const wakeSession = makeSession(true);
    const roleCtx: ToolContext = {
      sessionId: wakeSession,
      workingDir: workspacePath,
      subagent: { agentRole: roleId },
      abortSignal: new AbortController().signal,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: () => undefined,
    };
    const roleWriteResult = await handler.execute(
      { action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY },
      roleCtx,
      ALLOW,
    );
    expect(roleWriteResult.ok).toBe(true);
    expect(roleWriteResult.meta).toMatchObject({ outcome: 'diverted-to-candidate', scope: 'role' });
    expect(await readScopedMemory({ scope: 'role', roleId }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(await fs.readFile(getRoleMemoryIndexPath(roleId), 'utf-8')).not.toContain('-pending-');
    expect(await fs.readdir(getRoleCandidatesDir(roleId))).toHaveLength(1);
    expect(database.listMemoryJournal({ entryId: roleEntryId })).toHaveLength(1);
    const roleCandId = roleWriteResult.meta?.candidateEntryId as string;
    const roleCandRows = database.listMemoryJournal({ entryId: roleCandId });
    expect(roleCandRows).toHaveLength(1);
    expect(roleCandRows[0]).toMatchObject({ actor: 'role_wake', operation: 'create', sessionId: wakeSession });

    // Replay conflicting Tuesday via registered MemoryWriteHandler (project scope in normal session)
    const normalSession = makeSession(false);
    const projCtx: ToolContext = {
      sessionId: normalSession,
      workingDir: workspacePath,
      abortSignal: new AbortController().signal,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: () => undefined,
    };
    const projWriteResult = await handler.execute(
      { action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY },
      projCtx,
      ALLOW,
    );
    expect(projWriteResult.ok).toBe(true);
    expect(projWriteResult.meta).toMatchObject({ outcome: 'diverted-to-candidate', scope: 'project' });
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(await fs.readFile(getProjectMemoryIndexPath(workspacePath), 'utf-8')).not.toContain('-pending-');
    expect(await fs.readdir(getProjectCandidatesDir(workspacePath))).toHaveLength(1);
    expect(database.listMemoryJournal({ entryId: projectEntryId })).toHaveLength(1);
    const projCandId = projWriteResult.meta?.candidateEntryId as string;
    const projCandRows = database.listMemoryJournal({ entryId: projCandId });
    expect(projCandRows).toHaveLength(1);
    expect(projCandRows[0]).toMatchObject({ actor: 'unknown', operation: 'create', sessionId: normalSession });
  });

  it('replaces misleading diverted historySummary so neither Work history nor next role context claims pending Tuesday was adopted', async () => {
    const roleId = `coord-hist-${++seq}`;
    await ensureRoleAssetDirs(roleId);
    await manualEditRoleMemory(roleId, WEDNESDAY_BODY);

    const conflictingSummary = 'Updated client meeting preference to Tuesday weekly, superseding old Wednesday record.';
    holder.quickTask.mockResolvedValue({
      success: true,
      content: JSON.stringify({
        memories: [
          {
            layer: 'role',
            filename: FILENAME,
            name: NAME,
            description: DESCRIPTION,
            content: TUESDAY_BODY,
          },
        ],
        historySummary: conflictingSummary,
      }),
    });

    const wb = await runRoleWriteBack({
      roleId,
      taskPrompt: 'Write a short scheduling handoff for next week.',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(wb.written).toBe(0);
    expect(wb.diverted).toBe(1);
    expect(wb.historyAppended).toBe(true);

    const historyLines = await loadRoleHistory(roleId);
    expect(historyLines).toHaveLength(1);
    expect(historyLines[0]).not.toContain('Updated client meeting preference to Tuesday');
    expect(historyLines[0]).not.toContain('superseding old Wednesday');
    expect(historyLines[0]).toMatch(/待确认|pending review/i);

    const nextContext = await buildRoleContextBlock(roleId);
    expect(nextContext).toBeTruthy();
    expect(nextContext).not.toContain('Updated client meeting preference to Tuesday');
    expect(nextContext).not.toContain('superseding old Wednesday');
    expect(nextContext).toMatch(/待确认|pending review/i);
  });

  it('preserves existing entries fail-closed on journal lookup failure and retains manual provenance on manual append failure across both scopes and callers', async () => {
    const handler = await memoryWriteModule.createHandler();

    // --- Fault A: journal lookup throws on both role & project for both runRoleWriteBack & MemoryWriteHandler ---
    const roleLookupFail = `fault-lookup-role-${++seq}`;
    const wsLookupFail = path.join(dataDir, `fault-lookup-ws-${seq}`);
    await ensureRoleAssetDirs(roleLookupFail);
    await fs.mkdir(wsLookupFail, { recursive: true });
    await writeScopedMemory({ scope: 'role', roleId: roleLookupFail }, { filename: FILENAME, name: NAME, description: DESCRIPTION, content: WEDNESDAY_BODY });
    await writeScopedMemory({ scope: 'project', workspacePath: wsLookupFail }, { filename: FILENAME, name: NAME, description: DESCRIPTION, content: WEDNESDAY_BODY });

    const lookupSpy = vi.spyOn(database, 'listMemoryJournal').mockImplementation(() => {
      throw new Error('sqlite lookup unavailable');
    });
    try {
      // runRoleWriteBack role + project
      mockWriteBackProposal('role', TUESDAY_BODY);
      const wbRole = await runRoleWriteBack({ roleId: roleLookupFail, taskPrompt: 'Role task', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
      expect(wbRole.written).toBe(0);
      expect(await readScopedMemory({ scope: 'role', roleId: roleLookupFail }, FILENAME)).toContain(WEDNESDAY_BODY);

      mockWriteBackProposal('project', TUESDAY_BODY);
      const wbProj = await runRoleWriteBack({ roleId: roleLookupFail, workspacePath: wsLookupFail, taskPrompt: 'Proj task', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
      expect(wbProj.written).toBe(0);
      expect(await readScopedMemory({ scope: 'project', workspacePath: wsLookupFail }, FILENAME)).toContain(WEDNESDAY_BODY);

      // MemoryWriteHandler role + project (different conflict text to verify fresh diversion)
      const roleMwCtx: ToolContext = {
        sessionId: makeSession(false),
        workingDir: wsLookupFail,
        subagent: { agentRole: roleLookupFail },
        abortSignal: new AbortController().signal,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        emit: () => undefined,
      };
      const mwRole = await handler.execute(
        { action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: 'Client preference: we meet on Monday every week.' },
        roleMwCtx,
        ALLOW,
      );
      expect(mwRole.ok).toBe(true);
      expect(mwRole.meta?.outcome).toBe('diverted-to-candidate');
      expect(await readScopedMemory({ scope: 'role', roleId: roleLookupFail }, FILENAME)).toContain(WEDNESDAY_BODY);

      const mwProj = await handler.execute(
        { action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: 'Client preference: we meet on Monday every week.' },
        { ...roleMwCtx, subagent: undefined },
        ALLOW,
      );
      expect(mwProj.ok).toBe(true);
      expect(mwProj.meta?.outcome).toBe('diverted-to-candidate');
      expect(await readScopedMemory({ scope: 'project', workspacePath: wsLookupFail }, FILENAME)).toContain(WEDNESDAY_BODY);
    } finally {
      lookupSpy.mockRestore();
    }

    // --- Fault B: manual save journal append fails, yet provenance is retained on disk across both scopes & callers ---
    const roleAppendFail = `fault-append-role-${++seq}`;
    const wsAppendFail = path.join(dataDir, `fault-append-ws-${seq}`);
    await ensureRoleAssetDirs(roleAppendFail);
    await fs.mkdir(wsAppendFail, { recursive: true });
    const projKeyAppendFail = getProjectKey(wsAppendFail);
    const projEntryIdAppendFail = `project:${projKeyAppendFail}:${FILENAME}`;

    // First write Tuesday via ordinary auto_review so journal's latest row is auto_review!
    mockWriteBackProposal('role', TUESDAY_BODY);
    expect((await runRoleWriteBack({ roleId: roleAppendFail, taskPrompt: 'Initial role', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) })).written).toBe(1);
    mockWriteBackProposal('project', TUESDAY_BODY);
    expect((await runRoleWriteBack({ roleId: roleAppendFail, workspacePath: wsAppendFail, taskPrompt: 'Initial proj', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) })).written).toBe(1);

    // Now manual edits run while appendFileMemoryJournal fails
    const appendSpy = vi.spyOn(database, 'appendFileMemoryJournal').mockImplementation(() => {
      throw new Error('journal append failed');
    });
    try {
      await manualEditRoleMemory(roleAppendFail, WEDNESDAY_BODY);
      await updateProjectScopedMemoryEntry({
        entryId: projEntryIdAppendFail,
        title: NAME,
        summary: DESCRIPTION,
        content: WEDNESDAY_BODY,
      });
    } finally {
      appendSpy.mockRestore();
    }

    // Journal still only sees auto_review (manual append failed), yet disk carries manual_guard fallback!
    expect(database.listMemoryJournal({ entryId: `role:${roleAppendFail}:${FILENAME}` })[0]?.actor).toBe('auto_review');
    expect(database.listMemoryJournal({ entryId: projEntryIdAppendFail })[0]?.actor).toBe('auto_review');

    // Replay conflicting Tuesday through runRoleWriteBack (role + project) -> BOTH still preserve Wednesday!
    mockWriteBackProposal('role', TUESDAY_BODY);
    const wbRoleAfterAppendFail = await runRoleWriteBack({ roleId: roleAppendFail, taskPrompt: 'Followup role', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
    expect(wbRoleAfterAppendFail.written).toBe(0);
    expect(wbRoleAfterAppendFail.diverted).toBe(1);
    expect(await readScopedMemory({ scope: 'role', roleId: roleAppendFail }, FILENAME)).toContain(WEDNESDAY_BODY);

    mockWriteBackProposal('project', TUESDAY_BODY);
    const wbProjAfterAppendFail = await runRoleWriteBack({ roleId: roleAppendFail, workspacePath: wsAppendFail, taskPrompt: 'Followup proj', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
    expect(wbProjAfterAppendFail.written).toBe(0);
    expect(wbProjAfterAppendFail.diverted).toBe(1);
    expect(await readScopedMemory({ scope: 'project', workspacePath: wsAppendFail }, FILENAME)).toContain(WEDNESDAY_BODY);

    // Replay conflicting Friday through MemoryWriteHandler (role + project) -> BOTH still preserve Wednesday!
    const appendFailCtx: ToolContext = {
      sessionId: makeSession(false),
      workingDir: wsAppendFail,
      subagent: { agentRole: roleAppendFail },
      abortSignal: new AbortController().signal,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: () => undefined,
    };
    const mwRoleAfterAppendFail = await handler.execute(
      { action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: 'Client preference: we meet on Friday every week.' },
      appendFailCtx,
      ALLOW,
    );
    expect(mwRoleAfterAppendFail.meta?.outcome).toBe('diverted-to-candidate');
    expect(await readScopedMemory({ scope: 'role', roleId: roleAppendFail }, FILENAME)).toContain(WEDNESDAY_BODY);

    const mwProjAfterAppendFail = await handler.execute(
      { action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: 'Client preference: we meet on Friday every week.' },
      { ...appendFailCtx, subagent: undefined },
      ALLOW,
    );
    expect(mwProjAfterAppendFail.meta?.outcome).toBe('diverted-to-candidate');
    expect(await readScopedMemory({ scope: 'project', workspacePath: wsAppendFail }, FILENAME)).toContain(WEDNESDAY_BODY);

    // Nested YAML-like block at start of body must survive manual_guard fallback rewrite intact
    const nestedBody = '---\nnested: keep-me\n---\nClient preference: we meet on Wednesday every week.';
    const nestedWs = path.join(dataDir, `ws-nested-yaml-${++seq}`);
    await fs.mkdir(nestedWs, { recursive: true });
    const nestedKey = getProjectKey(nestedWs);
    const nestedEntryId = `project:${nestedKey}:${FILENAME}`;
    await writeScopedMemory({ scope: 'project', workspacePath: nestedWs }, { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY });
    const appendSpy2 = vi.spyOn(database, 'appendFileMemoryJournal').mockImplementation(() => {
      throw new Error('journal append failed');
    });
    try {
      await updateProjectScopedMemoryEntry({ entryId: nestedEntryId, title: NAME, summary: DESCRIPTION, content: nestedBody });
    } finally {
      appendSpy2.mockRestore();
    }
    const nestedOnDisk = await readScopedMemory({ scope: 'project', workspacePath: nestedWs }, FILENAME);
    expect(nestedOnDisk).toContain('manual_guard: user_manual');
    expect(nestedOnDisk).toContain('nested: keep-me');
  });

  it('aborts without overwriting Wednesday when original read fails with EIO in both scopes and callers', async () => {
    const roleId = `eio-role-${++seq}`;
    const workspacePath = path.join(dataDir, `eio-ws-${seq}`);
    await ensureRoleAssetDirs(roleId);
    await fs.mkdir(workspacePath, { recursive: true });

    const roleEntryId = await manualEditRoleMemory(roleId, WEDNESDAY_BODY);
    const projectKey = getProjectKey(workspacePath);
    const projectEntryId = `project:${projectKey}:${FILENAME}`;
    await writeScopedMemory({ scope: 'project', workspacePath }, { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY });
    await updateProjectScopedMemoryEntry({ entryId: projectEntryId, title: NAME, summary: DESCRIPTION, content: WEDNESDAY_BODY });

    const roleJournalBefore = database.listMemoryJournal({ entryId: roleEntryId }).length;
    const projJournalBefore = database.listMemoryJournal({ entryId: projectEntryId }).length;

    const roleOriginalSuffix = path.join(roleId, 'memories', FILENAME);
    const projOriginalSuffix = path.join(projectKey, 'memory', 'memories', FILENAME);

    const handler = await memoryWriteModule.createHandler();
    const ctxBase: ToolContext = {
      sessionId: makeSession(false),
      workingDir: workspacePath,
      subagent: { agentRole: roleId },
      abortSignal: new AbortController().signal,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: () => undefined,
    };

    // 1. MemoryWriteHandler role EIO
    holder.failNextReadMatch = roleOriginalSuffix;
    try {
      const res = await handler.execute({ action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, ctxBase, ALLOW);
      expect(res).toMatchObject({ ok: false, code: 'FS_ERROR' });
    } finally {
      holder.failNextReadMatch = null;
    }
    expect(await readScopedMemory({ scope: 'role', roleId }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(database.listMemoryJournal({ entryId: roleEntryId })).toHaveLength(roleJournalBefore);

    // 2. MemoryWriteHandler project EIO
    holder.failNextReadMatch = projOriginalSuffix;
    try {
      const res = await handler.execute({ action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, { ...ctxBase, subagent: undefined }, ALLOW);
      expect(res).toMatchObject({ ok: false, code: 'FS_ERROR' });
    } finally {
      holder.failNextReadMatch = null;
    }
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(database.listMemoryJournal({ entryId: projectEntryId })).toHaveLength(projJournalBefore);

    // 3. runRoleWriteBack role EIO
    mockWriteBackProposal('role', TUESDAY_BODY);
    holder.failNextReadMatch = roleOriginalSuffix;
    try {
      const wb = await runRoleWriteBack({ roleId, taskPrompt: 'Role EIO', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
      expect(wb.written).toBe(0);
    } finally {
      holder.failNextReadMatch = null;
    }
    expect(await readScopedMemory({ scope: 'role', roleId }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(database.listMemoryJournal({ entryId: roleEntryId })).toHaveLength(roleJournalBefore);

    // 4. runRoleWriteBack project EIO
    mockWriteBackProposal('project', TUESDAY_BODY);
    holder.failNextReadMatch = projOriginalSuffix;
    try {
      const wb = await runRoleWriteBack({ roleId, workspacePath, taskPrompt: 'Project EIO', finalOutput: TUESDAY_BODY, sessionId: makeSession(false) });
      expect(wb.written).toBe(0);
    } finally {
      holder.failNextReadMatch = null;
    }
    expect(await readScopedMemory({ scope: 'project', workspacePath }, FILENAME)).toContain(WEDNESDAY_BODY);
    expect(database.listMemoryJournal({ entryId: projectEntryId })).toHaveLength(projJournalBefore);
  });

  it('distinguishes still-pending retries from rejected closed retries across tool output, Work history, next role context, and Settings overlay', async () => {
    const roleId = `closed-retry-role-${++seq}`;
    const workspacePath = path.join(dataDir, `closed-retry-ws-${seq}`);
    await ensureRoleAssetDirs(roleId);
    await fs.mkdir(workspacePath, { recursive: true });
    await manualEditRoleMemory(roleId, WEDNESDAY_BODY);

    const projectKey = getProjectKey(workspacePath);
    const projectEntryId = `project:${projectKey}:${FILENAME}`;
    await writeScopedMemory({ scope: 'project', workspacePath }, { filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY });
    await updateProjectScopedMemoryEntry({ entryId: projectEntryId, title: NAME, summary: DESCRIPTION, content: WEDNESDAY_BODY });

    const handler = await memoryWriteModule.createHandler();
    const roleCtx: ToolContext = {
      sessionId: makeSession(false),
      workingDir: workspacePath,
      subagent: { agentRole: roleId },
      abortSignal: new AbortController().signal,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      emit: () => undefined,
    };

    // 1. Initial conflict creates pending candidate; still-pending retry reports skipped-known (already pending review)
    const firstRole = await handler.execute({ action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, roleCtx, ALLOW);
    expect(firstRole.meta?.outcome).toBe('diverted-to-candidate');
    const pendingRetryRole = await handler.execute({ action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, roleCtx, ALLOW);
    expect(pendingRetryRole.ok).toBe(true);
    expect(pendingRetryRole.meta?.outcome).toBe('skipped-known');
    if (pendingRetryRole.ok) {
      expect(pendingRetryRole.output).toContain('already pending review');
    }

    // 2. Reject the role candidate -> closed
    const roleCand = ((await listRoleMemoryCandidates(roleId)).get(FILENAME) ?? [])[0];
    expect(roleCand).toBeDefined();
    const rejected = await reviewRoleMemoryCandidate({ roleId, candidateId: roleCand.candidateId, decision: 'reject' });
    expect(rejected).toMatchObject({ ok: true, decision: 'reject' });
    expect((await listRoleMemoryCandidates(roleId)).get(FILENAME) ?? []).toEqual([]);

    // 3. Retry identical Tuesday proposal after rejection via MemoryWriteHandler -> skipped-closed, NO false "pending review"
    const closedRetryMw = await handler.execute({ action: 'write', scope: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, roleCtx, ALLOW);
    expect(closedRetryMw.ok).toBe(true);
    expect(closedRetryMw.meta?.outcome).toBe('skipped-closed');
    if (closedRetryMw.ok) {
      expect(closedRetryMw.output).not.toMatch(/pending review/i);
      expect(closedRetryMw.output).toMatch(/already reviewed|remains closed/i);
    }
    expect((await listRoleMemoryCandidates(roleId)).get(FILENAME) ?? []).toEqual([]);

    // 4. Retry identical Tuesday proposal via runRoleWriteBack with a misleading judge summary -> neutral closed history, NO pending/adoption claim
    holder.quickTask.mockResolvedValue({
      success: true,
      content: JSON.stringify({
        memories: [{ layer: 'role', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }],
        historySummary: 'Updated client meeting preference to Tuesday weekly, superseding old Wednesday record.',
      }),
    });
    const closedRetryWb = await runRoleWriteBack({
      roleId,
      taskPrompt: 'Retry scheduling handoff after rejection',
      finalOutput: TUESDAY_BODY,
      sessionId: makeSession(false),
    });
    expect(closedRetryWb.written).toBe(0);
    expect(closedRetryWb.diverted).toBeUndefined();
    expect((await listRoleMemoryCandidates(roleId)).get(FILENAME) ?? []).toEqual([]);
    expect(await readScopedMemory({ scope: 'role', roleId }, FILENAME)).toContain(WEDNESDAY_BODY);

    const historyLines = await loadRoleHistory(roleId);
    expect(historyLines).toHaveLength(1);
    expect(historyLines[0]).not.toContain('Updated client meeting preference to Tuesday');
    expect(historyLines[0]).not.toMatch(/待确认|pending review/i);
    expect(historyLines[0]).toMatch(/已保留当前手动修改|kept the current manually edited memory/i);

    const nextContext = await buildRoleContextBlock(roleId);
    expect(nextContext).not.toContain('Updated client meeting preference to Tuesday');
    expect(nextContext).not.toMatch(/待确认|pending review/i);

    // 5. Rejected project candidate disappears from Settings > Memory overlay (no stuck rejected ghost row)
    const projConflict = await handler.execute({ action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, { ...roleCtx, subagent: undefined }, ALLOW);
    expect(projConflict.meta?.outcome).toBe('diverted-to-candidate');
    const projCandId = projConflict.meta?.candidateEntryId as string;
    const beforeRejectOverlay = await overlayProjectScopedEntries(EMPTY_LIST(), database);
    expect(beforeRejectOverlay.entries.some((e) => e.id === projCandId)).toBe(true);

    const projRejected = await reviewMemoryEntriesWithScopedSupport(database, { entryIds: [projCandId], decision: 'reject' });
    expect(projRejected.updated).toHaveLength(1);
    const afterRejectOverlay = await overlayProjectScopedEntries(EMPTY_LIST(), database);
    expect(afterRejectOverlay.entries.some((e) => e.id === projCandId)).toBe(false);

    // Closed project retry reports skipped-closed and keeps overlay clean
    const closedRetryProj = await handler.execute({ action: 'write', scope: 'project', filename: FILENAME, name: NAME, description: DESCRIPTION, content: TUESDAY_BODY }, { ...roleCtx, subagent: undefined }, ALLOW);
    expect(closedRetryProj.meta?.outcome).toBe('skipped-closed');
    expect((await overlayProjectScopedEntries(EMPTY_LIST(), database)).entries.some((e) => e.id === projCandId)).toBe(false);
  });
});
