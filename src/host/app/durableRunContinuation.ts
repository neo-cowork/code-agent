import { isGoalRecoverySnapshot, type GoalRecoverySnapshot } from '../agent/goalModeController';
import { isWakeApprovalRun } from '../agent/wakeRejoin';
import { getDatabase } from '../services/core/databaseService';
import { clearEnvResumeWaiter } from '../runtime/envResumeWaiter';
import {
  beginCalendarAutoRecovery,
  CalendarAutoRecoveryFallbackParkError,
  clearCalendarAutoRecovery,
} from '../runtime/calendarAutoRecovery';
import { clearEnvBlockedNote } from '../agent/runtime/envBlockedNotes';
import {
  CalendarAutoRecoveryError,
  CalendarNotAuthorizedRecoveryError,
  continueEnvBlockedRun,
  type ContinuationAttemptFence,
} from './envBlockedContinuation';
import { EnvBlockedError } from '../permissions/envAssist/EnvBlockedError';
import type { NativeRecoveryHostPorts } from '../runtime/nativeRecoveryHost';
import type { Message } from '../../shared/contract';
import {
  getRunInterruptCause,
  hasCalendarAutoRecoveryFallback,
  isCalendarEnvBlock,
  type RunEnvelope,
} from '../../shared/contract/durableRun';
import { ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS } from '../../shared/constants/envResume';
import { IPC_CHANNELS } from '../../shared/ipc';
import { broadcastToRenderer } from '../platform/windowBridge';
import { mapDurableRunView, projectDurableRunToSessionPayload } from './durableRunReadService';
import { getSessionManager } from '../services';
import { getChannelCloudRunPort } from '../channels/channelCloudRunPort';
import type { TaskManager } from '../task';
import type { RunRegistry } from '../runtime/runRegistry';
import type { RunRehydrationPlan } from '../runtime/durableRunStores';
import { isNativeRecoveryDescriptor } from '../runtime/nativeRecoveryHost';
import { clearQuotaWaitTimer } from '../runtime/quotaWaitTimer';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('DurableRunContinuation');

type DurableContinuationRegistry = Pick<RunRegistry,
  | 'findRecoveredWaitingRun'
  | 'getDurableCheckpointState'
  | 'resetDurableResumeBudget'
  | 'parkDurable'
> & {
  getDurableEnvelope?: RunRegistry['getDurableEnvelope'];
  getDurableRehydrationPlan?: RunRegistry['getDurableRehydrationPlan'];
};

type DurableContinuationTaskManager = Pick<TaskManager,
  | 'getSessionState'
  | 'resumeExistingDurableRun'
>;

const continuingSessions = new Set<string>();
const continuingRunIds = new Map<string, string>();
const continuingAttempts = new Map<string, symbol>();

function stripCalendarFallback(envBlocked: RunEnvelope['envBlocked']): RunEnvelope['envBlocked'] {
  if (!isCalendarEnvBlock(envBlocked) || !envBlocked.autoRecoveryFallback) return envBlocked;
  const { autoRecoveryFallback: _dropped, ...rest } = envBlocked;
  return rest;
}

