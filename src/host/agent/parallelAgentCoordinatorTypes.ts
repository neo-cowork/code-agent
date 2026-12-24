import type { AgentFailureCode } from '../../shared/contract/agentFailure';
import type { AgentEngineKind } from '../../shared/contract/agentEngine';
import {
  getSwarmRunScopeKey,
  type SwarmAgentContextSnapshot,
  type SwarmRunScope,
} from '../../shared/contract/swarm';
import { AGENT_TIMEOUTS } from '../../shared/constants';
import type { SubagentResult } from './subagentExecutorTypes';

type CheckStep =
  /** hidden: role ids that must not reach the user, fixed by the host when the run is compiled. */
  | { kind: 'author'; source: string; hidden?: string[] }
  | { kind: 'review'; source: string; authorId: string; additional?: { source: string; authorId: string }[] }
  | { kind: 'lead' };

interface CheckReceipt {
  authorId: string;
  reviewerId: string;
  artifact: string;
  revision: string;
  source: string;
  passed: boolean;
  evidence: string;
}

export interface AgentTask {
  division?: 'chat' | 'library';
  check?: CheckStep;
  previous?: AgentTaskResult;
  id: string;
  role: string;
  /** 该成员实际跑的引擎。缺省按角色注册表，再缺省 native。 */
  engine?: AgentEngineKind;
  /** 实例显示名（模型给 name 或同角色去重后的 role-N）；缺省时展示层回退 role */
  name?: string;
  explicitName?: string | null;
  task: string;
  systemPrompt?: string;
  tools: string[];
  maxIterations?: number;
  dependsOn?: string[];
  ownedPaths?: string[];
  priority?: number;
  waitFor?: 'handoff' | 'input' | 'assignment' | 'observe';
  maxBudget?: number;
  /** True for tool-write-readonly roles; readonly roles stay on shared cwd without worktree overhead. */
  readonly?: boolean;
  /** Optional explicit worktree isolation override. */
  isolation?: 'worktree' | 'none';
  /** Preserved isolated worktree path (e.g. across recovery or in-place resume). */
  worktreePath?: string;
  /** Isolated git worktree branch name. */
  worktreeBranch?: string;
  /** Parent repository path from which the worktree was branched. */
  parentWorktreePath?: string;
}

export interface AgentTaskResult extends SubagentResult {
  receipt?: CheckReceipt;
  reviews?: CheckReceipt[];
  taskId: string;
  role: string;
  startTime: number;
  endTime: number;
  duration: number;
  blocked?: boolean;
  cancelled?: boolean;
  failureCode?: AgentFailureCode;
  worktreePath?: string;
  worktreeBranch?: string;
  parentWorktreePath?: string;
}

export interface ParallelExecutionResult {
  success: boolean;
  results: AgentTaskResult[];
  totalDuration: number;
  parallelism: number;
  errors: Array<{ taskId: string; error: string }>;
}

export type ParallelAgentTaskSnapshotStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'blocked';

export interface ParallelAgentTaskSnapshot {
  explicitName?: string | null;
  taskId: string;
  role: string;
  task: string;
  tools: string[];
  dependsOn?: string[];
  status: ParallelAgentTaskSnapshotStatus;
  result?: AgentTaskResult;
  error?: string;
  failureCode?: AgentFailureCode;
  startedAt?: number;
  completedAt?: number;
  duration?: number;
  worktreePath?: string;
  worktreeBranch?: string;
  parentWorktreePath?: string;
}

export type ParallelCoordinatorTerminalStatus = 'completed' | 'failed' | 'cancelled';

export interface CompletedParallelCoordinatorTaskSnapshot {
  explicitName?: string | null;
  taskId: string;
  role: string;
  status: ParallelAgentTaskSnapshotStatus;
  error?: string;
  failureCode?: AgentFailureCode;
  startedAt?: number;
  completedAt?: number;
  duration?: number;
  worktreePath?: string;
  worktreeBranch?: string;
  parentWorktreePath?: string;
}

export interface CompletedParallelCoordinatorSnapshot {
  scope: SwarmRunScope;
  status: ParallelCoordinatorTerminalStatus;
  completedAt: number;
  tasks: readonly CompletedParallelCoordinatorTaskSnapshot[];
}

export interface SharedContext {
  findings: Map<string, unknown>;
  files: Map<string, string>;
  decisions: Map<string, string>;
  errors: string[];
  lastUpdated: Map<string, number>;
}

export type CoordinatorEventType =
  | 'task:start'
  | 'task:progress'
  | 'task:worktree'
  | 'task:complete'
  | 'task:error'
  | 'discovery'
  | 'all:complete';

export interface CoordinatorEvent {
  type: CoordinatorEventType;
  taskId?: string;
  data?: unknown;
}

export interface TaskProgressEvent {
  taskId: string;
  role: string;
  snapshot: SwarmAgentContextSnapshot;
}

export interface CoordinatorConfig {
  maxParallelTasks: number;
  taskTimeout: number;
  enableSharedContext: boolean;
  aggregateResults: boolean;
}

export function isSameRunScope(left: SwarmRunScope, right: SwarmRunScope): boolean {
  return getSwarmRunScopeKey(left) === getSwarmRunScopeKey(right);
}

export const DEFAULT_COORDINATOR_CONFIG: CoordinatorConfig = {
  maxParallelTasks: 4,
  taskTimeout: AGENT_TIMEOUTS.PARALLEL_TASK,
  enableSharedContext: true,
  aggregateResults: true,
};

export const LEGACY_COORDINATOR_SCOPE: SwarmRunScope = {
  sessionId: '__legacy__',
  runId: '__legacy__',
  treeId: '__legacy__',
};

export function isLegacyCoordinatorScope(scope: SwarmRunScope): boolean {
  return isSameRunScope(scope, LEGACY_COORDINATOR_SCOPE);
}
