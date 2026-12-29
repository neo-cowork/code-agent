import { STARTUP_TIMEOUTS } from '../shared/constants';

interface DurableStartupGates {
  readonly windowReady: Promise<void>;
  readonly handlersReady: Promise<void>;
  markWindowReady(): void;
  markHandlersReady(): void;
}

interface EarlyParkedClaimResult {
  count: number;
  durationMs: number;
}

interface DurableRunStartupInput<Assembly, Runtime, EarlyResult = EarlyParkedClaimResult> {
  capabilityBootstrap: Promise<unknown>;
  /** Recovery must not dispatch into a hidden/unhydrated desktop window. */
  windowReady?: Promise<unknown>;
  /** Early parked-run claim waits for IPC handler registration (including boot approval hydration). */
  handlersReady?: Promise<unknown>;
  /** Combined desktop startup gates (takes precedence as defaults for windowReady/handlersReady). */
  gates?: Pick<DurableStartupGates, 'windowReady' | 'handlersReady'>;
  assemble(): Assembly;
  claimEarlyParked?(assembly: Assembly): Promise<EarlyResult>;
  recover(assembly: Assembly): Promise<Runtime>;
  onAssemblyReady(assembly: Assembly): void;
  onEarlyClaimComplete?(result: EarlyResult): void;
  onEarlyClaimError?(error: unknown): void;
  onRecoveryComplete(runtime: Runtime): void;
  onAssemblyError(error: unknown): void;
  onRecoveryError(error: unknown): void;
}

export function createDurableStartupGates(env: NodeJS.ProcessEnv = process.env): DurableStartupGates {
  let resolveWindowReady: (() => void) | undefined;
  // A Tauri desktop process starts the Node host before the renderer is hydrated.
  // Keep cross-process auto-resume behind the first renderer-ready health signal;
  // standalone web mode has no hidden window and can recover immediately.
  const windowReady = env.CODE_AGENT_TAURI_BOOT_TOKEN
    ? new Promise<void>((resolve) => { resolveWindowReady = resolve; })
    : Promise.resolve();
  let resolveHandlersReady: (() => void) | undefined;
  const handlersReady = new Promise<void>((resolve) => { resolveHandlersReady = resolve; });
  return {
    windowReady,
    handlersReady,
    markWindowReady: () => resolveWindowReady?.(),
    markHandlersReady: () => resolveHandlersReady?.(),
  };
}

export function createEarlyParkedClaimCallbacks(
  logger: { info(message: string, meta?: unknown): void; warn(message: string, meta?: unknown): void },
  broadcastSessionListUpdated: () => void,
): Pick<DurableRunStartupInput<unknown, unknown>, 'onEarlyClaimComplete' | 'onEarlyClaimError'> {
  return {
    onEarlyClaimComplete: ({ count, durationMs }) => {
      if (count > 0) broadcastSessionListUpdated();
      logger.info('Durable parked runs claimed early', { count, durationMs });
    },
    onEarlyClaimError: (error) => {
      logger.warn(
        'Durable early parked-run claim failed (non-blocking):',
        error instanceof Error ? error.message : String(error),
      );
    },
  };
}

function waitForWindowReady(windowReady: Promise<unknown> | undefined): Promise<unknown> {
  if (!windowReady) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STARTUP_TIMEOUTS.RENDERER_WINDOW_READY);
    timer.unref?.();
  });
  return Promise.race([windowReady, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Opens the acceptance path after local assembly, claims user-stopped parked runs
 * as soon as handlers (and boot approval hydration) are registered, and keeps full
 * recovery behind capability bootstrap because replayed runs may need remote MCP tools.
 */
export function startDurableRunStartup<Assembly, Runtime, EarlyResult = EarlyParkedClaimResult>(
  input: DurableRunStartupInput<Assembly, Runtime, EarlyResult>,
): void {
  let assembly: Assembly;
  try {
    assembly = input.assemble();
    input.onAssemblyReady(assembly);
  } catch (error) {
    input.onAssemblyError(error);
    return;
  }

  const handlersReady = input.handlersReady ?? input.gates?.handlersReady;
  const windowReady = input.windowReady ?? input.gates?.windowReady;
  const claimEarlyParked = input.claimEarlyParked;
  const earlyPass = claimEarlyParked
    ? Promise.resolve(handlersReady)
        .then(() => claimEarlyParked(assembly))
        .then((result) => { input.onEarlyClaimComplete?.(result); })
        .catch((error) => {
          try {
            input.onEarlyClaimError?.(error);
          } catch {
            // Early-pass reporting must never stop normal recovery.
          }
        })
    : Promise.resolve();

  void Promise.all([
    earlyPass,
    input.capabilityBootstrap,
    waitForWindowReady(windowReady),
  ])
    .then(() => input.recover(assembly))
    .then(input.onRecoveryComplete)
    .catch(input.onRecoveryError);
}
