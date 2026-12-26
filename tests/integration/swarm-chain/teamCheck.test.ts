import { getPlanApprovalGate } from '../../../src/host/agent/planApproval';
import { getEventBus } from '../../../src/host/services/eventing/bus';
import { createSwarmTraceStorageId, type SwarmEvent } from '../../../src/shared/contract/swarm';
import { SwarmTraceWriter } from '../../../src/host/agent/swarmTraceWriter';
import { SwarmTraceRepository } from '../../../src/host/services/core/repositories/SwarmTraceRepository';
import { SwarmLedgerRepository } from '../../../src/host/services/core/repositories/SwarmLedgerRepository';
import { rebuildRunDetail } from '../../../src/host/services/core/swarmRollupProjection';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../src/host/app/applicationRunRegistry';
import { DurableRunReadService, projectDurableRunToSessionPayload } from '../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getLibraryService } from '../../../src/host/services/library/libraryService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { TeamRecipeRepository } from '../../../src/host/services/core/repositories/TeamRecipeRepository';
import { launchTeamRecipe } from '../../../src/host/services/team/teamRecipeLaunchService';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { getSubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import type { SubagentExecutorPort } from '../../../src/host/agent/subagentExecutorPort';
import type { AgentTeamCheckpointState } from '../../../src/host/agent/agentTeamDurableTypes';
import { AppWindow, onRendererPush, overrideBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { resetParallelAgentCoordinators } from '../../../src/host/agent/parallelAgentCoordinator';
import { stableAgentTeamRunId } from '../../../src/host/agent/agentTeamDurableAdapter';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

vi.unmock('better-sqlite3');
vi.unmock('electron');

const sessionId = 'check-session';
const topic = '请分工核对 metrics.md 和 rules.md，分别标注来源，独立复核后交一份中文简报。';
const launch = () => launchTeamRecipe({ sessionId, topic, recipeId: 'brief' });
const metrics = '访问次数中位数为 7，均值未知。';
const rules = '排除了试验站点。来源 rules.md';
const brief = metrics + '来源 metrics.md\n\n' + rules;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
let workspace: string;
let db: Database.Database;
let repo: DurableRunRepository;
let restore: () => void;
const messages: Message[] = [];
const members = [
  { roleId: 'explore', id: 'metrics', taskTemplate: 'write metrics.md' },
  { roleId: 'explore', id: 'rules', taskTemplate: 'write rules.md' },
  { roleId: 'reviewer', id: 'left', taskTemplate: 'check metrics', dependsOn: ['metrics'], checkSource: 'metrics.md' },
  { roleId: 'reviewer', id: 'right', taskTemplate: 'check rules', dependsOn: ['rules'], checkSource: 'rules.md' },
];

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'team-check-'));
  execFileSync('sh', ['-ec', String.raw`printf '%s\n' 'Median visits: 7. Mean unknown.' > "$workspace/metrics.md"
printf '%s\n' 'Trial sites excluded.' > "$workspace/rules.md"`], { env: { workspace } });
  db = new Database(join(workspace, 'team.sqlite'));
  applySchema(db, createLogger('TeamCheck'));
  repo = new DurableRunRepository(db);
  repo.migrate();
  vi.spyOn(getDatabase(), 'getDb').mockReturnValue(db);
  vi.spyOn(getDatabase(), 'getDurableRunRepository').mockReturnValue(repo);
  new TeamRecipeRepository(db).create({
    id: 'brief', name: 'brief', category: 'research', source: 'user', createdAt: 1, updatedAt: 1,
    description: 'brief', lead: { roleId: 'plan', briefTemplate: 'close {topic}' }, members,
  });
  vi.spyOn(getLibraryService(), 'libraryDir').mockReturnValue(join(workspace, 'library'));
  const sessions = getSessionManager();
  messages.length = 0;
  vi.spyOn(sessions, 'getSession').mockResolvedValue({ id: sessionId, workingDirectory: workspace, messages,
    modelConfig: { provider: 'mock', model: 'mock-model' } } as never);
  vi.spyOn(sessions, 'patchSessionMetadata').mockResolvedValue(true as never);
  vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined as never);
  vi.spyOn(sessions, 'addMessageToSession').mockImplementation(async (id, message) => {
    expect(id).toBe(sessionId);
    messages.push(message);
    return undefined as never;
  });
  resetApplicationRunRegistryForTests();
  getApplicationRunRegistry().configureDurableKernel(new DurableRunKernel({
    stores: repo, ownerId: 'host', processInstanceId: 'local', leaseDurationMs: 60_000,
  }));
  restore = overrideBrowserWindowInteractionProbe(() => false);
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
});

afterEach(() => {
  restore();
  resetParallelAgentCoordinators();
  resetSwarmServices();
  resetApplicationRunRegistryForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  db.close();
  rmSync(workspace, { recursive: true, force: true });
});

