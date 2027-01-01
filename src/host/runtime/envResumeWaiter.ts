import type { Message } from '../../shared/contract';
import type { RunEnvelope } from '../../shared/contract/durableRun';
import { getRunInterruptCause, hasCalendarAutoRecoveryFallback, isCalendarEnvBlock } from '../../shared/contract/durableRun';
import { ENV_RESUME_FAST_PHASE_MS, ENV_RESUME_SLOW_INTERVAL_MS, ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_RECLAIM_WAIT_MS, ENV_RESUME_RUNTIME_STALL_MS, ENV_RESUME_TIMEOUT_MS, OFFLINE_RESUME_POLL_INTERVAL_MS } from '../../shared/constants/envResume';
import { OAUTH_FLOW_TIMEOUT_MS } from '../connectors/oauth/oauthCoordinator';
import { isNativeAutomationTarget, recordFreshNativeRefusal } from '../permissions/envAssist/nativeToolPermission';
import { probeOfflineNetwork } from '../permissions/envAssist/probes/offlineProbe';
import { createLogger } from '../services/infra/logger';
import type { RunRegistry } from './runRegistry';

type EnvResumeProbeStatus = 'green' | 'red' | 'declined' | 'unavailable' | 'failed';
/** `progress` (runtime installs): each new value restarts the stall window; `failed` ends the wait without resuming. */
export type EnvResumeProbe = () => Promise<EnvResumeProbeStatus | { status: EnvResumeProbeStatus; progress?: number; settleAutomationNotice?: true }>;
type Block = NonNullable<RunEnvelope['envBlocked']>;
type Continuer = (input: {
  sessionId: string;
  runId: string;
  onResumeStarted?: () => void;
  autoRecovery?: { calendarFallback?: boolean };
}) => Promise<unknown>;
/** `scope` (when the run is known): lets a runtime probe find the card it keeps current. */
export type EnvResumeProbeFactory = (block: Block, scope?: { runId: string; sessionId: string }) => EnvResumeProbe;
/** A runtime install is bounded by lack of progress, not by the fixed window a permission grant gets. */
const progressBounded = (block: Block): boolean => block.class === 'runtime_missing';
const isSessionReturnEntry = (entry: string): boolean => entry === 'GET /sessions/:id' || entry === 'domain:session:load';
const isReadOnlyCalendarRestartEnvelope = (envelope: RunEnvelope, entry: string): boolean =>
  isSessionReturnEntry(entry)
  && envelope.attempt > 1
  && isCalendarEnvBlock(envelope.envBlocked)
  && !(envelope.pendingOperations ?? []).some((operation) => operation.kind === 'tool_call' && operation.sideEffect);
const logger = createLogger('EnvResumeWaiter');
let continuer: Continuer | null = null;
let probeFactory: EnvResumeProbeFactory | undefined;
const pendingReclaims = new Map<string, ReturnType<typeof setTimeout>>();
/** When the session return that is still waiting for lease reclaim first asked. */
const reclaimStartedAt = new Map<string, number>();
const loops = new Map<string, { poll?: ReturnType<typeof setTimeout>; deadline?: ReturnType<typeof setTimeout> }>();

/** Model switch asks the user once and waits for their click — never auto-polls or auto-switches. */
export function requiresEnvResumePolling(block: Block): boolean {
  return block.class !== 'quota_exhausted' && block.class !== 'model_capability';
}

/** Explicit user-confirmed continuation (e.g. model switch click) goes through the registered production continue route. */
export async function continueParkedEnvRun(input: { sessionId: string; runId: string }): Promise<void> {
  clearEnvResumeWaiter(input.runId);
  const fn = continuer;
  if (!fn) throw new Error('Environment continuation route is unavailable');
  await fn(input);
}

/** Registered once by the continue route; arming happens on session return (armEnvResumeOnSessionReturn), never at startup recovery. */
export function registerEnvResumeContinuer(next: Continuer | null, probe?: EnvResumeProbeFactory): void {
  continuer = next;
  probeFactory = probe;
}

