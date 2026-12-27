import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { executeSpawnAgent } from '../../../src/host/agent/multiagentTools/spawnAgent';
import { AgentTeamDurableRuntime, stableAgentTeamApprovalId, stableAgentTeamRunId } from '../../../src/host/agent/agentTeamDurableAdapter';
import { getParallelAgentCoordinatorRegistry } from '../../../src/host/agent/parallelAgentCoordinator';
import { getSpawnGuard } from '../../../src/host/agent/spawnGuard';
import type { SubagentExecutorPort } from '../../../src/host/agent/subagentExecutorPort';
import { getSubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import { getPlanApprovalGate } from '../../../src/host/agent/planApproval';
import { getSwarmLaunchApprovalGate } from '../../../src/host/agent/swarmLaunchApproval';
import { getTeammateService } from '../../../src/host/agent/teammate/teammateService';
import { registerSwarmServices, resetSwarmServices } from '../../../src/host/agent/swarmServices';
import { registerSwarmHandlers, sendSwarmUserMessage } from '../../../src/host/ipc/swarm.ipc';
import { handlers } from '../../../src/host/platform/ipcRegistry';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { overrideBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { AppWindow } from '../../../src/host/platform';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { DurableRecoveryDispatcher } from '../../../src/host/runtime/durableRecoveryDispatcher';
import { createAgentTeamRecoveryHandler } from '../../../src/host/runtime/durableRecoveryHandlers';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { createScopedSwarmAgentId, createSwarmTraceStorageId, type SwarmRunScope } from '../../../src/shared/contract/swarm';
import { rebuildRunDetail } from '../../../src/host/services/core/swarmRollupProjection';
import { SwarmTraceWriter } from '../../../src/host/agent/swarmTraceWriter';
import { runSwarmTraceStartupRecovery } from '../../../src/host/agent/swarmTraceStartupRecovery';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { SwarmLedgerRepository } from '../../../src/host/services/core/repositories/SwarmLedgerRepository';
import { SwarmTraceRepository } from '../../../src/host/services/core/repositories/SwarmTraceRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import type { TeamRecordPage } from '../../../src/shared/contract/teamRecord';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { getEventBus } from '../../../src/host/services/eventing/bus';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import type { SwarmEvent } from '../../../src/shared/contract/swarm';
import { TurnState } from '../../../src/host/agent/runtime/turnState';

vi.unmock('better-sqlite3');
vi.unmock('electron');

const engines = vi.hoisted(() => new Map<string, string>());
vi.mock('../../../src/host/agent/agentDefinition', async load => {
  const actual = await load<typeof import('../../../src/host/agent/agentDefinition')>();
  return { ...actual, getSubagentEngine: (role: string) => engines.get(role) ?? actual.getSubagentEngine(role) };
});

const request = '请分工核对 metrics.md 和 rules.md，分别标注来源，独立复核后交一份中文简报。';
const teams = getParallelAgentCoordinatorRegistry();
const model = { provider: 'mock', model: 'mock-model' };
const sessionId = 'synthetic';
const parentRunId = 'lead';
let workspace: string;
let db: Database.Database;
let repository: DurableRunRepository;
let kernel: DurableRunKernel;
let registry: RunRegistry;
let interactive: boolean;
let restoreUi: () => void;
let unsubscribe: () => void;

function open(processInstanceId: string) {
  db = new Database(join(workspace, 'team.sqlite'));
  db.pragma('foreign_keys = ON');
  repository = new DurableRunRepository(db);
  repository.migrate();
  kernel = new DurableRunKernel({ stores: repository, ownerId: 'host', processInstanceId, leaseDurationMs: 60_000 });
  registry = new RunRegistry();
  registry.configureDurableKernel(kernel);
}

beforeEach(async () => {
  workspace = mkdtempSync(join(tmpdir(), 'team-wake-'));
  execFileSync('sh', ['-ec', String.raw`printf '%s\n' 'Median visits: 7. Mean unknown.' > "$workspace/metrics.md"
printf '%s\n' 'Trial sites excluded.' > "$workspace/rules.md"`], { env: { workspace } });
  open('first');
  interactive = true;
  restoreUi = overrideBrowserWindowInteractionProbe(() => interactive);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  notificationService.clearRecentNotifications();
  useSwarmStore.getState().reset();
  unsubscribe = getEventBus().subscribe<SwarmEvent>('swarm', event => useSwarmStore.getState().handleEvent(event.data));
  vi.spyOn(getDatabase(), 'getDurableRunRepository').mockImplementation(() => repository);
  vi.spyOn(getSessionManager(), 'getSession').mockResolvedValue({ workingDirectory: workspace, modelConfig: model } as never);
  vi.spyOn(getSessionManager(), 'addMessageToSession').mockResolvedValue(undefined as never);
  registerSwarmServices({
    parallelCoordinators: teams, spawnGuard: getSpawnGuard(), launchApproval: getSwarmLaunchApprovalGate(),
    planApproval: getPlanApprovalGate(), teammateService: getTeammateService(),
    swarmTraceRepo: null, agentHistory: { async persistAgentRun() {}, async getRecentAgentHistory() { return []; } },
  });
  registerSwarmHandlers(() => null);
  await registry.startDurable({ runId: parentRunId, sessionId, workspace });
});

afterEach(() => {
  restoreUi();
  engines.clear();
  unsubscribe();
  teams.clear();
  resetSwarmServices();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  db.close();
  rmSync(workspace, { recursive: true, force: true });
});

function fixture(currentToolCallId: string) {
  const runId = stableAgentTeamRunId(parentRunId, currentToolCallId);
  const scope = { runId, sessionId, treeId: runId, parentNativeRunId: parentRunId };
  useSwarmStore.getState().activateScope(sessionId, runId);
  const id = (index: number, role = 'explore') => createScopedSwarmAgentId(scope, 'agent_' + role + '_' + index);
  const read = async (memberId?: string) => await handlers.get(IPC_CHANNELS.SWARM_GET_TEAM_RECORD)?.({}, { ...scope, memberId }) as TeamRecordPage;
  const spawn = (agents: unknown[], limits: { allowedToolNames?: string[]; deniedToolNames?: string[] } = {}) => executeSpawnAgent({ parallel: true, agents }, {
    ...limits, sessionId, runId: parentRunId, currentToolCallId, cwd: workspace, modelConfig: model,
    resolver: getToolResolver(), permission: { request: async () => false },
    abortSignal: new AbortController().signal, events: { emit() {} },
  } as never);
  const send = (agentId: string, message: string) => sendSwarmUserMessage({ ...scope, agentId, message });
  return { scope, id, read, spawn, send };
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function result() {
  return { success: true, output: ['metrics.md', 'rules.md'].map(file => file + ' ' + readFileSync(join(workspace, file), 'utf8')).join(''),
    toolsUsed: ['Read'], iterations: 1, startTime: 1, endTime: 2, duration: 1 };
}

it('only dispatches the addressed reviewer and acknowledges the exact busy drain', async () => {
  interactive = false; // Dependency handoffs and observers need no interactive launch.
  const { scope, id, read, spawn, send } = fixture('address');
  const author = deferred();
  const busy = deferred();
  const calls: string[] = [];
  const inbox: string[] = [];
  vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockImplementation(async ({ context, prompt }) => {
    calls.push(String(context.agentId));
    if (context.agentId === id(0)) {
      context.onContextSnapshot?.({ tools: ['Read'], previews: ['progress: “@C”'] } as never);
      await author.promise;
    } else {
      expect(prompt).toContain('Median visits: 7');
      await busy.promise;
      const batch = await context.messageDrain?.();
      inbox.push(...(batch ?? []).map(m => m.payload));
      await send(id(1), 'later');
      await context.ackMessageDrain?.();
      expect((await read(id(1))).members?.[0]).toMatchObject({ received: 2, applied: 1 });
      inbox.push(...(await context.messageDrain?.() ?? []).map(m => m.payload));
      await context.ackMessageDrain?.();
    }
    return result();
  });
  const run = spawn([
    { role: 'explore', task: request },
    { role: 'explore', task: 'independent check', dependsOn: ['explore-0'], waitFor: 'handoff' },
    { role: 'explore', task: 'observer', waitFor: 'observe' },
  ]);
  await vi.waitFor(() => expect(calls).toEqual([id(0)]));
  expect(getSpawnGuard().getReservedCount(scope)).toBe(1);
  const coordinator = teams.get(scope);
  await expect(coordinator?.sendMessage(id(1), 'foreign session', {
    senderKind: 'user', sessionId: 'other', runId: scope.runId,
  })).resolves.toBe(false);
  await expect(coordinator?.sendMessage(id(1), 'foreign run', {
    senderKind: 'user', sessionId, runId: 'other',
  })).resolves.toBe(false);
  await read();
  await read(id(2));
  expect(calls).toEqual([id(0)]);
  author.resolve();
  await vi.waitFor(() => expect(calls).toEqual([id(0), id(1)]));
  expect(await send(id(1), 'extra')).toMatchObject({ delivered: true });
  expect(repository.teamRecord.pending(scope, id(1)).filter(p => p.kind === 'submit')).toEqual([]);
  busy.resolve();
  await run;
  expect(inbox).toEqual(['extra', 'later']);
  expect(calls).toEqual([id(0), id(1)]);
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect((await repository.getLatest(scope.runId))?.state).toMatchObject({ mailbox: { committedCursor: 2, pending: [] } });
});

function restart(scope: SwarmRunScope) {
  open('second');
  const dispatcher = new DurableRecoveryDispatcher();
  dispatcher.registerEngineHandler(createAgentTeamRecoveryHandler({ registry }));
  const recover = async (at = Date.now() + 120_000) => (await registry.recoverDurable(at)).filter(p => p.envelope.runId === scope.runId);
  return { dispatcher, recover };
}

async function crash(key: string, { engine, awaitsLead, beforeRestart }: {
  engine?: 'claude_code'; awaitsLead?: boolean; beforeRestart?: () => Promise<unknown>;
} = {}) {
  const { scope, id } = fixture(key);
  const base = { id: id(0), role: 'explore', task: request, tools: ['Read'] };
  // An external engine cannot read messages, so that member starts without waiting.
  const a = engine ? { ...base, engine } : { ...base, waitFor: 'input' as const };
  const b = { ...base, id: id(1), waitFor: 'handoff' as const, dependsOn: [a.id] };
  const done = { ...b, id: id(2) };
  // Independent of A and B. Only a redirect in the lead conversation could start c, and d needs c.
  const c = { ...base, id: id(3), waitFor: 'assignment' as const };
  const d = { ...b, id: id(4), dependsOn: [c.id] };
  const team = await new AgentTeamDurableRuntime(kernel, registry).start({
    parentRunId, logicalOperationId: key, scope, tasks: awaitsLead ? [a, b, done, c, d] : [a, b, done], sideEffect: false, model,
    resume: { cwd: workspace, workspace, currentToolCallId: key },
  });
  const approval = stableAgentTeamApprovalId(scope.runId);
  await team.markApprovalWaiting(approval);
  await team.resolveApproval(approval, 'approved');
  if (!engine) await team.enqueueMessage(a.id, 'source request', 'user', 'text', Date.now(), { senderKind: 'user', sessionId, runId: scope.runId });
  await team.markNodeDispatched(a);
  await team.consumeMessages(a.id);
  await team.markNodeTerminal(a, { ...result(), taskId: a.id, role: a.role });
  expect(repository.teamRecord.pending(scope, b.id).map(p => p.kind)).toEqual(['submit']);
  await team.markNodeDispatched(done);
  await team.markNodeTerminal(done, { ...result(), taskId: done.id, role: done.role });
  expect(repository.teamRecord.pending(scope, done.id).some(p => p.kind === 'submit')).toBe(false);
  await beforeRestart?.();
  const previous = db;
  const { dispatcher, recover } = restart(scope);
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  const inference = vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({ type: 'text', content: result().output });
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  return { scope, a, b, c, d, done, team, previous, inference, execute, dispatcher, recover };
}

it('restores one committed handoff through production recovery and fences the previous owner', async () => {
  const { scope, b, team, previous, inference, execute, dispatcher, recover } = await crash('crash');
  const plans = await recover();
  expect(plans).toHaveLength(1);
  expect(plans[0].envelope.owner?.epoch).toBeGreaterThan(team.ownerEpoch);
  await expect(team.markNodeTerminal(b, { ...result(), taskId: b.id, role: b.role })).rejects.toThrow(/owner|fenc|lease/i);
  previous.close();
  expect((await dispatcher.dispatch(plans))[0]).toMatchObject({ status: 'recovered' });
  await dispatcher.dispatch(plans);
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
  const calls = execute.mock.calls.map(([input]) => input.context.agentId);
  expect(calls).toEqual([b.id]);
  expect(inference).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(inference.mock.calls[0][0])).toContain('Trial sites excluded.');
  expect((await repository.getLatest(scope.runId))?.state).toMatchObject({ mailbox: { committedCursor: 1 } });
  expect(repository.teamRecord.pending(scope, b.id).some(p => p.kind === 'submit')).toBe(false);
  await dispatcher.shutdown();
});

it('resumes the native member when the first member ran on an engine that picks its own model', async () => {
  const { scope, b, previous, execute, dispatcher, recover } = await crash('external-first', { engine: 'claude_code' });
  previous.close();
  expect((await dispatcher.dispatch(await recover()))[0]).toMatchObject({ status: 'recovered' });
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
  expect(execute.mock.calls.map(([input]) => input.context.agentId)).toEqual([b.id]);
  await dispatcher.shutdown();
});

it('keeps the tool limits of the launching run when a waiting member resumes after a restart', async () => {
  const { spawn, scope, id, read, send } = fixture('tool-limits');
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  const tools: string[][] = [];
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (_messages, definitions) => {
    tools.push(definitions.map(tool => tool.name));
    return { type: 'text', content: result().output };
  });
  const run = spawn([{ role: 'explore', task: request, waitFor: 'input' }], {
    allowedToolNames: ['Read', 'Glob'], deniedToolNames: ['Read'],
  });
  await vi.waitFor(async () => expect((await read()).waiting).toBe('input'));
  db.close();
  teams.clear();
  await run.catch(() => undefined);
  const { dispatcher, recover } = restart(scope);
  expect((await dispatcher.dispatch(await recover()))[0]).toMatchObject({ status: 'recovered' });
  await vi.waitFor(() => expect(teams.get(scope)?.isExecuting()).toBe(true));
  expect(tools).toEqual([]);
  expect(await send(id(0), 'read sources')).toMatchObject({ delivered: true });
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
  expect(tools).toEqual([['Glob']]);
  await dispatcher.shutdown();
});

it.each([
  { waitFor: 'assignment' as const, revision: 'none' }, { waitFor: 'handoff' as const, revision: 'none' },
  { waitFor: 'assignment' as const, revision: 'received' }, { waitFor: 'handoff' as const, revision: 'received' },
  { waitFor: 'assignment' as const, revision: 'named' }, { waitFor: 'handoff' as const, revision: 'named' },
])('resumes a restarted $waitFor wait only if a revision already named the member ($revision)', async ({ waitFor, revision }) => {
  const named = revision === 'named';
  const { scope, id, read } = fixture('lead-wait');
  const task = { id: id(0), role: 'explore', task: request, tools: ['Read'], waitFor };
  const other = { ...task, id: id(1), waitFor: 'handoff' as const, dependsOn: [task.id] };
  const team = await new AgentTeamDurableRuntime(kernel, registry).start({
    parentRunId, logicalOperationId: 'lead-wait', scope, tasks: named ? [task] : [task, other], sideEffect: false, model,
    resume: { cwd: workspace, workspace, currentToolCallId: 'lead-wait' },
  });
  const approval = stableAgentTeamApprovalId(scope.runId);
  await team.markApprovalWaiting(approval);
  await team.resolveApproval(approval, 'approved');
  if (revision !== 'none') await team.revise?.('revision', '只交附表', named ? [task.id] : []);
  db.close();
  notificationService.clearRecentNotifications(); // The first process could still reach its lead.
  const { dispatcher, recover } = restart(scope);
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockResolvedValue(result());
  const plans = await recover();
  const outcome = (await dispatcher.dispatch(plans))[0];
  if (named) {
    await dispatcher.dispatch(plans);
    expect(outcome).toMatchObject({ status: 'recovered' });
    await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
    expect(execute).toHaveBeenCalledTimes(1);
  } else {
    // The original lead conversation is gone, so nothing could ever deliver the revision.
    expect(outcome).toMatchObject({ status: 'requires_review', reason: 'TEAM_RESUME_UNSAFE' });
    expect((await repository.get(scope.runId))?.status).toBe('waiting');
    expect(teams.get(scope)).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
    expect(notificationService.getRecentNotifications()).toHaveLength(0);
    const page = await read();
    expect([page.waiting, page.stall, page.stallBlockers]).toEqual([undefined, undefined, undefined]);
  }
  await dispatcher.shutdown();
});

/** Saved history as the previous process left it: the row was opened before this process started. */
async function openHistory(scope: SwarmRunScope, members: { id: string; status: string }[]) {
  applySchema(db, createLogger('TeamWakeHistory'));
  const repo = new SwarmTraceRepository(db);
  const ledger = new SwarmLedgerRepository(db);
  const database = getDatabase();
  vi.spyOn(database, 'getSwarmTraceRepo').mockReturnValue(repo);
  vi.spyOn(database, 'getSwarmLedgerByRun').mockImplementation(id => ledger.getByRun(id));
  vi.spyOn(database, 'appendSwarmLedgerEvent').mockImplementation(input => { ledger.append(input); });
  vi.spyOn(database, 'getSwarmRunDetailPreferLedger').mockImplementation(id => repo.getRunDetail(id));
  const record = () => {
    const writer = new SwarmTraceWriter(repo, {
      appendLedger: input => ledger.append(input), ledgerEvents: id => ledger.getByRun(id),
    });
    writer.install();
    return writer;
  };
  const timestamp = Date.now() - process.uptime() * 1000 - 60_000;
  const publish = (type: string, data: object) => getEventBus().publish('swarm', type, {
    ...scope, type: 'swarm:' + type, timestamp, traceDetail: 'metadata', data,
  }, { sessionId, bridgeToRenderer: false });
  const before = record();
  publish('started', { statistics: { total: members.length } });
  for (const { id, status } of members) publish('agent:updated', {
    agentId: id, agentState: { id, name: 'explore', role: 'explore', status, iterations: 0, startTime: timestamp },
  });
  await before.dispose();
  useSwarmStore.getState().reset();
  useSwarmStore.getState().activateScope(sessionId, scope.runId);
  const storageId = createSwarmTraceStorageId(scope);
  return { record, saved: () => repo.getRunDetail(storageId), ledger: () => rebuildRunDetail(ledger.getByRun(storageId)), timestamp,
    /** Snapshots the timeline dropped at its cap. The ledger keeps every one. */
    pastTimelineCap(agentId: string, count: number) {
      const detail = repo.getRunDetail(storageId);
      const member = detail?.agents.find(agent => agent.agentId === agentId);
      if (!detail || !member) throw new Error('Missing saved Team member');
      const { runId, ...payload } = member;
      for (let i = 0; i < count; i++) ledger.append({
        runId, sessionId, seq: detail.events.length + i, kind: 'agent_snapshot', agentId, recordedAt: timestamp, payload,
      });
    } };
}

it('continues member progress and saved history when a restarted Team finishes', async () => {
  const { scope, a, b, done, previous, execute, dispatcher, recover } = await crash('history');
  previous.close();
  const history = await openHistory(scope, [
    { id: a.id, status: 'completed' }, { id: b.id, status: 'running' }, { id: done.id, status: 'completed' },
  ]);
  history.pastTimelineCap(b.id, 20);
  await runSwarmTraceStartupRecovery(true);
  expect(history.saved()?.run.status).toBe('running');
  const writer = history.record();
  try {
    await dispatcher.dispatch(await recover());
    await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
    await writer.drain();
    expect(execute).toHaveBeenCalledTimes(1);
    const saved = history.saved();
    expect(saved?.run).toMatchObject({ status: 'completed', completedCount: 3, failedCount: 0, startedAt: history.timestamp });
    expect(Object.fromEntries(saved?.agents.map(agent => [agent.agentId, agent.status]) ?? []))
      .toEqual({ [a.id]: 'completed', [b.id]: 'completed', [done.id]: 'completed' });
    const seqs = saved?.events.map(event => event.seq) ?? [];
    expect(seqs).toEqual(seqs.map((_, i) => i));
    expect(saved?.events.map(event => event.eventType)).toEqual(expect.arrayContaining(['swarm:agent:completed', 'swarm:completed']));
    expect(history.ledger()?.run.status).toBe('completed');
    expect(history.ledger()?.agents.map(agent => agent.status)).toEqual(['completed', 'completed', 'completed']);
    const live = useSwarmStore.getState();
    expect(live.isRunning).toBe(false);
    expect(live.agents.map(agent => [agent.id, agent.name, agent.status]).sort()).toEqual([
      [a.id, '调研员 1', 'completed'], [b.id, '调研员 2', 'completed'], [done.id, '调研员 3', 'completed'],
    ].sort());
  } finally {
    await writer.dispose();
    await dispatcher.shutdown();
  }
});

it('finishes a committed handoff after a restart while an unrelated member still needs the lost lead', async () => {
  const { scope, a, b, c, d, done, team, previous, inference, execute, dispatcher, recover } = await crash('lead-wait-peer', { awaitsLead: true });
  const history = await openHistory(scope, [
    { id: a.id, status: 'completed' }, { id: b.id, status: 'running' }, { id: done.id, status: 'completed' },
    { id: c.id, status: 'pending' }, { id: d.id, status: 'pending' },
  ]);
  const writer = history.record();
  const { read, send } = fixture('lead-wait-peer');
  const working = deferred();
  inference.mockImplementation(async () => { await working.promise; return { type: 'text', content: result().output }; });
  const plans = await recover();
  await expect(team.markNodeTerminal(b, { ...result(), taskId: b.id, role: b.role })).rejects.toThrow(/owner|fenc|lease/i);
  previous.close();
  expect((await dispatcher.dispatch(plans))[0]).toMatchObject({ status: 'recovered' });
  await dispatcher.dispatch(plans);
  await vi.waitFor(() => expect(inference).toHaveBeenCalledTimes(1));
  expect(await send(c.id, 'start now')).toMatchObject({ delivered: false });
  working.resolve();
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('waiting'));
  await vi.waitFor(() => expect(teams.get(scope)).toBeUndefined());
  expect(execute.mock.calls.map(([input]) => input.context.agentId)).toEqual([b.id]);
  expect(inference).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(inference.mock.calls[0][0])).toContain('Trial sites excluded.');
  expect(repository.teamRecord.pending(scope, b.id).some(p => p.kind === 'submit')).toBe(false);
  const page = await read();
  expect(page.members?.map(member => [member.memberId, member.status, member.received])).toEqual([
    [a.id, 'completed', 1], [b.id, 'completed', 0], [done.id, 'completed', 0], [c.id, 'prepared', 0], [d.id, 'prepared', 0],
  ]);
  // The user cannot answer for the lost lead, so nothing may ask them to.
  expect([page.waiting, page.stall, page.stallBlockers]).toEqual([undefined, undefined, undefined]);
  expect(notificationService.getRecentNotifications()).toHaveLength(0);
  expect(db.prepare('SELECT event_type FROM durable_run_events WHERE run_id=? ORDER BY seq DESC LIMIT 1').pluck().get(scope.runId))
    .toBe('agent_team_requires_review');
  await writer.drain();
  expect(history.saved()?.run.status).toBe('cancelled');
  expect(Object.fromEntries(history.saved()?.agents.map(agent => [agent.agentId, agent.status]) ?? [])).toEqual({
    [a.id]: 'completed', [b.id]: 'completed', [done.id]: 'completed', [c.id]: 'cancelled', [d.id]: 'cancelled',
  });
  await writer.dispose();
  await dispatcher.shutdown();
  db.close();
  const again = restart(scope);
  expect((await again.dispatcher.dispatch(await again.recover(Date.now() + 240_000)))[0])
    .toMatchObject({ status: 'requires_review', reason: 'TEAM_RESUME_UNSAFE' });
  expect(execute).toHaveBeenCalledTimes(1);
  await again.dispatcher.shutdown();
});

