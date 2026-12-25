import { isStandaloneSpawnTrace, reconcileAgentNodeLifecycle } from './agentNodeLifecycle';
import { parseScopedSwarmAgentId, parseSwarmTraceStorageId } from '@shared/contract/swarm';
import { spawnLabel, agentNodeLabel, agentRoleLabel, backgroundTaskLabel, backgroundTaskLabels } from './agentRoleLabel';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '@shared/constants';
import { agentFailureCopy, backgroundTaskFailureCopy, isShellBackgroundTask, notDoneOutcome } from './agentFailureCopy';
import { duplicateManagedProcessRows } from './agentActivity';
import { languages } from '../i18n';
import { resolveAgentNodeOutcomeKey, type OutcomeKey } from '../i18n/outcomeWords';
import { agentFailureHostPhrases } from '../i18n/agentFailureHostPhrases';
import { useAppStore } from '../stores/appStore';
import {
  AgentFailureCode,
  agentFailureCodeFromCancellationReason,
  inferAgentFailureCode,
  isAgentFailureCode,
} from '@shared/contract/agentFailure';
// ============================================================================
// agentRows - 「本会话的代理」统一行模型（N-L6-AGENTVIEW）
// ----------------------------------------------------------------------------
// 一根脊柱的三个既有来源在这里并成一张行表：
//   1) Team 成员（useSessionMembers 的 MemberPill，含 standby 预选）
//   2) agentTree 快照节点（spawn/parallel/后台代理）
//   3) delegate_task 后台任务（backgroundTaskStore 的 Task）
// 节点结局由 resolveAgentNodeOutcomeKey 统一；去重规则只有 buildAgentRows 一处。
// 枚举值绝不直接铺给用户；状态词从共享 outcomeWords 投影。
// ============================================================================

import type { AgentTreeNode } from '@shared/contract/agentTree';
import type { Task, TaskStatus } from '@shared/contract/backgroundTask';

/** 用户可见四态 + 待命（预选名单）。 */
export type AgentRowStatus = 'working' | 'done' | 'failed' | 'cancelled' | 'waiting' | 'standby';

type AgentRowKind = 'expert' | 'agent' | 'task';

/** Team 成员入参的最小结构（MemberPill 天然满足；这里结构化解耦，避免 utils → 组件反向依赖）。 */
export interface MemberRowSource {
  key: string;
  roleId: string;
  name: string;
  profession?: string;
  /** Render-time localized copies (display only). */
  displayName?: string;
  displayProfession?: string;
  icon?: string;
  status: 'standby' | 'running' | 'completed' | 'failed' | 'cancelled';
  isLead: boolean;
  standbyKey?: string;
  /** Swarm 账本记录的改动文件；只读 explore 为 []。 */
  filesChanged?: readonly string[];
  /** 最近可见进展的活锚点（contextSnapshot.lastUpdated，只从活源取，不回落 startTime）；无进展提示（agentRowStall）用它算空转。 */
  lastActivityAt?: number;
  error?: string | null;
  failureCategory?: string | null;
  agent?: {
    error?: string | null;
    worktreePath?: string;
    worktreeBranch?: string;
    parentWorktreePath?: string;
  };
  record?: { status?: import('@shared/contract/swarmTrace').SwarmRunAgentRecord['status']; runId?: string; error?: string | null; failureCategory?: string | null };
}

export interface AgentRowWorktreeInfo {
  status: 'active' | 'preserved';
  path?: string;
  branch?: string;
  parentPath?: string;
  changedFileCount?: number;
}

export interface AgentRow {
  key: string;
  kind: AgentRowKind;
  roleId?: string;
  name: string;
  profession?: string;
  /** Render-time localized name/profession; render with `displayName ?? name`. Never send or store these. */
  displayName?: string;
  displayProfession?: string;
  icon?: string;
  isLead: boolean;
  status: AgentRowStatus;
  /**
   * 等你授权。工具步人话不进这一行（N-ASKUSER-ONE-SIGNAL）：
   * 面板只报状态，细节在点进成员视图之后。
   */
  hold?: 'approval';
  failureReason?: string;
  failureCode?: AgentFailureCode;
  stoppable: boolean;
  tokens?: number;
  /** Swarm 账本记录的改动文件；只读 explore 为 []。 */
  filesChanged?: readonly string[];
  /** Preserved or active isolated git copy for this member, ready for review integration. */
  worktreeInfo?: AgentRowWorktreeInfo;
  /** 原始引用：成员视图 / 行级停 / 头像用。 */
  member?: MemberRowSource;
  node?: AgentTreeNode;
  /** Resolved display lifecycle; node remains the unmodified host snapshot. */
  outcomeKey?: OutcomeKey;
  task?: Task;
}