async function run(mode = 'pass', rejectedReplies = 0) {
  const visible: AgentEvent[] = [];
  const stopWatching = onRendererPush((channel, data) => {
    if (channel === IPC_CHANNELS.AGENT_EVENT) visible.push(data as AgentEvent);
  });
  const rejected: string[] = [];
  if (rejectedReplies) {
    // Fail before anything is stored. The user's own message still goes through.
    vi.mocked(getSessionManager().addMessageToSession).mockImplementation(async (_id, message) => {
      if (message.role === 'assistant' && rejected.length < rejectedReplies) {
        rejected.push(message.content);
        throw new Error('synthetic insert failure');
      }
      messages.push(message);
    });
  }
  const calls: string[] = [];
  const tools: string[][] = [];
  const events: SwarmEvent[] = [];
  const unsubscribe = getEventBus().subscribe<SwarmEvent>('swarm', event => {
    events.push(event.data);
  });
  const trace = new SwarmTraceRepository(db);
  const ledger = new SwarmLedgerRepository(db);
  const writer = new SwarmTraceWriter(trace, { appendLedger: entry => ledger.append(entry) });
  writer.install();
  const reads: string[] = [];
  let standby = false;
  let attemptedWrite = false;
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  const archive = vi.spyOn(getLibraryService(), 'archiveText');
  if (mode === 'changed') {
    const original = getLibraryService().archiveText.bind(getLibraryService());
    archive.mockImplementationOnce(args => {
      const file = original(args);
      writeFileSync(file.pathOrUri, 'changed');
      return file;
    });
  }
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages, definitions) => {
    const prompt = messages.map(m => String(m.content)).join('\n');
    let content: string;
    if (mode === 'pass' && prompt.includes('write ') && definitions.some(t => t.name === 'Read')) {
      const file = prompt.includes('write metrics.md') ? 'metrics.md' : 'rules.md';
      if (!messages.some(m => m.toolCalls?.length)) {
        return { type: 'tool_use', usage: { inputTokens: 100, outputTokens: 10 }, toolCalls: [{ id: 'read-' + file + calls.length, name: 'Read', arguments: { file_path: join(workspace, file) } }] };
      }
      reads.push(prompt);
    }
    if (prompt.includes('To publish this exact brief')) {
      calls.push('lead');
      content = mode === 'silent' ? '' : digest(brief);
    } else if (prompt.includes('echoing these fields')) {
      tools.push(definitions.map(t => t.name));
      const binding = JSON.parse(prompt.match(/echoing these fields: (\{.*?\})\./)![1]);
      const source = binding.source;
      if (mode === 'write' && !attemptedWrite) {
        attemptedWrite = true;
        return { type: 'tool_use', toolCalls: [{ id: 'write', name: 'Write',
          arguments: { file_path: join(workspace, source), content: 'bad' } }] };
      }
      calls.push('review ' + source);
      const left = source === 'metrics.md';
      const passed = !left || (binding.revision !== digest(metrics) && mode !== 'twice');
      if (left && mode === 'late' && passed) binding.revision = digest(metrics);
      if (left && mode === 'self') binding.reviewerId = binding.authorId;
      const evidence = left && mode === 'missing' ? '' : passed ? '来源 ' + source : '缺少 metrics.md 出处';
      content = left && ['chat', 'write'].includes(mode) ? '已通过' : JSON.stringify({ ...binding, passed, evidence });
    } else if (prompt.includes('write metrics.md')) {
      if (mode === 'revision-failed' && calls.includes('metrics')) throw new Error('synthetic revision failure');
      if (mode === 'revision-stopped' && calls.includes('metrics')) await getApplicationRunRegistry().getBySessionId(sessionId)?.cancel();
      content = calls.includes('metrics') ? metrics + '来源 metrics.md' : metrics;
      calls.push('metrics');
      if (mode === 'stop') await getApplicationRunRegistry().getBySessionId(sessionId)?.cancel();
      if (mode === 'partial') content = '';
      if (mode === 'standby') {
        const scope = execute.mock.calls[0][0].context.swarmRunScope!;
        const state = (await repo.getLatest(scope.runId))?.state as AgentTeamCheckpointState;
        const reviewer = state.taskGraph[2];
        const approval = await getPlanApprovalGate().submitForApproval({
          scope, agentId: reviewer.id, agentName: reviewer.role, coordinatorId: scope.runId,
          plan: 'check source', risk: { level: 'low', reasons: [] },
        });
        standby = approval.approved && reviewer.status === 'prepared'
          && state.pendingApprovalRefs[0].status === 'approved' && !archive.mock.calls.length;
        content = '';
      }
    } else {
      calls.push('rules');
      content = rules;
    }
    return { type: 'text', content,
      usage: { inputTokens: (mode === 'budget' && content === metrics) || (mode === 'lead-budget' && content === digest(brief)) ? 100_000_000 : 100, outputTokens: 10 } };
  });
  expect(await launch()).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(visible.at(-1)?.type).toBe('agent_complete'), { timeout: 15000 });
  if (!rejectedReplies) expect(messages).toHaveLength(2);
  unsubscribe();
  stopWatching();
  await writer.dispose();
  if (mode === 'write') expect(attemptedWrite).toBe(true);
  if (mode === 'standby') expect(standby).toBe(true);
  const parent = execute.mock.calls[0][0].context.runId!;
  const runId = stableAgentTeamRunId(parent, parent + '-team-recipe');
  const state = (await repo.getLatest(runId))?.state as AgentTeamCheckpointState;
  const posts = repo.teamRecord.read(state.scope).posts;
  const status = (await repo.get(runId))?.status;
  if (!rejectedReplies) expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
  expect(messages[0].content).toBe(topic);
  expect(readFileSync(join(workspace, 'metrics.md'), 'utf8')).toBe('Median visits: 7. Mean unknown.\n');
  expect(readFileSync(join(workspace, 'rules.md'), 'utf8')).toBe('Trial sites excluded.\n');
  const final = events.find(e => e.type === 'swarm:completed')?.data.result;
  if (!mode.includes('stop')) expect(final?.success).toBe(mode === 'pass');
  const traceId = createSwarmTraceStorageId(state.scope);
  // One member as the panel saw it live, then as the table and the ledger replay it.
  const member = (index: number) => {
    const { id } = state.taskGraph[index];
    const live = events.flatMap(e => e.data.agentState?.id === id ? [e.data.agentState.status] : []);
    return { live: live.filter((status, i) => status !== live[i - 1]), stored: [trace.getRunDetail(traceId), rebuildRunDetail(ledger.getByRun(traceId))]
      .map(run => run?.agents.find(a => a.agentId === id)?.status) };
  };
  // What reopening the conversation reports, read back from the same durable rows.
  const reopen = async () => projectDurableRunToSessionPayload(await new DurableRunReadService(
    resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), repo,
  ).readSessionReplay(sessionId, () => ({})));
  return { member, reopen, reads, final, state, calls, status, tools, posts, archive, execute, visible, rejected,
    parentStatus: (await repo.get(parent))?.status, reply: messages[1]?.content };
}

