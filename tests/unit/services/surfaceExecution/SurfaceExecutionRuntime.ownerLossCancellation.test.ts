import { describe, expect, it } from 'vitest';
import type { SurfaceTargetRefV1 } from '../../../../src/shared/contract/surfaceExecution';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import {
  SurfaceExecutionRuntime,
  type SurfaceRuntimeIdentityV1,
} from '../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';

const syntheticTarget: Extract<SurfaceTargetRefV1, { kind: 'browser' }> = {
  kind: 'browser',
  browserInstanceId: 'browser:local-synthetic',
  windowRef: 'window:local-synthetic',
  tabRef: 'tab:local-synthetic',
  origin: 'http://127.0.0.1:9',
  documentRevision: 'document:local-synthetic-1',
  title: 'Local synthetic surface target',
};

type TraceDetails = Record<string, string | number | boolean>;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createTracer() {
  const records: Array<{ seq: number; event: string } & TraceDetails> = [];
  return {
    records,
    write(event: string, details: TraceDetails = {}) {
      const record = { seq: records.length + 1, event, ...details };
      records.push(record);
      process.stdout.write(`SURFACE_CANCEL_TRACE ${JSON.stringify(record)}\n`);
    },
  };
}

function captureSettlement<T>(promise: Promise<T>): Promise<
  { status: 'fulfilled'; value: T } | { status: 'rejected'; error: unknown }
> {
  return promise.then(
    (value) => ({ status: 'fulfilled' as const, value }),
    (error) => ({ status: 'rejected' as const, error }),
  );
}

function surfaceErrorCode(error: unknown): string {
  const code = (error as { surfaceError?: { code?: unknown } } | null)?.surfaceError?.code;
  return typeof code === 'string' ? code : 'unknown';
}

function expectOwnerLoss(error: unknown): void {
  expect(error).toMatchObject({
    surfaceError: { code: 'SURFACE_TARGET_NOT_OWNED' },
  });
}

function createHarness(runId: string) {
  const conversationId = `${runId}-conversation`;
  const registry = new RunRegistry();
  registry.start({ runId, sessionId: conversationId, workspace: process.cwd() });
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const identity: SurfaceRuntimeIdentityV1 = {
    conversationId,
    runId,
    agentId: 'agent-owner-loss',
  };
  const prepared = runtime.prepareBrowserSession({ identity });
  const observed = runtime.recordBrowserObservation({
    identity,
    surfaceSessionId: prepared.session.sessionId,
    target: syntheticTarget,
    providerGeneration: 'local-synthetic:generation-1',
  });
  return { registry, runtime, identity, prepared, observed };
}