/** Background tasks and member-only ledgers retain their own lifecycle contract. */
const TASK_ROW_STATUS_TABLE: Record<TaskStatus, AgentRowStatus> = {
  queued: 'working',
  running: 'working',
  paused: 'working',
  waiting_input: 'waiting',
  stalled: 'waiting',
  completed: 'done',
  cancelled: 'cancelled',
  failed: 'failed',
  expired: 'failed',
  orphaned: 'failed',
};

function agentRowStatus(status: TaskStatus): AgentRowStatus {
  return TASK_ROW_STATUS_TABLE[status];
}

function nodeRowStatus(outcome: OutcomeKey): AgentRowStatus {
  if (outcome === 'working') return 'working';
  if (outcome === 'waiting-input') return 'waiting';
  if (outcome === 'completed') return 'done';
  return outcome === 'cancelled-by-user' ? 'cancelled' : 'failed';
}

function memberRowStatus(status: MemberRowSource['status']): AgentRowStatus {
  if (status === 'standby') return 'standby';
  return agentRowStatus(status);
}

const PERSISTED_FAILURE_CATEGORY_CODES: Readonly<Record<string, AgentFailureCode>> = {
  worktree_create_failed: AgentFailureCode.WorktreeCreateFailed,
  timeout: AgentFailureCode.Timeout,
  permission: AgentFailureCode.PermissionDenied,
  cancelled: AgentFailureCode.CancelledByUser,
  interrupted_by_restart: AgentFailureCode.ParentGone,
  rate_limit: AgentFailureCode.ModelError,
  network: AgentFailureCode.ModelError,
  parse_error: AgentFailureCode.ModelError,
  unknown: AgentFailureCode.Unknown,
};

function inferPersistedMemberFailureCode(rawError: string, rawCategory: string): AgentFailureCode | undefined {
  if (!rawError && !rawCategory) return undefined;
  if (isAgentFailureCode(rawCategory)) return rawCategory;
  if (rawCategory === 'interrupted_by_restart') return AgentFailureCode.ParentGone;
  if (rawError && Object.hasOwn(agentFailureHostPhrases, rawError)) {
    return agentFailureHostPhrases[rawError];
  }
  const fromCancellation = agentFailureCodeFromCancellationReason(rawError);
  if (fromCancellation) return fromCancellation;
  const categoryCode = PERSISTED_FAILURE_CATEGORY_CODES[rawCategory];
  if (!rawError) return categoryCode ?? AgentFailureCode.Unknown;
  return inferAgentFailureCode({
    error: rawError,
    defaultCode: categoryCode ?? AgentFailureCode.Unknown,
  });
}

function memberFailureCode(member: MemberRowSource): AgentFailureCode | undefined {
  if (member.status !== 'failed' && member.status !== 'cancelled') return undefined;
  const rawError = (member.error ?? member.record?.error ?? member.agent?.error ?? '').trim();
  const rawCategory = (member.failureCategory ?? member.record?.failureCategory ?? '').trim();
  return inferPersistedMemberFailureCode(rawError, rawCategory);
}

/** delegate_task 后台任务与 agentTree 节点的关联键：id / runId / metadata.childRunId 任一相等即同一个代理。 */
function taskLinkedNodeId(task: Task, nodeIds: ReadonlySet<string>): string | undefined {
  if (nodeIds.has(task.id)) return task.id;
  if (task.runId && nodeIds.has(task.runId)) return task.runId;
  const childRunId = task.metadata?.childRunId;
  if (typeof childRunId === 'string' && nodeIds.has(childRunId)) return childRunId;
  return undefined;
}

function memberWorktreeInfo(member: MemberRowSource): AgentRowWorktreeInfo | undefined {
  const path = member.agent?.worktreePath;
  const branch = member.agent?.worktreeBranch;
  if (!path && !branch) return undefined;
  return {
    status: member.status === 'running' ? 'active' : 'preserved',
    ...(path ? { path } : {}),
    ...(branch ? { branch } : {}),
    ...(member.agent?.parentWorktreePath ? { parentPath: member.agent.parentWorktreePath } : {}),
    ...(member.filesChanged?.length ? { changedFileCount: member.filesChanged.length } : {}),
  };
}