it.each([
  { lead: 'expires later', status: 'recovered' }, { lead: 'stays alive elsewhere', status: 'requires_review' },
])('waits for the lead lease before judging a Team whose lead $lead', async ({ status }) => {
  const start = Date.now();
  const at = (seconds: number) => start + seconds * 1000;
  const owner = registry;
  const { scope, b, previous, execute, dispatcher, recover } = await crash('lead-lease', {
    beforeRestart: () => owner.heartbeatDurable(parentRunId, at(30)),
  });
  const history = await openHistory(scope, [{ id: b.id, status: 'running' }]);
  // The Team lease has run out. The lead lease lasts until 90 s.
  expect((await dispatcher.dispatch(await recover(at(70)), at(70)))[0]).toMatchObject({ status: 'observing', reason: 'TEAM_LEAD_NOT_CLAIMED' });
  expect((await repository.get(scope.runId))?.status).toBe('recovering');
  expect(history.saved()?.run.status).toBe('running');
  expect(execute).not.toHaveBeenCalled();
  expect(await recover(at(80))).toEqual([]);
  if (status === 'requires_review') await owner.heartbeatDurable(parentRunId, at(80));
  previous.close();
  expect((await dispatcher.dispatch(await recover(at(95)), at(95)))[0]).toMatchObject({ status });
  if (status === 'recovered') {
    await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('completed'));
    expect(execute.mock.calls.map(([input]) => input.context.agentId)).toEqual([b.id]);
  } else {
    expect(history.saved()?.run.status).toBe('cancelled');
    expect(execute).not.toHaveBeenCalled();
  }
  await dispatcher.shutdown();
});

