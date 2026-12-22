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
import { onRendererPush, overrideBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { resetParallelAgentCoordinators } from '../../../src/host/agent/parallelAgentCoordinator';
import { stableAgentTeamRunId } from '../../../src/host/agent/agentTeamDurableAdapter';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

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