export function broadcastReparkedEnvState(sessionId: string, envelope: RunEnvelope | undefined): void {
  if (!envelope || envelope.terminal) return;
  const projected = projectDurableRunToSessionPayload({
    ...mapDurableRunView('session_replay', envelope),
    continuable: true,
  });
  broadcastToRenderer(IPC_CHANNELS.SESSION_UPDATED, {
    sessionId,
    updates: {
      status: projected.status,
      updatedAt: envelope.updatedAt,
      durableResume: projected.durableResume,
    },
  });
  broadcastToRenderer(IPC_CHANNELS.SESSION_STATUS_UPDATE, {
    sessionId,
    status: 'idle',
    activeAgentCount: 0,
  });
  broadcastToRenderer(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
}

/**
 * Continue a parked durable foreground run without creating a new user turn.
 *
 * This is shared by desktop IPC and the web HTTP route so both transports keep
 * the same run-id, source-message, lock, and park-back semantics.
 */
export async function continueParkedDurableRun(input: {
  sessionId: string;
  runRegistry: DurableContinuationRegistry;
  taskManager: DurableContinuationTaskManager;
  getMessages?: (sessionId: string) => Promise<Message[]>;
  expectedRunId?: string;
  envRecoveryPorts?: NativeRecoveryHostPorts;
  onResumeStarted?: () => void;
  autoRecovery?: { calendarFallback?: boolean; timeoutMs?: number };
}): Promise<{ runId: string; alreadyContinuing?: boolean }> {
  const { sessionId, runRegistry, taskManager } = input;
  if (continuingSessions.has(sessionId)) {
    return { runId: continuingRunIds.get(sessionId) ?? '', alreadyContinuing: true };
  }
  const attemptToken = Symbol('durable-continuation');
  continuingSessions.add(sessionId);
  continuingAttempts.set(sessionId, attemptToken);
  try {
    const recovered = runRegistry.findRecoveredWaitingRun({ sessionId });
    if (!recovered) throw new Error(`No parked durable run is available for session ${sessionId}`);
    if (isWakeApprovalRun(getDatabase().getDb?.(), sessionId, recovered.runId)) throw new Error('WAKE_APPROVAL_REQUIRED');
    if (input.expectedRunId && recovered.runId !== input.expectedRunId) throw new Error('Environment continuation run changed');
    continuingRunIds.set(sessionId, recovered.runId);
    const currentStatus = taskManager.getSessionState(sessionId)?.status;
    if (['running', 'paused', 'queued', 'cancelling'].includes(currentStatus ?? '')) {
      throw new Error(`Session ${sessionId} is already ${currentStatus}`);
    }
    const checkpointState = runRegistry.getDurableCheckpointState(recovered.runId);
    if (!checkpointState || typeof checkpointState !== 'object' || !('sourceMessageId' in checkpointState)
      || typeof checkpointState.sourceMessageId !== 'string') {
      throw new Error(`Parked durable run ${recovered.runId} has no resumable source message`);
    }
    const messages = await (input.getMessages ?? ((id) => getSessionManager().getMessages(id)))(sessionId);
    const source = messages.find((message) => message.id === checkpointState.sourceMessageId && message.role === 'user');
    if (!source) throw new Error(`Parked durable run ${recovered.runId} source message is unavailable`);
    const parked = runRegistry.getDurableEnvelope?.(recovered.runId);
    const parkedCause = parked ? getRunInterruptCause(parked) : undefined;
    if (parkedCause === 'env_blocked' && messages.slice(messages.indexOf(source) + 1)
      .some((message) => message.role === 'user' && !message.isMeta && message.visibility !== 'rewound')) {
      throw new Error('Environment continuation source message is not the latest user turn');
    }
    const partial = messages.at(-1);
    const stoppedListPrefix = parkedCause === 'user_stop' && messages.at(-2) === source
      && partial?.role === 'assistant' && !partial.isMeta && partial.visibility !== 'rewound'
      && !partial.source && !partial.toolCalls?.length && !partial.metadata?.agentError
      && !partial.metadata?.automation && !partial.metadata?.envAssist
      ? partial.content.match(/^([\s\S]+)\[cancelled\]\s*$/i)?.[1].trim()
      : undefined;
    let goalRecoverySnapshot: GoalRecoverySnapshot | undefined;
    if (parkedCause !== 'env_blocked' && (('isGoalRun' in checkpointState && checkpointState.isGoalRun)
      || ('goalState' in checkpointState && checkpointState.goalState !== undefined))) {
      if (!isNativeRecoveryDescriptor(checkpointState) || !isGoalRecoverySnapshot(checkpointState.goalState)) {
        throw new Error('goal_run_state_rebuild_failed');
      }
      if (checkpointState.goalState.status !== 'pending') throw new Error('goal_run_state_not_resumable');
      goalRecoverySnapshot = checkpointState.goalState;
    }
    const quotaDueAt = parkedCause === 'quota_wait' ? parked?.quotaWaitDueAt : undefined;
    const calendarFallbackEligible = Boolean(
      input.autoRecovery?.calendarFallback
      && parkedCause === 'env_blocked'
      && isCalendarEnvBlock(parked?.envBlocked)
      && !(parked?.pendingOperations ?? []).some((operation) => operation.kind === 'tool_call' && operation.sideEffect),
    );
    const preserveCalendarFallback = Boolean(
      parkedCause === 'env_blocked'
      && hasCalendarAutoRecoveryFallback(parked?.envBlocked),
    );
    clearEnvResumeWaiter(recovered.runId);
    clearQuotaWaitTimer(recovered.runId);
    clearEnvBlockedNote(recovered.runId);
    if (parkedCause !== 'env_blocked') await runRegistry.resetDurableResumeBudget(recovered.runId);

    const controller = new AbortController();
    let timedOut = false;
    let liveStarted = false;
    let attemptTimer: ReturnType<typeof setTimeout> | undefined;
    const clearAttemptTimer = () => {
      if (attemptTimer) clearTimeout(attemptTimer);
      attemptTimer = undefined;
    };
    const fence: ContinuationAttemptFence = {
      signal: controller.signal,
      isActive: () => !timedOut && !controller.signal.aborted && continuingAttempts.get(sessionId) === attemptToken,
      throwIfFenced: () => {
        if (!fence.isActive()) {
          throw new CalendarAutoRecoveryError(timedOut ? 'timeout' : 'failed', 'Calendar automatic recovery attempt was fenced');
        }
      },
    };
    const onResumeStarted = () => {
      liveStarted = true;
      clearAttemptTimer();
      input.onResumeStarted?.();
    };

    const releaseCalendarAutoRecovery = calendarFallbackEligible && isCalendarEnvBlock(parked?.envBlocked)
      ? beginCalendarAutoRecovery({
          runId: recovered.runId,
          sessionId,
          toolCallId: parked.envBlocked.toolCallId,
          timeoutMs: input.autoRecovery?.timeoutMs ?? ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS,
        })
      : undefined;

    try {
      if (parkedCause === 'env_blocked') {
        const continuationPromise = continueEnvBlockedRun({
          runId: recovered.runId, registry: runRegistry as RunRegistry, tasks: taskManager,
          getMessages: input.getMessages ?? ((id) => getSessionManager().getMessages(id)),
          ports: input.envRecoveryPorts,
          onResumeStarted,
          attemptFence: fence,
          calendarRecoveryFallback: calendarFallbackEligible || preserveCalendarFallback,
        });
        if (calendarFallbackEligible) {
          const timeoutMs = input.autoRecovery?.timeoutMs ?? ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS;
          const timeoutPromise = new Promise<never>((_resolve, reject) => {
            attemptTimer = setTimeout(() => {
              if (liveStarted || !fence.isActive()) return;
              timedOut = true;
              releaseCalendarAutoRecovery?.();
              const timeoutError = new CalendarAutoRecoveryError(
                'timeout',
                `Calendar automatic recovery timed out after ${timeoutMs}ms`,
              );
              logger.warn('Calendar automatic recovery timed out', {
                runId: recovered.runId,
                sessionId,
                timeoutMs,
              });
              controller.abort(timeoutError);
              reject(timeoutError);
            }, timeoutMs);
            attemptTimer.unref?.();
          });
          // Avoid unhandled rejections if a fenced/timed-out continuation rejects after losing the race.
          void continuationPromise.catch(() => undefined);
          await Promise.race([continuationPromise, timeoutPromise]);
        } else {
          await continuationPromise;
        }
      } else await taskManager.resumeExistingDurableRun(
        sessionId,
        recovered.runId,
        messages,
        {
          mode: 'normal', disableAutoAgent: true,
          ...(stoppedListPrefix && { stoppedListPrefix }),
          ...(goalRecoverySnapshot ? { goalRecoverySnapshot } : {}),
        },
        source.metadata,
        source.id,
      );
    } catch (error) {
      clearAttemptTimer();
      releaseCalendarAutoRecovery?.();
      if (!liveStarted) clearEnvBlockedNote(recovered.runId);
      const latestEnvelope = runRegistry.getDurableEnvelope?.(recovered.runId);
      if (!latestEnvelope?.terminal) {
        const fallbackAt = Math.max(Date.now(), (latestEnvelope?.updatedAt ?? parked?.updatedAt ?? 0) + 1);
        let nextEnvBlocked = parked?.envBlocked;
        if (parkedCause === 'env_blocked' && isCalendarEnvBlock(parked?.envBlocked)) {
          if (error instanceof CalendarAutoRecoveryFallbackParkError) {
            if (!liveStarted && (calendarFallbackEligible || preserveCalendarFallback)) {
              nextEnvBlocked = {
                ...parked.envBlocked,
                autoRecoveryFallback: { reason: error.fallbackReason, at: fallbackAt },
              };
            }
          } else if (error instanceof CalendarNotAuthorizedRecoveryError || error instanceof EnvBlockedError) {
            nextEnvBlocked = stripCalendarFallback(parked.envBlocked);
          } else if (!liveStarted && (calendarFallbackEligible || preserveCalendarFallback)) {
            const fallbackReason: 'failed' | 'timeout' = error instanceof CalendarAutoRecoveryError
              ? error.fallbackReason
              : 'failed';
            nextEnvBlocked = {
              ...parked.envBlocked,
              autoRecoveryFallback: { reason: fallbackReason, at: fallbackAt },
            };
          }
        }
        const calendarToolCallId = parkedCause === 'env_blocked' && !liveStarted && isCalendarEnvBlock(parked?.envBlocked)
          ? parked.envBlocked.toolCallId
          : undefined;
        const resetPendingOperations = calendarToolCallId
          ? (latestEnvelope?.pendingOperations ?? parked?.pendingOperations ?? []).map((operation) => (
              operation.kind === 'tool_call'
              && !operation.sideEffect
              && (operation.operationId === `tool:${calendarToolCallId}` || operation.operationId === calendarToolCallId)
                ? { ...operation, status: 'prepared' as const, resultRef: undefined, updatedAt: fallbackAt }
                : operation
            ))
          : undefined;
        // 回停失败只降级不吞主错误（下方照常 throw）；但降级本身要留痕，否则 run 停在
        // running 却无人续跑时没有任何线索（降级路径留痕错题本）。
        await runRegistry.parkDurable(
          recovered.runId,
          parkedCause === 'env_blocked'
            ? {
                reason: 'env_blocked',
                envBlocked: nextEnvBlocked,
                armEnvWaiter: false,
                now: fallbackAt,
                ...(resetPendingOperations ? { pendingOperations: resetPendingOperations } : {}),
              }
            : parkedCause === 'quota_wait'
            ? { reason: 'quota_wait', ...(quotaDueAt !== undefined ? { dueAt: quotaDueAt } : {}) }
            : { reason: 'user_stop' },
        ).catch((parkError: unknown) => {
          logger.warn('[DurableRunContinuation] park-back after failed resume failed', {
            runId: recovered.runId,
            sessionId,
            reason: parkError instanceof Error ? parkError.message : String(parkError),
          });
        });
        if (parkedCause === 'env_blocked') {
          broadcastReparkedEnvState(sessionId, runRegistry.getDurableEnvelope?.(recovered.runId));
        }
      }
      throw error;
    } finally {
      clearAttemptTimer();
      releaseCalendarAutoRecovery?.();
      clearCalendarAutoRecovery(recovered.runId);
    }
    return { runId: recovered.runId };
  } finally {
    if (continuingAttempts.get(sessionId) === attemptToken) {
      continuingSessions.delete(sessionId);
      continuingRunIds.delete(sessionId);
      continuingAttempts.delete(sessionId);
    }
  }
}

/**
 * 排队的自动续跑出队前的复核（webServer beforeAutoResume）：run 仍是入队时那一版才续跑；
 * 新消息优先（ADR-075 修订 2026-09-29 ⑤）——源消息之后已有新的 user 消息时旧 run 终态化并跳过，
 * 否则 resumeExistingDurableRun 会直接抛错，排队任务报错丢失。
 */
export async function shouldStartQueuedAutoResume(input: {
  plan: RunRehydrationPlan;
  runRegistry: Pick<RunRegistry, 'getDurableEnvelope' | 'terminalDurable'>;
  getMessages?: (sessionId: string) => Promise<Message[]>;
  now?: number;
}): Promise<boolean> {
  const { plan, runRegistry } = input;
  const current = runRegistry.getDurableEnvelope(plan.envelope.runId);
  if (current?.status !== 'recovering' || (current.autoResumeCount ?? 0) !== (plan.envelope.autoResumeCount ?? 0)) return false;
  if (getChannelCloudRunPort()?.ownsInterruptedTurn(plan.envelope.sessionId)) {
    // The ledger re-runs this channel turn once its channel is back; resuming here as well would answer twice.
    logger.info('Queued auto-resume yields to the channel turn re-run', { runId: plan.envelope.runId, sessionId: plan.envelope.sessionId });
    await cancelSuperseded(input);
    return false;
  }
  return !await supersededByLaterUserMessage(input);
}

async function cancelSuperseded(input: {
  plan: RunRehydrationPlan;
  runRegistry: Pick<RunRegistry, 'terminalDurable'>;
  now?: number;
}): Promise<void> {
  const { sessionId, runId } = input.plan.envelope;
  const now = input.now ?? Date.now();
  const payload = { sessionId, reason: 'superseded_by_new_message' };
  await input.runRegistry.terminalDurable(runId, { now, status: 'cancelled', reason: payload.reason, event: { type: 'run_cancelled', payload, recordedAt: now } });
}

async function supersededByLaterUserMessage(input: {
  plan: RunRehydrationPlan;
  runRegistry: Pick<RunRegistry, 'terminalDurable'>;
  getMessages?: (sessionId: string) => Promise<Message[]>;
  now?: number;
}): Promise<boolean> {
  const { plan } = input;
  const descriptor = plan.checkpoint?.state;
  if (!isNativeRecoveryDescriptor(descriptor)) return false;
  const { sessionId } = plan.envelope;
  const messages = (await (input.getMessages ?? ((id) => getSessionManager().getMessages(id)))(sessionId))
    .filter((message) => !message.isMeta && message.visibility !== 'rewound');
  const sourceIndex = messages.findIndex((message) => message.id === descriptor.sourceMessageId && message.role === 'user');
  if (sourceIndex < 0 || !messages.slice(sourceIndex + 1).some((message) => message.role === 'user')) return false;
  await cancelSuperseded(input);
  return true;
}
