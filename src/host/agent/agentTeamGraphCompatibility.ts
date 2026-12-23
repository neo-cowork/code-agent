import type { EventEmitter } from 'node:events';
import type { SwarmVerificationResult, SwarmAgentContextSnapshot, SwarmRunScope } from '../../shared/contract/swarm';
import { stripWorkdirPrefix } from './workdirPrefix';
import { divisionCopy } from '../../shared/i18n/taskDivision';
import { teamWakeCopy } from '../../shared/i18n/teamWake';
import { getHostUiLocale } from '../config/hostUiLocale';
import { GraphEventCompatibilityAdapter } from '../orchestration/graphEventCompatibilityAdapter';
import type { AgentTeamCheckpointNode } from './agentTeamDurableTypes';
import type { createCoordinatorSession } from './coordinatorMode';
import { isCancelledTaskError } from './multiagentTools/parallelCancellation';
import { parseStatusReport } from './multiagentTools/statusReport';
import type { AggregatedTeamResult } from './resultAggregator';
import type { AgentTask, ParallelExecutionResult } from './parallelAgentCoordinatorTypes';
import type { SwarmEventEmitter } from './swarmEventPublisher';

export interface AgentTeamTerminalProjection {
  cancelled: boolean;
  result: ParallelExecutionResult;
  aggregation: AggregatedTeamResult;
  verification?: SwarmVerificationResult;
}