it.each(['durable recovery is off', 'the session no longer matches'])('closes saved history when %s', async reason => {
  const { scope, a, b, done, previous, execute, dispatcher, recover } = await crash('closed');
  previous.close();
  const history = await openHistory(scope, [
    { id: a.id, status: 'completed' }, { id: b.id, status: 'running' }, { id: done.id, status: 'completed' },
  ]);
  const active = reason === 'the session no longer matches';
  await runSwarmTraceStartupRecovery(active);
  if (active) {
    expect(history.saved()?.run.status).toBe('running');
    vi.spyOn(getSessionManager(), 'getSession').mockResolvedValue({ workingDirectory: tmpdir(), modelConfig: model } as never);
    expect((await dispatcher.dispatch(await recover()))[0]).toMatchObject({ status: 'requires_review', reason: 'TEAM_RESUME_UNSAFE' });
  }
  expect(history.saved()?.run.status).toBe('cancelled');
  expect(history.saved()?.agents.find(agent => agent.agentId === b.id)?.status).toBe('cancelled');
  expect(execute).not.toHaveBeenCalled();
  await dispatcher.shutdown();
});

it.each(['input', 'assignment', 'handoff'])('rejects %s before creating a Team without an interactive recipient', async waitFor => {
  interactive = false;
  const { spawn, scope } = fixture('headless-' + waitFor);
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockResolvedValue(result());
  const response = await spawn([{ role: 'explore', task: request }, { role: 'plan', task: 'review', waitFor }]);
  expect(response).toMatchObject({ success: false, error: expect.stringContaining('TEAM_WAIT_REQUIRES_INTERACTIVE_UI') });
  expect(await repository.get(scope.runId)).toBeNull();
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(execute).not.toHaveBeenCalled();
});

