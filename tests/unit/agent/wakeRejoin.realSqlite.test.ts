import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../src/shared/contract';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';
import { isWakeApprovalRun } from '../../../src/host/agent/wakeRejoin';
import { ProjectService } from '../../../src/host/services/project/projectService';
import { hasPendingWake } from '../../../src/host/services/roleAssets/roleWakeStartupRecovery';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../src/host/app/applicationRunRegistry';
import { createApplicationNativeRecoveryPorts } from '../../../src/host/app/nativeRecoveryHost';
import { createDurableRecoveryRuntime } from '../../../src/host/runtime/durableRecoveryRuntime';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { hydrateApprovalGatesAtBoot } from '../../../src/host/agent/parkedApprovalHydration';
import { resumeSurvivingParkedApproval } from '../../../src/host/agent/parkedApprovalResume';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { sanitizeToolCallsForHistory } from '../../../src/host/agent/messageHandling/converter';
import { getConfigService } from '../../../src/host/services/core/configService';
import { getTaskManager } from '../../../src/host/task';
import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { runStartupSweeps } from '../../../src/web/startupSweeps';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';

// A workspace switch must not install language servers in the test data
// directory after Vitest starts removing it. Keep real recovery and execution.
vi.mock('../../../src/host/agent/orchestrator/workspaceServices', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/agent/orchestrator/workspaceServices')>(),
  initializeLSP: async () => {},
}));
vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/core/database/nativeLoader', async () => ({
  loadBetterSqlite3: () => Database,
}));
const state = vi.hoisted(() => ({ service: undefined as DatabaseService | undefined, budgetUsedUp: false, roleGone: false }));
vi.mock('../../../src/host/services/roleAssets/roleAssetService', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/host/services/roleAssets/roleAssetService')>();
  return { ...actual, isPersistentRole: async (id: string) => !state.roleGone && actual.isPersistentRole(id) };
});
vi.mock('../../../src/host/services/roleAssets/unattendedBudgetGate', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/host/services/roleAssets/unattendedBudgetGate')>();
  return { ...actual, assertUnattendedBudgetAvailable: () => {
    if (state.budgetUsedUp) throw new actual.UnattendedBudgetUsedUpError();
  } };
});
vi.mock('../../../src/host/services/core/databaseService', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/databaseService')>();
  return { ...actual, getDatabase: () => state.service ?? actual.getDatabase() };
});

const roleId = 'book-club-digest';
const toolCallId = 'digest-write';
const requestId = 'wake-request';
const sessionId = 'wake-session';
const runId = 'wake-run';
const response = 'allow' as const;
const logger = { info: vi.fn(), warn: vi.fn() };

