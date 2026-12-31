import type { SubagentExecutionContext } from './subagentExecutorTypes';
import type { AgentMessageOrigin } from './messageOrigin';
import type { RunStatus } from '../../shared/contract/durableRun';
import type { SwarmRunScope } from '../../shared/contract/swarm';
import type { AgentTask, AgentTaskResult } from './parallelAgentCoordinatorTypes';
import type { RunTraceContext } from '../telemetry/runTraceContext';
import type { GraphCheckpoint } from '../orchestration';

export const AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION = 1 as const;

export type AgentTeamNodeStatus =
  | 'pending'
  | 'prepared'
  | 'dispatched'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'blocked';

export interface AgentTeamCheckpointNode {
  id: string;
  role: string;
  task: string;
  dependsOn: string[];
  model?: { provider: string; model: string };
  tools: string[];
  permissionProfile: 'readonly' | 'write' | 'execute' | 'network';
  sideEffect: boolean;
  status: AgentTeamNodeStatus;
  operationId: string;
  providerOperationId?: string;
  resultRef?: string;
  result?: AgentTaskResult;
  error?: string;
  worktreeRef?: string;
  worktreeBranch?: string;
  parentWorktreePath?: string;
  worktreeBaseCommit?: string;
  artifactRefs: string[];
  definition?: AgentTask;
  received?: number;
  applied?: number;
  /** Latest revision this member received. Receiving one never starts a waiting member. */
  revision?: number;
  /** Latest revision that named this member to take over. */
  assigned?: number;
  /** Set on recovery when nobody can start this member any more. It stays parked for review. */
  unreachable?: true;
}

export interface AgentTeamMailboxMessage {
  id: string;
  seq: number;
  treeId: string;
  agentId: string;
  from: string;
  type: string;
  body: string;
  origin?: AgentMessageOrigin;
  revision?: number;
  assigned?: true;
  createdAt: number;
}

export interface AgentTeamApprovalRef {
  approvalId: string;
  operationId: string;
  status: 'waiting' | 'approved' | 'rejected' | 'cancelled';
}

/** Everything a restarted Team must inherit from its launching run, including every limit that run was given. */
type ResumeContext = Pick<SubagentExecutionContext,
  'cwd' | 'workspace' | 'currentToolCallId' | 'sourceMessageId' | 'spawnDepth' | 'spawnMaxDepth' | 'spawnQueueTimeoutMs' | 'spawnParentStartedAt' | 'spawnParentTimeoutMs'
  | 'parentRemainingBudget' | 'workspaceScope' | 'toolScope' | 'capabilityManifest' | 'executionTopology'
  | 'allowedToolNames' | 'deniedToolNames'>;

export interface AgentTeamCheckpointState {
  resume?: ResumeContext;
  revisions?: string[];
  brief?: { taskId: string; itemId: string };
  schemaVersion: typeof AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION;
  kind: 'agent_team';
  teamId: string;
  treeId: string;
  scope: SwarmRunScope;
  parentRunId: string;
  taskGraph: AgentTeamCheckpointNode[];
  mailbox: {
    nextSeq: number;
    committedCursor: number;
    pending: AgentTeamMailboxMessage[];
    consumedMessageIds: string[];
  };
  findings: Record<string, unknown>;
  decisions: Record<string, string>;
  errors: string[];
  completedNodeResultRefs: Record<string, string>;
  runningChildRefs: string[];
  pendingApprovalRefs: AgentTeamApprovalRef[];
  worktreeRefs: Record<string, string>;
  artifactRefs: Record<string, string[]>;
  cancelled: boolean;
  /** Graph Runner node-state projection; Durable Run remains the storage/lease authority. */
  graphCheckpoint?: GraphCheckpoint;
  updatedAt: number;
}

/** Trusted controller commands only. Never decoded from mailbox or tool content. */
export type TeamReview = {
  kind: 'return' | 'accept';
  submissionId: string;
  reviewerId: string;
};