it.each(['input', 'assignment', 'handoff'])('refuses to park a member on %s when its engine cannot read messages', async waitFor => {
  engines.set('plan', 'claude_code');
  const { spawn, scope } = fixture('external-' + waitFor);
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  const response = await spawn([{ role: 'explore', task: request }, { role: 'plan', task: 'review', waitFor }]);
  expect(response).toMatchObject({ success: false, error: expect.stringContaining('TEAM_WAIT_ENGINE_UNSUPPORTED') });
  expect(await repository.get(scope.runId)).toBeNull();
  expect(execute).not.toHaveBeenCalled();
});

it('does not report a revised scope as received by a member whose engine cannot read it', async () => {
  engines.set('plan', 'claude_code');
  const { spawn, scope, id, read } = fixture('external-revision');
  const drained: string[] = [];
  vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockImplementation(async ({ context }) => {
    for (const message of await context.messageDrain?.() ?? []) drained.push([context.agentId, message.payload].join(' '));
    await context.ackMessageDrain?.();
    return result();
  });
  const run = spawn([
    { role: 'explore', task: request, waitFor: 'assignment' },
    { role: 'plan', task: 'review', dependsOn: ['explore-0'], waitFor: 'handoff' },
  ]);
  await vi.waitFor(async () => expect((await read()).stall).toBeDefined());
  await redirect([id(0), id(1, 'plan')]);
  expect((await run).success).toBe(true);
  expect(drained).toEqual([id(0) + ' 只交附表']);
  expect((await read()).members).toMatchObject([
    { memberId: id(0), received: 1, applied: 1, revision: 1 }, { memberId: id(1, 'plan'), received: 0, applied: 0, revision: 0 },
  ]);
  expect((await repository.getLatest(scope.runId))?.state).toMatchObject({ mailbox: { pending: [] } });
});

/** The composer sends the picked members as structured ids. The text never decides who works. */
async function redirect(targetAgentIds?: string[], messageId = 'revision-1', text = '只交附表') {
  const runtime = new ConversationRuntime({
    sessionId, runId: parentRunId, messages: [], control: new ControlState(), turn: new TurnState(),
    onEvent() {},
  } as never);
  runtime.setModules({} as never, {} as never, {} as never, {} as never);
  await runtime.steer(text, messageId, undefined, { workbench: {
    runtimeInputMode: 'redirect', ...(targetAgentIds ? { routingMode: 'direct' as const, targetAgentIds } : {}),
  } });
}