export function clearEnvResumeWaiter(runId: string): void {
  const reclaim = pendingReclaims.get(runId);
  if (reclaim) clearTimeout(reclaim);
  pendingReclaims.delete(runId);
  reclaimStartedAt.delete(runId);
  const loop = loops.get(runId);
  if (loop?.poll) clearTimeout(loop.poll);
  if (loop?.deadline) clearTimeout(loop.deadline);
  loops.delete(runId);
}

/** One sequential probe at a time; an independent deadline also bounds a hung probe. */
export function armEnvResumeOnPark(input: {
  runId: string;
  sessionId: string;
  envBlocked: Block;
  calendarRestartFallback?: boolean;
  /** A dialog the card just raised keeps the probe unreadable until the user answers: poll on until the deadline. */
  tolerateUnavailableProbe?: boolean;
}): void {
  clearEnvResumeWaiter(input.runId);
  const loop: { poll?: ReturnType<typeof setTimeout>; deadline?: ReturnType<typeof setTimeout>; tolerateUnavailable?: boolean } = {};
  loops.set(input.runId, loop);
  loop.tolerateUnavailable = input.tolerateUnavailableProbe === true;
  const stalled = progressBounded(input.envBlocked);
  const offline = input.envBlocked.class === 'offline' ? input.envBlocked : undefined;
  const login = input.envBlocked.class === 'login_expired';
  const slowAfter = offline || stalled || login ? Infinity : Date.now() + ENV_RESUME_FAST_PHASE_MS;
  const interval = () => {
    if (offline) return OFFLINE_RESUME_POLL_INTERVAL_MS;
    return Date.now() >= slowAfter ? ENV_RESUME_SLOW_INTERVAL_MS : ENV_RESUME_POLL_INTERVAL_MS;
  };
  const active = () => loops.get(input.runId) === loop;
  const stop = (reason: string, error?: unknown) => {
    if (!active()) return;
    clearEnvResumeWaiter(input.runId);
    logger.warn('Environment auto-continue stopped', {
      runId: input.runId, sessionId: input.sessionId, reason,
      ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
    });
  };
  // A permission wait is bounded by one fixed window; a runtime install only by lack of progress (re-armed below on each change).
  const armDeadline = () => {
    if (loop.deadline) clearTimeout(loop.deadline);
    const window = offline ? offline.deadlineAt - Date.now() : stalled ? ENV_RESUME_RUNTIME_STALL_MS : login ? OAUTH_FLOW_TIMEOUT_MS : ENV_RESUME_TIMEOUT_MS;
    loop.deadline = setTimeout(() => stop(stalled ? 'stalled' : 'timeout'), window);
    loop.deadline.unref?.();
  };
  if (offline && offline.deadlineAt - Date.now() <= 0) { stop('timeout'); return; }
  armDeadline();
  let probe: EnvResumeProbe;
  try {
    if (!continuer) { stop('continuer_unavailable'); return; }
    if (!probeFactory) { stop('probe_unavailable'); return; }
    probe = probeFactory(input.envBlocked, { runId: input.runId, sessionId: input.sessionId });
  } catch (error) { stop('probe_unavailable', error); return; }
  logger.info('Environment auto-continue armed', {
    runId: input.runId, sessionId: input.sessionId, class: input.envBlocked.class, target: input.envBlocked.target,
  });
  let lastProgress: number | undefined;
  const poll = async () => {
    try {
      const outcome = await probe();
      if (!active()) return;
      const result = typeof outcome === 'string' ? outcome : outcome.status;
      if (result === 'unavailable' && !loop.tolerateUnavailable) { stop('probe_unavailable'); return; }
      if (result === 'failed') { stop(stalled ? 'runtime_install_failed' : 'failed'); return; }
      if (result === 'red' && stalled && typeof outcome !== 'string' && outcome.progress !== lastProgress) {
        lastProgress = outcome.progress;
        armDeadline();
      }
      if (result === 'green' || result === 'declined') {
        const fn = continuer;
        if (!fn) { stop('continuer_unavailable'); return; }
        clearEnvResumeWaiter(input.runId);
        logger.info('Environment auto-continue continuing', {
          runId: input.runId, sessionId: input.sessionId, class: input.envBlocked.class, target: input.envBlocked.target,
        });
        try {
          const { class: kind, target, toolCallId } = input.envBlocked;
          if (kind === 'perm_automation' && isNativeAutomationTarget(target) && toolCallId
            && (result === 'declined' || (typeof outcome !== 'string' && outcome.settleAutomationNotice))) {
            if (result === 'declined') recordFreshNativeRefusal(input.runId, target);
            try {
              const { settleParkedAutomationNotice } = await import('../permissions/envAssist/toolNotice');
              await settleParkedAutomationNotice(input.sessionId, input.runId, toolCallId, result === 'declined');
            } catch (error) {
              logger.warn('Could not settle parked Automation card', { runId: input.runId, error });
            }
          }
          await fn({
            sessionId: input.sessionId,
            runId: input.runId,
            ...(input.calendarRestartFallback ? { autoRecovery: { calendarFallback: true } } : {}),
          });
        } catch (error) {
          const fallbackReason = (error as { fallbackReason?: unknown } | null)?.fallbackReason;
          const reason = fallbackReason === 'timeout' ? 'continuer_timeout' : 'continuer_failed';
          logger.warn('Environment auto-continue stopped', {
            runId: input.runId, sessionId: input.sessionId, reason,
            ...(input.calendarRestartFallback ? { calendarFallback: true } : {}),
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      loop.poll = setTimeout(() => { void poll(); }, interval());
      loop.poll.unref?.();
    } catch (error) { stop('probe_unavailable', error); }
  };
  // Defer until finalization has unloaded the parked handle.
  loop.poll = setTimeout(() => { void poll(); }, interval());
  loop.poll.unref?.();
}

/** A click after the polling deadline checks the same parked run before entering Continue. */
export async function recheckOfflineRun(sessionId: string, runId: string, registry: RunRegistry): Promise<boolean> {
  const run = registry.findRecoveredWaitingRun({ sessionId });
  const block = run?.runId === runId ? registry.getDurableEnvelope(runId)?.envBlocked : undefined;
  const resume = continuer;
  if (!resume || block?.class !== 'offline' || Date.now() < block.deadlineAt || !await probeOfflineNetwork(block)) return false;
  return new Promise<boolean>((resolve, reject) => {
    const onResumeStarted = () => resolve(true);
    void resume({ sessionId, runId, onResumeStarted }).then(onResumeStarted, (error: unknown) => {
      logger.warn('Offline continuation failed', { runId, sessionId, error });
      reject(error);
    });
  });
}

/** Session-return arming needs only the recovered-run lookup of the full registry. */
export type SessionReturnRunRegistry = Pick<RunRegistry, 'findRecoveredWaitingRun' | 'getDurableEnvelope'>;

/**
 * Whether the run still waits on the call a card belongs to. A run is not claimable while it is still parking or, after
 * a restart, until its lease is reclaimed, so an answer given then waits. A run that moved on to another step is left alone.
 */
export async function isRunParkedOnCall(
  registry: SessionReturnRunRegistry, call: { sessionId: string; runId: string; toolCallId: string },
): Promise<boolean> {
  const giveUpAt = Date.now() + ENV_RESUME_RECLAIM_WAIT_MS;
  let waiting = registry.findRecoveredWaitingRun({ sessionId: call.sessionId });
  while (!waiting && Date.now() < giveUpAt) {
    await new Promise<void>((resolve) => { setTimeout(resolve, ENV_RESUME_POLL_INTERVAL_MS).unref?.(); });
    waiting = registry.findRecoveredWaitingRun({ sessionId: call.sessionId });
  }
  return waiting?.runId === call.runId && registry.getDurableEnvelope(call.runId)?.envBlocked?.toolCallId === call.toolCallId;
}

/**
 * ADR-090 §7 owner decision B: startup never arms or auto-continues (nobody may be
 * present); arming happens when the user comes back to the session. Session load
 * entries (REST GET /sessions/:id, domain session load) call this fire-and-forget:
 * it never throws — a failure here must not fail the session load. An already active
 * loop for the run is left untouched, so a repeated return adds no second poll and
 * does not extend the ENV_RESUME_TIMEOUT_MS window; a fresh return restarts it.
 */
export function armEnvResumeOnSessionReturn(
  sessionId: string, registry: SessionReturnRunRegistry, entry: string, messages?: readonly Message[],
  options?: { tolerateUnavailableProbe?: boolean },
): void {
  try {
    const latestCard = messages?.findLast((message) => message.metadata?.envAssist !== undefined);
    const notice = latestCard?.metadata?.envAssist;
    const recovered = registry.findRecoveredWaitingRun({ sessionId });
    if (!recovered) {
      // Session load can precede lease reclaim (capability bootstrap, then the sweeper's
      // first interval tick). Every class retries through ENV_RESUME_RECLAIM_WAIT_MS.
      // An offline card still in phase "fixing" keeps polling until deadlineAt, the
      // same as before this window. A card past deadlineAt is not armed.
      const runId = notice?.runId;
      const deadlineAt = notice?.resume.deadlineAt ?? 0;
      const offlineExpired = notice?.class === 'offline' && deadlineAt <= Date.now();
      const offlineFixing = notice?.class === 'offline' && notice.phase === 'fixing' && deadlineAt > Date.now();
      if (offlineExpired && runId) reclaimStartedAt.delete(runId);
      if (runId && !pendingReclaims.has(runId) && !offlineExpired) {
        const startedAt = reclaimStartedAt.get(runId) ?? Date.now();
        reclaimStartedAt.set(runId, startedAt);
        if (Date.now() - startedAt < ENV_RESUME_RECLAIM_WAIT_MS || offlineFixing) {
          const timer = setTimeout(() => {
            pendingReclaims.delete(runId);
            armEnvResumeOnSessionReturn(sessionId, registry, entry, latestCard ? [latestCard] : [], options);
          }, OFFLINE_RESUME_POLL_INTERVAL_MS);
          timer.unref?.();
          pendingReclaims.set(runId, timer);
        } else {
          reclaimStartedAt.delete(runId);
        }
      }
      return;
    }
    if (loops.has(recovered.runId)) return;
    const envelope = registry.getDurableEnvelope(recovered.runId);
    if (!envelope || getRunInterruptCause(envelope) !== 'env_blocked' || !envelope.envBlocked) return;
    if (envelope.envBlocked.class === 'offline' && envelope.envBlocked.deadlineAt <= Date.now()) return;
    if (hasCalendarAutoRecoveryFallback(envelope.envBlocked)) return;
    if (!requiresEnvResumePolling(envelope.envBlocked)) return;
    const calendarRestartFallback = isReadOnlyCalendarRestartEnvelope(envelope, entry);
    armEnvResumeOnPark({
      runId: recovered.runId,
      sessionId: recovered.sessionId,
      envBlocked: envelope.envBlocked,
      ...(calendarRestartFallback ? { calendarRestartFallback: true } : {}),
      ...(options?.tolerateUnavailableProbe ? { tolerateUnavailableProbe: true } : {}),
    });
    logger.info('Environment auto-continue armed on session return', { runId: recovered.runId, sessionId: recovered.sessionId, entry });
  } catch (error) {
    logger.warn('Environment auto-continue arming on session return failed', {
      sessionId, entry,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
