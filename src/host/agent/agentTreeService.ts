import { agentFailureReasonText } from './subagentFailureReason';
import {
  AgentFailureCode,
  inferAgentFailureCode,
} from '../../shared/contract/agentFailure';
import type {
  AgentTreeBudgetSummary,
  AgentTreeEventSummary,
  AgentTreeNode,
  AgentTreeNodeSource,
  AgentTreeNodeStatus,
  AgentTreeSnapshot,
  AgentWorktreeArtifact,
  AgentTreeWorktreeState,
} from '../../shared/contract/agentTree';
import type { BashStep } from '../../shared/contract/backgroundTask';
import type { EvidenceRef } from '../../shared/contract/evidence';
import type { ManagedAgentStatus } from './spawnGuard';
import { getSpawnGuard } from './spawnGuard';
import { getParallelAgentCoordinatorRegistry } from './parallelAgentCoordinatorRegistry';
import {
  getParallelAgentCoordinator,
  type AgentTaskResult,
  type ParallelAgentTaskSnapshot,
  type ParallelAgentTaskSnapshotStatus,
} from './parallelAgentCoordinator';
import {
  getBackgroundSubagentRegistry,
  type BackgroundSubagentHandle,
} from './backgroundSubagentRegistry';
import {
  getSubagentContextStore,
  type SubagentContextRecord,
} from '../context/subagentContextStore';
import type { SubagentResult } from './subagentExecutorTypes';
import { listAgentWorktreeArtifacts } from './agentWorktree';
import { bashStepDescription, extractToolStepAction, extractToolStepTarget } from './toolStepTarget';
import { toolNotRunCallIds, toolRanFailedCallIds, toolSucceededCallIds } from './bashStepOutcome';
import { getFileOwnershipRegistry } from '../services/infra/fileOwnershipRegistry';
import { stripWorkdirPrefix } from './workdirPrefix';
import { cleanDisplayText, resolveSessionWorkspaceRoot, shortenDisplayPaths } from './workspacePathDisplay';

export interface AgentTreeSpawnAgentSource {
  background?: boolean;
  id: string;
  role: string;
  treeId?: string;
  sessionId?: string;
  completion?: { title?: string };
  parentId?: string;
  status: ManagedAgentStatus;
  task: string;
  result?: SubagentResult;
  error?: string;
  createdAt?: number;
  completedAt?: number;
}

export interface AgentTreeSnapshotSources {
  sessionId?: string;
  now?: number;
  spawnAgents?: AgentTreeSpawnAgentSource[];
  parallelTasks?: ParallelAgentTaskSnapshot[];
  contextRecords?: SubagentContextRecord[];
  backgroundAgents?: BackgroundSubagentHandle[];
  worktrees?: AgentWorktreeArtifact[];
  /** 文件所有权冲突（调用方从 fileOwnershipRegistry 取；缺省 = 无冲突）。 */
  ownershipConflicts?: Array<{ path: string; ownerAgentId: string; requesterAgentId: string }>;
  /** 会话工作区根：展示侧把区内绝对路径改写成 ./相对路径；缺省时所有绝对路径按「区外」处理。 */
  workspaceRoot?: string;
}

export interface GetAgentTreeSnapshotOptions {
  sessionId?: string;
  now?: number;
  worktrees?: AgentWorktreeArtifact[];
}

const STATUS_PRIORITY: Record<AgentTreeNodeSource, number> = {
  agentWorktree: 10,
  subagentContext: 20,
  backgroundRegistry: 50,
  parallelCoordinator: 60,
  spawnGuard: 100,
};

/**
 * 本进程启动时刻。subagent 都活在宿主进程内、没有跨重启存活的形态——
 * 一条 context 记录的最后更新早于这个时刻，说明写它的执行方已随上一次
 * 退出死亡（N-STALE-AGENT-CHIP-AFTER-QUIT：重启后成员条谎报「N 个代理工作中」）。
 */