export function createAgentTeamGraphCompatibility(input: {
  emitter: SwarmEventEmitter;
  scope: SwarmRunScope;
  tasks: AgentTask[];
  coordinator: Pick<EventEmitter, 'on' | 'off'>;
  coordSession?: ReturnType<typeof createCoordinatorSession>;
  /** Members a previous process already finished. The graph never queues them again. */
  settled?: AgentTeamCheckpointNode[];
}) {
  const { emitter, scope, tasks, coordinator, coordSession } = input;
  // Display labels never replace routing names or the approved task definitions.
  const checked = tasks.some(t => t.check);
  // A checked author can still be called back, and the ledger keeps the first terminal state it sees.
  // Hold the author open after it submits, then end it once, when its reviewer has settled.
  const submitted = new Set<string>();
  const holdAuthor = (authorId: string) => {
    submitted.add(authorId);
    emitter.agentUpdated(scope, authorId, { status: 'ready' });
  };
  const endAuthor = (authorId?: string) => {
    if (authorId && submitted.delete(authorId)) emitter.agentCompleted(scope, authorId);
  };
  const checkOf = (taskId: string) => tasks.find(t => t.id === taskId)?.check;
  const reviewedBy = (taskId: string) => {
    const check = checkOf(taskId);
    return check?.kind === 'review' ? [check.authorId, ...(check.additional ?? []).map(r => r.authorId)] : [];
  };
  const wakeCopy = tasks.some(task => task.waitFor) ? teamWakeCopy[getHostUiLocale()] : undefined;
  const labels = new Map<string, string>();
  if (wakeCopy) tasks.forEach((task, index) => {
    if (task.waitFor !== 'observe') labels.set(task.id, wakeCopy.member(task.role,
      tasks.slice(0, index + 1).filter(member => member.waitFor !== 'observe').length, task.explicitName));
  });
  const addMember = (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (task) emitter.agentAdded(scope, {
      id: task.id,
      name: task.division && task.check?.kind === 'lead' ? divisionCopy[getHostUiLocale()].lead : labels.get(task.id) ?? task.name ?? task.role,
      role: task.role,
      dispatchedTask: task.division ? stripWorkdirPrefix(task.task).split('\n')[0] : task.task,
    });
  };
  let terminalProjection: AgentTeamTerminalProjection | undefined;
  const adapter = new GraphEventCompatibilityAdapter({
    graph: (event) => {
      if (event.type === 'graph_started') {
        emitter.started(scope, tasks.length, 'AgentTeam', 'metadata');
        for (const { id, status, result, error } of input.settled ?? []) {
          addMember(id);
          const held = status === 'completed' && checkOf(id)?.kind === 'author'
            && !input.settled?.some(node => reviewedBy(node.id).includes(id));
          if (held) submitted.add(id);
          emitter.agentUpdated(scope, id, {
            status: held ? 'ready' : status === 'completed' || status === 'cancelled' ? status : 'failed',
            startTime: result?.startTime, endTime: result?.endTime, toolCalls: result?.toolCallCount, error,
          });
        }
      }
      if (event.type === 'node_queued' && event.nodeId) addMember(event.nodeId);
      if (
        event.type !== 'graph_completed'
        && event.type !== 'graph_failed'
        && event.type !== 'graph_cancelled'
      ) return;
      submitted.forEach(id => endAuthor(id));
      if (!terminalProjection || terminalProjection.cancelled || event.type === 'graph_cancelled') {
        emitter.cancelled(scope);
        return;
      }
      const { result, aggregation } = terminalProjection;
      emitter.completedWithAggregation(scope, {
        total: tasks.length,
        completed: result.results.filter((entry) => entry.success).length,
        failed: result.results.filter((entry) => !entry.success).length,
        parallelPeak: result.parallelism,
        totalTime: result.totalDuration,
      }, {
        summary: aggregation.summary,
        filesChanged: aggregation.filesChanged,
        totalCost: aggregation.totalCost,
        totalDuration: aggregation.totalDuration,
        speedup: aggregation.speedup,
        successRate: aggregation.successRate,
        totalIterations: aggregation.totalIterations,
      }, ...(terminalProjection.verification ? [{ verification: terminalProjection.verification, success: result.success }] : []));
    },
    diagnostic: (error, event, target) => console.warn(
      `[SpawnAgent] Graph compatibility projection failed (${target}, ${event.graphId})`,
      error,
    ),
  }, { deferTerminals: true });

  // Bridge coordinator events to swarm events + coordinator session tracking
  const onTaskStart = (evt: { taskId: string; role: string }) => {
    submitted.delete(evt.taskId);
    emitter.agentUpdated(scope, evt.taskId, { status: 'running', startTime: Date.now() });
    // Coordinator mode: 标记任务分配
    if (coordSession) {
      const coordTask = coordSession.getTask(evt.taskId);
      if (coordTask?.status === 'pending') {
        coordSession.assign(evt.taskId, evt.taskId);
      }
    }
  };
  const onTaskProgress = (evt: {
    taskId: string;
    role: string;
    snapshot: SwarmAgentContextSnapshot;
  }) => {
    if (checked) return;
    emitter.agentUpdated(scope, evt.taskId, {
      status: 'running',
      contextSnapshot: evt.snapshot,
      toolCalls: evt.snapshot.tools.length,
    });
  };
  const onTaskWorktree = (evt: {
    taskId: string;
    role: string;
    worktreePath: string;
    worktreeBranch: string;
    parentWorktreePath: string;
  }) => {
    emitter.agentUpdated(scope, evt.taskId, {
      status: 'running',
      worktreePath: evt.worktreePath,
      worktreeBranch: evt.worktreeBranch,
      parentWorktreePath: evt.parentWorktreePath,
    });
  };
  const onTaskComplete = (evt: {
    taskId: string;
    result: {
      success: boolean;
      duration: number;
      output?: string;
      error?: string;
      filesChanged?: string[];
      worktreePath?: string;
      worktreeBranch?: string;
      parentWorktreePath?: string;
    };
  }) => {
    if (checked) {
      if (evt.result.success && checkOf(evt.taskId)?.kind === 'author') return holdAuthor(evt.taskId);
      reviewedBy(evt.taskId).forEach(endAuthor);
      if (tasks.some(t => t.id === evt.taskId && t.division) && 'cancelled' in evt.result && evt.result.cancelled) {
        emitter.agentUpdated(scope, evt.taskId, { status: 'cancelled', endTime: Date.now() });
      } else if (evt.result.success) emitter.agentCompleted(scope, evt.taskId);
      else emitter.agentFailed(scope, evt.taskId, 'TEAM_TASK_FAILED');
      return;
    }
    if (evt.result.success) {
      emitter.agentCompleted(scope, evt.taskId, evt.result.output, evt.result.filesChanged, {
        worktreePath: evt.result.worktreePath,
        worktreeBranch: evt.result.worktreeBranch,
        parentWorktreePath: evt.result.parentWorktreePath,
      });
      coordSession?.complete(evt.taskId, evt.result.output ?? '');
      // 协作可见性（P1-3）：解析子代理自报的人话状态 / 决策 → 讨论流
      const report = parseStatusReport(evt.result.output ?? '');
      const reportRole = labels.get(evt.taskId) ?? tasks.find((t) => t.id === evt.taskId)?.role;
      const reportAt = Date.now();
      if (report.status) {
        emitter.contextUpdate(scope, { kind: 'status', agentId: evt.taskId, role: reportRole, content: report.status, at: reportAt });
      }
      if (report.decision) {
        emitter.contextUpdate(scope, { kind: 'decision', agentId: evt.taskId, role: reportRole, content: report.decision, at: reportAt });
      }
    } else {
      const errorMessage = evt.result.error || 'Unknown error';
      if (isCancelledTaskError(errorMessage)) {
        emitter.agentUpdated(scope, evt.taskId, {
          status: 'cancelled',
          endTime: Date.now(),
          error: 'Cancelled',
        });
      } else {
        emitter.agentFailed(scope, evt.taskId, errorMessage);
      }
      coordSession?.fail(evt.taskId, errorMessage);
    }
  };
  const onTaskError = (evt: { taskId: string; error: string }) => {
    reviewedBy(evt.taskId).forEach(endAuthor);
    if (isCancelledTaskError(evt.error)) {
      emitter.agentUpdated(scope, evt.taskId, {
        status: 'cancelled',
        endTime: Date.now(),
        error: 'Cancelled',
      });
    } else {
      emitter.agentFailed(scope, evt.taskId, checked ? 'TEAM_TASK_FAILED' : evt.error);
    }
    coordSession?.fail(evt.taskId, evt.error);
  };

  // 协作可见性（P1-3）：SharedContext 发现（discovery）桥接成讨论流事件
  const onDiscovery = (evt: { taskId?: string; role?: string; finding?: string; key?: string; value?: unknown; at?: number }) => {
    if (checked) return;
    const content = evt.finding ?? (typeof evt.value === 'string' ? evt.value : evt.key);
    if (!content) return;
    emitter.contextUpdate(scope, {
      kind: 'finding',
      agentId: evt.taskId,
      role: (evt.taskId && labels.get(evt.taskId)) ?? evt.role ?? (evt.taskId ? tasks.find((t) => t.id === evt.taskId)?.role : undefined),
      content,
      key: evt.key,
      at: evt.at ?? Date.now(),
    });
  };

  coordinator.on('task:start', onTaskStart);
  coordinator.on('task:progress', onTaskProgress);
  coordinator.on('task:worktree', onTaskWorktree);
  coordinator.on('task:complete', onTaskComplete);
  coordinator.on('task:error', onTaskError);
  coordinator.on('discovery', onDiscovery);

  return {
    adapter,
    dispose(): void {
      coordinator.off('task:start', onTaskStart);
      coordinator.off('task:progress', onTaskProgress);
      coordinator.off('task:worktree', onTaskWorktree);
      coordinator.off('task:complete', onTaskComplete);
      coordinator.off('task:error', onTaskError);
      coordinator.off('discovery', onDiscovery);
    },
    setTerminalProjection(projection: AgentTeamTerminalProjection): void {
      terminalProjection = projection;
    },
  };
}
