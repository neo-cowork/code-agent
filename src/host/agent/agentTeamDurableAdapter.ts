import { hasInteractiveUi } from '../platform';
import { needsTeamInput } from './teamWake';
import type { TeamWakeNotices } from './teamWakeNotices';
import type { RunRehydrationPlan } from '../runtime/durableRunStores';
import type { RunRegistry } from '../runtime/runRegistry';
import { createLogger } from '../services/infra/logger';
import { createHash } from 'node:crypto';
import type { PendingOperation, RunOwnerLease } from '../../shared/contract/durableRun';
import type { RunKernelAdapter } from '../runtime/durableRunKernel';
import {
  createChildRunTraceContext,
  getActiveRunTraceContext,
  type RunTraceContext,
} from '../telemetry/runTraceContext';
import type { AgentTask, AgentTaskResult } from './parallelAgentCoordinatorTypes';
import type { GraphCheckpoint } from '../orchestration';
import { TEAM_ASSIGNMENT_TEXT_LIMIT } from '../../shared/constants/teamCheck';
import {
  AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION,
  type AgentTeamCheckpointNode,
  type AgentTeamCheckpointState,
  type AgentTeamDurableController,
  type AgentTeamDurableParentHost,
  type AgentTeamDurableRuntimePort,
  type AgentTeamDurableStartInput,
  type AgentTeamMailboxMessage,
  type TeamHandoff,
  type TeamReview,
} from './agentTeamDurableTypes';

const logger = createLogger('AgentTeamDurableRuntime');

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableAgentTeamRunId(parentRunId: string, logicalOperationId: string): string {
  return `team_${digest(`agent-team:v1:${parentRunId}:${logicalOperationId}`).slice(0, 32)}`;
}

export function stableAgentTeamApprovalId(runId: string): string {
  return `launch_${digest(`agent-team-approval:v1:${runId}`).slice(0, 32)}`;
}

export function agentTeamTaskPermissionProfile(task: AgentTask): AgentTeamCheckpointNode['permissionProfile'] {
  if (task.division === 'library' && task.check?.kind === 'lead') return 'write';
  const names = task.tools.map((tool) => tool.toLowerCase());
  if (names.some((tool) => /(browser|computer|web|fetch|http|network)/.test(tool))) return 'network';
  if (names.some((tool) => /(bash|shell|execute|command|terminal|run)/.test(tool))) return 'execute';
  if (names.some((tool) => /(write|edit|patch|delete|move|rename|create)/.test(tool))) return 'write';
  return 'readonly';
}

function resultRef(runId: string, taskId: string, result: AgentTaskResult): string {
  return `agent-team-result:${digest(JSON.stringify({ runId, taskId, success: result.success, output: result.output, error: result.error })).slice(0, 40)}`;
}

const TERMINAL_NODE_STATUSES = new Set(['completed', 'failed', 'cancelled', 'blocked']);

function assignmentText(body: string): string {
  const text = body.trim();
  return text.length > TEAM_ASSIGNMENT_TEXT_LIMIT ? text.slice(0, TEAM_ASSIGNMENT_TEXT_LIMIT - 1) + '…' : text;
}

/** External engines run one prompt to the end and never drain the Team mailbox. */
function readsMailbox(task?: AgentTask): boolean {
  return !task?.engine || task.engine === 'native';
}

