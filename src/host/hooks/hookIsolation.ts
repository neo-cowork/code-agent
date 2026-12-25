// ============================================================================
// Hook Isolation — AsyncLocalStorage-based thread/session-scoped hook isolation
// ============================================================================
//
// Prevents conversation, memory, and side-effect hooks from eavesdropping on
// or polluting isolated runs (blind-review, eval, isolated background subagents),
// while guaranteeing safety/permission gate hooks ALWAYS execute.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { HookEvent } from '../protocol/events';

/**
 * Execution isolation mode for hook dispatch.
 *
 * - `'standard'` (default): All configured hooks execute normally.
 * - `'isolated'`: Conversation/memory/side-effect hooks are suppressed unless
 *   explicitly allowlisted; safety/security gate hooks ALWAYS execute.
 */
export type HookIsolationMode = 'standard' | 'isolated';

/**
 * Classification of a hook event for isolation enforcement.
 *
 * - `'safety-gate'`: Security/permission gates and denial audits. ALWAYS allowed
 *   even in `'isolated'` mode; never bypassed by configuration or allowlists.
 * - `'conversation-side-effect'`: Prompt/response/tool-output/lifecycle/UI hooks
 *   that can read conversation content or inject/persist cross-session state.
 *   Suppressed in `'isolated'` mode unless explicitly allowlisted.
 */
export type HookIsolationClass = 'safety-gate' | 'conversation-side-effect';

export interface HookIsolationContext {
  /** Isolation mode for the current async execution chain. */
  mode: HookIsolationMode;
  /** Optional diagnostic label (e.g. 'blind-review', 'eval', 'isolated-subagent'). */
  reason?: string;
  /** Optional session/thread ID associated with this isolation scope. */
  sessionId?: string;
  /**
   * Optional explicit allowlist of `'conversation-side-effect'` events permitted
   * even when `mode === 'isolated'`. Safety-gate events are always allowed.
   */
  allowEvents?: readonly HookEvent[];
}

/**
 * Exhaustive isolation classification for every `HookEvent` in Neo.
 *
 * Using `Record<HookEvent, HookIsolationClass>` enforces compile-time
 * exhaustiveness whenever a new event is added to `HookEvent`.
 */
export const HOOK_ISOLATION_CLASSIFICATION: Readonly<Record<HookEvent, HookIsolationClass>> = Object.freeze({
  // Safety / security gates & permission denial audit — NEVER bypassed
  PreToolUse: 'safety-gate',
  PermissionRequest: 'safety-gate',
  PermissionDenied: 'safety-gate',

  // Conversation / memory / lifecycle / side-effect hooks — suppressed when isolated
  PostToolUse: 'conversation-side-effect',
  PostToolUseFailure: 'conversation-side-effect',
  UserPromptSubmit: 'conversation-side-effect',
  Stop: 'conversation-side-effect',
  SubagentStop: 'conversation-side-effect',
  SubagentStart: 'conversation-side-effect',
  PostExecution: 'conversation-side-effect',
  PreCompact: 'conversation-side-effect',
  PostCompact: 'conversation-side-effect',
  SessionStart: 'conversation-side-effect',
  SessionEnd: 'conversation-side-effect',
  StopFailure: 'conversation-side-effect',
  TaskCreated: 'conversation-side-effect',
  TaskCompleted: 'conversation-side-effect',
  RoleWake: 'conversation-side-effect',
  VoiceCallStarted: 'conversation-side-effect',
  VoiceCallPaused: 'conversation-side-effect',
  VoiceCallEnded: 'conversation-side-effect',
  // Internal/legacy events currently unwired in HookManager (PM-485 audit)
  Setup: 'conversation-side-effect',
  Notification: 'conversation-side-effect',
});

/**
 * Hook events that MUST execute even under `'isolated'` mode.
 */
export const SAFETY_GATE_HOOK_EVENTS: ReadonlySet<HookEvent> = new Set<HookEvent>(
  (Object.entries(HOOK_ISOLATION_CLASSIFICATION) as Array<[HookEvent, HookIsolationClass]>)
    .filter(([, classification]) => classification === 'safety-gate')
    .map(([event]) => event),
);

/**
 * Hook events suppressed under `'isolated'` mode unless explicitly allowlisted.
 */
export const CONVERSATION_HOOK_EVENTS: ReadonlySet<HookEvent> = new Set<HookEvent>(
  (Object.entries(HOOK_ISOLATION_CLASSIFICATION) as Array<[HookEvent, HookIsolationClass]>)
    .filter(([, classification]) => classification === 'conversation-side-effect')
    .map(([event]) => event),
);

/**
 * Declared `HookEvent` values that currently have zero dispatch callers in
 * `HookManager` / host runtime (audited following Alma PM-485).
 *
 * Kept classified above so isolation stays exhaustive; fenced by tests so
 * accidental removal or wiring updates stay explicit.
 */
export const UNWIRED_HOOK_EVENTS: ReadonlySet<HookEvent> = new Set<HookEvent>([
  'Setup',
  'Notification',
]);

export const DEFAULT_HOOK_ISOLATION_CONTEXT: Readonly<HookIsolationContext> = Object.freeze({
  mode: 'standard',
});

const hookIsolationStorage = new AsyncLocalStorage<HookIsolationContext>();

/**
 * Run `fn` within the given hook isolation context. Propagates across all
 * async continuations (`await`, `Promise.all`, timers, callbacks) without
 * leaking to concurrent sibling async contexts.
 */
export function runWithHookIsolation<T>(context: HookIsolationContext, fn: () => T): T {
  const snapshot: HookIsolationContext = {
    mode: context.mode,
    ...(context.reason !== undefined ? { reason: context.reason } : {}),
    ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
    ...(context.allowEvents !== undefined ? { allowEvents: Object.freeze([...context.allowEvents]) } : {}),
  };
  return hookIsolationStorage.run(Object.freeze(snapshot), fn);
}

/**
 * Return the active hook isolation context for the current async execution
 * chain, defaulting to `{ mode: 'standard' }`.
 */
export function getCurrentHookIsolation(): HookIsolationContext {
  return hookIsolationStorage.getStore() ?? DEFAULT_HOOK_ISOLATION_CONTEXT;
}

/**
 * Look up the isolation classification for a hook event.
 */
export function getHookIsolationClass(hookEvent: HookEvent): HookIsolationClass {
  return HOOK_ISOLATION_CLASSIFICATION[hookEvent];
}

/**
 * Whether `hookEvent` is a safety/security gate hook that can never be
 * suppressed by isolation mode.
 */
export function isSafetyGateHook(hookEvent: HookEvent): boolean {
  return SAFETY_GATE_HOOK_EVENTS.has(hookEvent);
}

/**
 * Decide whether hooks for `hookEvent` are allowed to execute in the current
 * `AsyncLocalStorage` isolation context.
 *
 * Invariants:
 * 1. Safety/security gate hooks ALWAYS return `true` (never bypassed).
 * 2. Outside any isolation scope or in `'standard'` mode, returns `true`.
 * 3. In `'isolated'` mode, non-safety hooks return `false` unless explicitly
 *    included in `context.allowEvents`. Unknown runtime event strings fail
 *    closed (suppressed) when isolated.
 */
export function isHookAllowedInCurrentContext(hookEvent: HookEvent): boolean {
  if (SAFETY_GATE_HOOK_EVENTS.has(hookEvent)) {
    return true;
  }

  const context = hookIsolationStorage.getStore();
  if (context?.mode !== 'isolated') {
    return true;
  }

  return context.allowEvents?.includes(hookEvent) ?? false;
}