it.each([
  { key: 'duplicate', name: '复核', labels: ['调研员 1（复核）', '调研员 2（复核）'] },
  { key: 'unnamed', name: undefined, labels: ['调研员 1', '调研员 2'] },
])('accepts lead redirect while parked, distinguishes private receipt and cancels through IPC ($key)', async ({ key, name, labels }) => {
  const { spawn, scope, id, read, send } = fixture('redirect-' + key);
  const calls: string[] = [];
  const next = deferred();
  const seen: string[] = [];
  vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockImplementation(async ({ context }) => {
    calls.push(String(context.agentId));
    await next.promise;
    seen.push(...(await context.messageDrain?.() ?? []).map(m => m.payload));
    await context.ackMessageDrain?.();
    return result();
  });
  const run = spawn([
    { role: 'explore', name, task: request, waitFor: 'assignment' },
    { role: 'explore', name, task: 'review', waitFor: 'input' },
  ]);
  await vi.waitFor(async () => expect((await read()).waiting).toBe('input'));
  expect(notificationService.getRecentNotifications()).toHaveLength(0);
  expect((await read()).stall).toBeUndefined();
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(await send(id(0), 'private-note')).toMatchObject({ delivered: true });
  expect((await read()).posts).toEqual([]);
  expect(calls).toEqual([]);
  await teams.reviseTeam('another-session', parentRunId, 'wrong-session', 'not for here');
  await teams.reviseTeam(sessionId, 'another-run', 'wrong-run', 'not for here');
  expect((await read()).posts).toEqual([]);
  await redirect([id(0)]);
  await redirect([id(0)]);
  await vi.waitFor(() => expect(calls).toEqual([id(0)]));
  const page = await read();
  expect(page.members).toMatchObject([
    { received: 2, applied: 0, revision: 1, status: 'dispatched' },
    { received: 3, applied: 0, revision: 1, status: 'prepared' },
  ]);
  expect(page.posts.filter(p => p.revision === 1).map(p => p.audience)).toEqual([[id(0)], [id(1)]]);
  expect(page.posts.filter(p => p.revision === 1).map(p => [p.kind, p.assignment])).toEqual([['assign', '只交附表'], ['revise', undefined]]);
  expect(JSON.stringify(page)).not.toContain('private-note');
  next.resolve();
  await vi.waitFor(async () => expect((await read()).members?.[0]).toMatchObject({ applied: 2, status: 'completed' }));
  expect(seen).toEqual(['private-note', '只交附表']);
  const timeline = useSwarmStore.getState().eventLog;
  const { JSDOM } = await vi.importActual<{ JSDOM: new () => { window: Window } }>('jsdom');
  const dom = new JSDOM();
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { act, createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { DiscussionStream } = await import('../../../src/renderer/components/features/swarm/DiscussionStream');
  const root = createRoot(document.body);
  await act(async () => root.render(createElement(DiscussionStream)));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="discussion-stream-toggle"]')?.click());
  expect(document.body.textContent).toContain('已按新范围开始处理');
  expect(document.body.textContent).toContain('已收到调整，尚未执行');
  const entries = Array.from(document.querySelectorAll('[data-context-kind="status"]'), el => [
    el.querySelector('span')?.textContent, el.lastElementChild?.textContent,
  ]);
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
  expect(timeline.filter(e => e.summary === '已收到调整，尚未执行').map(e => e.agentId)).toEqual([id(0), id(1)]);
  expect(timeline.filter(e => e.summary === '已按新范围开始处理').map(e => e.agentId)).toEqual([id(0)]);
  expect(notificationService.getRecentNotifications()).toHaveLength(0);
  expect(await handlers.get('swarm:cancel-run')?.({}, scope)).toBe(true);
  await run;
  expect((await repository.get(scope.runId))?.status).toBe('cancelled');
  expect(entries.join('')).not.toMatch(/private-note|只交附表|explore|swarm-agent/);
  expect(entries).toEqual([
    [labels[0] + ' 进展', '已收到调整，尚未执行'],
    [labels[1] + ' 进展', '已收到调整，尚未执行'],
    [labels[0] + ' 进展', '已按新范围开始处理'],
  ]);
  expect((await send(id(1), 'too late')).delivered).toBe(false);
  expect(calls).toEqual([id(0)]);
});

it('separates pending approval from one team stall and clears it on progress', async () => {
  const { spawn, scope, id, read } = fixture('stall');
  const calls: string[] = [];
  vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([{ isDestroyed: () => false, webContents: { send() {} } }] as never);
  vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockImplementation(async ({ context }) => {
    calls.push(String(context.agentId));
    return result();
  });
  const run = spawn([
    { role: 'coder', task: request, waitFor: 'assignment' },
    { role: 'explore', task: 'review', waitFor: 'assignment' },
  ]);
  const retract = vi.spyOn(notificationService, 'retractNeedsInput');
  const requestId = stableAgentTeamApprovalId(scope.runId);
  await vi.waitFor(() => expect(getSwarmLaunchApprovalGate().getRequest(requestId)?.status).toBe('pending'));
  expect(await read()).toMatchObject({ waiting: 'approval' });
  expect((await read()).stall).toBeUndefined();
  expect(notificationService.getRecentNotifications()).toHaveLength(0);
  expect(await handlers.get('swarm:approve-launch')?.({}, { ...scope, requestId })).toBe(true);
  const stall = { blocker: 'assignment', owner: parentRunId, taskId: id(0, 'coder') };
  await vi.waitFor(async () => expect((await read()).stall).toEqual(stall));
  expect((await read()).stall).toEqual(stall);
  expect((await read()).through).toBe(0);
  expect(notificationService.getRecentNotifications()).toMatchObject([{
    sessionId, title: '团队在等你重新分工', body: '请在主对话中用 @ 选中接手的成员并写明任务范围，让主理人向编程员 1派工，主理人向调研员 2派工。',
  }]);
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(calls).toEqual([]);
  // Nobody was named, so the same stall stands and nobody is reminded twice.
  await redirect();
  expect((await read()).members).toMatchObject([{ status: 'prepared', revision: 1 }, { status: 'prepared', revision: 1 }]);
  expect((await read()).stall).toEqual(stall);
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(calls).toEqual([]);
  expect(retract).not.toHaveBeenCalled();
  await redirect([id(0, 'coder'), id(1)], 'revision-2');
  await run;
  expect((await read()).stall).toBeUndefined();
  expect(retract).toHaveBeenCalledTimes(1);
  expect(notificationService.getRecentNotifications()).toHaveLength(1);
  expect(calls.sort()).toEqual([id(0, 'coder'), id(1)].sort());
});

it('runs real subagent loops only for the addressed handoff and applies busy input at the next inference', async () => {
  const { spawn, scope, read, send, id } = fixture('provider');
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  const requests: string[] = [];
  const busy = deferred();
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async messages => {
    requests.push(JSON.stringify(messages));
    if (requests.length === 2) await busy.promise;
    return { type: 'text', content: result().output };
  });
  const run = spawn([
    { role: 'explore', task: request, waitFor: 'input' },
    { role: 'explore', task: 'review-median', dependsOn: ['explore-0'], waitFor: 'handoff' },
    { role: 'explore', task: 'silent-observer', waitFor: 'observe' },
  ]);
  await vi.waitFor(async () => expect((await read()).waiting).toBe('input'));
  expect(requests).toHaveLength(0);
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(await send(id(0), 'read sources')).toMatchObject({ delivered: true });
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(getSpawnGuard().getReservedCount(scope)).toBe(1);
  expect(await send(id(1), 'check appendix')).toMatchObject({ delivered: true });
  expect(requests).toHaveLength(2);
  busy.resolve();
  await run;
  expect(requests).toHaveLength(3);
  expect(requests[0]).toContain('read sources');
  expect(requests[1]).toContain('Median visits: 7');
  expect(requests[2]).toContain('check appendix');
  expect(requests.join('')).not.toContain('silent-observer');
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
});

