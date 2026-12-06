/** Thresholds used by the background dynamic-workflow stall detector. */
export const WORKFLOW_STALL_THRESHOLDS = {
  /** No activity while no agent call is in flight. */
  N_HARD_MS: 600_000,
  /** UI-only soft threshold; the detector does not announce at this threshold. */
  N_SOFT_MS: 120_000,
  /** No activity allowed while at least one agent call is in flight (15 min; < SCRIPT_RUNTIME.WORKER_TIMEOUT_MS). */
  SINGLE_CALL_MS: 900_000,
  /** Maximum durable stall epochs announced for one run. */
  MAX_EPOCHS: 3,
} as const;

/**
 * Model-phase detail codes of the foreground stall notice (host emits, renderer translates).
 * THINKING: reasoning keeps streaming but no answer has started; WAITING: nothing came back yet.
 */
export const FOREGROUND_STALL_MODEL_DETAIL = {
  THINKING: 'model_thinking',
  WAITING: 'model_waiting',
} as const;