function assertValidTaskGraph(tasks: AgentTask[]): void {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) throw new Error(`DUPLICATE_TASK_KEY: ${task.id}`);
    if (task.maxBudget !== undefined && (!Number.isFinite(task.maxBudget) || task.maxBudget <= 0)) throw new Error('INVALID_TEAM_BUDGET');
    if (task.waitFor && !['handoff', 'input', 'assignment', 'observe'].includes(task.waitFor)) throw new Error('INVALID_TEAM_WAIT');
    if (!readsMailbox(task) && needsTeamInput(task)) {
      throw new Error(`TEAM_WAIT_ENGINE_UNSUPPORTED: ${task.role} runs on ${task.engine} and cannot receive messages while waiting. Remove waitFor or give it a dependsOn handoff.`);
    }
    if (task.dependsOn?.some(id => tasks.find(t => t.id === id)?.waitFor === 'observe')) throw new Error('INVALID_TEAM_OBSERVER');
    ids.add(task.id);
  }
  const graph = new Map(tasks.map((task) => [task.id, [...(task.dependsOn ?? [])]]));
  for (const [taskId, dependencies] of graph) {
    for (const dependency of dependencies) {
      if (!ids.has(dependency)) throw new Error(`DEPENDENCY_NOT_FOUND: ${taskId} -> ${dependency}`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const path: string[] = [];
  const visit = (taskId: string): void => {
    if (visiting.has(taskId)) {
      const start = path.indexOf(taskId);
      throw new Error(`DEPENDENCY_CYCLE: ${[...path.slice(start), taskId].join(' -> ')}`);
    }
    if (visited.has(taskId)) return;
    visiting.add(taskId);
    path.push(taskId);
    for (const dependency of graph.get(taskId) ?? []) visit(dependency);
    path.pop();
    visiting.delete(taskId);
    visited.add(taskId);
  };
  for (const taskId of graph.keys()) visit(taskId);
}

class Controller implements AgentTeamDurableController {
  readonly ownerEpoch: number;
  readonly traceContext?: RunTraceContext;
  private readonly operations = new Map<string, PendingOperation>();
  private readonly terminalWrites = new Map<string, Promise<void>>();
  private serial: Promise<void> = Promise.resolve();
  private generation = 0;
  private notices?: TeamWakeNotices;
  private committed?: { state: AgentTeamCheckpointState; operations: PendingOperation[] };
  private terminalized = false;
  private terminalPromise?: Promise<void>;
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  constructor(
    readonly scope: AgentTeamDurableStartInput['scope'],
    private readonly parentRunId: string,
    private owner: RunOwnerLease | undefined,
    private readonly attempt: number,
    private readonly kernel: RunKernelAdapter,
    private readonly parentHost: AgentTeamDurableParentHost,
    private state: AgentTeamCheckpointState,
    traceContext?: RunTraceContext,
    private readonly recovered?: RunRegistry,
    operations?: PendingOperation[],
  ) {
    this.ownerEpoch = owner?.epoch ?? 0;
    this.traceContext = traceContext;
    for (const node of state.taskGraph) {
      if (node.definition?.waitFor === 'observe') continue;
      this.operations.set(node.operationId, kernel.prepareOperation({
        runId: scope.runId,
        operationId: node.operationId,
        logicalOperationId: node.id,
        attempt,
        kind: 'child_run',
        sideEffect: node.sideEffect,
        canDeduplicate: false,
        now: state.updatedAt,
      }));
    }
    for (const op of operations ?? []) this.operations.set(op.operationId, { ...op, attempt });
    if (owner && !recovered) this.startHeartbeat(state.updatedAt);
  }

  getState(): AgentTeamCheckpointState {
    return structuredClone(this.state);
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.serial.then(work);
    this.serial = next.catch(() => undefined);
    return next;
  }

  checkpoint(status: 'running' | 'waiting' | 'paused' | 'recovering' = 'running'): Promise<void> {
    return this.persist(status, []);
  }

  private persist(status: 'running' | 'waiting' | 'paused' | 'recovering', teamHandoffs: TeamHandoff[], reviewReason?: string): Promise<void> {
    // Parallel members may advance while an earlier checkpoint is waiting for SQLite.
    const state = structuredClone(this.state);
    const pendingOperations = [...this.operations.values()];
    const generation = this.generation;
    return this.enqueue(async () => {
      if (this.terminalized) throw new Error(`Agent Team run is already terminal: ${this.scope.runId}`);
      if (!this.owner) return;
      if (generation !== this.generation) throw new Error('TEAM_CHECKPOINT_ROLLED_BACK');
      const commit = (input: Parameters<RunKernelAdapter['checkpoint']>[0]) => this.recovered
        ? this.recovered.checkpointDurable(input.runId, () => {
          if (this.recovered?.getTraceContext(input.runId)?.ownerEpoch !== this.ownerEpoch) throw new Error('STALE_TEAM_OWNER');
          return input;
        }) : this.kernel.checkpoint(input);
      await commit({
        runId: this.scope.runId,
        attempt: this.attempt,
        owner: this.owner,
        now: state.updatedAt,
        status,
        state,
        engineCursor: {
          schemaVersion: AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION,
          treeId: this.scope.treeId,
          mailboxCursor: state.mailbox.committedCursor,
        },
        pendingOperations,
        teamHandoffs,
        events: [{
          type: 'agent_team_checkpoint',
          payload: {
            treeId: this.scope.treeId,
            taskStatuses: state.taskGraph.map((node) => ({ id: node.id, status: node.status })),
            mailboxCursor: state.mailbox.committedCursor,
          },
          recordedAt: state.updatedAt,
        }, ...(reviewReason ? [{
          type: 'agent_team_requires_review', payload: { reason: reviewReason }, recordedAt: state.updatedAt,
        }] : [])],
      }).catch(error => {
        // Reject later snapshots derived from this failed mutation, including concurrent dispatches.
        this.generation++;
        if (this.committed) {
          this.state = structuredClone(this.committed.state);
          this.operations.clear();
          for (const op of this.committed.operations) this.operations.set(op.operationId, op);
        } else if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
        }
        throw error;
      });
      this.committed = { state, operations: pendingOperations };
      if (state.revisions) {
        try {
          const { TeamWakeNotices } = await import('./teamWakeNotices');
          this.notices ??= new TeamWakeNotices(state.scope);
          this.notices.project(state, status);
        } catch (error) {
          logger.warn('Team progress notification failed', { error: String(error) });
        }
      }
    });
  }

  // Both attempts stay under the original launch approval. Keep v1 and its usage in
  // the private checkpoint, but give the correction distinct operation identities.
  async prepareCorrection(reviewerId: string, now = Date.now()): Promise<AgentTask[]> {
    this.assertMutable();
    const reviewer = this.requireNode(reviewerId);
    const step = reviewer.definition?.check;
    if (step?.kind !== 'review' || reviewer.result?.error !== 'TEAM_CHECK_RETURN'
      || reviewer.result.receipt?.passed !== false || !this.owner || this.state.cancelled) throw new Error('INVALID_TEAM_RETURN');
    const returned = (reviewer.result.reviews ?? [reviewer.result.receipt]).filter(r => !r.passed);
    const authors = returned.map(r => {
      if (r.reviewerId !== reviewerId || !reviewer.dependsOn.includes(r.authorId)) throw new Error('INVALID_TEAM_RETURN');
      return this.requireNode(r.authorId);
    });
    const tasks = [...authors, reviewer].map(node => {
      const task = node.definition;
      const previous = node.result;
      if (!task || !previous || task.previous || !task.maxBudget || task.maxBudget <= (previous.cost ?? 0)) {
        throw new Error('INVALID_TEAM_RETURN');
      }
      return { ...task, previous, maxBudget: task.maxBudget - (previous.cost ?? 0) };
    });
    for (const task of tasks) {
      const node = this.requireNode(task.id);
      node.definition = task;
      node.operationId += ':correction';
      node.status = 'prepared';
      delete node.resultRef;
      delete node.result;
      delete node.error;
      delete this.state.completedNodeResultRefs[node.id];
      this.operations.set(node.operationId, this.kernel.prepareOperation({
        runId: this.scope.runId, operationId: node.operationId, logicalOperationId: node.operationId,
        attempt: this.attempt, kind: 'child_run', sideEffect: false, canDeduplicate: false, now,
      }));
    }
    this.state.updatedAt = now;
    await this.checkpoint();
    return structuredClone(tasks);
  }

  async recordBrief(itemId: string) {
    this.assertMutable();
    const lead = this.state.taskGraph.find(n => n.definition?.division === 'library' && n.definition.check?.kind === 'lead');
    if (lead?.status !== 'completed' || this.state.cancelled || !itemId) throw new Error('INVALID_TEAM_BRIEF');
    this.state.brief = { taskId: lead.id, itemId };
    await this.checkpoint();
  }

  async recordReview(review: TeamReview, now = Date.now()): Promise<void> {
    this.assertMutable();
    if (!this.owner || (review.kind !== 'accept' && review.kind !== 'return')
      || this.state.pendingApprovalRefs.some(ref => ref.status !== 'approved')) {
      throw new Error('INVALID_TEAM_REVIEW');
    }
    this.state.updatedAt = now;
    const graphStatus = this.state.graphCheckpoint?.status;
    await this.persist(graphStatus === 'waiting' || graphStatus === 'requires_review' ? 'waiting' : 'running', [{
      kind: review.kind, reviewerId: review.reviewerId, submissionId: review.submissionId,
    }]);
  }

  async projectGraphCheckpoint(checkpoint: GraphCheckpoint): Promise<void> {
    this.assertMutable();
    if (checkpoint.runId !== this.scope.runId || checkpoint.sessionId !== this.scope.sessionId) {
      throw new Error('Agent Team graph checkpoint identity mismatch');
    }
    this.state.graphCheckpoint = structuredClone(checkpoint);
    this.state.updatedAt = checkpoint.updatedAt;
    const skipped: TeamHandoff[] = [];
    for (const node of checkpoint.nodes) {
      if (node.status === 'skipped' || node.status === 'cancelled') {
        const member = this.requireNode(node.nodeId);
        // A dispatched member is still finishing. Its own terminal result carries the partial output and usage.
        if (member.definition && member.status !== 'dispatched' && !TERMINAL_NODE_STATUSES.has(member.status)) {
          member.status = node.status === 'skipped' ? 'blocked' : 'cancelled';
        }
        skipped.push({ kind: node.status === 'skipped' ? 'block' : 'cancel', taskId: node.nodeId });
      }
    }
    await this.persist(checkpoint.status === 'waiting' || checkpoint.status === 'requires_review'
      ? 'waiting'
      : 'running', skipped);
  }

  async markApprovalWaiting(approvalId: string, now = Date.now()): Promise<void> {
    this.assertMutable();
    const operationId = `approval:${approvalId}`;
    const operation = this.kernel.prepareOperation({
      runId: this.scope.runId,
      operationId,
      logicalOperationId: approvalId,
      attempt: this.attempt,
      kind: 'approval',
      sideEffect: false,
      canDeduplicate: true,
      requiresHumanConfirmation: true,
      now,
    });
    this.operations.set(operationId, { ...operation, status: 'waiting', updatedAt: now });
    this.state.pendingApprovalRefs = [{ approvalId, operationId, status: 'waiting' }];
    this.state.updatedAt = now;
    await this.checkpoint('waiting');
  }

  async resolveApproval(approvalId: string, status: 'approved' | 'rejected' | 'cancelled', now = Date.now()): Promise<void> {
    this.assertMutable();
    const ref = this.state.pendingApprovalRefs.find((approval) => approval.approvalId === approvalId);
    if (!ref) throw new Error(`Unknown Agent Team approval: ${approvalId}`);
    ref.status = status;
    const operation = this.operations.get(ref.operationId);
    if (operation) this.operations.set(ref.operationId, { ...operation, status: status === 'approved' ? 'succeeded' : 'failed', updatedAt: now });
    this.state.updatedAt = now;
    await this.checkpoint(status === 'approved' ? 'running' : 'waiting');
  }

  async markNodeDispatched(task: AgentTask, now = Date.now()): Promise<void> {
    this.assertMutable();
    const node = this.requireNode(task.id);
    if ((node.definition && !this.state.pendingApprovalRefs.length)
      || this.state.cancelled || this.state.pendingApprovalRefs.some(ref => ref.status !== 'approved')
      || node.definition?.waitFor === 'observe') throw new Error('TEAM_DISPATCH_DENIED');
    if (node.status === 'dispatched') {
      throw new Error(`LOGICAL_RUN_STILL_RUNNING: ${task.id}`);
    }
    if (TERMINAL_NODE_STATUSES.has(node.status)) {
      throw new Error(
        node.status === 'completed'
          ? `LOGICAL_RUN_ALREADY_COMPLETED: ${task.id}`
          : `LOGICAL_RUN_ALREADY_TERMINAL: ${task.id} (${node.status})`,
      );
    }
    const wait = node.definition?.waitFor;
    if (!node.assigned && ((wait === 'input' && !this.state.mailbox.pending.some(m => m.agentId === node.id && m.origin?.senderKind === 'user' && !m.revision))
      || wait === 'assignment' || (wait === 'handoff' && !node.dependsOn.length))) {
      throw new Error('TEAM_INPUT_REQUIRED');
    }
    node.status = 'dispatched';
    // An external engine picks its own model. Only a native member runs on the launch model.
    if (task.engine && task.engine !== 'native') delete node.model;
    const operation = this.operations.get(node.operationId);
    if (operation) this.operations.set(node.operationId, { ...operation, status: 'dispatched', updatedAt: now });
    if (!this.state.runningChildRefs.includes(node.id)) this.state.runningChildRefs.push(node.id);
    this.state.updatedAt = now;
    await this.persist('running', [{ kind: 'assign', taskId: node.id, correction: !!task.previous }]);
  }

  async markNodeWorktree(
    taskId: string,
    worktreeRef: string,
    now = Date.now(),
    meta?: { worktreeBranch?: string; parentWorktreePath?: string; baseCommit?: string },
  ): Promise<void> {
    this.assertMutable();
    const node = this.requireNode(taskId);
    node.worktreeRef = worktreeRef;
    if (meta?.worktreeBranch) node.worktreeBranch = meta.worktreeBranch;
    if (meta?.parentWorktreePath) node.parentWorktreePath = meta.parentWorktreePath;
    if (meta?.baseCommit) node.worktreeBaseCommit = meta.baseCommit;
    this.state.worktreeRefs[taskId] = worktreeRef;
    this.state.updatedAt = now;
    await this.checkpoint('running');
  }

  async prepareMemberResume(taskId: string, followUpMessage: string, now = Date.now()): Promise<void> {
    this.assertMutable();
    if (this.state.cancelled) throw new Error('TEAM_MEMBER_CANCELLED');
    const node = this.requireNode(taskId);
    if (node.status !== 'completed') {
      throw new Error(`TEAM_MEMBER_NOT_RESUMABLE: ${taskId} (${node.status})`);
    }
    node.operationId = `${node.operationId}:resume:${now}`;
    node.status = 'prepared';
    delete node.resultRef;
    delete node.error;
    delete this.state.completedNodeResultRefs[node.id];
    this.operations.set(node.operationId, this.kernel.prepareOperation({
      runId: this.scope.runId,
      operationId: node.operationId,
      logicalOperationId: node.operationId,
      attempt: this.attempt,
      kind: 'child_run',
      sideEffect: node.sideEffect,
      canDeduplicate: false,
      now,
    }));
    const seq = this.state.mailbox.nextSeq++;
    this.state.mailbox.pending.push({
      id: `${this.scope.treeId}:mail:${seq}`,
      seq,
      treeId: this.scope.treeId,
      agentId: taskId,
      from: 'user',
      type: 'text',
      body: followUpMessage,
      createdAt: now,
      origin: { senderKind: 'user', sessionId: this.scope.sessionId, runId: this.scope.runId },
    });
    node.received = seq;
    this.state.updatedAt = now;
    await this.checkpoint('running');
  }

  async markNodeTerminal(task: AgentTask, result: AgentTaskResult, now = Date.now()): Promise<void> {
    this.assertMutable();
    const node = this.requireNode(task.id);
    if (result.taskId !== task.id) throw new Error('TEAM_RESULT_ID_MISMATCH');
    if (TERMINAL_NODE_STATUSES.has(node.status)) {
      // A duplicate joins the original commit. A settled node never issues a new handoff.
      return this.terminalWrites.get(node.id);
    }
    node.status = result.cancelled ? 'cancelled' : result.blocked ? 'blocked' : result.success ? 'completed' : 'failed';
    node.result = { ...result, toolsUsed: [...result.toolsUsed] };
    node.error = result.error;
    node.resultRef = resultRef(this.scope.runId, task.id, result);
    this.state.completedNodeResultRefs[task.id] = node.resultRef;
    if (result.output) this.state.findings[task.id] = result.output;
    const decision = result.output.match(/(?:^|\n)DECISION:\s*(.+)/i)?.[1]?.trim();
    if (decision) this.state.decisions[task.id] = decision;
    const artifactPaths = result.output.match(/(?:^|\s)(?:file|path):\s*([^\s]+)/gi)?.map((entry) =>
      entry.replace(/^(?:\s)*(?:file|path):\s*/i, '').trim()) ?? [];
    node.artifactRefs = [...new Set([...node.artifactRefs, ...artifactPaths])];
    this.state.artifactRefs[task.id] = [...node.artifactRefs];
    this.state.runningChildRefs = this.state.runningChildRefs.filter((ref) => ref !== task.id);
    if (result.error) this.state.errors.push(`[${task.id}] ${result.error}`);
    const operation = this.operations.get(node.operationId);
    if (operation) this.operations.set(node.operationId, {
      ...operation,
      status: result.success ? 'succeeded' : 'failed',
      resultRef: node.resultRef,
      updatedAt: now,
    });
    this.state.updatedAt = now;
    const handoffs: TeamHandoff[] = [{
      kind: node.status === 'completed' ? 'submit' : node.status === 'cancelled' ? 'cancel' : 'block',
      taskId: node.id, correction: !!task.previous,
    }];
    if (task.check?.kind === 'review' && result.receipt) {
      for (const receipt of result.reviews ?? [result.receipt]) {
        const corrected = this.requireNode(receipt.authorId).definition?.previous;
        handoffs.push({ kind: 'checked', taskId: receipt.authorId, reviewerId: task.id, round: corrected ? 2 : 1 });
      }
    }
    const write = this.persist('running', handoffs);
    this.terminalWrites.set(node.id, write);
    try {
      await write;
    } finally {
      this.terminalWrites.delete(node.id);
    }
  }

  async revise(id: string, body: string, assignees: readonly string[] = [], now = Date.now()): Promise<AgentTeamMailboxMessage[]> {
    this.assertMutable();
    const { revisions, taskGraph, pendingApprovalRefs } = this.state;
    if (!id || !body.trim() || !revisions || revisions.includes(id) || this.state.cancelled || !pendingApprovalRefs.length
      || pendingApprovalRefs.some(ref => ref.status !== 'approved')) return [];
    const recipients = taskGraph.filter(n => !TERMINAL_NODE_STATUSES.has(n.status) && n.definition?.waitFor !== 'observe'
      && (!n.definition?.check || (n.definition.division && n.definition.check.kind === 'author')) && readsMailbox(n.definition));
    if (!recipients.length) return [];
    if (assignees.some(member => !recipients.some(n => n.id === member))) {
      logger.warn('Team assignment names a member who cannot take it', { runId: this.scope.runId });
    }
    const revision = revisions.push(id);
    const receipts: TeamHandoff[] = [];
    const messages = recipients.map(node => {
      node.revision = revision;
      const message = this.queue(node.id, body, 'user', 'text', now, {
        senderKind: 'user', sessionId: this.scope.sessionId, runId: this.scope.runId,
      }, revision);
      // A member id carries its session and run, so an exact match on the approved roster is the identity check.
      if (assignees.includes(node.id)) {
        node.assigned = revision;
        message.assigned = true;
        receipts.push({ kind: 'assign', taskId: node.id, revision, assignment: assignmentText(body) });
      } else receipts.push({ kind: 'revise', taskId: node.id, revision });
      return message;
    });
    await this.persist('running', receipts);
    return messages;
  }

  async enqueueMessage(agentId: string, body: string, from = 'parent', type = 'text', now = Date.now(),
    origin?: AgentTeamMailboxMessage['origin']): Promise<AgentTeamMailboxMessage> {
    this.assertMutable();
    const message = this.queue(agentId, body, from, type, now, origin);
    await this.checkpoint(this.state.pendingApprovalRefs.some(ref => ref.status !== 'approved') ? 'waiting' : 'running');
    return message;
  }

  private queue(agentId: string, body: string, from: string, type: string, now: number,
    origin?: AgentTeamMailboxMessage['origin'], revision?: number): AgentTeamMailboxMessage {
    const node = this.requireNode(agentId);
    if (this.state.cancelled || TERMINAL_NODE_STATUSES.has(node.status) || node.definition?.waitFor === 'observe') {
      throw new Error('TEAM_MEMBER_CLOSED');
    }
    const seq = this.state.mailbox.nextSeq++;
    const message: AgentTeamMailboxMessage = {
      id: `${this.scope.treeId}:mail:${seq}`,
      seq,
      treeId: this.scope.treeId,
      agentId,
      from,
      type,
      body,
      createdAt: now, origin, revision,
    };
    node.received = seq;
    this.state.mailbox.pending.push(message);
    this.state.updatedAt = now;
    return message;
  }

  async consumeMessages(agentId: string, now = Date.now(), ids?: string[]): Promise<AgentTeamMailboxMessage[]> {
    this.assertMutable();
    const consumed = new Set(this.state.mailbox.consumedMessageIds);
    const messages = this.state.mailbox.pending
      .filter((message) => (!ids || ids.includes(message.id)) && message.agentId === agentId && message.treeId === this.scope.treeId && !consumed.has(message.id))
      .sort((left, right) => left.seq - right.seq);
    const node = this.requireNode(agentId);
    for (const message of messages) {
      consumed.add(message.id);
      node.applied = Math.max(node.applied ?? 0, message.seq);
    }
    this.state.mailbox.consumedMessageIds = [...consumed];
    this.state.mailbox.committedCursor = Math.max(this.state.mailbox.committedCursor, ...messages.map((message) => message.seq), 0);
    this.state.mailbox.pending = this.state.mailbox.pending.filter((message) => !consumed.has(message.id));
    this.state.updatedAt = now;
    await this.checkpoint('running');
    return messages;
  }

  async cancel(reason: string, now = Date.now()): Promise<void> {
    this.assertMutable();
    this.state.cancelled = true;
    this.state.errors.push(`Cancelled: ${reason}`);
    for (const node of this.state.taskGraph) {
      if (!['completed', 'failed', 'blocked', 'cancelled'].includes(node.status)) node.status = 'cancelled';
    }
    this.state.runningChildRefs = [];
    this.state.updatedAt = now;
    await this.persist('recovering', this.state.taskGraph
      .filter(node => node.status === 'cancelled')
      .map(node => ({ kind: 'cancel', taskId: node.id })));
  }

  async requireReview(reason: string, now = Date.now()): Promise<void> {
    this.assertMutable();
    this.state.updatedAt = now;
    await this.persist('waiting', [], reason);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
  }

  terminal(status: 'completed' | 'failed' | 'cancelled', reason?: string, now = Date.now()): Promise<void> {
    if (this.terminalPromise) return this.terminalPromise;
    this.terminalPromise = (async () => {
      await this.serial;
      if (this.owner) {
        const finish = (input: Parameters<RunKernelAdapter['terminal']>[0]) => this.recovered
          ? this.recovered.terminalDurable(input.runId, input, undefined, this.ownerEpoch)
          : this.kernel.terminal(input);
        await finish({
          runId: this.scope.runId,
          attempt: this.attempt,
          owner: this.owner,
          now,
          status,
          reason,
          event: {
            type: `agent_team_${status}`,
            payload: { treeId: this.scope.treeId, reason },
            recordedAt: now,
          },
        });
        if (this.parentHost.hasDurableOwner(this.parentRunId)) {
          await this.parentHost.projectAgentTeamChildTerminal({
            parentRunId: this.parentRunId,
            teamRunId: this.scope.runId,
            status,
            resultRef: status === 'completed' ? `agent-team:${this.scope.runId}:completed` : undefined,
            now,
          });
        } else {
          logger.info('Agent team parent terminal projection skipped after parent owner ended', {
            parentRunId: this.parentRunId, runId: this.scope.runId, reason: 'parent_run_not_durable',
          });
        }
      }
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
      this.terminalized = true;
      this.notices?.clear();
    })();
    return this.terminalPromise;
  }

  private requireNode(taskId: string): AgentTeamCheckpointNode {
    const node = this.state.taskGraph.find((candidate) => candidate.id === taskId);
    if (!node) throw new Error(`Unknown Agent Team node: ${taskId}`);
    return node;
  }

  private assertMutable(): void {
    if (this.terminalPromise || this.terminalized) {
      throw new Error(`Agent Team run is already terminal: ${this.scope.runId}`);
    }
  }

  private startHeartbeat(now: number): void {
    if (!this.owner) return;
    const intervalMs = Math.max(250, Math.floor((this.owner.leaseExpiresAt - now) / 3));
    this.heartbeatTimer = setInterval(() => {
      if (!this.owner) return;
      void this.kernel.heartbeat(this.scope.runId, this.owner, Date.now()).then((owner) => {
        this.owner = owner;
      }).catch(() => {
        this.terminalized = true;
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = undefined;
      });
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }
}

export class AgentTeamDurableRuntime implements AgentTeamDurableRuntimePort {
  constructor(
    private readonly kernel: RunKernelAdapter,
    private readonly parentHost: AgentTeamDurableParentHost,
  ) {}

  resume(plan: RunRehydrationPlan, state: AgentTeamCheckpointState,
    registry: RunRegistry): AgentTeamDurableController {
    const { owner, attempt, runId } = plan.envelope;
    if (!owner || registry.getTraceContext(runId)?.ownerEpoch !== owner.epoch) throw new Error('STALE_TEAM_OWNER');
    return new Controller(state.scope, state.parentRunId, owner, attempt, this.kernel, this.parentHost,
      structuredClone(state), registry.getTraceContext(runId), registry, plan.pendingOperations);
  }

  async start(input: AgentTeamDurableStartInput): Promise<AgentTeamDurableController> {
    const now = input.now ?? Date.now();
    if (input.scope.runId !== stableAgentTeamRunId(input.parentRunId, input.logicalOperationId)) {
      throw new Error('Agent Team run identity must be stable for its parent logical operation');
    }
    assertValidTaskGraph(input.tasks);
    // A headless launch can auto-approve, but nobody can supply a subsequent assignment.
    if (input.tasks.some(needsTeamInput) && !hasInteractiveUi()) {
      throw new Error('TEAM_WAIT_REQUIRES_INTERACTIVE_UI');
    }
    const parentDurable = this.parentHost.hasDurableOwner(input.parentRunId);
    if (!parentDurable) {
      logger.info('Parent run is not durable, starting agent team without durable child', {
        parentRunId: input.parentRunId, runId: input.scope.runId, reason: 'parent_run_not_durable',
      });
    }
    if (input.tasks.some(t => t.waitFor) && (!parentDurable || input.tasks.every(t => t.waitFor === 'observe'))) {
      throw new Error('INVALID_TEAM_ROSTER');
    }
    if (parentDurable) await this.parentHost.prepareAgentTeamChild({
      parentRunId: input.parentRunId,
      teamRunId: input.scope.runId,
      treeId: input.scope.treeId,
      logicalOperationId: input.logicalOperationId,
      sideEffect: input.sideEffect,
      now,
    });
    const wake = input.tasks.some(t => t.waitFor);

    const state: AgentTeamCheckpointState = {
      ...(wake ? { resume: input.resume, revisions: [] } : {}),
      schemaVersion: AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION,
      kind: 'agent_team',
      teamId: input.scope.runId,
      treeId: input.scope.treeId,
      scope: { ...input.scope },
      parentRunId: input.parentRunId,
      taskGraph: input.tasks.map((task) => {
        const profile = agentTeamTaskPermissionProfile(task);
        return {
          id: task.id,
          role: task.role,
          ...(wake ? { definition: structuredClone(task) } : {}),
          task: task.task,
          dependsOn: [...(task.dependsOn ?? [])],
          model: input.model,
          tools: [...task.tools],
          permissionProfile: profile,
          sideEffect: profile !== 'readonly',
          status: 'prepared',
          operationId: `node:${task.id}`,
          artifactRefs: [],
        };
      }),
      mailbox: { nextSeq: 1, committedCursor: 0, pending: [], consumedMessageIds: [] },
      findings: {},
      decisions: {},
      errors: [],
      completedNodeResultRefs: {},
      runningChildRefs: [],
      pendingApprovalRefs: [],
      worktreeRefs: {},
      artifactRefs: {},
      cancelled: false,
      updatedAt: now,
    };
    const initialOperations = state.taskGraph.filter(node => node.definition?.waitFor !== 'observe').map((node) => this.kernel.prepareOperation({
      runId: input.scope.runId,
      operationId: node.operationId,
      logicalOperationId: node.id,
      attempt: 1,
      kind: 'child_run',
      sideEffect: node.sideEffect,
      canDeduplicate: false,
      now,
    }));
    const created = parentDurable ? await this.kernel.createRun({
      runId: input.scope.runId,
      sessionId: input.scope.sessionId,
      engine: { kind: 'agent_team', treeId: input.scope.treeId },
      parentRunId: input.parentRunId,
      now,
      initialEngineCursor: { schemaVersion: AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION, treeId: input.scope.treeId, mailboxCursor: 0 },
      initialPendingOperations: initialOperations,
    }) : undefined;
    const activeTrace = getActiveRunTraceContext();
    const traceContext = activeTrace && created ? createChildRunTraceContext(activeTrace, {
      runId: input.scope.runId,
      sessionId: input.scope.sessionId,
      attempt: created.attempt.attempt,
      ownerEpoch: created.owner.epoch,
      engine: 'agent_team',
      parentRunId: input.parentRunId,
      processInstanceId: created.owner.processInstanceId,
    }) : undefined;
    const controller = new Controller(
      input.scope,
      input.parentRunId,
      created?.owner,
      created?.attempt.attempt ?? 1,
      this.kernel,
      this.parentHost,
      state,
      traceContext,
    );
    await controller.checkpoint('running');
    return controller;
  }
}

let configuredRuntime: AgentTeamDurableRuntimePort | null = null;

export function configureAgentTeamDurableRuntime(runtime: AgentTeamDurableRuntimePort | null): void {
  configuredRuntime = runtime;
}

export function getAgentTeamDurableRuntime(): AgentTeamDurableRuntimePort {
  if (!configuredRuntime) {
    throw new Error('Agent Team Durable Run persistence is unavailable; refusing to spawn agents');
  }
  return configuredRuntime;
}
