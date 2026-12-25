// 脱离前台的后台回合没有自己的 turn_start。主回合 agent_complete 会清掉
// processing / taskStore，但 session:status:update status=running 写下的
// runningSessionIds 要等下一次 idle 才删。idle 若晚到或没送到页面，作曲栏
// 就停在停止键上（F06 点「暂不」后 240s 收不了尾）。
// 这里把 processing、taskStore、runningSessionIds、runtime 计数和任务进度
// 一起收口。未收口的新 run（turn_start 之后还没见到收口）不许被旧终态清掉。

import type { SessionStatus as RuntimeStatus } from '@shared/contract/sessionState';
import { useAppStore } from './appStore';
import { useSessionStore } from './sessionStore';
import { useTaskStore } from './taskStore';
import { useTerminalRunGuardStore } from './terminalRunGuardStore';

const LIVE_TASK_STATUSES = new Set(['running', 'paused', 'queued', 'cancelling']);

interface CloseFinishedRunStateOptions {
  hostSettledIdle?: boolean;
  /** 'reset' clears stale UI running flags without marking an unended run as completed. */
  reason?: string;
}

export function closeFinishedRunState(
  sessionId: string,
  options?: CloseFinishedRunStateOptions,
): void {
  if (!sessionId) return;
  const isReset = options?.reason === 'reset';
  const guard = useTerminalRunGuardStore.getState();
  if (guard.hasUnendedRun(sessionId)) {
    if (!isReset && !(options?.hostSettledIdle && guard.hasTerminal(sessionId))) {
      return;
    }
    if (!isReset) {
      guard.markRunEndObserved(sessionId);
    }
  }

  if (useAppStore.getState().isSessionProcessing(sessionId)) {
    useAppStore.getState().setSessionProcessing(sessionId, false);
  }
  const progress = useAppStore.getState().sessionTaskProgress[sessionId];
  if (progress && progress.phase !== 'failed') {
    useAppStore.getState().setSessionTaskProgress(sessionId, null);
  }

  const taskStatus = useTaskStore.getState().sessionStates[sessionId]?.status;
  if (taskStatus && LIVE_TASK_STATUSES.has(taskStatus)) {
    useTaskStore.getState().updateSessionState(sessionId, { status: 'idle' });
  }

  const sessionState = useSessionStore.getState();
  const hadRunning = sessionState.runningSessionIds.has(sessionId);
  const previousRuntime = sessionState.sessionRuntimes.get(sessionId);
  const runtimeStillLive = Boolean(previousRuntime) && (
    previousRuntime?.status === 'running' || (previousRuntime?.activeAgentCount ?? 0) > 0
  );
  if (!hadRunning && !runtimeStillLive) return;

  const runningSessionIds = new Set(sessionState.runningSessionIds);
  runningSessionIds.delete(sessionId);
  const sessionRuntimes = new Map(sessionState.sessionRuntimes);
  if (previousRuntime) {
    sessionRuntimes.set(sessionId, {
      ...previousRuntime,
      status: 'idle' satisfies RuntimeStatus,
      activeAgentCount: 0,
    });
  }
  useSessionStore.setState({ runningSessionIds, sessionRuntimes });
}