it('returns just the missing source and delivers the exact checked v2 once', async () => {
  const { reads, final, calls, tools, status, posts, state, execute, archive, reply } = await run();
  expect(calls.sort()).toEqual(['lead', 'metrics', 'metrics', 'review metrics.md', 'review metrics.md', 'review rules.md', 'rules']);
  expect(tools).toEqual([[], [], []]);
  expect(reads.join(' ')).toContain('Median visits: 7. Mean unknown.');
  expect(reads.join(' ')).toContain('Trial sites excluded.');
  expect(final?.verification?.passed).toBe(true);
  const cost = state.taskGraph.reduce((sum, n) => sum + (n.result?.cost ?? 0), 0);
  expect(cost).toBeGreaterThan(0);
  const actual = await Promise.all(execute.mock.results.map(r => r.value));
  expect(cost).toBeCloseTo(actual.reduce((sum, r) => sum + r.cost, 0), 8);
  expect(execute.mock.calls.map(([req]) => req.context.agentId).filter(id => id === state.taskGraph[0].id)).toHaveLength(2);
  expect(final?.aggregation?.totalCost).toBeCloseTo(cost, 8);
  expect(state.taskGraph[0].result?.cost).toBeCloseTo(2 * state.taskGraph[1].result!.cost!, 8);
  expect(status).toBe('completed');
  expect(execute.mock.calls[0][0].config.availableTools).toEqual(['Read']);
  const [author, , reviewer] = state.taskGraph;
  expect(reviewer.definition?.previous?.receipt).toMatchObject({
    revision: digest(metrics), evidence: '缺少 metrics.md 出处', passed: false, authorId: author.id, reviewerId: reviewer.id,
  });
  expect(reviewer.result?.receipt).toMatchObject({ revision: digest(metrics + '来源 metrics.md'), passed: true });
  expect(posts.filter(p => p.taskId === author.id).map(p => p.kind)).toEqual(['assign', 'submit', 'return', 'assign', 'submit', 'accept']);
  expect(JSON.stringify(posts)).not.toContain('缺少');
  expect(reply).toBe(brief);
  console.info('checked brief', JSON.stringify({ calls, cost, messages: messages.length, final: messages.filter(m => m.role === 'assistant').length,
    evidence: reviewer.result?.receipt?.evidence, revision: reviewer.result?.receipt?.revision, brief }));
  expect(archive).toHaveBeenCalledTimes(1);
  expect(readFileSync(archive.mock.results[0].value.pathOrUri, 'utf8')).toBe(brief);
});

it('rejects delayed v1 approval after v2', async () => {
  const { state, status, archive } = await run('late');
  expect(state.taskGraph[2].result?.error).toBe('TEAM_CHECK_MISSING');
  expect(status).toBe('waiting');
  expect(archive).not.toHaveBeenCalled();
});

it.each(['self', 'missing', 'chat', 'standby', 'write', 'budget', 'partial', 'twice', 'stop', 'silent', 'changed'])('does not release on %s', async mode => {
  const { reopen, state, status, calls, archive, reply } = await run(mode);
  expect(status).toBe(mode === 'stop' ? 'cancelled' : 'waiting');
  // The paused checkpoint stays for review, but nothing is running any more.
  expect(await reopen()).toEqual({ status: mode === 'stop' ? 'interrupted' : 'error' });
  expect(reply).not.toBe(brief);
  if (mode !== 'changed') expect(archive).not.toHaveBeenCalled();
  if (mode === 'budget') {
    expect(calls.filter(c => c === 'metrics')).toHaveLength(1);
    expect(reply).toMatch(/费用上限|cost limit/);
    expect(reply).toContain('metrics.md');
    expect(reply).toContain(rules);
    expect(reply).toMatch(/调整要求|revise the requirements/);
  }
  if (mode === 'twice') {
    expect(calls.filter(c => c === 'metrics')).toHaveLength(2);
    expect(state.taskGraph[2].result?.error).toBe('TEAM_CHECK_ROUNDS');
    expect(reply).toContain(rules);
    expect(reply).toMatch(/暂停|Paused/);
  }
  if (mode === 'silent') {
    expect(reply).toMatch(/主理人|lead/);
    expect(calls.filter(c => c === 'rules')).toHaveLength(1);
  }
});