function nodeWorktreeInfo(node: AgentTreeNode): AgentRowWorktreeInfo | undefined {
  const wt = node.worktreeState;
  if (!wt || (wt.status !== 'active' && wt.status !== 'preserved')) return undefined;
  return {
    status: wt.status,
    ...(wt.path ? { path: wt.path } : {}),
    ...(wt.branch ? { branch: wt.branch } : {}),
    ...(wt.changedFiles?.length ? { changedFileCount: wt.changedFiles.length } : {}),
  };
}

export function buildAgentRows(input: {
  members: MemberRowSource[];
  nodes: AgentTreeNode[];
  tasks: Task[];
  /** 调用方传会话账本全集算出的名字，避免子集序号与其他视图错位 */
  taskLabels?: ReadonlyMap<string, string>;
}): AgentRow[] {
  const { members, nodes, tasks } = input;
  const t = languages[useAppStore.getState().language] ?? languages.zh;
  const taskLabels = input.taskLabels ?? backgroundTaskLabels(tasks, t);
  const rows: AgentRow[] = [];
  const memberById = new Map(members.map((member) => [member.key, member]));
  // Keep the process row so Stop still targets the running command.
  const duplicateTasks = duplicateManagedProcessRows(tasks);
  const allNodeIds = new Set(nodes.map((node) => node.id));
  const duplicateNodeIds = new Set([...duplicateTasks].map((task) => taskLinkedNodeId(task, allNodeIds)));

  for (const member of members) {
    const standalone = isStandaloneSpawnTrace(member.key, member.record?.runId);
    // The ledger can arrive before the tree, including after a reload.
    const localId = parseScopedSwarmAgentId(member.key)?.localAgentId;
    const parallel = localId?.startsWith(`agent_${member.roleId}_`) && /^\d+$/.test(localId.slice(localId.lastIndexOf('_') + 1));
    const spawned = standalone || parallel;
    const generated = member.name === member.roleId || (parallel && member.name.startsWith(`${member.roleId}-`)
      && /^\d+$/.test(member.name.slice(member.roleId.length + 1)));
    const name = spawned
      ? spawnLabel(generated ? undefined : member.name, member.roleId, t.agentRoleLabels)
      : member.status !== 'standby' && member.name === member.roleId
        ? agentRoleLabel(member.roleId, t.agentRoleLabels) : member.name;
    const failureCode = memberFailureCode(member);
    rows.push({
      key: member.key,
      kind: 'expert',
      roleId: member.roleId,
      name,
      outcomeKey: spawned && member.status === 'completed' ? 'completed' : undefined,
      profession: member.profession,
      displayName: !spawned && member.displayName !== undefined && member.displayName !== member.name ? member.displayName : undefined,
      displayProfession: member.displayProfession !== member.profession ? member.displayProfession : undefined,
      icon: member.icon,
      isLead: member.isLead,
      status: memberRowStatus(member.status),
      failureReason: failureCode ? agentFailureCopy(failureCode, t) ?? undefined : undefined,
      failureCode,
      stoppable: member.status === 'running',
      filesChanged: member.filesChanged,
      worktreeInfo: memberWorktreeInfo(member),
      member,
    });
  }

  const nodeIds = new Set<string>();
  for (const candidate of nodes) {
    const member = memberById.get(candidate.id);
    if (!member && duplicateNodeIds.has(candidate.id)) continue;
    const node = reconcileAgentNodeLifecycle(candidate, member);
    const outcome = resolveAgentNodeOutcomeKey(node.status, node.failureCode);
    // Team 成员同时出现在 spawnGuard/parallelCoordinator 里：专家行已经代表他，不重复列；
    // 但节点上的最近工具步/预算是真数据，并回专家行
    if (member) {
      const row = rows.find((candidate) => candidate.key === node.id);
      if (row) {
        row.node = candidate;
        row.outcomeKey = outcome;
        const fromNode = nodeWorktreeInfo(candidate);
        if (fromNode) {
          row.worktreeInfo = {
            ...row.worktreeInfo,
            ...fromNode,
            parentPath: row.worktreeInfo?.parentPath,
          };
        }
        const traceId = member.record?.runId;
        const legacyUnnamed = t === languages.en && member.name === member.roleId
          && !parseSwarmTraceStorageId(traceId ?? '');
        if (node.explicitName !== undefined || (node.background && (isStandaloneSpawnTrace(member.key, traceId) || legacyUnnamed))) {
          row.name = agentNodeLabel(node, t.agentRoleLabels);
          row.displayName = undefined;
        }
        // Explicit lifecycle wins; weak unknown contexts retain the member terminal above.
        row.status = nodeRowStatus(outcome);
        row.stoppable = row.status === 'working';
        if (typeof node.budgetSummary.tokensUsed === 'number') row.tokens = node.budgetSummary.tokensUsed;
        if (row.status !== 'failed' && row.status !== 'cancelled') {
          row.failureReason = undefined;
          row.failureCode = undefined;
        } else {
          const liveFailureReason = node.failureCode || node.failureReason
            ? agentFailureCopy(node.failureCode, t, node.failureReason) ?? undefined
            : undefined;
          row.failureReason = liveFailureReason
            ?? row.failureReason
            ?? (agentFailureCopy(node.failureCode, t, node.failureReason) ?? undefined);
          row.failureCode = node.failureCode ?? row.failureCode;
        }
      }
      continue;
    }
    nodeIds.add(node.id);
    const status = nodeRowStatus(outcome);
    rows.push({
      key: node.id,
      kind: 'agent',
      roleId: node.role,
      name: agentNodeLabel(node, t.agentRoleLabels),
      isLead: false,
      status,
      failureReason: agentFailureCopy(node.failureCode, t, node.failureReason) ?? undefined,
      failureCode: status === 'failed' || status === 'cancelled' ? node.failureCode : undefined,
      stoppable: status === 'working',
      tokens: node.budgetSummary.tokensUsed,
      worktreeInfo: nodeWorktreeInfo(candidate),
      node: candidate,
      outcomeKey: outcome,
    });
  }

  // 助手自报没做完时，它名下的 Bash 行（shell Task.toolCallId = 助手 progress.bashSteps[].callId）不能显示成「完成」；
  // 行自己的退出码照实保留，只是状态词不报完成。
  const notDoneBashCalls = new Set(tasks.filter(notDoneOutcome).flatMap((task) => (
    task.progress?.bashSteps?.flatMap((step) => (step.callId ? [step.callId] : [])) ?? [])));
  for (const task of tasks) {
    if (duplicateTasks.has(task)) continue;
    const masked = isShellBackgroundTask(task) && task.status === 'completed'
      && !!task.toolCallId && notDoneBashCalls.has(task.toolCallId);
    const takeover = task.failure?.reason === BACKGROUND_TASK_BROWSER_TAKEOVER;
    const queued = task.source === 'session_command_center' && task.status === 'queued';
    const status = queued ? 'standby' : takeover ? 'waiting' : masked ? 'failed' : agentRowStatus(task.status);
    const incomplete = task.failure?.reason === BACKGROUND_TASK_DELETE_INCOMPLETE;
    const name = taskLabels.get(task.id) ?? backgroundTaskLabel(task, t);
    const linkedNodeId = taskLinkedNodeId(task, nodeIds);
    if (linkedNodeId) {
      // 同一个代理在 agentTree 与 Task 两边都有：只留节点行，把 Task 挂上去供成员视图取产出
      const row = rows.find((candidate) => candidate.key === linkedNodeId);
      if (row) {
        row.task = task;
        if (task.source === 'session_command_center' || task.metadata?.shortName) row.displayName = name;
        if (queued) {
          row.status = 'standby';
          row.outcomeKey = undefined;
        } else if (takeover) {
          row.status = 'waiting';
          row.outcomeKey = 'waiting-user-action';
          row.failureReason = undefined;
          row.stoppable = false;
        } else if (incomplete) {
          row.status = 'failed';
          row.outcomeKey = 'delete-incomplete';
          row.failureReason = backgroundTaskFailureCopy(task, t) ?? undefined;
          row.stoppable = false;
        } else if (notDoneOutcome(task)) {
          row.status = 'failed';
          row.failureReason = backgroundTaskFailureCopy(task, t) ?? undefined;
          row.stoppable = false;
        }
      }
      continue;
    }
    rows.push({
      key: task.id,
      kind: 'task',
      name,
      isLead: false,
      status,
      failureReason: takeover ? undefined : masked ? t.backgroundPanel.shellOfNotDoneTask : backgroundTaskFailureCopy(task, t) ?? undefined,
      outcomeKey: takeover ? 'waiting-user-action' : incomplete ? 'delete-incomplete' : undefined,
      stoppable: queued || status === 'working',
      task,
    });
  }

  return rows;
}

/** 审批请求点名的代理，行上改报「需要授权」。点不到具体人就不猜。 */
export function applyMemberHolds(
  rows: AgentRow[],
  approvalIds: ReadonlySet<string>,
): AgentRow[] {
  if (approvalIds.size === 0) return rows;
  return rows.map((row) => {
    const ids = [row.key, row.node?.id, row.task?.id, row.task?.runId].filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    return ids.some((id) => approvalIds.has(id)) ? { ...row, hold: 'approval' } : row;
  });
}