export type TeamHandoff =
  | { kind: 'assign' | 'submit' | 'block' | 'cancel'; taskId: string; correction?: boolean }
  /** One member's receipt of a revision. The scope is public only for a member named to take it over. */
  | { kind: 'revise' | 'assign'; taskId: string; revision: number; assignment?: string }
  | { kind: 'checked'; reviewerId: string; taskId: string; round: number }
  | TeamReview;

export interface AgentTeamDurableController {
  recordBrief?(itemId: string): Promise<void>;
  prepareCorrection?(reviewerId: string, now?: number): Promise<AgentTask[]>;
  recordReview?(review: TeamReview, now?: number): Promise<void>;
  readonly scope: SwarmRunScope;
  readonly ownerEpoch: number;
  readonly traceContext?: RunTraceContext;
  getState(): AgentTeamCheckpointState;
  checkpoint(status?: Exclude<RunStatus, 'created' | 'completed' | 'failed' | 'cancelled'>): Promise<void>;
  projectGraphCheckpoint?(checkpoint: GraphCheckpoint): Promise<void>;
  markApprovalWaiting(approvalId: string, now?: number): Promise<void>;
  resolveApproval(approvalId: string, status: 'approved' | 'rejected' | 'cancelled', now?: number): Promise<void>;
  markNodeDispatched(task: AgentTask, now?: number): Promise<void>;
  markNodeWorktree(
    taskId: string,
    worktreeRef: string,
    now?: number,
    meta?: { worktreeBranch?: string; parentWorktreePath?: string; baseCommit?: string },
  ): Promise<void>;
  prepareMemberResume?(taskId: string, followUpMessage: string, now?: number): Promise<void>;
  markNodeTerminal(task: AgentTask, result: AgentTaskResult, now?: number): Promise<void>;
  /** Every member present receives the revision. Only assignees on the approved roster may start on it. */
  revise?(id: string, body: string, assignees?: readonly string[], now?: number): Promise<AgentTeamMailboxMessage[]>;
  enqueueMessage(agentId: string, body: string, from?: string, type?: string, now?: number, origin?: AgentTeamMailboxMessage['origin']): Promise<AgentTeamMailboxMessage>;
  consumeMessages(agentId: string, now?: number, ids?: string[]): Promise<AgentTeamMailboxMessage[]>;
  cancel(reason: string, now?: number): Promise<void>;
  /** Stop without a terminal status. A person decides what happens to the members left over. */
  requireReview?(reason: string, now?: number): Promise<void>;
  terminal(status: 'completed' | 'failed' | 'cancelled', reason?: string, now?: number): Promise<void>;
}

export interface AgentTeamParentProjectionInput {
  parentRunId: string;
  teamRunId: string;
  treeId: string;
  logicalOperationId: string;
  sideEffect: boolean;
  now: number;
  initialStatus?: 'created' | 'running';
}

export interface AgentTeamParentTerminalInput {
  parentRunId: string;
  teamRunId: string;
  status: 'completed' | 'failed' | 'cancelled';
  resultRef?: string;
  now: number;
}

export interface AgentTeamDurableParentHost {
  hasDurableOwner(runId: string): boolean;
  prepareAgentTeamChild(input: AgentTeamParentProjectionInput): Promise<void>;
  projectAgentTeamChildTerminal(input: AgentTeamParentTerminalInput): Promise<void>;
}

export interface AgentTeamDurableStartInput {
  resume?: ResumeContext;
  scope: SwarmRunScope;
  parentRunId: string;
  logicalOperationId: string;
  sideEffect: boolean;
  tasks: AgentTask[];
  model?: { provider: string; model: string };
  now?: number;
}

export interface AgentTeamDurableRuntimePort {
  start(input: AgentTeamDurableStartInput): Promise<AgentTeamDurableController>;
}

export function isAgentTeamCheckpointState(value: unknown): value is AgentTeamCheckpointState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Partial<AgentTeamCheckpointState>;
  return state.schemaVersion === AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION
    && state.kind === 'agent_team'
    && typeof state.teamId === 'string'
    && typeof state.treeId === 'string'
    && Array.isArray(state.taskGraph)
    && Boolean(state.mailbox && typeof state.mailbox.nextSeq === 'number');
}
