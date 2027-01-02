import {
  getRunInterruptCause,
  MAX_AUTO_RESUME_COUNT,
  type RunEngineRef,
  type RunEnvelope,
  type RunInterruptCause,
  type RunStatus,
} from '../../shared/contract/durableRun';
import { SESSION_COMMAND_TASK_INTERRUPTED_REASON } from '../../shared/constants/sessionCommandCenter';
import { getBackgroundTaskLedger } from '../task/backgroundTaskLedger';
import { wakeIdentity } from '../agent/wakeRejoin';
import type { DurableResumeState, SessionStatus, SessionOrigin } from '../../shared/contract/session';
import { isDurableResumeQueued } from '../runtime/durableRecoveryQueueState';
import {
  readWithDurablePreference,
  type DurableRunFactReader,
  type DurableRunRolloutPolicy,
} from './durableRunRollout';

export type DurableRunConsumer =
  | 'native_status'
  | 'native_control'
  | 'agent_team_auto_agent'
  | 'dynamic_workflow'
  | 'external_engine'
  | 'session_replay';

export interface DurableRunView {
  source: 'durable' | 'legacy';
  consumer: DurableRunConsumer;
  runId: string | null;
  parentRunId?: string | null;
  sessionId: string;
  status: RunStatus | 'idle' | 'unknown';
  engine: RunEngineRef | null;
  terminal: boolean;
  abandonedParked?: true;
  sessionFailedAfterChild?: true;
  interruptedCommandChild?: true;
  settledCommandChild?: 'completed' | 'error' | 'cancelled';
  attempt?: number;
  updatedAt?: number;
  interruptCause?: RunInterruptCause;
  autoResumeCount?: number;
  /** 本进程能否接手这条停靠 run（重启后未被认领的旧 run 为 false，「继续」会找不到它）。 */
  continuable?: boolean;
  /** Whether the session currently has an actionable pending approval, question, or team launch gate. */
  hasActionablePendingInput?: boolean;
  quotaWaitDueAt?: number;
  envBlocked?: RunEnvelope['envBlocked'];
}

export interface LegacyRunViewInput {
  runId?: string | null;
  status?: RunStatus | 'idle' | 'unknown';
  engine?: RunEngineRef | null;
  terminal?: boolean;
  updatedAt?: number;
}

export class DurableRunReadService {
  constructor(
    readonly policy: DurableRunRolloutPolicy,
    private readonly reader: DurableRunFactReader | null,
    private readonly canContinueRun?: (runId: string) => boolean,
    private readonly hasActionablePendingInput?: (sessionId: string) => boolean,
  ) {}

