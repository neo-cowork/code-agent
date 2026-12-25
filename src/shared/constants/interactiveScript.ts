import { SCRIPT_RUNTIME } from './scriptRuntime';

const MiB = 1024 * 1024;

// Experimental synchronous programs only. One turn may spend two full
// programs of calls, or eight maximum frames including protocol overhead.
export const INTERACTIVE_SCRIPT = Object.freeze({
  activeMs: 60_000,
  cpuMs: 5_000,
  pollMs: 100,
  probeMs: 5_000,
  oldGenerationMiB: 256,
  rssBytes: 512 * MiB,
  sourceBytes: 64 * 1024,
  /** Upper bound for the model's one-sentence purpose, in UTF-16 code units. */
  purposeChars: 200,
  frameBytes: 4 * MiB,
  backlogBytes: 8 * MiB,
  outputBytes: 32 * 1024,
  summaryStatsLimit: 16,
  summaryStringChars: 64,
  /**
   * Smallest valid serialized envelope for a host-issued ProgramOutcome (UTF-8 bytes).
   * When remaining context budget falls below this floor, the outcome still preserves
   * kind/version/status/delivery/redacted/untrusted and evidence(calls, omittedSourceRefs, unresolved codes
   * that fit plus omittedUnresolved).
   */
  minEnvelopeBytes: 256,
  calls: SCRIPT_RUNTIME.PROGRAMMATIC_MAX_CHILDREN,
  concurrency: SCRIPT_RUNTIME.PROGRAMMATIC_CONCURRENCY,
  drainMs: SCRIPT_RUNTIME.PROGRAMMATIC_DRAIN_MS,
  turnCalls: 128,
  turnBytes: 32 * MiB,
  turnFailures: 3,
});