it.each(['lead-budget', 'revision-failed'])('keeps drafts and states what remains on %s', async mode => {
  const { calls, state, status, archive, reply, execute } = await run(mode);
  expect(status).toBe('waiting');
  expect(archive).not.toHaveBeenCalled();
  expect(reply).toContain(rules);
  expect(calls.filter(c => c === 'rules')).toHaveLength(1);
  if (mode === 'lead-budget') {
    expect(state.taskGraph.slice(2, 4).map(n => n.result?.receipt?.passed)).toEqual([true, true]);
    expect(state.taskGraph[4].result?.error).toBe('TEAM_CHECK_BUDGET');
    expect(reply).toContain(metrics + '来源 metrics.md');
    expect(reply).toMatch(/费用上限|cost limit/);
    expect(reply).toMatch(/主理人确认|lead confirmation/i);
    expect(reply).toMatch(/调整要求|revise the requirements/);
    expect(execute).toHaveBeenCalledTimes(7);
  } else {
    expect(reply).toContain(metrics);
    expect(reply).toContain('metrics.md');
    expect(calls).not.toContain('lead');
  }
});

it.each([
  ['pass', 'completed', 'completed', 'completed'],
  ['twice', 'completed', 'failed', 'failed'],
  ['revision-failed', 'failed', 'blocked', 'failed'],
  ['revision-stopped', 'cancelled', 'cancelled', 'failed'],
])('ends the returned author and its reviewer once, with the real outcome, on %s', async (mode, author, reviewer, shownReviewer) => {
  const { state, member, execute } = await run(mode);
  expect([state.taskGraph[0].status, state.taskGraph[2].status]).toEqual([author, reviewer]);
  const shownAuthor = author === 'completed' ? 'completed' : 'failed';
  expect(member(0)).toEqual({ live: ['pending', 'running', 'ready', 'running', ...(author === 'completed' ? ['ready'] : []), shownAuthor], stored: [shownAuthor, shownAuthor] });
  expect(member(2)).toEqual({ live: ['pending', 'running', shownReviewer], stored: [shownReviewer, shownReviewer] });
  // The other author is settled by its own reviewer and never called back.
  expect(member(1)).toEqual({ live: ['pending', 'running', 'ready', 'completed'], stored: ['completed', 'completed'] });
  expect(execute.mock.calls.filter(([req]) => req.context.agentId === state.taskGraph[1].id)).toHaveLength(1);
});

it.each([
  ['stays unwritable', Infinity],
  ['accepts the next write', 1],
])('shows the missing conclusion without claiming completion when the conversation %s', async (_name, rejections) => {
  const { visible, rejected, parentStatus, calls, archive, final, execute } = await run('pass', rejections);
  // Both latest checks passed and the file opens. Only the conclusion is missing.
  expect(final?.verification?.passed).toBe(true);
  expect(readFileSync(archive.mock.results[0].value.pathOrUri, 'utf8')).toBe(brief);
  expect(rejected.filter(text => text === brief)).toHaveLength(1);
  const shown = visible.filter(e => e.type === 'error' || (e.type === 'message' && (e.data as Message).role === 'assistant'));
  expect(shown).toEqual([expect.objectContaining({ type: 'error', sessionId, data: expect.objectContaining({ code: 'TEAM_BRIEF_UNSAVED' }) })]);
  expect(parentStatus).toBe('failed');
  const statuses = vi.mocked(getSessionManager().updateSession).mock.calls.map(([, update]) => update.status);
  expect(statuses).toEqual(['running', 'error']);
  // The failure card is what a reload finds, never the conclusion.
  expect(messages.slice(1).map(m => [m.content, m.metadata?.agentError?.category]))
    .toEqual(rejections === 1 ? [['', 'team_brief_unsaved']] : []);
  // One correction of metrics.md, one of everything else, and one archived file.
  expect(calls.sort()).toEqual(['lead', 'metrics', 'metrics', 'review metrics.md', 'review metrics.md', 'review rules.md', 'rules']);
  expect(execute).toHaveBeenCalledTimes(7);
  expect(archive).toHaveBeenCalledTimes(1);
});

it.each(['twice', 'budget', 'revision-failed', 'partial'])('keeps the drafts readable and marked undelivered when the %s notice is rejected', async mode => {
  const { visible, rejected, parentStatus, archive, calls } = await run(mode, Infinity);
  expect(rejected[0]).toMatch(/暂停|Paused/);
  expect(visible.filter(e => e.type === 'error').map(e => e.data)).toEqual([expect.objectContaining({ code: 'TEAM_NOTICE_ARCHIVED' })]);
  expect(parentStatus).toBe('failed');
  // One file holding the whole notice: why it paused, what is pending, the choices and the drafts.
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archive.mock.calls[0][0].title).toMatch(/^(未交付|Not delivered) · /);
  const kept = readFileSync(archive.mock.results[0].value.pathOrUri, 'utf8');
  expect(kept).toBe(rejected[0]);
  expect(kept).toContain(rules);
  if (mode !== 'partial') expect(kept).toContain(metrics);
  expect(calls).not.toContain('lead');
});

it('does not point to a saved copy when the drafts cannot be stored either', async () => {
  vi.mocked(getLibraryService().libraryDir).mockImplementation(() => { throw new Error('synthetic disk failure'); });
  const { visible, parentStatus } = await run('twice', Infinity);
  expect(visible.filter(e => e.type === 'error').map(e => e.data)).toEqual([expect.objectContaining({ code: 'TEAM_NOTICE_UNSAVED' })]);
  expect(parentStatus).toBe('failed');
});

