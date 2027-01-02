import type { Message } from '../../shared/contract';
import { isCalendarEnvBlock, type RunEnvelope } from '../../shared/contract/durableRun';
import { IPC_CHANNELS } from '../../shared/ipc';
import { broadcastToRenderer } from '../platform/windowBridge';
import type { RunRegistry } from '../runtime/runRegistry';
import { NativeRecoveryHost, isNativeRecoveryDescriptor, type NativeRecoveryHostPorts } from '../runtime/nativeRecoveryHost';
import { settleModelOpsForManualContinue } from '../runtime/recoveredWaitingRun';
import { createApplicationNativeRecoveryPorts } from './nativeRecoveryHost';
import { recordAttendedResume } from '../permissions/envAssist/nativeToolPermission';
import { resolveEnvAssistNotice } from '../permissions/envAssist/toolNotice';
import { noteRestartApproval } from '../permissions/parkedCallApproval';
import { createLogger } from '../services/infra/logger';
import type { TaskManager } from '../task';
import { ToolExecutor } from '../tools/toolExecutor';
import type { ToolExecutionResult } from '../tools/types';

const logger = createLogger('EnvBlockedContinuation');

const NON_RECOVERY_CALENDAR_ERROR_CODES = new Set([
  'not_found',
  'INVALID_ARGS',
  'ARG_VALIDATION_FAILED',
  'WORKBENCH_SCOPE_DENIED',
  'PERMISSION_DENIED',
]);

export class CalendarAutoRecoveryError extends Error {
  constructor(readonly fallbackReason: 'failed' | 'timeout', message: string) {
    super(message);
    this.name = 'CalendarAutoRecoveryError';
  }
}

export class CalendarNotAuthorizedRecoveryError extends Error {
  constructor(message = 'Calendar access is not authorized during recovery') {
    super(message);
    this.name = 'CalendarNotAuthorizedRecoveryError';
  }
}

export interface ContinuationAttemptFence {
  readonly signal: AbortSignal;
  isActive(): boolean;
  throwIfFenced(): void;
}

function stripCalendarAutoRecoveryFallback(
  envBlocked: NonNullable<RunEnvelope['envBlocked']>,
): NonNullable<RunEnvelope['envBlocked']> {
  if (!isCalendarEnvBlock(envBlocked) || !envBlocked.autoRecoveryFallback) return envBlocked;
  const { autoRecoveryFallback: _dropped, ...rest } = envBlocked;
  return rest;
}

export function classifyCalendarReplayFailure(result: ToolExecutionResult): Error | null {
  if (result.success) return null;
  const code = typeof result.metadata?.code === 'string' ? result.metadata.code : undefined;
  if (code === 'not_authorized') return new CalendarNotAuthorizedRecoveryError(result.error);
  if (code && NON_RECOVERY_CALENDAR_ERROR_CODES.has(code)) return null;
  return new CalendarAutoRecoveryError('failed', result.error ?? 'Calendar read failed during recovery');
}