describe('SurfaceExecutionRuntime owner-loss cancellation integration', () => {
  it('rejects a deadline after run ownership is lost', async () => {
    const { registry, runtime, identity, prepared, observed } = createHarness('run-surface-deadline-owner-loss');
    const tracer = createTracer();
    const dispatchEntered = deferred<void>();
    const providerSettled = deferred<void>();
    let settleProvider: (() => void) | undefined;
    let providerAbortReason: unknown;

    const action = runtime.executeBrowserAction<{ synthetic: string }>({
      identity,
      surfaceSessionId: prepared.session.sessionId,
      predecessorStateId: observed.observation.stateId,
      operationId: 'browser-deadline-owner-loss',
      action: 'screenshot',
      arguments: { action: 'screenshot' },
      deadlineMs: 100,
      dispatch(signal) {
        tracer.write('dispatch', { operationId: 'browser-deadline-owner-loss' });
        dispatchEntered.resolve();
        return new Promise((resolve) => {
          let settled = false;
          settleProvider = () => {
            if (settled) return;
            settled = true;
            resolve({
              providerResult: { synthetic: 'settled-after-deadline' },
              outcome: { delivery: 'unknown' },
            });
            providerSettled.resolve();
          };
          signal.addEventListener('abort', () => {
            providerAbortReason = signal.reason;
            tracer.write('timer', {
              providerAbortReason: typeof signal.reason === 'string' ? signal.reason : 'non-string',
            });
          }, { once: true });
        });
      },
    });
    const actionSettlement = captureSettlement(action);

    try {
      await dispatchEntered.promise;
      const handle = registry.get(identity.runId);
      if (!handle) throw new Error('expected the registered run handle before unregistering');
      expect(registry.unregister(identity.runId, handle)).toBe(true);
      tracer.write('unregister', { runId: identity.runId });
      expect(registry.resolve({ runId: identity.runId, sessionId: identity.conversationId })).toBeUndefined();
      tracer.write('registry-empty', { runId: identity.runId });

      const settled = await actionSettlement;
      expect(settled.status).toBe('rejected');
      if (settled.status !== 'rejected') throw new Error('expected the deadline action to reject');
      expectOwnerLoss(settled.error);
      tracer.write('rejection', { code: surfaceErrorCode(settled.error) });
      expect(providerAbortReason).toBe('surface-deadline');

      settleProvider?.();
      await providerSettled.promise;
      tracer.write('provider-settled', { operationId: 'browser-deadline-owner-loss' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      tracer.write('liveness', { pid: process.pid, status: 'alive-after-rejection' });

      expect(tracer.records.map((record) => record.event)).toEqual([
        'dispatch',
        'unregister',
        'registry-empty',
        'timer',
        'rejection',
        'provider-settled',
        'liveness',
      ]);
    } finally {
      settleProvider?.();
      if (settleProvider) await providerSettled.promise;
    }
  }, 5_000);

  it('rejects a queued abort after run ownership is lost', async () => {
    const { registry, runtime, identity, prepared, observed } = createHarness('run-surface-queued-owner-loss');
    const tracer = createTracer();
    const firstDispatchEntered = deferred<void>();
    const firstProviderSettled = deferred<void>();
    let settleFirstProvider: (() => void) | undefined;
    let firstProviderInvocations = 0;
    let secondProviderInvocations = 0;
    let firstProviderFinished = false;

    const firstAction = runtime.executeBrowserAction<{ synthetic: string }>({
      identity,
      surfaceSessionId: prepared.session.sessionId,
      predecessorStateId: observed.observation.stateId,
      operationId: 'browser-queued-owner-loss-first',
      action: 'screenshot',
      arguments: { action: 'screenshot' },
      deadlineMs: 1_000,
      dispatch() {
        firstProviderInvocations += 1;
        tracer.write('first-dispatch', { operationId: 'browser-queued-owner-loss-first' });
        firstDispatchEntered.resolve();
        return new Promise((resolve) => {
          let settled = false;
          settleFirstProvider = () => {
            if (settled) return;
            settled = true;
            firstProviderFinished = true;
            resolve({
              providerResult: { synthetic: 'first-settled-during-cleanup' },
              outcome: { delivery: 'unknown' },
            });
            firstProviderSettled.resolve();
          };
        });
      },
    });
    const firstSettlement = captureSettlement(firstAction);

    try {
      await firstDispatchEntered.promise;
      const secondParent = new AbortController();
      const secondAction = runtime.executeBrowserAction<{ synthetic: string }>({
        identity,
        surfaceSessionId: prepared.session.sessionId,
        predecessorStateId: observed.observation.stateId,
        operationId: 'browser-queued-owner-loss-second',
        action: 'screenshot',
        arguments: { action: 'screenshot' },
        deadlineMs: 1_000,
        parentSignal: secondParent.signal,
        async dispatch() {
          secondProviderInvocations += 1;
          return {
            providerResult: { synthetic: 'second-should-never-dispatch' },
            outcome: { delivery: 'unknown' },
          };
        },
      });
      const secondSettlement = captureSettlement(secondAction);

      await Promise.resolve();
      expect(runtime.operations.queuedCount(prepared.subject)).toBe(1);
      expect(secondProviderInvocations).toBe(0);
      tracer.write('queued-pending', { queuedCount: 1, secondProviderInvocations: 0 });

      const handle = registry.get(identity.runId);
      if (!handle) throw new Error('expected the registered run handle before unregistering');
      expect(registry.unregister(identity.runId, handle)).toBe(true);
      tracer.write('unregister', { runId: identity.runId });
      expect(registry.resolve({ runId: identity.runId, sessionId: identity.conversationId })).toBeUndefined();
      tracer.write('registry-empty', { runId: identity.runId });
      expect(firstProviderFinished).toBe(false);
      tracer.write('first-holds-queue', {
        firstProviderInvocations,
        firstProviderFinished,
        secondProviderInvocations,
      });

      secondParent.abort('queued parent cancelled after owner loss');
      tracer.write('abort-queued-signal', { reason: 'queued parent cancelled after owner loss' });
      const secondSettled = await secondSettlement;
      expect(secondSettled.status).toBe('rejected');
      if (secondSettled.status !== 'rejected') throw new Error('expected the queued action to reject');
      expectOwnerLoss(secondSettled.error);
      tracer.write('rejection', {
        operationId: 'browser-queued-owner-loss-second',
        code: surfaceErrorCode(secondSettled.error),
      });
      expect(secondProviderInvocations).toBe(0);

      settleFirstProvider?.();
      const firstSettled = await firstSettlement;
      expect(firstSettled.status).toBe('rejected');
      if (firstSettled.status !== 'rejected') throw new Error('expected the blocking first action to reject during owner-loss cleanup');
      expectOwnerLoss(firstSettled.error);
      tracer.write('first-settled', {
        operationId: 'browser-queued-owner-loss-first',
        code: surfaceErrorCode(firstSettled.error),
        secondProviderInvocations,
      });
      await firstProviderSettled.promise;
      tracer.write('liveness', { pid: process.pid, status: 'alive-after-rejection' });

      expect(tracer.records.map((record) => record.event)).toEqual([
        'first-dispatch',
        'queued-pending',
        'unregister',
        'registry-empty',
        'first-holds-queue',
        'abort-queued-signal',
        'rejection',
        'first-settled',
        'liveness',
      ]);
    } finally {
      settleFirstProvider?.();
      if (settleFirstProvider) await firstProviderSettled.promise;
    }
  }, 5_000);
});