import { registerTeamHandlers } from '../../../src/host/ipc/team.ipc';
import { getSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { getTeammateService } from '../../../src/host/agent/teammate/teammateService';
import { registerSwarmServices, resetSwarmServices } from '../../../src/host/agent/swarmServices';
import { registerSwarmHandlers, sendSwarmUserMessage } from '../../../src/host/ipc/swarm.ipc';
import { handlers } from '../../../src/host/platform/ipcRegistry';
import { getSwarmLaunchApprovalGate } from '../../../src/host/agent/swarmLaunchApproval';
import { getParallelAgentCoordinatorRegistry } from '../../../src/host/agent/parallelAgentCoordinator';
import { TEAM_CHECK_MEMBER_USD } from '../../../src/shared/constants/teamCheck';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';

const division = { goal: topic, lines: [0, 1], review: true, saveBrief: true };

it('rejects named sources without a session folder before approval or dispatch', async () => {
  vi.mocked(getSessionManager().getSession).mockResolvedValueOnce({ id: sessionId, messages } as never);
  const approval = vi.spyOn(getSwarmLaunchApprovalGate(), 'requestApproval');
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  expect(await launchTeamRecipe({ sessionId, plan: division })).toMatchObject({
    ok: false, error: 'TEAM_SOURCE_FOLDER_REQUIRED',
  });
  expect(approval).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(messages).toHaveLength(0);
});

it('rejects untrusted edits before starting a run', async () => {
  for (const edit of [{ review: false }, { lines: [0, 0] }, { lines: [0, 1, 2] }, { tools: ['Write'] },
    { maxBudget: 20 }, { maxParallelTasks: 20 }, { path: '../outside.md' }, { saveBrief: 'yes' }]) {
    expect(await launchTeamRecipe({ sessionId, plan: { ...division, ...edit } })).toMatchObject({ ok: false });
  }
  expect(messages).toHaveLength(0);
});

it.each(['approve', 'trim', 'chat', 'return-both', 'return-second', 'overspend', 'attempt-write', 'reject', 'cancel', 'revise', 'stop-one', 'stop-all'])('launches one division through the host gate: %s', async mode => {
  restore();
  restore = overrideBrowserWindowInteractionProbe(() => true);
  vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([{ isDestroyed: () => false, webContents: { send() {} } }] as never);
  const gate = getSwarmLaunchApprovalGate();
  const approval = vi.spyOn(gate, 'requestApproval');
  const execute = vi.spyOn(getSubagentExecutor() as SubagentExecutorPort, 'execute');
  const archive = vi.spyOn(getLibraryService(), 'archiveText');
  const trimmed = mode === 'trim';
  const plan = { ...division, lines: trimmed ? [1] : [0, 1], saveBrief: mode !== 'chat' };
  const expected = trimmed ? rules : brief;
  const held = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const trace = new SwarmTraceRepository(db);
  const writer = new SwarmTraceWriter(trace);
  writer.install();
  let returned = false;
  let attempted = false;
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (input, tools) => {
    const prompt = input.map(m => String(m.content)).join('\n');
    prompts.push(prompt);
    let content: string;
    if (tools.some(t => t.name === 'Read')) {
      const file = prompt.includes('label metrics.md') ? 'metrics.md' : 'rules.md';
      if (mode === 'attempt-write' && !attempted) {
        attempted = true;
        return { type: 'tool_use', toolCalls: [{ id: 'forbidden', name: 'Write',
          arguments: { file_path: join(workspace, 'rules.md'), content: 'bad' } }] };
      }
      if (!input.some(m => m.toolCalls?.length)) {
        if (['revise', 'stop-one', 'stop-all'].includes(mode)) await held.promise;
        return { type: 'tool_use', usage: { inputTokens: 100, outputTokens: 10 },
          toolCalls: [{ id: 'read-' + file, name: 'Read', arguments: { file_path: join(workspace, file) } }] };
      }
      content = mode === 'return-both' && !returned ? 'draft ' + file : file === 'metrics.md' ? metrics + '来源 metrics.md'
        : mode === 'return-second' && !returned ? 'missing citation' : rules;
    } else if (prompt.includes('To publish this exact brief')) content = digest(expected);
    else {
      const bindings = JSON.parse(prompt.match(/echoing these (?:bindings|fields): (.+?)\. (?:For|Add)/)![1]);
      const both = mode === 'return-both' && !returned;
      const answer = (binding: { source: string }) => {
        if (both || (mode === 'return-second' && binding.source === 'rules.md' && !returned)) {
          returned = true;
          return { ...binding, passed: false, evidence: 'missing citation for ' + binding.source };
        }
        return { ...binding, passed: true, evidence: '来源 ' + binding.source };
      };
      content = JSON.stringify(Array.isArray(bindings) ? bindings.map(answer) : answer(bindings));
    }
    return { type: 'text', content, usage: { inputTokens: mode === 'overspend' ? 100_000_000 : 100, outputTokens: 10 } };
  });
  registerSwarmServices({
    parallelCoordinators: getParallelAgentCoordinatorRegistry(), spawnGuard: getSpawnGuard(), launchApproval: gate,
    planApproval: getPlanApprovalGate(), teammateService: getTeammateService(),
    swarmTraceRepo: trace, agentHistory: { async persistAgentRun() {}, async getRecentAgentHistory() { return []; } },
  });
  registerSwarmHandlers(() => null);
  const actions = registerTeamHandlers.routes.actions;
  expect(await actions.launchDivision(undefined, { sessionId, plan })).toMatchObject({ data: { ok: true } });
  await vi.waitFor(() => expect(approval).toHaveBeenCalledTimes(1), { timeout: 10000 });
  const { scope, tasks } = approval.mock.calls[0][0];
  expect(tasks.map(t => t.role)).toEqual([...plan.lines.map(() => 'explore'), 'reviewer', 'plan']);
  expect(tasks.map(t => t.writeAccess)).toEqual([...plan.lines.map(() => false), false, plan.saveBrief]);
  expect(tasks.map(t => t.tools)).toEqual([...plan.lines.map(() => ['Read']), [], []]);
  if (plan.saveBrief) {
    await vi.waitFor(() => expect(gate.getPendingRequests(scope)).toHaveLength(1), { timeout: 10000 });
    expect(execute).not.toHaveBeenCalled();
    const [pending] = gate.getPendingRequests(scope);
    expect(pending.agentCount).toBe(tasks.length);
    if (mode === 'reject') gate.reject(pending.id, 'decline', scope);
    else if (mode === 'cancel') gate.cancelRun(scope, 'parent-cancel');
    else gate.approve(pending.id, undefined, scope);
  }
  if (['revise', 'stop-one', 'stop-all'].includes(mode)) {
    try {
      await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 10000 });
      if (mode === 'revise') {
        const send = (i: number) => sendSwarmUserMessage({ ...scope, agentId: tasks[i].id, message: 'private detail' });
        expect(await send(2)).toMatchObject({ delivered: false });
        expect(await send(0)).toMatchObject({ delivered: true });
        expect(await actions.reviseDivision(undefined, { ...scope, body: 'scope update' })).toMatchObject({ data: true });
      } else if (mode === 'stop-all') expect(await handlers.get('swarm:cancel-run')?.({}, scope)).toBe(true);
      else expect(await handlers.get('swarm:cancel-agent')?.({}, { ...scope, agentId: tasks[0].id })).toBe(true);
    } finally { held.resolve(); }
  }
  await vi.waitFor(() => expect(messages.at(-1)?.role).toBe('assistant'), { timeout: 10000 });
  const state = (await repo.getLatest(scope.runId))?.state as AgentTeamCheckpointState;
  await writer.dispose();
  const reopened = new DurableRunRepository(db).teamRecord.read(scope);
  const posts = reopened.posts;
  expect(reopened.members?.map(m => m.memberId)).toEqual(tasks.map(t => t.id));
  expect(reopened.members?.map(m => m.divisionDuty)).toEqual([...plan.lines.map(() => 'author'), 'review', 'lead']);
  expect(state.taskGraph.map(n => n.permissionProfile)).toEqual(tasks.map(t => t.writeAccess ? 'write' : 'readonly'));
  expect(state.taskGraph.every(n => n.tools.every(tool => tool === 'Read'))).toBe(true);
  const ids = execute.mock.calls.map(([request]) => request.context.agentId);
  console.info('division evidence', JSON.stringify({ mode, roles: tasks.map(t => t.role), writes: tasks.map(t => t.writeAccess),
    dispatched: ids.map(id => tasks.findIndex(t => t.id === id)), statuses: state.taskGraph.map(n => n.status),
    receipts: posts.map(p => p.kind), files: archive.mock.calls.length }));
  expect(approval).toHaveBeenCalledTimes(1);
  expect(gate.getPendingRequests(scope)).toHaveLength(0);
  expect(getSessionManager().patchSessionMetadata).not.toHaveBeenCalled();
  if (mode === 'reject' || mode === 'cancel') {
    expect(ids).toHaveLength(0);
    expect(archive).not.toHaveBeenCalled();
    return;
  }
  if (mode === 'overspend') {
    expect(archive).not.toHaveBeenCalled();
    expect(ids).not.toContain(tasks.at(-1)?.id);
    expect(state.taskGraph.some(n => n.result?.error === 'TEAM_CHECK_BUDGET')).toBe(true);
    return;
  }
  if (mode === 'attempt-write') {
    expect(attempted).toBe(true);
    expect(readFileSync(join(workspace, 'rules.md'), 'utf8')).toBe('Trial sites excluded.\n');
    expect(state.taskGraph.every(n => !n.tools.includes('Write'))).toBe(true);
    return;
  }
  if (mode.startsWith('stop')) {
    expect(state.taskGraph[0].status).toBe('cancelled');
    expect(state.taskGraph[1].status).toBe(mode === 'stop-one' ? 'completed' : 'cancelled');
    expect(archive).not.toHaveBeenCalled();
    return;
  }
  if (mode === 'revise') {
    expect(prompts.filter(p => p.includes('private detail'))).toHaveLength(1);
    expect(prompts.filter(p => p.includes('scope update'))).toHaveLength(2);
    expect(JSON.stringify(posts)).not.toContain('private detail');
    expect(posts.filter(p => p.revision)).toHaveLength(2);
  }
  if (mode === 'return-second') {
    expect(ids.slice(2)).toEqual([tasks[2].id, tasks[1].id, tasks[2].id, tasks[3].id]);
    expect(posts.filter(p => p.kind === 'return').map(p => p.taskId)).toEqual([tasks[1].id]);
  }
  if (mode === 'return-both') {
    expect(ids.slice(2)).toEqual([tasks[2].id, tasks[0].id, tasks[1].id, tasks[2].id, tasks[3].id]);
    expect(posts.filter(p => p.kind === 'return').map(p => p.taskId)).toEqual([tasks[0].id, tasks[1].id]);
  } else if (mode !== 'return-second') expect(ids.sort()).toEqual(tasks.map(t => t.id).sort());
  expect([...new Set(ids)].sort()).toEqual(tasks.map(t => t.id).sort());
  if (mode === 'approve' || mode === 'trim') {
    const storage = createSwarmTraceStorageId(scope);
    const detail = trace.getRunDetail(storage)!;
    const { teamProgress } = await import('../../../src/renderer/utils/teamProgress');
    const { languages } = await import('../../../src/renderer/i18n');
    const { buildAgentRows } = await import('../../../src/renderer/utils/agentRows');
    const rows = buildAgentRows({ tasks: [], nodes: [], members: detail.agents.map(record => ({
      key: record.agentId, name: record.name, roleId: record.role, status: 'completed', isLead: false, record,
    })) });
    for (const lang of ['zh', 'en'] as const) {
      const progress = teamProgress(rows, storage, posts, languages[lang], reopened.members);
      const names = tasks.map(t => progress.names.get(t.id));
      console.info('reopened identities', lang, JSON.stringify(names), progress.summary);
      expect(names).toEqual(lang === 'zh'
        ? [...(trimmed ? ['调研员 1'] : ['调研员 1', '调研员 2']), '审阅员 ' + (tasks.length - 1), '主理人']
        : [...(trimmed ? ['Researcher 1'] : ['Researcher 1', 'Researcher 2']), 'Reviewer ' + (tasks.length - 1), 'Lead']);
      expect(progress.ratio(progress.all)).toBe(tasks.length + '/' + tasks.length);
    }
  }
  for (const node of state.taskGraph) {
    expect(node.definition?.maxBudget).toBe(TEAM_CHECK_MEMBER_USD - (node.definition?.previous?.cost ?? 0));
    expect(node.result?.cost).toBeLessThan(TEAM_CHECK_MEMBER_USD);
  }
  expect(posts.filter(p => p.kind === 'accept')).toHaveLength(plan.lines.length);
  expect(messages.at(-1)?.content).toBe(expected);
  applySessionsMigrations(db, createLogger('DivisionReplay'));
  const replay = projectDurableRunToSessionPayload(await new DurableRunReadService(
    resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), new DurableRunRepository(db),
  ).readSessionReplay(sessionId, () => ({})));
  expect(replay).toEqual({ status: 'completed' });
  expect(JSON.stringify(replay)).not.toContain('private detail');
  expect(posts.filter(p => p.kind === 'accept').map(p => p.taskId)).toEqual(tasks.slice(0, plan.lines.length).map(t => t.id));
  expect(archive).toHaveBeenCalledTimes(Number(plan.saveBrief));
  if (plan.saveBrief) expect(readFileSync(archive.mock.results[0].value.pathOrUri, 'utf8')).toBe(expected);
  if (mode === 'approve') {
    const run = new SwarmTraceRepository(db).listRuns(10).find(row => row.sessionId === sessionId)!;
    const { parseSwarmTraceStorageId } = await import('../../../src/shared/contract/swarm');
    const target = parseSwarmTraceStorageId(run.id)!;
    const page = await handlers.get(IPC_CHANNELS.SWARM_GET_TEAM_RECORD)?.({}, target) as import('../../../src/shared/contract/teamRecord').TeamRecordPage;
    expect(page.brief?.taskId).toBe(tasks.at(-1)?.id);
    expect(page.posts.some(post => post.taskId === page.brief?.taskId && post.kind === 'submit')).toBe(true);
    const { registerLibraryHandlers } = await import('../../../src/host/ipc/library.ipc');
    const lookup = await registerLibraryHandlers.routes.actions.get(undefined, { itemId: page.brief?.itemId }) as { data: { pathOrUri: string } };
    const content = readFileSync(lookup.data.pathOrUri, 'utf8');
    expect(content).toBe(expected);
    await clickRecoveredBrief(expected);
    console.info('reopened brief', JSON.stringify({ sessionId, run: target.runId, task: tasks.findIndex(t => t.id === page.brief?.taskId),
      item: page.brief?.itemId, content }));
  }
});

