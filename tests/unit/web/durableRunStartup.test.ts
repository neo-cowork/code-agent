import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import {
  createDurableStartupGates,
  createEarlyParkedClaimCallbacks,
  startDurableRunStartup,
} from '../../../src/web/durableRunStartup';
import { isDurableRunGateOpen } from '../../../src/web/routes/agentDurableRouteLifecycle';
import { STARTUP_TIMEOUTS } from '../../../src/shared/constants';

afterEach(() => {
  vi.useRealTimers();
});

describe('startDurableRunStartup', () => {
  it('opens the run gate after assembly without waiting five seconds for capabilities', async () => {
    vi.useFakeTimers();
    let ready = false;
    const recover = vi.fn(async () => 'recovered');
    const capabilityBootstrap = new Promise<void>((resolve) => {
      setTimeout(resolve, 5_000);
    });

    startDurableRunStartup({
      capabilityBootstrap,
      assemble: () => 'assembled',
      recover,
      onAssemblyReady: () => { ready = true; },
      onRecoveryComplete: vi.fn(),
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    expect(isDurableRunGateOpen({
      policy: resolveDurableRunRollout({}),
      ready,
    })).toBe(true);
    expect(recover).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(recover).toHaveBeenCalledWith('assembled');
  });

  it('keeps an assembled service ready when recovery fails', async () => {
    let ready = false;
    const onRecoveryError = vi.fn();

    startDurableRunStartup({
      capabilityBootstrap: Promise.resolve(),
      assemble: () => 'assembled',
      recover: async () => { throw new Error('recovery failed'); },
      onAssemblyReady: () => { ready = true; },
      onRecoveryComplete: vi.fn(),
      onAssemblyError: () => { ready = false; },
      onRecoveryError,
    });

    await vi.waitFor(() => expect(onRecoveryError).toHaveBeenCalledOnce());
    expect(ready).toBe(true);
  });

  it('does not start recovery until the renderer window is ready', async () => {
    let releaseWindow!: () => void;
    const windowReady = new Promise<void>((resolve) => {
      releaseWindow = resolve;
    });
    const recover = vi.fn(async () => 'recovered');

    startDurableRunStartup({
      capabilityBootstrap: Promise.resolve(),
      windowReady,
      assemble: () => 'assembled',
      recover,
      onAssemblyReady: vi.fn(),
      onRecoveryComplete: vi.fn(),
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    await Promise.resolve();
    expect(recover).not.toHaveBeenCalled();

    releaseWindow();
    await vi.waitFor(() => expect(recover).toHaveBeenCalledWith('assembled'));
  });

  it('releases recovery after the renderer-ready signal timeout', async () => {
    vi.useFakeTimers();
    const recover = vi.fn(async () => 'recovered');

    startDurableRunStartup({
      capabilityBootstrap: Promise.resolve(),
      windowReady: new Promise<void>(() => {}),
      assemble: () => 'assembled',
      recover,
      onAssemblyReady: vi.fn(),
      onRecoveryComplete: vi.fn(),
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUTS.RENDERER_WINDOW_READY);
    await vi.waitFor(() => expect(recover).toHaveBeenCalledWith('assembled'));
  });

  it('waits for handlersReady before early claim and runs it without waiting for capabilityBootstrap or windowReady', async () => {
    const gates = createDurableStartupGates({ CODE_AGENT_TAURI_BOOT_TOKEN: 'boot-token' });
    const claimEarlyParked = vi.fn(async () => ({ count: 2, durationMs: 7 }));
    const onEarlyClaimComplete = vi.fn();
    const recover = vi.fn(async () => 'recovered');

    startDurableRunStartup({
      capabilityBootstrap: new Promise<void>(() => {}),
      gates,
      assemble: () => 'assembled',
      claimEarlyParked,
      onEarlyClaimComplete,
      onEarlyClaimError: vi.fn(),
      recover,
      onAssemblyReady: vi.fn(),
      onRecoveryComplete: vi.fn(),
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    await Promise.resolve();
    expect(claimEarlyParked).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();

    gates.markHandlersReady();
    await vi.waitFor(() => expect(onEarlyClaimComplete).toHaveBeenCalledWith({ count: 2, durationMs: 7 }));
    expect(claimEarlyParked).toHaveBeenCalledWith('assembled');
    expect(recover).not.toHaveBeenCalled();
  });

  it('waits for the early pass to settle before starting normal recovery', async () => {
    let finishEarly!: () => void;
    const claimEarlyParked = vi.fn(() => new Promise<{ count: number; durationMs: number }>((resolve) => {
      finishEarly = () => resolve({ count: 1, durationMs: 3 });
    }));
    const recover = vi.fn(async (_assembly: string) => 'recovered');
    const order: string[] = [];

    startDurableRunStartup({
      capabilityBootstrap: Promise.resolve(),
      handlersReady: Promise.resolve(),
      assemble: () => 'assembled',
      claimEarlyParked,
      onEarlyClaimComplete: () => { order.push('early-complete'); },
      recover: async (assembly) => {
        order.push('recover');
        return recover(assembly);
      },
      onAssemblyReady: vi.fn(),
      onRecoveryComplete: vi.fn(),
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    await vi.waitFor(() => expect(claimEarlyParked).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(recover).not.toHaveBeenCalled();

    finishEarly();
    await vi.waitFor(() => expect(recover).toHaveBeenCalledWith('assembled'));
    expect(order).toEqual(['early-complete', 'recover']);
  });

  it('logs early claim errors and still runs normal recovery', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const broadcast = vi.fn();
    const recover = vi.fn(async () => 'recovered');
    const onRecoveryComplete = vi.fn();

    startDurableRunStartup({
      capabilityBootstrap: Promise.resolve(),
      handlersReady: Promise.resolve(),
      assemble: () => 'assembled',
      claimEarlyParked: async () => { throw new Error('sqlite busy'); },
      ...createEarlyParkedClaimCallbacks(logger, broadcast),
      recover,
      onAssemblyReady: vi.fn(),
      onRecoveryComplete,
      onAssemblyError: vi.fn(),
      onRecoveryError: vi.fn(),
    });

    await vi.waitFor(() => expect(onRecoveryComplete).toHaveBeenCalledWith('recovered'));
    expect(logger.warn).toHaveBeenCalledWith(
      'Durable early parked-run claim failed (non-blocking):',
      'sqlite busy',
    );
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts session list update only when early claim reclaimed at least one run', () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const broadcast = vi.fn();
    const callbacks = createEarlyParkedClaimCallbacks(logger, broadcast);

    callbacks.onEarlyClaimComplete?.({ count: 0, durationMs: 2 });
    expect(broadcast).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('Durable parked runs claimed early', { count: 0, durationMs: 2 });

    callbacks.onEarlyClaimComplete?.({ count: 3, durationMs: 11 });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Durable parked runs claimed early', { count: 3, durationMs: 11 });
  });
});