/** Reuse native recovery's evidence lookup, replay classification and write interruption. */
export async function continueEnvBlockedRun(input: {
  runId: string;
  registry: RunRegistry;
  tasks: Pick<TaskManager, 'resumeExistingDurableRun'>;
  getMessages: (sessionId: string) => Promise<Message[]>;
  ports?: NativeRecoveryHostPorts;
  onResumeStarted?: () => void;
  attemptFence?: ContinuationAttemptFence;
  calendarRecoveryFallback?: boolean;
}): Promise<void> {
  const { registry, runId, attemptFence } = input;
  attemptFence?.throwIfFenced();
  const parked = registry.getDurableEnvelope(runId);
  const envBlocked = parked?.envBlocked;
  const checkpointState = registry.getDurableCheckpointState(runId);
  if (!parked || !envBlocked || !isNativeRecoveryDescriptor(checkpointState)) {
    throw new Error('Environment continuation descriptor is unavailable');
  }
  const cleanEnvBlocked = stripCalendarAutoRecoveryFallback(envBlocked);
  const now = Math.max(Date.now(), (parked.updatedAt ?? 0) + 1);
  await registry.checkpointDurable(runId, {
    now,
    status: 'running',
    // Model checkpoints keep envResumePending so a kill during inference re-parks
    // as env_blocked. The first tool checkpoint drops it, so a saved draft is not issued again.
    state: { ...checkpointState, envResumePending: cleanEnvBlocked },
    engineCursor: parked.cursor.engineCursor,
    pendingOperations: settleModelOpsForManualContinue(parked.pendingOperations ?? [], now, parked),
    childRuns: parked.childRuns,
    clearInterruptCause: true,
    autoResumeCount: 0,
    events: [{ type: 'manual_resume_requested', payload: { sessionId: parked.sessionId }, recordedAt: now }],
  });
  broadcastToRenderer(IPC_CHANNELS.SESSION_UPDATED, {
    sessionId: parked.sessionId,
    updates: { status: 'running', updatedAt: now, durableResume: undefined },
  });
  attemptFence?.throwIfFenced();
  const loaded = await registry.getDurableRehydrationPlan(runId);
  const plan = { ...loaded, envelope: { ...loaded.envelope, envBlocked: cleanEnvBlocked } };
  if ('attended' in cleanEnvBlocked && cleanEnvBlocked.attended) recordAttendedResume(runId);
  if ('approvedCallKey' in cleanEnvBlocked && typeof cleanEnvBlocked.approvedCallKey === 'string') {
    noteRestartApproval(runId, parked.sessionId, cleanEnvBlocked.approvedCallKey);
  }
  const descriptor = checkpointState;
  const ports = input.ports ?? createApplicationNativeRecoveryPorts(registry, {
    tasks: input.tasks,
    executeTool: async (tool) => {
      attemptFence?.throwIfFenced();
      const handle = registry.bindRecoveredHandle(plan, descriptor.workspace.root, descriptor.workspace.cwd);
      const releaseHandle = () => { registry.unregister(runId, handle); };
      attemptFence?.signal.addEventListener('abort', releaseHandle, { once: true });
      try {
        // NativeRecoveryHost admits only automatic read-only replay here. A changed
        // permission requirement is denied rather than inferring fresh consent.
        let approvalRequired = false;
        const executor = new ToolExecutor({
          requestPermission: async () => { approvalRequired = true; return { approved: false, denialSource: 'no-approval-ui' }; },
          workingDirectory: handle.context.cwd, runContext: handle.context,
        });
        const result = await executor.execute(tool.name, tool.arguments, {
          runId, sessionId: tool.sessionId, sourceMessageId: tool.sourceMessageId,
          currentToolCallId: tool.toolCallId, turnId: tool.toolCallId,
        });
        attemptFence?.throwIfFenced();
        return approvalRequired ? { ...result, metadata: { ...result.metadata, recoveryApprovalRequired: true } } : result;
      } finally {
        attemptFence?.signal.removeEventListener('abort', releaseHandle);
        registry.unregister(runId, handle);
      }
    },
  });
  // Read history through the same source as manual Continue (web/desktop parity).
  const base = ports.continueLoop;
  const baseDispatchPrepared = ports.tool.dispatchPrepared;
  let resumeStartedNotified = false;
  const notifyResumeStarted = () => {
    if (resumeStartedNotified) return;
    resumeStartedNotified = true;
    input.onResumeStarted?.();
  };
  const recoveryPorts: NativeRecoveryHostPorts = {
    ...ports,
    tool: {
      ...ports.tool,
      dispatchPrepared: async (operation) => {
        attemptFence?.throwIfFenced();
        const evidence = await baseDispatchPrepared({
          ...operation,
          ...(attemptFence ? {
            attemptSignal: attemptFence.signal,
            assertAttemptActive: () => attemptFence.throwIfFenced(),
          } : {}),
          ...(input.calendarRecoveryFallback ? { calendarRecoveryFallback: true } : {}),
        });
        attemptFence?.throwIfFenced();
        return evidence;
      },
    },
    continueLoop: async (operation) => {
      attemptFence?.throwIfFenced();
      if (input.ports && base) {
        await base(operation);
        attemptFence?.throwIfFenced();
        return;
      }
      const messages = await input.getMessages(plan.envelope.sessionId);
      attemptFence?.throwIfFenced();
      const source = messages.find((message) => message.id === descriptor.sourceMessageId && message.role === 'user');
      if (!source) throw new Error('Environment continuation source message is unavailable');
      const needsRecoveredStartHook = cleanEnvBlocked.class === 'offline' || Boolean(input.onResumeStarted);
      if (cleanEnvBlocked.class !== 'offline') notifyResumeStarted();
      await input.tasks.resumeExistingDurableRun(plan.envelope.sessionId, runId, messages,
        {
          mode: 'normal',
          disableAutoAgent: true,
          ...(operation.descriptor.goalState ? { goalRecoverySnapshot: operation.descriptor.goalState } : {}),
          ...(cleanEnvBlocked.class === 'offline' ? { recoveredWorkingDirectory: operation.descriptor.workspace.cwd } : {}),
          ...(needsRecoveredStartHook ? {
            onRecoveredRunStart: async () => {
              attemptFence?.throwIfFenced();
              if (cleanEnvBlocked.class === 'offline') {
                try {
                  const notice = messages.findLast(({ metadata }) => metadata?.envAssist?.runId === runId
                    && metadata.envAssist.class === 'offline')?.metadata?.envAssist;
                  if (notice) await resolveEnvAssistNotice(notice);
                } catch {
                  logger.warn('Could not resolve offline notice', { runId });
                }
              }
              notifyResumeStarted();
            },
          } : {}),
        }, source.metadata, source.id);
    },
  };
  const result = await new NativeRecoveryHost(registry, recoveryPorts).createHandler().recover(plan, Date.now());
  attemptFence?.throwIfFenced();
  if (result.status !== 'recovered') throw new Error(`Environment continuation stopped: ${result.reason}`);
}