// What one investigator really sent in the 2026-12-23 Web run, before and after its reviewer returned it.
const leakedFirst = `**简报 · rules.md 部分**

- rules.md: "Trial sites excluded."

证据与边界（独立复核结论，非原文）：
- 该规则只给出"排除"这一动作，未给出排除后的处理方式，需由父级合并其他来源后判断。`;
const leakedSecond = `rules.md: "Trial sites excluded." — 原文只给出"排除"这一动作，未定义"试验站点"的判定口径。
rules.md: "Trial sites excluded." — 复核一致性：该唯一原句与上游 explore 输出的引用完全相同，未发现冲突；rules.md 中没有均值口径。`;

it.each([
  ['zh', 'returned'], ['en', 'returned'], ['zh', 'first'], ['zh', 'source'],
] as const)('publishes findings, never the names members use for each other: %s %s', async (lang, mode) => {
  vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(lang);
  if (mode === 'source') writeFileSync(join(workspace, 'rules.md'), 'Do not explore trial sites.\n');
  const archive = vi.spyOn(getLibraryService(), 'archiveText');
  const asked: string[] = [];
  let rounds = 0;
  vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (input, tools) => {
    const prompt = input.map(m => String(m.content)).join('\n');
    let content: string;
    if (tools.some(t => t.name === 'Read')) {
      asked.push(prompt);
      if (prompt.includes('label metrics.md')) content = 'metrics.md: "Median visits: 7. Mean unknown."';
      else if (mode === 'source') content = 'rules.md: "Do not explore trial sites." — explore 在这里指实地走访。';
      else content = mode === 'first' || rounds++ ? leakedSecond : leakedFirst;
    } else if (prompt.includes('To publish this exact brief')) {
      content = prompt.match(/reply only with: ([0-9a-f]{64})/)![1];
    } else {
      asked.push(prompt);
      const bindings = JSON.parse(prompt.match(/echoing these bindings: (.+?)\. For/)![1]) as { source: string }[];
      const sent = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[\n'))) as { output: string }[];
      content = JSON.stringify(bindings.map((binding, i) => {
        const passed = i === 0 || mode !== 'returned' || rounds > 1;
        return { ...binding, passed, evidence: passed
          ? sent[i].output.split('\n').find(line => line.startsWith(binding.source + ':')) : '缺少逐条说明' };
      }));
    }
    return { type: 'text', content, usage: { inputTokens: 100, outputTokens: 10 } };
  });
  expect(await launchTeamRecipe({ sessionId, plan: division })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(messages.at(-1)?.role).toBe('assistant'), { timeout: 10000 });
  const reply = String(messages.at(-1)?.content);
  console.info('published findings', lang, mode, JSON.stringify(reply));
  expect(archive).toHaveBeenCalledTimes(1);
  expect(readFileSync(archive.mock.results[0].value.pathOrUri, 'utf8')).toBe(reply);
  expect(reply).toContain('metrics.md: "Median visits: 7. Mean unknown."');
  if (mode === 'source') {
    expect(reply).toContain('rules.md: "Do not explore trial sites." — explore 在这里指实地走访。');
    return;
  }
  expect(reply).not.toMatch(/explore|父级|简报 ·/i);
  expect(reply).toContain('rules.md: "Trial sites excluded." — 原文只给出"排除"这一动作，未定义"试验站点"的判定口径。');
  expect(reply).toContain('rules.md 中没有均值口径。');
  // A member cannot repeat a name it was never given.
  expect(asked).toHaveLength(mode === 'returned' ? 5 : 3);
  for (const prompt of asked) expect(prompt).not.toMatch(/"role": "(explore|reviewer|plan)"/);
  const investigators = asked.filter(prompt => prompt.includes('exact source label'));
  expect(investigators).toHaveLength(mode === 'returned' ? 3 : 2);
  for (const prompt of investigators) expect(prompt).not.toMatch(/explore|reviewer|父 agent|parent|swarm-agent/i);
});