const HOST_PROCESS_BOOT_MS = Date.now() - process.uptime() * 1000;

function defaultWorktreeState(): AgentTreeWorktreeState {
  return { status: 'none' };
}

function statusLabel(status: AgentTreeNodeStatus): string {
  switch (status) {
    case 'queued':
      return '等待开始';
    case 'running':
    case 'running-recovered':
      return '正在处理';
    case 'dead-log-only':
      return '只剩日志记录';
    case 'completed':
      return '已完成';
    case 'failed':
      return '遇到问题';
    case 'cancelled':
      return '已取消';
    case 'killed':
      return '已强制结束';
    case 'blocked':
      return '被前置条件卡住';
    case 'unknown':
    default:
      return '状态待确认';
  }
}

function truncate(value: string | undefined, maxLength = 220): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function makeNode(id: string, role = 'agent'): AgentTreeNode {
  return {
    id,
    role,
    status: 'unknown',
    statusLabel: statusLabel('unknown'),
    children: [],
    worktreeState: defaultWorktreeState(),
    budgetSummary: {},
    evidenceRefs: [],
    sources: [],
  };
}

function ensureNode(nodes: Map<string, AgentTreeNode>, id: string, role?: string): AgentTreeNode {
  const existing = nodes.get(id);
  if (existing) {
    if (role && existing.role === 'agent') existing.role = role;
    return existing;
  }
  const node = makeNode(id, role);
  nodes.set(id, node);
  return node;
}

function addSource(node: AgentTreeNode, source: AgentTreeNodeSource): void {
  if (!node.sources.includes(source)) node.sources.push(source);
}

function applyStatus(
  node: AgentTreeNode,
  status: AgentTreeNodeStatus,
  source: AgentTreeNodeSource,
  statusPriorities: Map<string, number>,
): void {
  const priority = STATUS_PRIORITY[source];
  const currentPriority = statusPriorities.get(node.id) ?? -1;
  if (priority >= currentPriority) {
    node.status = status;
    node.statusLabel = statusLabel(status);
    statusPriorities.set(node.id, priority);
  }
}

function applyFailure(node: AgentTreeNode, code?: AgentFailureCode, reason?: string): void {
  if (!code) return;
  node.failureCode = code;
  node.failureReason = reason ?? agentFailureReasonText(code);
}

function setLastEvent(node: AgentTreeNode, event: AgentTreeEventSummary): void {
  const currentAt = node.lastEvent?.at ?? 0;
  const nextAt = event.at ?? currentAt;
  if (!node.lastEvent || nextAt >= currentAt) {
    node.lastEvent = event;
  }
}

function mergeBudget(
  target: AgentTreeBudgetSummary,
  source: AgentTreeBudgetSummary,
): AgentTreeBudgetSummary {
  const merged: AgentTreeBudgetSummary = { ...target };
  if (typeof source.costUsd === 'number') merged.costUsd = source.costUsd;
  if (typeof source.tokensUsed === 'number') merged.tokensUsed = source.tokensUsed;
  if (typeof source.maxTokens === 'number') merged.maxTokens = source.maxTokens;
  if (typeof source.usagePercent === 'number') merged.usagePercent = source.usagePercent;
  if (typeof source.iterations === 'number') merged.iterations = source.iterations;
  if (typeof source.toolCalls === 'number') merged.toolCalls = source.toolCalls;
  return merged;
}

function budgetFromResult(result?: SubagentResult | AgentTaskResult): AgentTreeBudgetSummary {
  if (!result) return {};
  return {
    ...(typeof result.cost === 'number' ? { costUsd: result.cost } : {}),
    ...(typeof result.tokensUsed === 'number' ? { tokensUsed: result.tokensUsed } : {}),
    ...(typeof result.iterations === 'number' ? { iterations: result.iterations } : {}),
    ...(Array.isArray(result.toolsUsed) ? { toolCalls: result.toolsUsed.length } : {}),
  };
}