it('keeps an uncertain external write for human review without starting a model', async () => {
  const { scope, id } = fixture('write');
  const task = { id: id(0), role: 'coder', task: 'external change', tools: ['Write'], waitFor: 'assignment' as const };
  const team = await new AgentTeamDurableRuntime(kernel, registry).start({
    parentRunId, logicalOperationId: 'write', scope, tasks: [task], sideEffect: true, model,
    resume: { cwd: workspace, workspace, currentToolCallId: 'write' },
  });
  const approval = stableAgentTeamApprovalId(scope.runId);
  await team.markApprovalWaiting(approval);
  await team.resolveApproval(approval, 'approved');
  await team.revise?.('revision', 'revised', [task.id]);
  await team.markNodeDispatched(task);
  db.close();
  open('new-owner');
  const plans = (await registry.recoverDurable(Date.now() + 120_000)).filter(p => p.envelope.runId === scope.runId);
  expect(plans[0].requiresHumanConfirmation).toHaveLength(1);
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  const handler = createAgentTeamRecoveryHandler({ registry });
  expect(await handler.recover(plans[0], Date.now())).toMatchObject({ status: 'requires_review' });
  expect(execute).not.toHaveBeenCalled();
  expect((await repository.get(scope.runId))?.status).toBe('waiting');
});

it('keeps the lead steer receipt when the Team revision transaction fails', async () => {
  const { spawn, scope, read } = fixture('rollback');
  const run = spawn([{ role: 'explore', task: request, waitFor: 'assignment' }]);
  await vi.waitFor(async () => expect((await read()).stall).toBeDefined());
  db.exec("CREATE TRIGGER fail_revision BEFORE INSERT ON team_posts BEGIN SELECT RAISE(ABORT, 'revision failure'); END");
  await expect(redirect()).resolves.toBeUndefined();
  expect((await read()).posts).toEqual([]);
  db.exec('DROP TRIGGER fail_revision');
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
});

it.each(['assignment', 'handoff'])('reports both blockers once with %s first', async first => {
  const { spawn, scope, read, id } = fixture('mixed-' + first);
  const assignment = { role: 'explore', name: '数据核对', task: request, waitFor: 'assignment' };
  const handoff = { role: 'explore', name: '独立复核', task: 'review', waitFor: 'handoff' };
  const roster = first === 'assignment' ? [assignment, handoff] : [handoff, assignment];
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  const inference = vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({ type: 'text', content: result().output });
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  const retract = vi.spyOn(notificationService, 'retractNeedsInput');
  const run = spawn(roster);
  await vi.waitFor(async () => expect((await read()).stall).toBeDefined());
  const page = await read();
  expect((await repository.getLatest(scope.runId))?.state).toMatchObject({ pendingApprovalRefs: [{ status: 'approved' }] });
  expect((await read()).stall).toEqual(page.stall);
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  expect(execute).not.toHaveBeenCalled();
  expect(inference).not.toHaveBeenCalled();
  const notices = notificationService.getRecentNotifications();
  expect(notices).toHaveLength(1);
  await redirect([id(0), id(1)]);
  await run;
  expect(retract).toHaveBeenCalledTimes(1);
  expect(notificationService.getRecentNotifications()).toHaveLength(1);
  expect((await read()).stall).toBeUndefined();
  expect(notices[0].body).toContain('主理人向调研员 ' + (roster.indexOf(assignment) + 1) + '（数据核对）派工');
  expect(notices[0].body).toContain('主理人向调研员 ' + (roster.indexOf(handoff) + 1) + '（独立复核）交接');
  expect(notices[0].body).toContain('主对话');
  expect(page.stallBlockers).toEqual(roster.map((task, i) => ({ taskId: id(i), owner: parentRunId, blocker: task.waitFor })));
  expect((await read()).stallBlockers).toBeUndefined();
});

it.each([
  { target: 'member', success: false }, { target: 'member', success: true },
  { target: 'team', success: false }, { target: 'team', success: true },
])('retains partial output and usage on $target cancellation without handing off (late success $success)', async ({ target, success }) => {
  const { spawn, scope, id } = fixture('partial-cancel');
  const finish = deferred();
  const partial = { output: 'Median visits: 7', cost: 0.25, tokensUsed: 23, toolCallCount: 1, filesChanged: ['metrics.md'] };
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockImplementation(async () => {
    await finish.promise;
    return { ...result(), ...partial, success, error: success ? undefined : 'Task cancelled' };
  });
  const run = spawn([
    { role: 'explore', task: request },
    { role: 'explore', task: 'review', dependsOn: ['explore-0'], waitFor: 'handoff' },
  ]);
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  if (target === 'team') {
    expect(await handlers.get('swarm:cancel-run')?.({}, scope)).toBe(true);
    // The graph has recorded the cancellation before the member reports back.
    await vi.waitFor(async () => expect((await repository.getLatest(scope.runId))?.state)
      .toMatchObject({ graphCheckpoint: { scheduler: { cancelled: true } } }));
  } else {
    expect(teams.get(scope)?.abortTask(id(0))).toBe(true);
  }
  finish.resolve();
  const response = await run;
  expect(response.metadata).toMatchObject({ cost: partial.cost, tokensUsed: partial.tokensUsed });
  expect(response.output).toContain(partial.output);
  expect((await repository.getLatest(scope.runId))?.state).toMatchObject({
    taskGraph: expect.arrayContaining([expect.objectContaining({
      id: id(0), status: 'cancelled', result: expect.objectContaining({ ...partial, success: false, cancelled: true }),
    })]),
  });
  expect((await repository.get(scope.runId))?.status).toBe('cancelled');
  expect(execute).toHaveBeenCalledTimes(1);
});

it('skips the observer in a parked roster and never calls a model after Stop', async () => {
  const { spawn, scope, read } = fixture('observer-stop');
  const inference = vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({ type: 'text', content: result().output });
  const retract = vi.spyOn(notificationService, 'retractNeedsInput');
  const run = spawn([
    { role: 'reviewer', name: 'Review', task: request, waitFor: 'assignment' },
    { role: 'plan', task: 'observe', waitFor: 'observe' },
    { role: 'reviewer', name: 'Appendix', task: 'review', waitFor: 'handoff' },
  ]);
  await vi.waitFor(async () => expect((await read()).stallBlockers).toHaveLength(2));
  expect(notificationService.getRecentNotifications()).toMatchObject([{
    body: '请在主对话中用 @ 选中接手的成员并写明任务范围，让主理人向审阅员 1（Review）派工，主理人向审阅员 2（Appendix）交接。',
  }]);
  expect(inference).not.toHaveBeenCalled();
  expect(await handlers.get('swarm:cancel-run')?.({}, scope)).toBe(true);
  await run;
  expect(retract).toHaveBeenCalledTimes(1);
  expect((await read()).stallBlockers).toBeUndefined();
  expect(inference).not.toHaveBeenCalled();
});

/** The roster of the failed real run: one member works at once, two wait for the lead in different ways. */
async function roster(key: string) {
  const { stalled, ...team } = launchRoster(key, 'make-appendix');
  await stalled();
  expect(team.modelCalls()).toEqual({ 'check-data': 1, 'review-data': 1, 'watch-only': 0, 'make-appendix': 0, 'make-final': 0 });
  expect(team.reserved()).toBe(0);
  return team;
}