describe('wake rejoin through SQLite startup and native recovery', () => {
  let dir: string;
  let service: DatabaseService;
  let target: string;
  let workspace: string;
  const db = () => service.getDb()!;
  const automation = () => db().prepare<[], { status: string; config_json: string }>(
    "SELECT status,config_json FROM session_automations WHERE type='role_wake'").get()!;
  const card = () => service.getPendingApprovalRepo().getById(requestId)!;

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'wake-rejoin-')));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    vi.stubEnv('CODE_AGENT_HOME', dir);
    workspace = realpathSync(mkdtempSync(join(tmpdir(), 'book-club-')));
    target = join(workspace, 'digest.md');
    getProtocolRegistry();
    service = state.service = new DatabaseService(dir);
    await service.initialize();
  });

  afterEach(() => {
    resetApplicationRunRegistryForTests();
    service.close();
    state.service = undefined;
    state.budgetUsedUp = false;
    state.roleGone = false;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(trigger: string, fault = '') {
    const now = Date.now();
    mkdirSync(join(dir, 'agents'), { recursive: true });
    mkdirSync(join(dir, 'roles', roleId), { recursive: true });
    if (fault !== 'expert removed') writeFileSync(join(dir, 'agents', roleId + '.md'),
      `---\nname: ${roleId}\ndescription: Daily book club digest\ntools: [${fault === 'scope' ? 'Read' : 'Read, Write'}]\n---\nSummarize the reading group notes.`);
    const origin = { kind: fault === 'heartbeat' ? 'heartbeat' : 'cron',
      name: fault === 'plain cron' ? 'daily' : ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId, trigger } };
    service.createSession({ id: sessionId, title: roleId, workingDirectory: workspace, origin,
      modelConfig: { provider: 'openai', model: 'gpt-5' }, createdAt: now, updatedAt: now, status: 'running' } as Session);
    const projects = new ProjectService(() => service.getProjectRepo());
    const project = fault.startsWith('authority') ? await projects.ensureProjectForWorkspace(workspace, now) : undefined;
    const scope = project && projects.getWorkspaceScope(project.id);
    if (project) expect(scope?.version).toBeTruthy();
    const first = new RunRegistry();
    const kernel = (ownerId: string) => new DurableRunKernel({ stores: service.getDurableRunRepository(),
      ownerId, processInstanceId: ownerId, leaseDurationMs: 60_000 });
    first.configureDurableKernel(kernel('first'));
    await first.startDurable({ runId, sessionId, workspace, cwd: workspace }, now - 120_000);
    await first.checkpointDurable(runId, { now: now - 119_000, status: 'running',
      state: { schemaVersion: 1, kind: 'native', sourceMessageId: 'source', provider: 'openai', model: 'gpt-5',
        workspace: { root: workspace, cwd: workspace, scope, fingerprint: createHash('sha256').update(workspace).digest('hex') },
        logicalOperationId: 'model', operationId: 'model:1', phase: 'after_model_dispatch', checkpointSequence: 1,
        isGoalRun: fault === 'goal' },
      pendingOperations: [], childRuns: [], events: [{ type: 'run_checkpointed', payload: {}, recordedAt: now - 119_000 }] });
    if (fault === 'terminal') await first.terminalDurable(runId, {
      status: 'completed', now: now - 118_000,
      event: { type: 'run_completed', payload: {}, recordedAt: now - 118_000 },
    });
    first.clear();
    if (project && fault === 'authority changed') {
      db().prepare("UPDATE project_sources SET trust_state='blocked' WHERE project_id=?").run(project.id);
      expect(() => projects.getWorkspaceScope(project.id)).toThrow();
    }
    const args = { file_path: target, content: 'Saturday reading group' };
    service.addMessage(sessionId, { id: 'source', role: 'user', content: 'Book club digest', timestamp: now - 500 });
    service.addMessage(sessionId, { id: 'call', role: 'assistant', content: '', timestamp: now - 400,
      toolCalls: sanitizeToolCallsForHistory([{ id: toolCallId, name: 'Write',
        arguments: fault === 'changed arguments' ? { ...args, content: 'changed' } : args },
      ...(fault === 'second unanswered call' ? [{ id: 'second-write', name: 'Write',
        arguments: { file_path: join(workspace, 'second.md'), content: 'Second card' } }] : [])]) });
    if (fault === 'result') service.addMessage(sessionId, { id: 'result', role: 'tool', content: 'done',
      toolResults: [{ toolCallId, success: true, output: 'done', duration: 1 }], timestamp: now - 200 });
    if (fault === 'later user') service.addMessage(sessionId, { id: 'later', role: 'user', content: 'stop', timestamp: now - 100 });
    const config = { roleId, trigger, ownerProcess: { pid: 99999999, stampedAt: now }, wakeRecovery: { startedAt: now - 600 } };
    db().prepare(`INSERT INTO session_automations(id,type,status,title,result_session_id,config_json,created_at,updated_at)
      VALUES (?,'role_wake','running','Digest',?,?,?,?)`).run('role_wake:' + sessionId, sessionId, JSON.stringify(config), now, now);
    service.getPendingApprovalRepo().insert({ id: requestId, kind: 'tool_approval', agentId: null, agentName: null,
      coordinatorId: sessionId, submittedAt: now, payload: { sessionId, toolCallId, tool: 'Write', type: 'file_write',
        permissionLevel: 'write', nativeRunId: fault === 'different run' ? 'other' : runId,
        requestedAt: now - (fault === 'expired' ? 90_000_000 : 300), argsRef: { sessionId, toolCallId },
        ...computeLedgerArgsSurvival('Write', args) } });
    service.close();
    service = state.service = new DatabaseService(dir);
    await service.initialize(); // includes runStartupMaintenance
    hydrateApprovalGatesAtBoot(service.getPendingApprovalRepo());
    await runStartupSweeps(logger);
    const registry = getApplicationRunRegistry();
    const second = kernel('second');
    registry.configureDurableKernel(second);
    const runtime = createDurableRecoveryRuntime({ registry, kernel: second, dataDir: dir,
      nativeRecoveryPorts: createApplicationNativeRecoveryPorts(registry) });
    return () => runtime.recoverAndDispatch(Date.now());
  }

  it.each(['cadence', 'event'])('%s keeps the card and resumes the original expert run', async trigger => {
    const recover = await boot(trigger);
    expect(card().status).toBe('pending');
    expect(automation().status).toBe('running');
    expect(automation().config_json).not.toContain('interruptedByRestart');
    expect(service.getMessages(sessionId).filter(m => m.role === 'tool')).toHaveLength(0);
    await recover();
    const registry = getApplicationRunRegistry();
    expect(registry.hasDurableOwner(runId)).toBe(true);
    const tasks = getTaskManager();
    tasks.initialize({ configService: getConfigService(), runRegistry: registry, onAgentEvent: () => {} });
    const resumed = vi.spyOn(tasks, 'resumeExistingDurableRun');
    // Stop at the model boundary. Approval, execution, recovery and settlement are real.
    vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async () => {
      service.addMessage(sessionId, { id: 'report', role: 'assistant', content: 'Digest saved. <decision>report</decision>', timestamp: Date.now() });
    });
    expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'executed' });
    expect(readFileSync(target, 'utf8')).toBe('Saturday reading group');
    await vi.waitFor(() => expect(automation().status).toBe('completed'), { timeout: 10000 });
    expect(resumed).toHaveBeenCalledWith(sessionId, runId, expect.any(Array),
      expect.objectContaining({ agentOverrideId: roleId, maxIterations: ROLE_PROACTIVITY.WAKE_MAX_ITERATIONS,
        allowedToolNames: ['Read', 'Write'] }), undefined, 'source');
    expect(await service.getDurableRunRepository().get(runId)).toMatchObject({ attempt: 2, status: 'completed' });
    expect(service.getMessages(sessionId).filter(m => m.role === 'tool')).toHaveLength(1);
  });

  it('keeps unchanged workspace authority and ignores unrelated running rows for scheduling', async () => {
    await boot('cadence', 'authority unchanged');
    expect(card().status).toBe('pending');
    expect(hasPendingWake(roleId)).toBe(true);
    expect(isWakeApprovalRun(db(), sessionId, runId)).toBe(true);
    expect(isWakeApprovalRun(db(), sessionId, 'later-env-run')).toBe(false);
    db().exec("UPDATE session_automations SET config_json=json_remove(config_json,'$.ownerProcess','$.wakeRecovery')");
    expect(hasPendingWake(roleId)).toBe(false);
  });

  it('rechecks the event owner at the next scheduled tick without another startup', () => {
    const now = Date.now();
    const config = { roleId, trigger: 'event', ownerProcess: { pid: process.pid, stampedAt: now },
      wakeRecovery: { startedAt: now } };
    db().prepare(`INSERT INTO session_automations(id,type,status,title,config_json,created_at,updated_at)
      VALUES (?,'role_wake','running','Digest',?,?,?)`).run('role_wake:' + sessionId, JSON.stringify(config), now, now);
    expect(hasPendingWake(roleId)).toBe(true);
    db().exec("UPDATE session_automations SET config_json=json_set(config_json,'$.ownerProcess.pid',99999999)");
    expect(hasPendingWake('other-role')).toBe(false);
    expect(automation().status).toBe('running');
    expect(hasPendingWake(roleId)).toBe(false);
    expect(automation().status).toBe('failed');
    expect(JSON.parse(automation().config_json).interruptedByRestart).toBe(true);
  });

  it('preserves handback success without writing when the user did it', async () => {
    const recover = await boot('event');
    await recover();
    getTaskManager().initialize({ configService: getConfigService(), runRegistry: getApplicationRunRegistry(), onAgentEvent: () => {} });
    vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async () => {
      service.addMessage(sessionId, { id: 'handback', role: 'assistant', content: 'Done. <decision>silence</decision>', timestamp: Date.now() });
    });
    await resumeSurvivingParkedApproval({ requestId, response: 'user_did_it' });
    await vi.waitFor(() => expect(automation().status).not.toBe('running'), { timeout: 10000 });
    expect(service.getMessages(sessionId).find(m => m.role === 'tool')?.toolResults?.[0]?.success).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  it('revokes the restored card when the expert loses Write before the click', async () => {
    const recover = await boot('cadence');
    await recover();
    expect(card().status).toBe('pending');
    writeFileSync(join(dir, 'agents', roleId + '.md'),
      `---\nname: ${roleId}\ndescription: Digest\ntools: [Read]\n---\nRead only.`);
    expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'closed' });
    expect(card().status).toBe('rejected');
    expect(JSON.parse(automation().config_json).interruptedByRestart).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  it('applies a deny rule added for this expert while the card waited', async () => {
    const recover = await boot('cadence');
    await recover();
    getTaskManager().initialize({ configService: getConfigService(), runRegistry: getApplicationRunRegistry(), onAgentEvent: () => {} });
    vi.spyOn(AgentLoop.prototype, 'run').mockResolvedValue(undefined);
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'deny', rule: `Write(${target})`, roleId }] });
    try {
      expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'not_executed' });
      expect(existsSync(target)).toBe(false);
      await vi.waitFor(() => expect(automation().status).not.toBe('running'), { timeout: 10000 });
    } finally { resetPolicyEngine(); }
  });

  it('cancels the waiting run when the claimed continuation fails before it starts', async () => {
    const recover = await boot('cadence');
    await recover();
    vi.spyOn(getApplicationRunRegistry(), 'resetDurableResumeBudget').mockRejectedValue(new Error('checkpoint failed'));
    expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'closed', reason: 'run_ended_after_restart' });
    await vi.waitFor(async () => expect((await service.getDurableRunRepository().get(runId))?.status).toBe('cancelled'));
    expect(getApplicationRunRegistry().hasDurableOwner(runId)).toBe(false);
    expect(automation().status).toBe('failed');
    expect(existsSync(target)).toBe(false);
  });

  it('closes the card without writing when the unattended budget is used up', async () => {
    const recover = await boot('cadence');
    await recover();
    state.budgetUsedUp = true;
    expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'closed', reason: 'unattended_budget_used_up' });
    expect(card()).toMatchObject({ status: 'rejected', feedback: 'Auto-rejected after restart: unattended_budget_used_up' });
    expect(automation().status).toBe('failed');
    expect(existsSync(target)).toBe(false);
  });

  it('closes a stale card as args_unavailable even when the budget is used up', async () => {
    const recover = await boot('cadence');
    await recover();
    expect(card().status).toBe('pending');
    state.roleGone = true;
    state.budgetUsedUp = true;
    expect(await resumeSurvivingParkedApproval({ requestId, response })).toMatchObject({ status: 'closed', reason: 'args_unavailable' });
    expect(card().feedback).toBe('Auto-rejected after restart: args_unavailable');
    expect(existsSync(target)).toBe(false);
  });

  it('expires a kept approval on the next wake sweep', async () => {
    await boot('event');
    expect(card().status).toBe('pending');
    db().exec("UPDATE pending_approvals SET payload_json=json_set(payload_json,'$.requestedAt',1)");
    await runStartupSweeps(logger);
    expect(card().feedback).toContain('expired_after_restart_24h');
    expect(JSON.parse(automation().config_json).interruptedByRestart).toBe(true);
  });

  it('lease wait leaves the card pending before the owner arrives', async () => {
    await boot('cadence');
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    try {
      const pending = resumeSurvivingParkedApproval({ requestId, response });
      await vi.advanceTimersByTimeAsync(40_000);
      expect(await pending).toMatchObject({ status: 'retry' });
      expect(card().status).toBe('pending');
      expect(existsSync(target)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(['expired', 'result', 'terminal', 'later user', 'expert removed', 'scope', 'changed arguments',
    'authority changed', 'goal', 'different run', 'second unanswered call', 'plain cron', 'heartbeat', 'first_wake', 'meeting_minutes'])('rejects %s', async fault => {
    const recover = await boot(['first_wake', 'meeting_minutes'].includes(fault) ? fault : 'cadence', fault);
    await recover();
    expect(card().status).toBe('rejected');
    expect(card().feedback).toContain('Auto-rejected after restart:');
    if (fault === 'authority changed') {
      expect((await service.getDurableRunRepository().get(runId))?.status).toBe('cancelled');
      expect(hasPendingWake(roleId)).toBe(false);
    }
    expect(automation().status).toBe('failed');
    expect(JSON.parse(automation().config_json).interruptedByRestart).toBe(true);
    expect(existsSync(target)).toBe(false);
  });
});