async function clickRecoveredBrief(expected: string) {
  const { JSDOM } = await vi.importActual<{ JSDOM: new () => { window: Window } }>('jsdom');
  const dom = new JSDOM();
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { registerLibraryHandlers } = await import('../../../src/host/ipc/library.ipc');
  Object.assign(window, {
    codeAgentAPI: { invoke: (channel: string, payload: unknown) => handlers.get(channel)?.({}, payload), on: () => () => {} },
    codeAgentDomainAPI: { invoke: (domain: string, action: string, payload: { itemId: string }) =>
      domain === IPC_DOMAINS.LIBRARY && action === 'get' && registerLibraryHandlers.routes.actions.get(undefined, payload) },
  });
  const { act, createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { SessionAgentsPanel } = await import('../../../src/renderer/components/TaskPanel/SessionAgentsPanel');
  const { SessionMemberBar } = await import('../../../src/renderer/components/features/expert/SessionMemberBar');
  const { useAppStore } = await import('../../../src/renderer/stores/appStore');
  const { useSessionStore } = await import('../../../src/renderer/stores/sessionStore');
  const session = await getSessionManager().getSession(sessionId);
  useSessionStore.setState({ currentSessionId: sessionId, sessions: [{ ...session!, messageCount: session!.messages.length, turnCount: 1 }] });
  const database = getDatabase();
  const previous = Reflect.get(database, 'swarmTraceRepo');
  Reflect.set(database, 'swarmTraceRepo', new SwarmTraceRepository(db));
  try {
    for (const language of ['zh', 'en'] as const) {
      useAppStore.setState({ language, activeWorkbenchTab: null, previewTabs: [] });
      const root = createRoot(document.body);
      try {
        await act(async () => root.render(createElement(SessionMemberBar, { sessionId })));
        const chip = document.querySelector<HTMLButtonElement>('[data-testid="session-member-bar-collapsed"]');
        expect(chip?.textContent).toContain(language === 'zh' ? '全部 4 项已交付' : 'All 4 delivered');
        await act(async () => chip!.click());
        expect(useAppStore.getState().activeWorkbenchTab).toBe('experts');
        await act(async () => root.render(createElement(SessionAgentsPanel)));
        const button = Array.from(document.querySelectorAll('button')).find(b =>
          b.textContent?.includes(language === 'zh' ? '打开定稿' : 'Open final brief'));
        expect(button, document.body.textContent ?? '').toBeDefined();
        expect(button?.textContent).toBe(language === 'zh' ? '任务 4 · 打开定稿' : 'Task 4 · Open final brief');
        await act(async () => button!.click());
        const tab = useAppStore.getState().previewTabs[0];
        expect(readFileSync(tab.path, 'utf8')).toBe(expected);
        console.info('session progress click', language, chip?.textContent, button?.textContent, 'matched final bytes');
      } finally { await act(async () => root.unmount()); }
    }
  } finally {
    Reflect.set(database, 'swarmTraceRepo', previous);
    dom.window.close();
    vi.unstubAllGlobals();
  }
}
