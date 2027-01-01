import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import type { Message } from '../../../src/shared/contract';
import type { PermissionDeliveryOutcome } from '../../../src/shared/contract/permission';
import { classifyPermissionDelivery } from '../../../src/renderer/components/PermissionDialog/permissionDelivery';
import { registerAgentHandlers } from '../../../src/host/ipc/agent.ipc';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import * as ledger from '../../../src/host/runtime/ledgerToolExecution';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';

vi.unmock('better-sqlite3');
const service = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../../src/host/services/core/databaseService', async (original) => {
  const actual = await original<typeof import('../../../src/host/services/core/databaseService')>();
  return { ...actual, getDatabase: () => service.current ?? actual.getDatabase() };
});
vi.mock('../../../src/host/channels/inboundPairingService', () => ({
  getInboundPairingService: () => ({ resolve: () => false }),
}));

const sessionId = 'ipc-session';
const runId = 'ipc-run';
const toolCallId = 'ipc-call';
const requestId = 'ipc-approval';
const execute = ledger.executeRecoveredLedgerTool;
type Handler = (...args: unknown[]) => Promise<unknown>;
beforeAll(() => { getProtocolRegistry(); });

describe.each(['legacy', 'domain'])('%s parked approval', route => {
  let db: Database.Database;
  let repo: PendingApprovalRepository;
  let runs: DurableRunRepository;
  let workspace: string;
  let file: string;
  let messages: Message[];
  const owner = vi.fn<(...args: unknown[]) => PermissionDeliveryOutcome>();
  const getPendingApprovalRepo = vi.fn(() => repo);
  const getMessages = vi.fn(() => messages);
  const handlers = new Map<string, Handler>();

  beforeEach(async () => {
    workspace = mkdtempSync(path.join(tmpdir(), 'ipc-parked-'));
    file = path.join(workspace, 'report.md');
    db = new Database(':memory:');
    db.exec(`CREATE TABLE pending_approvals (
      id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
    )`);
    repo = new PendingApprovalRepository(db);
    runs = new DurableRunRepository(db);
    runs.migrate();
    const registry = new RunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: runs, ownerId: 'old', processInstanceId: 'old', leaseDurationMs: 100,
    }));
    await registry.startDurable({ runId, sessionId, workspace, cwd: workspace }, 1000);
    await registry.checkpointDurable(runId, {
      now: 1010, status: 'waiting', state: registry.getDurableCheckpointState(runId),
      engineCursor: registry.getDurableEnvelope(runId)?.cursor.engineCursor,
      pendingOperations: [], childRuns: [], events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1010 }],
    });
    registry.clear();
    const args = { file_path: file, content: 'Review complete\n' };
    const requestedAt = Date.now() - 1000;
    messages = [
      { id: 'user', role: 'user', content: 'Write report', timestamp: 1 },
      { id: 'assistant', role: 'assistant', content: '', timestamp: 2,
        toolCalls: [{ id: toolCallId, name: 'Write', arguments: args }] },
    ] as Message[];
    repo.insert({
      id: requestId, kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: sessionId,
      submittedAt: requestedAt, payload: {
        sessionId, toolCallId, requestedAt, tool: 'Write', type: 'file_write', permissionLevel: 'write',
        argsRef: { sessionId, toolCallId }, ...computeLedgerArgsSurvival('Write', args),
      },
    });
    service.current = {
      getPendingApprovalRepo, getMessages, getSession: () => ({ workingDirectory: workspace }),
      getDurableRunRepository: () => runs,
      addMessage: (_id: string, message: Message) => messages.push(message),
    };
    vi.spyOn(ledger, 'executeRecoveredLedgerTool');
    owner.mockReset().mockReturnValue('no_orchestrator');
    const app = new AgentAppServiceImpl(() => ({ handlePermissionResponse: owner } as never),
      () => null, () => null, () => {});
    registerAgentHandlers({ handle: (key: string, fn: Handler) => handlers.set(key, fn) } as never, () => app);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    service.current = null;
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  });

  function click(response = 'allow', updatedArgs?: Record<string, unknown>, session: string | undefined = sessionId) {
    return route === 'legacy'
      ? handlers.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)!(null, requestId, response, session, updatedArgs)
      : handlers.get(IPC_DOMAINS.AGENT)!(null, {
        action: 'permissionResponse', payload: { requestId, response, sessionId: session, updatedArgs },
      });
  }

  async function check(raw: unknown, outcome: string, resumed: string | undefined, classification: string,
    row: string, run: string, calls: number, contents: string | null = calls ? 'Review complete\n' : null) {
    const data = resumed ? { outcome, resumed } : { outcome };
    const reply = route === 'legacy' ? raw : (raw as { data: unknown }).data;
    expect({
      raw, classification: classifyPermissionDelivery(reply), row: repo.getById(requestId)?.status,
      run: (await runs.get(runId))?.status, calls: vi.mocked(ledger.executeRecoveredLedgerTool).mock.calls.length,
      file: existsSync(file) ? readFileSync(file, 'utf8') : null,
    }).toEqual({
      raw: route === 'legacy' ? data : { success: true, data }, classification, row, run, calls,
      file: contents,
    });
  }

  it.each(['throw', 'unknown_request', 'no_orchestrator'] as const)('awaits execution after %s', async mode => {
    if (mode === 'throw') owner.mockImplementationOnce(() => { throw new Error('owner gone'); });
    else owner.mockReturnValue(mode);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(ledger.executeRecoveredLedgerTool).mockImplementationOnce(async input => {
      await gate;
      return execute(input);
    });
    let answered = false;
    const result = click().then(value => { answered = true; return value; });
    await vi.waitFor(() => expect(ledger.executeRecoveredLedgerTool).toHaveBeenCalledOnce());
    const early = answered;
    release();
    const raw = await result;
    expect(early).toBe(false);
    const outcome = mode === 'throw' ? 'no_orchestrator' : mode;
    await check(raw, outcome, 'executed', 'ok', 'approved', 'cancelled', 1);
    await check(await click(), outcome, undefined, 'stale', 'approved', 'cancelled', 1);
  });

  it.each(['repository', 'lookup', 'messages'])('retries a single failed %s read', async fault => {
    const busy = () => { throw new Error('SQLITE_BUSY'); };
    if (fault === 'repository') getPendingApprovalRepo.mockImplementationOnce(busy);
    if (fault === 'lookup') vi.spyOn(repo, 'getById').mockImplementationOnce(busy);
    if (fault === 'messages') getMessages.mockImplementationOnce(busy);
    await check(await click(), 'storage_unavailable', undefined, 'retryable', 'pending', 'waiting', 0);
    await check(await click(), 'no_orchestrator', 'executed', 'ok', 'approved', 'cancelled', 1);
  });

  it('propagates an uncertain claim without replay', async () => {
    const resolve = repo.resolve.bind(repo);
    vi.spyOn(repo, 'resolve').mockImplementationOnce(input => {
      resolve(input);
      throw new Error('uncertain claim');
    });
    if (route === 'legacy') await expect(click()).rejects.toThrow('uncertain claim');
    else expect(await click()).toMatchObject({ success: false, error: { message: 'uncertain claim' } });
    await check(await click(), 'no_orchestrator', undefined, 'stale', 'approved', 'waiting', 0);
  });

  it('denies once', async () => {
    await check(await click('deny'), 'no_orchestrator', 'denied', 'ok', 'rejected', 'cancelled', 0);
    await check(await click(), 'no_orchestrator', undefined, 'stale', 'rejected', 'cancelled', 0);
  });

  it('recognizes a result arriving between validation and dispatch', async () => {
    const resolve = repo.resolve.bind(repo);
    vi.spyOn(repo, 'resolve').mockImplementationOnce(input => {
      messages.push({ id: 'prior', role: 'tool', content: 'done', timestamp: 3,
        toolResults: [{ toolCallId, success: true, output: 'done' }] } as Message);
      return resolve(input);
    });
    await check(await click(), 'no_orchestrator', 'already_present', 'ok', 'approved', 'cancelled', 0);
  });

  it('reports failed preflight', async () => {
    writeFileSync(file, '');
    const raw = await click();
    await check(raw, 'no_orchestrator', 'not_executed', 'stale', 'approved', 'cancelled', 0, '');
  });

  it('closes confirmed invalid history', async () => {
    messages = [];
    await check(await click(), 'no_orchestrator', 'closed', 'stale', 'rejected', 'cancelled', 0);
  });

  it('reports losing the atomic claim', async () => {
    vi.spyOn(repo, 'resolve').mockReturnValueOnce(0);
    await check(await click(), 'no_orchestrator', 'lost_race', 'stale', 'pending', 'waiting', 0);
  });

  it('closes a dead owner without a recoverable payload', async () => {
    db.exec("UPDATE pending_approvals SET payload_json='{}'");
    await check(await click(), 'no_orchestrator', undefined, 'stale', 'rejected', 'waiting', 0);
  });

  it('preserves live delivery and never replays original arguments over edits', async () => {
    const edits = { content: 'updated' };
    owner.mockReturnValueOnce('delivered');
    await check(await click('allow', edits), 'delivered', undefined, 'ok', 'pending', 'waiting', 0);
    expect(owner).toHaveBeenCalledWith(sessionId, requestId, 'allow', edits);
    await check(await click('allow', edits), 'no_orchestrator', undefined, 'stale', 'rejected', 'waiting', 0);
  });

  it('does not recover without a session', async () => {
    await check(await click('allow', undefined, ''), 'no_session', undefined, 'stale', 'pending', 'waiting', 0);
    expect(owner).not.toHaveBeenCalled();
  });

  it('preserves unexpected exceptions on a confirmed miss', async () => {
    db.exec('DELETE FROM pending_approvals');
    const error = new Error('unexpected');
    owner.mockImplementationOnce(() => { throw error; });
    if (route === 'legacy') await expect(click()).rejects.toBe(error);
    else expect(await click()).toMatchObject({ success: false, error: { message: error.message } });
    expect(ledger.executeRecoveredLedgerTool).not.toHaveBeenCalled();
    expect((await runs.get(runId))?.status).toBe('waiting');
  });
});