/** Launches the roster and keeps the model call of one member open until the test resolves `busy`. */
function launchRoster(key: string, hold: string) {
  const { spawn, scope, id, read, send } = fixture(key);
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  const tasks = ['check-data', 'review-data', 'watch-only', 'make-appendix', 'make-final'];
  const [appendix, final] = [id(3, 'reviewer'), id(4)];
  const busy = deferred();
  const requests: string[] = [];
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async messages => {
    const request = JSON.stringify(messages);
    requests.push(request);
    if (request.includes(hold)) await busy.promise;
    return { type: 'text', content: result().output };
  });
  const run = spawn([
    { role: 'explore', name: '核对数据', task: tasks[0] },
    { role: 'reviewer', name: '独立复核', task: tasks[1], waitFor: 'handoff', dependsOn: ['explore-0'] },
    { role: 'plan', name: '旁观记录', task: tasks[2], waitFor: 'observe' },
    { role: 'reviewer', name: '附表整理', task: tasks[3], waitFor: 'assignment' },
    { role: 'explore', name: '终稿整理', task: tasks[4], waitFor: 'handoff' },
  ]);
  const stalled = () => vi.waitFor(async () => expect((await read()).stallBlockers).toHaveLength(2), { timeout: 10_000 });
  const modelCalls = () => Object.fromEntries(tasks.map(task => [task, requests.filter(r => r.includes(task)).length]));
  const member = async (memberId: string) => (await read()).members?.find(m => m.memberId === memberId);
  const reserved = () => getSpawnGuard().getReservedCount(scope);
  /** What each request to one member really said, message by message. */
  const told = (task: string) => requests.filter(r => r.includes(task))
    .map(r => (JSON.parse(r) as { content: unknown }[]).map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
  return { scope, read, send, run, busy, requests, stalled, told, modelCalls, member, reserved, appendix, final };
}

const HOST_ASSIGNMENT = '[Team assignment from the host]: ';
const assignments = (request: string[]) => request.filter(m => m.includes(HOST_ASSIGNMENT));

it('starts only the member the redirect names and leaves the final copy waiting', async () => {
  const { scope, read, run, busy, modelCalls, member, reserved, appendix, final } = await roster('named');
  await redirect([appendix]);
  await vi.waitFor(() => expect(modelCalls()).toMatchObject({ 'make-appendix': 1 }), { timeout: 10_000 });
  expect(await member(appendix)).toMatchObject({ status: 'dispatched', revision: 1 });
  expect(await member(final)).toMatchObject({ status: 'prepared', revision: 1, applied: 0, assignable: true });
  expect(reserved()).toBe(1);
  const revised = (await read()).posts.filter(p => p.revision === 1);
  expect(revised.map(p => [p.kind, p.audience, p.assignment])).toEqual([
    ['assign', [appendix], '只交附表'], ['revise', [final], undefined],
  ]);
  busy.resolve();
  await vi.waitFor(async () => expect((await member(appendix))?.status).toBe('completed'), { timeout: 10_000 });
  // The team now waits for a decision about the final copy only.
  await vi.waitFor(async () => expect((await read()).stallBlockers).toEqual([{ taskId: final, owner: parentRunId, blocker: 'handoff' }]));
  expect(modelCalls()).toMatchObject({ 'make-appendix': 1, 'make-final': 0 });
  expect(reserved()).toBe(0);
  const timeline = useSwarmStore.getState().eventLog.filter(e => e.agentId === final).map(e => e.summary);
  expect(timeline).toContain('已收到调整，尚未执行');
  expect(timeline).not.toContain('已按新范围开始处理');
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
  expect(modelCalls()).toMatchObject({ 'make-final': 0 });
});

it.each(['make-appendix', 'make-final'])('tells the named member that the wait of %s is over and what the new scope is', async task => {
  const { scope, run, busy, told, member, appendix, final } = await roster('told-' + task);
  busy.resolve();
  const named = task === 'make-appendix' ? appendix : final;
  await redirect([named]);
  await vi.waitFor(async () => expect((await member(named))?.status).toBe('completed'), { timeout: 10_000 });
  const [request, ...more] = told(task);
  expect(more).toEqual([]);
  expect(assignments(request)).toHaveLength(1);
  const [assignment] = assignments(request);
  // The user keeps the first word. The host only adds that this is the turn the member was waiting for.
  expect(assignment.startsWith('[User message]: 只交附表\n\n' + HOST_ASSIGNMENT)).toBe(true);
  expect(assignment).toMatch(/This is the assignment or handoff you were told to wait for.*start now.*new scope/s);
  expect(assignments([...told('check-data'), ...told('review-data')].flat())).toEqual([]);
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
});

it('never tells a working member that a revision naming someone else is its assignment', async () => {
  const { run, scope, busy, told, member, modelCalls, appendix } = launchRoster('told-revision', 'check-data');
  await vi.waitFor(() => expect(modelCalls()).toMatchObject({ 'check-data': 1 }), { timeout: 10_000 });
  await redirect([appendix]);
  await vi.waitFor(async () => expect((await member(appendix))?.status).toBe('completed'), { timeout: 10_000 });
  busy.resolve();
  await vi.waitFor(() => expect(modelCalls()).toMatchObject({ 'check-data': 2 }), { timeout: 10_000 });
  expect(told('check-data')[1]).toContain('[User message]: 只交附表');
  expect(assignments(told('check-data').flat())).toEqual([]);
  expect(assignments(told('make-appendix').flat())).toHaveLength(1);
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
});

it('marks only the revision that named the member when it also received an earlier one', async () => {
  const { run, busy, told, member, appendix, final } = await roster('told-later');
  busy.resolve();
  await redirect([appendix]);
  await vi.waitFor(async () => expect((await member(appendix))?.status).toBe('completed'), { timeout: 10_000 });
  await redirect([final], 'revision-2', '协助整理附表');
  await run;
  const [request, ...more] = told('make-final');
  expect(more).toEqual([]);
  expect(request).toContain('[User message]: 只交附表');
  expect(assignments(request)).toEqual([expect.stringMatching(/^\[User message\]: 协助整理附表\n\n/)]);
});

it('tells a named member once when the host stops between the assignment and the wake', async () => {
  const { scope, run, busy, told, read, modelCalls, appendix } = await roster('told-crash');
  busy.resolve();
  const before = modelCalls();
  const commit = kernel.checkpoint.bind(kernel);
  // The assignment is committed, then the process is gone before anyone is woken.
  vi.spyOn(kernel, 'checkpoint').mockImplementation(async input => {
    const saved = await commit(input);
    if ((input.state as { revisions?: string[] } | undefined)?.revisions?.length) db.close();
    return saved;
  });
  await redirect([appendix]);
  await run.catch(() => undefined);
  teams.clear();
  expect(modelCalls()).toEqual(before);
  notificationService.clearRecentNotifications();
  const { dispatcher, recover } = restart(scope);
  const plans = await recover();
  expect((await dispatcher.dispatch(plans))[0]).toMatchObject({ status: 'recovered' });
  await dispatcher.dispatch(plans);
  // The final copy was not named, so the resumed team ends in review instead of starting it.
  await vi.waitFor(async () => expect((await read()).members?.find(m => m.memberId === appendix)?.status).toBe('completed'), { timeout: 10_000 });
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('waiting'), { timeout: 10_000 });
  expect(modelCalls()).toEqual({ ...before, 'make-appendix': 1 });
  expect(assignments(told('make-appendix')[0])).toEqual([expect.stringMatching(/^\[User message\]: 只交附表\n\n/)]);
  await dispatcher.shutdown();
});