function budgetFromContext(record: SubagentContextRecord): AgentTreeBudgetSummary {
  const snapshot = record.snapshot;
  if (!snapshot) return {};
  return {
    ...(typeof snapshot.currentTokens === 'number' ? { tokensUsed: snapshot.currentTokens } : {}),
    ...(typeof snapshot.maxTokens === 'number' ? { maxTokens: snapshot.maxTokens } : {}),
    ...(typeof snapshot.usagePercent === 'number' ? { usagePercent: snapshot.usagePercent } : {}),
  };
}

function managedStatusToTree(status: ManagedAgentStatus): AgentTreeNodeStatus {
  return status;
}

function parallelStatusToTree(status: ParallelAgentTaskSnapshotStatus): AgentTreeNodeStatus {
  switch (status) {
    case 'pending':
      return 'queued';
    case 'running':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'blocked':
      return 'blocked';
    default:
      return 'unknown';
  }
}

function backgroundStatusToTree(
  status: BackgroundSubagentHandle['status'],
  failureCode?: BackgroundSubagentHandle['failureCode'],
): AgentTreeNodeStatus {
  // 用户/父任务取消在登记表里记为 failed + CancelledBy*；树里按「已取消」呈现，不能冒充失败。
  if (status === 'failed' && (failureCode === AgentFailureCode.CancelledByUser
    || failureCode === AgentFailureCode.CancelledByParent)) return 'cancelled';
  switch (status) {
    case 'running':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return 'unknown';
  }
}

function activeToolFromContext(record: SubagentContextRecord): string | undefined {
  const tools = record.snapshot?.tools;
  return tools && tools.length > 0 ? tools[tools.length - 1] : undefined;
}

function toolFailedCallIds(messages: SubagentContextRecord['messages']): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) if (result.success === false) ids.add(result.toolCallId);
  }
  return ids;
}

function lastToolStepFromContext(record: SubagentContextRecord) {
  const tool = activeToolFromContext(record);
  if (!tool) return undefined;

  const notRun = toolNotRunCallIds(record.messages, record.snapshot?.bashSteps);
  const failedCallIds = toolFailedCallIds(record.messages);
  const succeededCallIds = toolSucceededCallIds(record.messages, record.snapshot?.bashSteps, record.snapshot?.toolSteps);
  // 置顶句和下面的步骤行同口径：执行器快照里落了 failed 的调用也算失败（执行器落盘的消息里只有文本结果，快照是唯一的来源）
  for (const step of record.snapshot?.bashSteps ?? []) {
    if (step.failed && step.callId) failedCallIds.add(step.callId);
  }
  for (let messageIndex = record.messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = record.messages[messageIndex];
    const calls = message.toolCalls ?? [];
    for (let callIndex = calls.length - 1; callIndex >= 0; callIndex -= 1) {
      const call = calls[callIndex];
      if (call.name !== tool) continue;
      const target = extractToolStepTarget(call.arguments, call.name);
      const action = extractToolStepAction(call.arguments);
      const description = bashStepDescription(call.name, call.arguments);
      const isBash = call.name === 'Bash' || call.name === 'bash';
      return {
        tool,
        ...(target ? { target } : {}),
        ...(action ? { action } : {}),
        ...(description ? { description } : {}),
        ...(isBash ? { callId: call.id } : {}),
        ...(isBash && notRun.has(call.id)
          ? { notRun: true }
          : failedCallIds.has(call.id)
            ? { failed: true }
            : isBash && succeededCallIds.has(call.id)
              ? { succeeded: true }
              : {}),
        at: message.timestamp || record.snapshot?.lastUpdated || record.updatedAt,
      };
    }
  }

  return {
    tool,
    at: record.snapshot?.lastUpdated || record.updatedAt,
  };
}