  async read(
    consumer: DurableRunConsumer,
    sessionId: string,
    readLegacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>,
  ): Promise<DurableRunView> {
    const selected = await readWithDurablePreference({
      policy: this.policy,
      reader: this.reader,
      sessionId,
      readLegacy,
    });
    if (selected.source !== 'durable') return mapLegacyRunView(consumer, sessionId, selected.value);
    const view = mapDurableRunView(consumer, selected.value);
    // The latest durable row can be a helper. Its successful execution predates
    // the resident parent's wake verdict, which has no durable row of its own.
    const run = selected.value;
    if (consumer === 'session_replay' && run.parentRunId && run.status === 'completed'
      && this.reader?.hasSessionErrorAfter?.(sessionId, run.updatedAt)) {
      view.sessionFailedAfterChild = true;
    }
    // A paused team keeps its checkpoint waiting for review after its parent has settled as failed.
    // Nothing is running, so the parent decides. Recovery may re-stamp the child, never the parent.
    if (consumer === 'session_replay' && run.parentRunId && run.status === 'waiting' && run.engine.kind === 'agent_team'
      && (await this.reader?.get?.(run.parentRunId))?.status === 'failed') {
      view.sessionFailedAfterChild = true;
    }
    if (consumer === 'session_replay' && this.hasActionablePendingInput) {
      view.hasActionablePendingInput = this.hasActionablePendingInput(sessionId);
    }
    // A replay opened before lease expiry otherwise hydrates a streaming turn
    // that stays busy even after the deferred close. Never change run ownership.
    if (consumer === 'session_replay' && run.parentRunId && !view.hasActionablePendingInput
      && (run.status === 'running' || run.status === 'recovering' || run.status === 'waiting'
        || (run.status === 'cancelled' && run.terminal?.reason === 'parked_approval_closed'))) {
      const task = getBackgroundTaskLedger().getTask(run.runId);
      if (task?.sessionId === sessionId && task.kind === 'session_command_task'
        && task.status === 'failed' && task.failure?.reason === SESSION_COMMAND_TASK_INTERRUPTED_REASON) {
        view.interruptedCommandChild = true;
      } else if (task?.sessionId === sessionId && task.kind === 'session_command_task'
        && task.source === 'session_command_center'
        && (task.metadata?.parkedApprovalSettled === true || run.terminal?.reason === 'parked_approval_closed')
        && (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled')) {
        view.settledCommandChild = task.status === 'failed' ? 'error' : task.status;
      }
    }
    return this.canContinueRun && view.runId ? { ...view, continuable: this.canContinueRun(view.runId) } : view;
  }

  readNativeStatus(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('native_status', sessionId, legacy);
  }

  readNativeControl(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('native_control', sessionId, legacy);
  }

  /** excludeParked: a root that is paused, or stopped until the user continues, does not count. */
  async hasActiveSessionRoot(sessionId: string, options?: { excludeParked?: boolean }): Promise<boolean | undefined> {
    const root = await this.reader?.getLatestActiveRootBySession?.(sessionId);
    if (root && options?.excludeParked) {
      return root.status !== 'paused' && !isParkedNativeWaitingRun(mapDurableRunView('session_replay', root));
    }
    return root === undefined ? undefined : root !== null;
  }

  readAgentTeamOrAutoAgent(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('agent_team_auto_agent', sessionId, legacy);
  }

  readDynamicWorkflow(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('dynamic_workflow', sessionId, legacy);
  }

  readExternalEngine(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('external_engine', sessionId, legacy);
  }

  readSessionReplay(sessionId: string, legacy: () => LegacyRunViewInput | Promise<LegacyRunViewInput>) {
    return this.read('session_replay', sessionId, legacy);
  }
}

export function mapDurableRunView(consumer: DurableRunConsumer, envelope: RunEnvelope): DurableRunView {
  return {
    source: 'durable',
    consumer,
    runId: envelope.runId,
    ...(envelope.parentRunId ? { parentRunId: envelope.parentRunId } : {}),
    sessionId: envelope.sessionId,
    status: envelope.status,
    engine: envelope.engine,
    terminal: Boolean(envelope.terminal),
    ...(envelope.terminal?.abandonedParked ? { abandonedParked: true as const } : {}),
    attempt: envelope.attempt,
    updatedAt: envelope.updatedAt,
    ...(getRunInterruptCause(envelope) ? { interruptCause: getRunInterruptCause(envelope) } : {}),
    autoResumeCount: envelope.autoResumeCount ?? 0,
    ...(typeof envelope.quotaWaitDueAt === 'number' ? { quotaWaitDueAt: envelope.quotaWaitDueAt } : {}),
    ...(envelope.envBlocked ? { envBlocked: envelope.envBlocked } : {}),
  };
}

export function mapLegacyRunView(
  consumer: DurableRunConsumer,
  sessionId: string,
  legacy: LegacyRunViewInput,
): DurableRunView {
  return {
    source: 'legacy',
    consumer,
    runId: legacy.runId ?? null,
    sessionId,
    status: legacy.status ?? 'unknown',
    engine: legacy.engine ?? null,
    terminal: legacy.terminal ?? false,
    ...(legacy.updatedAt === undefined ? {} : { updatedAt: legacy.updatedAt }),
  };
}

export function mapDurableRunToSessionStatus(
  status: DurableRunView['status'],
  resume?: Pick<DurableResumeState, 'mode'>,
): SessionStatus {
  // 可继续的停靠若投影成 running，会话会进 runningSessionIds，主按钮停在「停止」而不是「继续」。
  if (status === 'waiting' && resume?.mode === 'continue') return 'interrupted';
  if (status === 'paused') return 'paused';
  if (status === 'created' || status === 'running' || status === 'waiting' || status === 'recovering') return 'running';
  if (status === 'failed') return 'error';
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'interrupted';
  return 'idle';
}

function isParkedNativeWaitingRun(view: DurableRunView): boolean {
  return view.source === 'durable'
    && view.status === 'waiting'
    && view.engine?.kind !== 'external_cli'
    && view.interruptCause !== undefined
    && view.interruptCause !== 'crash_or_quit';
}

export function hasDurableWaitingApprovalRun(view: DurableRunView): boolean {
  return view.source === 'durable' && view.status === 'waiting' && !isParkedNativeWaitingRun(view);
}

export function projectDurableRunToSessionPayload(view: DurableRunView, origin?: SessionOrigin): {
  status: SessionStatus;
  durableWaitingInput?: true;
  durableResume?: DurableResumeState;
} {
  if (view.settledCommandChild && !view.hasActionablePendingInput) return { status: view.settledCommandChild };
  if (view.interruptedCommandChild && !view.hasActionablePendingInput) return { status: 'interrupted' };
  if (view.sessionFailedAfterChild) return { status: 'error' };
  // The approval card is the only valid continuation control for an expert wake.
  const durableResume = wakeIdentity(origin) && view.hasActionablePendingInput ? undefined : projectDurableResumeState(view);
  const durableWaitingInput = view.hasActionablePendingInput === true
    || (hasDurableWaitingApprovalRun(view) && durableResume?.mode !== 'continue');
  // The first session.load may beat startup recovery. If it says running,
  // the later list refresh cannot clear the live turn that hides Continue.
  // Never advertise a stopped run as active while ownership is pending.
  const stoppedBeforeClaim = view.interruptCause === 'user_stop'
    && view.continuable === false && !durableWaitingInput;
  const parked = isParkedNativeWaitingRun(view) && (Boolean(view.parentRunId) || stoppedBeforeClaim);
  return {
    status: view.status === 'cancelled' && view.abandonedParked
      ? 'cancelled'
      : parked
        ? 'interrupted'
        : mapDurableRunToSessionStatus(view.status, durableResume),
    ...(durableWaitingInput ? { durableWaitingInput: true as const } : {}),
    ...(durableResume ? { durableResume } : {}),
  };
}

function projectDurableResumeState(view: DurableRunView): DurableResumeState | undefined {
  if (view.source !== 'durable' || view.terminal || !view.runId || !view.interruptCause
    || view.engine?.kind === 'external_cli') return undefined;
  const autoResumeCount = view.autoResumeCount ?? 0;
  // A recovery attempt becomes `running` as soon as the engine loop starts.
  // Keep the single resume signal for that whole turn, using durable facts
  // rather than the short-lived `recovering` status. Fresh runs have neither
  // a crash cause nor a recovery attempt, so they remain unmarked.
  const isRecoveryAttempt = autoResumeCount > 0 || (view.attempt ?? 1) > 1;
  if ((view.status === 'recovering' || view.status === 'running')
    && view.interruptCause === 'crash_or_quit'
    && isRecoveryAttempt) {
    return {
      runId: view.runId,
      mode: isDurableResumeQueued(view.runId) ? 'queued' : 'auto-resuming',
      interruptCause: view.interruptCause,
      autoResumeCount,
      maxAutoResumeCount: MAX_AUTO_RESUME_COUNT,
      canContinue: false,
    };
  }
  // 按停靠标记（ADR-075 修订二）：crash_or_quit 的 waiting 是等审批，不出「继续」。
  const canContinue = view.status === 'waiting' && view.continuable !== false && view.interruptCause !== 'crash_or_quit';
  // 租约还没被本进程认领时，env_blocked 仍要在首屏说「等你允许」。canContinue 保持 false，继续/放弃先不出现。
  if (!canContinue && view.status === 'waiting' && view.continuable === false && view.interruptCause === 'env_blocked') {
    return {
      runId: view.runId,
      mode: 'continue',
      interruptCause: view.interruptCause,
      autoResumeCount,
      maxAutoResumeCount: MAX_AUTO_RESUME_COUNT,
      canContinue: false,
      ...(view.envBlocked ? { envBlocked: view.envBlocked } : {}),
    };
  }
  if (!canContinue) return undefined;
  const quotaWait = view.interruptCause === 'quota_wait' && typeof view.quotaWaitDueAt === 'number'
    ? { dueAt: view.quotaWaitDueAt, duePassed: view.quotaWaitDueAt <= Date.now() }
    : undefined;
  return {
    runId: view.runId,
    mode: 'continue',
    interruptCause: view.interruptCause,
    autoResumeCount,
    maxAutoResumeCount: MAX_AUTO_RESUME_COUNT,
    canContinue: true,
    ...(quotaWait ? { quotaWait } : {}),
    ...(view.interruptCause === 'env_blocked' && view.envBlocked ? { envBlocked: view.envBlocked } : {}),
  };
}