it('assigns only the waiting member when a redirect also picks a finished one', async () => {
  const { scope, read, run, busy, modelCalls, member, appendix, final } = await roster('mixed');
  const finished = createScopedSwarmAgentId(scope, 'agent_explore_0');
  const before = modelCalls();
  busy.resolve();
  await redirect([appendix, finished]);
  await vi.waitFor(async () => expect((await member(appendix))?.status).toBe('completed'), { timeout: 10_000 });
  expect((await member(appendix))?.assigned).toBe(1);
  expect((await member(finished))?.assigned).toBeUndefined();
  expect((await member(final))?.assigned).toBeUndefined();
  expect((await read()).posts.filter(p => p.revision).map(p => [p.kind, p.taskId])).toEqual([['assign', appendix], ['revise', final]]);
  expect(modelCalls()).toEqual({ ...before, 'make-appendix': 1 });
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
});

it('hands the final copy a new assignment later and runs it once', async () => {
  const { read, run, busy, requests, modelCalls, member, appendix, final } = await roster('named-later');
  busy.resolve();
  await redirect([appendix]);
  await vi.waitFor(async () => expect((await member(appendix))?.status).toBe('completed'), { timeout: 10_000 });
  expect(modelCalls()).toMatchObject({ 'make-final': 0 });
  await redirect([final], 'revision-2', '协助整理附表');
  await redirect([final], 'revision-2', '协助整理附表');
  await run;
  expect(modelCalls()).toMatchObject({ 'make-appendix': 1, 'make-final': 1 });
  expect(requests.find(r => r.includes('make-final'))).toContain('协助整理附表');
  const page = await read();
  expect(page.posts.filter(p => p.revision === 2).map(p => [p.kind, p.audience, p.assignment]))
    .toEqual([['assign', [final], '协助整理附表']]);
  expect(await member(final)).toMatchObject({ status: 'completed', revision: 2 });
});

it.each([
  { pick: 'nobody', text: '只交附表' }, { pick: 'nobody', text: '@终稿整理 只交附表，附表整理马上开始' },
  { pick: 'an observer', text: '只交附表' }, { pick: 'a member of another run', text: '只交附表' },
  { pick: 'a member of another session', text: '只交附表' }, { pick: 'a finished member', text: '只交附表' },
])('starts nobody when a redirect picks $pick ($text)', async ({ pick, text }) => {
  const { scope, read, run, modelCalls, member, reserved, appendix, final } = await roster('unnamed-' + pick);
  const elsewhere = (patch: Partial<SwarmRunScope>) => createScopedSwarmAgentId({ ...scope, ...patch }, 'agent_reviewer_3');
  const picked: Record<string, string[] | undefined> = {
    nobody: undefined, 'an observer': [createScopedSwarmAgentId(scope, 'agent_plan_2')],
    'a member of another run': [elsewhere({ runId: 'team_other', treeId: 'team_other' })],
    'a member of another session': [elsewhere({ sessionId: 'other' })],
    'a finished member': [createScopedSwarmAgentId(scope, 'agent_explore_0')],
  };
  const before = modelCalls();
  const { stallBlockers } = await read();
  const retract = vi.spyOn(notificationService, 'retractNeedsInput');
  await redirect(picked[pick], 'revision-1', text);
  await redirect(picked[pick], 'revision-2', text);
  for (const memberId of [appendix, final]) {
    expect(await member(memberId)).toMatchObject({ status: 'prepared', revision: 2, applied: 0, assignable: true });
  }
  expect((await read()).stallBlockers).toEqual(stallBlockers);
  expect((await read()).posts.filter(p => p.revision).map(p => p.kind)).toEqual(['revise', 'revise', 'revise', 'revise']);
  expect(notificationService.getRecentNotifications()).toHaveLength(1);
  expect(retract).not.toHaveBeenCalled();
  expect(modelCalls()).toEqual(before);
  expect(reserved()).toBe(0);
  await handlers.get('swarm:cancel-run')?.({}, scope);
  await run;
  expect(modelCalls()).toEqual(before);
});

it('makes no exception for a team with a single waiting member', async () => {
  const { spawn, scope, id, read } = fixture('single');
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockResolvedValue(result());
  const run = spawn([{ role: 'explore', task: request, waitFor: 'assignment' }]);
  await vi.waitFor(async () => expect((await read()).stall).toBeDefined());
  await redirect();
  expect((await read()).stall).toMatchObject({ taskId: id(0) });
  expect(execute).not.toHaveBeenCalled();
  expect(getSpawnGuard().getReservedCount(scope)).toBe(0);
  await redirect([id(0)], 'revision-2');
  await run;
  expect(execute).toHaveBeenCalledTimes(1);
});

it('lets a redirect name a member who was waiting for private input', async () => {
  const { spawn, id, read } = fixture('named-input');
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockResolvedValue(result());
  const run = spawn([{ role: 'explore', task: request, waitFor: 'input' }]);
  await vi.waitFor(async () => expect((await read()).waiting).toBe('input'));
  await redirect();
  expect((await read()).waiting).toBe('input');
  expect(execute).not.toHaveBeenCalled();
  await redirect([id(0)], 'revision-2');
  await run;
  expect(execute).toHaveBeenCalledTimes(1);
});

it('resumes only the named member after a crash and leaves one that merely received the revision', async () => {
  const { scope, id, read } = fixture('named-crash');
  const appendix = { id: id(0), role: 'explore', task: request, tools: ['Read'], waitFor: 'assignment' as const };
  const final = { ...appendix, id: id(1), waitFor: 'handoff' as const };
  const team = await new AgentTeamDurableRuntime(kernel, registry).start({
    parentRunId, logicalOperationId: 'named-crash', scope, tasks: [appendix, final], sideEffect: false, model,
    resume: { cwd: workspace, workspace, currentToolCallId: 'named-crash' },
  });
  const approval = stableAgentTeamApprovalId(scope.runId);
  await team.markApprovalWaiting(approval);
  await team.resolveApproval(approval, 'approved');
  await team.revise?.('revision', '只交附表', [appendix.id]);
  await expect(team.markNodeDispatched(final)).rejects.toThrow('TEAM_INPUT_REQUIRED');
  db.close();
  notificationService.clearRecentNotifications();
  const { dispatcher, recover } = restart(scope);
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute').mockResolvedValue(result());
  const plans = await recover();
  expect((await dispatcher.dispatch(plans))[0]).toMatchObject({ status: 'recovered' });
  await dispatcher.dispatch(plans);
  await vi.waitFor(async () => expect((await repository.get(scope.runId))?.status).toBe('waiting'));
  expect(execute.mock.calls.map(([input]) => input.context.agentId)).toEqual([appendix.id]);
  expect((await read()).members).toMatchObject([{ status: 'completed' }, { status: 'prepared', revision: 1, applied: 0 }]);
  expect(notificationService.getRecentNotifications()).toHaveLength(0);
  await dispatcher.shutdown();
});

it('makes no further model call after Stop and keeps private notes out of the public record', async () => {
  const { scope, read, send, run, busy, modelCalls, member, appendix, final } = await roster('named-stop');
  expect(await send(final, 'private-note')).toMatchObject({ delivered: true });
  await redirect([appendix]);
  await vi.waitFor(() => expect(modelCalls()).toMatchObject({ 'make-appendix': 1 }), { timeout: 10_000 });
  expect(await handlers.get('swarm:cancel-run')?.({}, scope)).toBe(true);
  busy.resolve();
  await run;
  const stopped = modelCalls();
  expect(stopped).toMatchObject({ 'make-appendix': 1, 'make-final': 0 });
  await redirect([final], 'revision-2');
  expect((await send(final, 'too late')).delivered).toBe(false);
  expect(modelCalls()).toEqual(stopped);
  expect(await member(final)).toMatchObject({ status: 'cancelled', revision: 1 });
  const page = JSON.stringify(await read());
  expect(page).toContain('只交附表');
  expect(page).not.toContain('private-note');
});