function bashStepsFromContext(record: SubagentContextRecord): BashStep[] | undefined {
  const steps: BashStep[] = [];
  const notRun = toolNotRunCallIds(record.messages, record.snapshot?.bashSteps);
  const failed = toolRanFailedCallIds(record.messages, record.snapshot?.bashSteps);
  const succeeded = toolSucceededCallIds(record.messages, record.snapshot?.bashSteps, record.snapshot?.toolSteps);
  for (const message of record.messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== 'Bash' && call.name !== 'bash') continue;
      const description = bashStepDescription(call.name, call.arguments);
      steps.push({
        ...(description ? { description } : {}),
        command: extractToolStepTarget(call.arguments) ?? '',
        callId: call.id,
        // 未执行优先于失败，失败优先于成功：按 callId 精确落标
        ...(notRun.has(call.id)
          ? { notRun: true }
          : failed.has(call.id)
            ? { failed: true }
            : succeeded.has(call.id)
              ? { succeeded: true }
              : {}),
      });
    }
  }
  return steps.length > 0 ? steps.slice(-20) : undefined;
}

/** Executor observability lines ("Calling Read({...})") are replay data, not card copy. */
function isToolCallObservation(text: string | undefined): boolean {
  if (!text) return false;
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((line) => /^Calling \S+\(/.test(line));
}

/**
 * 模型/工具文本 → 卡片可显文本：cleanDisplayText（剥前缀、丢回放行、缩短路径）
 * 之后再截断到卡片长度。拿不到自然语言剩余时返回 undefined——调用方保留
 * 上一条好值或中性兜底，绝不把回放怼到卡片上。
 */
function toDisplayText(text: string | undefined, workspaceRoot: string | undefined): string | undefined {
  const cleaned = cleanDisplayText(text, workspaceRoot);
  return cleaned === undefined ? undefined : truncate(cleaned);
}

function progressFromContext(
  record: SubagentContextRecord,
  workspaceRoot: string | undefined,
): string | undefined {
  const previews = record.snapshot?.previews;
  if (previews && previews.length > 0) {
    for (let i = previews.length - 1; i >= 0; i -= 1) {
      const text = previews[i]?.contentPreview;
      if (isToolCallObservation(text)) continue;
      const cleaned = toDisplayText(text, workspaceRoot);
      if (cleaned) return cleaned;
    }
    return undefined;
  }
  for (let i = record.messages.length - 1; i >= 0; i -= 1) {
    const message = record.messages[i];
    const text = typeof message?.content === 'string' ? message.content : undefined;
    if (isToolCallObservation(text)) continue;
    const cleaned = toDisplayText(text, workspaceRoot);
    if (cleaned) return cleaned;
  }
  return undefined;
}

function resultProgress(
  result: SubagentResult | AgentTaskResult | undefined,
  workspaceRoot: string | undefined,
): string | undefined {
  return toDisplayText(result?.success ? result.output : result?.error, workspaceRoot);
}

function addEvidenceRefs(node: AgentTreeNode, refs?: EvidenceRef[]): void {
  if (!refs || refs.length === 0) return;
  const known = new Set(node.evidenceRefs.map((ref) => ref.id));
  for (const ref of refs) {
    if (known.has(ref.id)) continue;
    node.evidenceRefs.push(ref);
    known.add(ref.id);
  }
}

function mergeSpawnAgent(
  nodes: Map<string, AgentTreeNode>,
  statusPriorities: Map<string, number>,
  agent: AgentTreeSpawnAgentSource,
  workspaceRoot: string | undefined,
): void {
  const node = ensureNode(nodes, agent.id, agent.role);
  addSource(node, 'spawnGuard');
  node.background = agent.background ?? false;
  node.role = agent.role;
  node.task = shortenDisplayPaths(stripWorkdirPrefix(agent.task), workspaceRoot);
  if (agent.parentId) node.parentId = agent.parentId;
  if (agent.createdAt) node.createdAt = agent.createdAt;
  if (agent.completedAt) node.completedAt = agent.completedAt;
  node.updatedAt = agent.completedAt ?? agent.createdAt ?? node.updatedAt;
  applyStatus(node, managedStatusToTree(agent.status), 'spawnGuard', statusPriorities);
  node.budgetSummary = mergeBudget(node.budgetSummary, budgetFromResult(agent.result));

  const code = agent.result?.success === false || agent.status === 'failed' || agent.status === 'cancelled' || agent.status === 'killed'
    ? inferAgentFailureCode({
        failureCode: agent.result?.failureCode,
        cancellationReason: agent.result?.cancellationReason,
        error: agent.error ?? agent.result?.error,
        defaultCode: agent.status === 'cancelled'
          ? AgentFailureCode.CancelledByUser
          : agent.status === 'failed'
            ? AgentFailureCode.ModelError
            : AgentFailureCode.Unknown,
      })
    : undefined;
  applyFailure(node, code);

  const taskDisplay = toDisplayText(agent.task, workspaceRoot);
  const progress = resultProgress(agent.result, workspaceRoot) ?? taskDisplay;
  if (progress) node.progress = progress;
  setLastEvent(node, {
    summary: agent.status === 'completed'
      ? `已完成：${progress ?? agent.role}`
      : agent.status === 'failed'
        ? `遇到问题：${progress ?? toDisplayText(agent.error, workspaceRoot) ?? agent.role}`
        : agent.status === 'cancelled'
          ? `已取消：${progress ?? agent.role}`
          : `正在处理：${taskDisplay ?? agent.role}`,
    at: agent.completedAt ?? agent.createdAt,
    source: 'spawnGuard',
  });
}

function mergeParallelTask(
  nodes: Map<string, AgentTreeNode>,
  statusPriorities: Map<string, number>,
  task: ParallelAgentTaskSnapshot,
  workspaceRoot: string | undefined,
): void {
  const node = ensureNode(nodes, task.taskId, task.role);
  addSource(node, 'parallelCoordinator');
  node.explicitName = task.explicitName;
  if (!node.task && task.task) node.task = shortenDisplayPaths(stripWorkdirPrefix(task.task), workspaceRoot);
  if (task.startedAt && !node.createdAt) node.createdAt = task.startedAt;
  if (task.completedAt) node.completedAt = task.completedAt;
  node.updatedAt = task.completedAt ?? task.startedAt ?? node.updatedAt;
  applyStatus(node, parallelStatusToTree(task.status), 'parallelCoordinator', statusPriorities);
  if (!node.sources.includes('spawnGuard')) {
    node.budgetSummary = mergeBudget(node.budgetSummary, budgetFromResult(task.result));
  }
  applyFailure(node, task.failureCode);

  const taskDisplay = toDisplayText(task.task, workspaceRoot);
  const progress = resultProgress(task.result, workspaceRoot)
    ?? (task.dependsOn && task.dependsOn.length > 0
      ? truncate(`等待这些任务完成：${task.dependsOn.join(', ')}`)
      : taskDisplay);
  if (progress) node.progress = progress;
  setLastEvent(node, {
    summary: task.error
      ? `遇到问题：${toDisplayText(task.error, workspaceRoot) ?? task.role}`
      : task.status === 'pending'
        ? `等待开始：${taskDisplay ?? task.role}`
        : `${statusLabel(parallelStatusToTree(task.status))}：${progress ?? task.role}`,
    at: task.completedAt ?? task.startedAt,
    source: 'parallelCoordinator',
  });
}

function mergeContextRecord(
  nodes: Map<string, AgentTreeNode>,
  statusPriorities: Map<string, number>,
  record: SubagentContextRecord,
  workspaceRoot: string | undefined,
): void {
  const role = record.snapshot?.previews[0]?.role ?? 'agent';
  const node = ensureNode(nodes, record.agentId, role);
  addSource(node, 'subagentContext');
  const lifecycle = record.lifecycle;
  // A guard cancellation is persisted before the aborted executor settles.
  // Its late failure must not replace the stop after rehydration.
  const status: AgentTreeNodeStatus = record.terminalStatus
    ?? (record.lifecycleStatus === 'cancelled' ? record.lifecycleStatus : undefined)
    ?? (lifecycle && lifecycle.status !== 'running'
      ? lifecycle.status
      : record.lifecycleStatus ?? (record.updatedAt < HOST_PROCESS_BOOT_MS ? 'cancelled' : 'unknown'));
  if (lifecycle) {
    node.displayName = lifecycle.displayName;
    if (lifecycle.explicitName !== undefined) node.explicitName = lifecycle.explicitName;
    node.role = lifecycle.role ?? node.role;
    node.background = lifecycle.background || node.background;
    node.backgroundAgentId ??= lifecycle.backgroundAgentId;
    node.task ??= shortenDisplayPaths(stripWorkdirPrefix(lifecycle.task), workspaceRoot);
    node.createdAt ??= lifecycle.startedAt;
    node.completedAt ??= lifecycle.finishedAt;
  }
  applyStatus(node, status, 'subagentContext', statusPriorities);
  if (!node.failureCode && (node.status === 'failed' || node.status === 'cancelled') && node.status === lifecycle?.status) {
    applyFailure(node, lifecycle.failureCode, lifecycle.failureReason);
  }
  node.updatedAt = Math.max(node.updatedAt ?? 0, record.updatedAt);
  const activeTool = activeToolFromContext(record);
  if (activeTool) node.activeTool = activeTool;
  const lastToolStep = lastToolStepFromContext(record);
  if (lastToolStep) node.lastToolStep = lastToolStep;
  if (record.snapshot?.guiDisclosures) node.guiDisclosures = record.snapshot.guiDisclosures;
  const bashSteps = bashStepsFromContext(record);
  if (bashSteps) node.bashSteps = bashSteps;
  node.budgetSummary = mergeBudget(node.budgetSummary, budgetFromContext(record));

  const progress = progressFromContext(record, workspaceRoot);
  if (progress) {
    node.progress = progress;
    setLastEvent(node, {
      summary: progress,
      at: record.updatedAt,
      source: 'subagentContext',
    });
  }
}

function mergeBackgroundAgent(
  nodes: Map<string, AgentTreeNode>,
  statusPriorities: Map<string, number>,
  handle: BackgroundSubagentHandle,
  backgroundAgentId = handle.agentId,
  workspaceRoot?: string,
): void {
  const node = ensureNode(nodes, handle.agentId, 'background');
  addSource(node, 'backgroundRegistry');
  node.background = true;
  node.backgroundAgentId = backgroundAgentId;
  node.displayName ||= handle.displayName;
  // Recovered handles can lack name provenance. Keep the context or ledger authoritative.
  if (handle.displayName) node.explicitName = handle.displayName;
  node.task ??= handle.title ? shortenDisplayPaths(stripWorkdirPrefix(handle.title), workspaceRoot) : handle.title;
  if (node.role === 'background' && handle.role) node.role = handle.role;
  if (handle.startedAt && !node.createdAt) node.createdAt = handle.startedAt;
  if (handle.finishedAt) node.completedAt = handle.finishedAt;
  node.updatedAt = handle.finishedAt ?? handle.startedAt ?? node.updatedAt;
  const treeStatus = backgroundStatusToTree(handle.status, handle.failureCode);
  applyStatus(node, treeStatus, 'backgroundRegistry', statusPriorities);
  node.budgetSummary = mergeBudget(node.budgetSummary, budgetFromResult(handle.result));
  applyFailure(node, handle.failureCode);

  const progress = resultProgress(handle.result, workspaceRoot) ?? toDisplayText(handle.error, workspaceRoot);
  if (progress) node.progress = progress;
  setLastEvent(node, {
    summary: handle.error && treeStatus !== 'cancelled'
      ? `遇到问题：${toDisplayText(handle.error, workspaceRoot) ?? handle.agentId}`
      : `${statusLabel(treeStatus)}：${progress ?? handle.agentId}`,
    at: handle.finishedAt ?? handle.startedAt,
    source: 'backgroundRegistry',
  });
}

function mergeWorktree(
  nodes: Map<string, AgentTreeNode>,
  worktree: AgentWorktreeArtifact,
  workspaceRoot: string | undefined,
): void {
  const node = ensureNode(nodes, worktree.agentId);
  addSource(node, 'agentWorktree');
  node.worktreeState = {
    status: worktree.status,
    ...(worktree.path ? { path: worktree.path } : {}),
    ...(worktree.branch ? { branch: worktree.branch } : {}),
    ...(worktree.changedFiles ? { changedFiles: [...worktree.changedFiles] } : {}),
    ...(worktree.diffSummary ? { diffSummary: worktree.diffSummary } : {}),
    ...(worktree.evidenceRefs ? { evidenceRefs: [...worktree.evidenceRefs] } : {}),
  };
  addEvidenceRefs(node, worktree.evidenceRefs);
  if (worktree.updatedAt) {
    node.updatedAt = Math.max(node.updatedAt ?? 0, worktree.updatedAt);
    setLastEvent(node, {
      summary: worktree.path ? `产物保留在 ${shortenDisplayPaths(worktree.path, workspaceRoot)}` : '产物工作区状态已更新',
      at: worktree.updatedAt,
      source: 'agentWorktree',
    });
  }
}

function sortNodes(nodes: AgentTreeNode[]): AgentTreeNode[] {
  return nodes.sort((a, b) => {
    const timeA = a.createdAt ?? a.updatedAt ?? 0;
    const timeB = b.createdAt ?? b.updatedAt ?? 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });
}

function attachChildren(nodes: AgentTreeNode[]): { roots: AgentTreeNode[]; flat: AgentTreeNode[] } {
  const flat = sortNodes(nodes.map((node) => ({ ...node, children: [] })));
  const byId = new Map(flat.map((node) => [node.id, node]));
  const roots: AgentTreeNode[] = [];

  for (const node of flat) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  for (const node of flat) {
    sortNodes(node.children);
  }

  return { roots, flat };
}

function summarize(nodes: AgentTreeNode[]): AgentTreeSnapshot['summary'] {
  let totalCostUsd = 0;
  let sawCost = false;
  let totalTokensUsed = 0;
  let sawTokens = false;

  for (const node of nodes) {
    if (typeof node.budgetSummary.costUsd === 'number') {
      totalCostUsd += node.budgetSummary.costUsd;
      sawCost = true;
    }
    if (typeof node.budgetSummary.tokensUsed === 'number') {
      totalTokensUsed += node.budgetSummary.tokensUsed;
      sawTokens = true;
    }
  }

  return {
    total: nodes.length,
    running: nodes.filter((node) => node.status === 'running' || node.status === 'running-recovered').length,
    completed: nodes.filter((node) => node.status === 'completed').length,
    failed: nodes.filter((node) => node.status === 'failed' || node.status === 'killed').length,
    cancelled: nodes.filter((node) => node.status === 'cancelled').length,
    blocked: nodes.filter((node) => node.status === 'blocked').length,
    withWorktree: nodes.filter((node) => node.worktreeState.status !== 'none').length,
    ...(sawCost ? { totalCostUsd } : {}),
    ...(sawTokens ? { totalTokensUsed } : {}),
    ownershipConflicts: [],
  };
}

export function buildAgentTreeSnapshot(sources: AgentTreeSnapshotSources = {}): AgentTreeSnapshot {
  const nodes = new Map<string, AgentTreeNode>();
  const statusPriorities = new Map<string, number>();
  const sessionId = sources.sessionId?.trim() || undefined;
  const workspaceRoot = sources.workspaceRoot?.trim() || undefined;
  const registryAliases = new Map<string, string>();
  for (const record of sources.contextRecords ?? []) {
    if ((!sessionId || record.sessionId === sessionId) && record.lifecycle?.backgroundAgentId) {
      registryAliases.set(record.lifecycle.backgroundAgentId, record.agentId);
    }
  }
  const contextAgentIds = new Set((sources.contextRecords ?? []).map((record) => record.agentId));

  for (const agent of sources.spawnAgents ?? []) {
    if (sessionId && (agent.sessionId ? agent.sessionId !== sessionId : agent.treeId !== sessionId && !contextAgentIds.has(agent.id))) {
      continue;
    }
    mergeSpawnAgent(nodes, statusPriorities, agent, workspaceRoot);
  }
  for (const task of sources.parallelTasks ?? []) {
    mergeParallelTask(nodes, statusPriorities, task, workspaceRoot);
  }
  for (const handle of sources.backgroundAgents ?? []) {
    if (sessionId && handle.sessionId !== sessionId) continue;
    mergeBackgroundAgent(nodes, statusPriorities, {
      ...handle, agentId: registryAliases.get(handle.agentId) ?? handle.agentId,
    }, handle.agentId, workspaceRoot);
  }
  for (const record of sources.contextRecords ?? []) {
    if (sessionId && record.sessionId !== sessionId) continue;
    mergeContextRecord(nodes, statusPriorities, record, workspaceRoot);
  }
  for (const worktree of sources.worktrees ?? []) {
    mergeWorktree(nodes, worktree, workspaceRoot);
  }

  const { roots, flat } = attachChildren(Array.from(nodes.values()));
  const summary = summarize(flat);
  summary.ownershipConflicts = (sources.ownershipConflicts ?? []).map((conflict) => ({
    path: conflict.path,
    ownerAgentId: conflict.ownerAgentId,
    requesterAgentId: conflict.requesterAgentId,
  }));
  return {
    generatedAt: sources.now ?? Date.now(),
    ...(sessionId ? { sessionId } : {}),
    roots,
    nodes: flat,
    summary,
  };
}

export function getAgentTreeSnapshot(options: GetAgentTreeSnapshotOptions = {}): AgentTreeSnapshot {
  const sessionId = options.sessionId?.trim() || undefined;
  const sources: AgentTreeSnapshotSources = {
    sessionId,
    now: options.now,
    workspaceRoot: resolveSessionWorkspaceRoot(sessionId),
    spawnAgents: getSpawnGuard().list(),
    parallelTasks: [
      ...getParallelAgentCoordinator().getTaskSnapshots(),
      ...(sessionId ? getParallelAgentCoordinatorRegistry().listSessionTaskSnapshots(sessionId) : []),
    ],
    contextRecords: getSubagentContextStore().list(sessionId),
    // 会话隔离：能归属到别的会话的后台代理不进本会话快照（无 sessionId 的保留原口径）
    backgroundAgents: getBackgroundSubagentRegistry().list()
      .filter((handle) => !sessionId || !handle.sessionId || handle.sessionId === sessionId),
    // 同一根脊柱：冲突从 fileOwnershipRegistry 拉（string scope = session:<id>），
    // 不给 renderer 新开 channel。
    ownershipConflicts: sessionId
      ? getFileOwnershipRegistry().listConflicts(sessionId)
      : [],
  };
  if (options.worktrees) return buildAgentTreeSnapshot({ ...sources, worktrees: options.worktrees });
  const artifacts = listAgentWorktreeArtifacts();
  if (artifacts.length === 0) return buildAgentTreeSnapshot(sources);
  // Artifacts have no session or lifecycle; they may only decorate agents a lifecycle source
  // already produced. Otherwise (hydrated after restart, record pruned / other session) they
  // would create a phantom `unknown` node that reads as a still-working agent.
  const known = new Set(buildAgentTreeSnapshot(sources).nodes.map((node) => node.id));
  return buildAgentTreeSnapshot({
    ...sources,
    worktrees: artifacts.filter((artifact) => known.has(artifact.agentId)),
  });
}
