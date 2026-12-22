import crypto from 'crypto';
import { WAIT_FOR_USER_EVENT_ACTION, WAIT_FOR_USER_TIMEOUT_EVENT_ACTION } from '../../../shared/contract/surfaceExecution';
import type { SurfaceGrantSubjectV1 } from './SurfaceAccessGrantService';
import { SurfaceEventHub } from './SurfaceEventHub';
import { SurfaceInterruptService } from './SurfaceInterruptService';
import { SurfaceObservationRegistry } from './SurfaceObservationRegistry';
import { SurfaceSessionManager } from './SurfaceSessionManager';

export type SurfaceTakeoverResolutionV1 = 'continue' | 'cancel' | 'timed_out' | 'navigated';

interface PendingTakeover {
  requestId: string;
  subject: SurfaceGrantSubjectV1;
  reason: string;
  waitForUser: boolean;
  resolve: (resolution: SurfaceTakeoverResolutionV1) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class SurfaceHumanTakeoverService {
  private readonly pending = new Map<string, PendingTakeover>();

  constructor(
    private readonly sessions: SurfaceSessionManager,
    private readonly observations: SurfaceObservationRegistry,
    private readonly interrupts: SurfaceInterruptService,
    private readonly events: SurfaceEventHub,
  ) {}

  private validateTimeout(timeoutMs: number): void {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error('Human takeover timeout must be a positive finite duration.');
    }
  }

  private startTimer(requestId: string, timeoutMs: number) {
    return setTimeout(() => {
      const pending = this.pending.get(requestId);
      this.pending.delete(requestId);
      pending?.resolve('timed_out');
    }, timeoutMs);
  }

  private publishWaiting(pending: PendingTakeover, timedOut = false): void {
    const { subject, reason, waitForUser } = pending;
    const { activeTarget } = this.sessions.requireOwned(subject.sessionId, subject);
    const action = timedOut ? WAIT_FOR_USER_TIMEOUT_EVENT_ACTION : WAIT_FOR_USER_EVENT_ACTION;
    this.events.publish(subject, {
      phase: 'human',
      status: 'waiting',
      userSummary: reason,
      ...(activeTarget ? { target: activeTarget } : {}),
      ...(waitForUser ? { operation: { action, risk: 'control' } } : {}),
      evidenceRefs: [],
      artifactRefs: [],
      availableControls: ['resume', 'stop', 'end_session'],
    });
  }

  joinBrowserWait(
    requestId: string,
    subject: SurfaceGrantSubjectV1,
    upgrade?: { reason: string; timeoutMs: number },
  ): boolean {
    const pending = this.pending.get(requestId);
    if (pending?.subject.sessionId !== subject.sessionId
      || pending.subject.runId !== subject.runId
      || pending.subject.agentId !== subject.agentId) return false;
    const session = this.sessions.requireOwned(subject.sessionId, subject);
    if (session.surface !== 'browser' || session.state !== 'waiting_human') return false;
    if (upgrade) {
      this.validateTimeout(upgrade.timeoutMs);
      clearTimeout(pending.timer);
      pending.timer = this.startTimer(requestId, upgrade.timeoutMs);
      pending.reason = upgrade.reason;
      pending.waitForUser = true;
      this.publishWaiting(pending);
    }
    return true;
  }

  async request(input: {
    subject: SurfaceGrantSubjectV1;
    reason: string;
    timeoutMs: number;
    /** Model-requested wait: tagged on events; a timeout leaves the session waiting instead of stopping it. */
    waitForUser?: boolean;
    reopenBrowserWait?: boolean;
  }): Promise<{
    requestId: string;
    wait: Promise<SurfaceTakeoverResolutionV1>;
  }> {
    this.validateTimeout(input.timeoutMs);
    const session = this.sessions.requireOwned(input.subject.sessionId, input.subject);
    if (!input.reopenBrowserWait || session.surface !== 'browser' || session.state !== 'waiting_human') {
      await this.interrupts.takeover(input.subject);
    }
    this.observations.invalidateSession(input.subject);
    const requestId = `surface_takeover_${crypto.randomUUID()}`;
    // Read the target at publish time. The user (or a blocked browser action
    // refreshing a superseded observation) can move documentRevision while
    // the session sits in waiting_human; the request-time clone would then
    // fail the hub's revision check and Continue/stop could not settle.
    const targetAt = () => {
      const current = this.sessions.requireOwned(input.subject.sessionId, input.subject);
      return current.activeTarget ? { target: current.activeTarget } : {};
    };
    let resolve!: PendingTakeover['resolve'];
    const promise = new Promise<SurfaceTakeoverResolutionV1>((settle) => { resolve = settle; });
    const pending = {
      requestId, subject: input.subject, reason: input.reason, waitForUser: !!input.waitForUser,
      resolve, timer: this.startTimer(requestId, input.timeoutMs),
    };
    this.pending.set(requestId, pending);
    try {
      this.publishWaiting(pending);
    } catch (error) {
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
      throw error;
    }
    const wait = promise.then(async (resolution) => {
      if (resolution === 'timed_out' && pending.waitForUser) {
        this.publishWaiting(pending, true);
        return resolution;
      }
      const resumed = resolution === 'continue' || resolution === 'navigated';
      const finish = async (): Promise<void> => {
        if (resumed) this.interrupts.resume(input.subject);
        else await this.interrupts.stop(input.subject);
        this.events.publish(input.subject, {
          phase: 'human',
          status: resumed ? 'succeeded' : 'cancelled',
          userSummary: `Human takeover ${resolution}`,
          ...targetAt(),
          evidenceRefs: [],
          artifactRefs: [],
          availableControls: resumed
            ? ['pause', 'takeover', 'stop', 'end_session']
            : ['end_session'],
          completedAt: Date.now(),
        });
      };
      // 取消的 run 在 endRun 的 cleanup 作用域里 respond('cancel')；本 then 回调创建于作用域之外，
      // 不显式进 cleanup 作用域会被 active 闸拒掉，会话就永远停在 waiting_human。
      if (resumed) await finish();
      else await this.sessions.withCancellingOwnerCleanup(input.subject.sessionId, input.subject, finish);
      return resolution;
    });
    return { requestId, wait };
  }

  respond(
    requestId: string,
    subject: SurfaceGrantSubjectV1,
    resolution: Exclude<SurfaceTakeoverResolutionV1, 'timed_out'>,
  ): boolean {
    this.sessions.requireOwned(subject.sessionId, subject);
    const pending = this.pending.get(requestId);
    if (pending?.subject.sessionId !== subject.sessionId
      || pending?.subject.runId !== subject.runId
      || pending?.subject.agentId !== subject.agentId) {
      return false;
    }
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.resolve(resolution);
    return true;
  }
}
