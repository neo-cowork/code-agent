// ============================================================================
// Hooks Module - User-configurable hooks system
// Based on Claude Code v2.0 hook architecture
// ============================================================================

// Event types and context (re-export from protocol/events)
export {
  type HookEvent,
  type HookActionResult,
  type HookEventContext,
  type ToolHookContext,
  type UserPromptContext,
  type StopContext,
  type SessionContext,
  type CompactContext,
  type NotificationContext,
  type AnyHookContext,
  type HookExecutionResult,
  HOOK_EVENT_DESCRIPTIONS,
  HOOK_ENV_VARS,
  createHookEnvVars,
} from '../protocol/events';

// Configuration parsing
export {
  type HookType,
  type HookDefinition,
  type HookMatcher,
  type HooksConfig,
  type ParsedHookConfig,
  parseHooksConfig,
  loadAllHooksConfig,
  hookMatchesTool,
  getHooksConfigPaths,
} from './configParser';

// Hook merging
export {
  type MergedHookConfig,
  type MergeStrategy,
  mergeHooks,
  getHooksForEvent,
  getHooksForTool,
  hasHooksForEvent,
} from './merger';

// Script execution
export {
  type ScriptExecutorOptions,
  executeScript,
  createScriptExecutor,
} from './scriptExecutor';

// Prompt-based hooks
export {
  type PromptHookOptions,
  type AICompletionFn,
  executePromptHook,
} from './promptHook';

// Agent hooks
export {
  type AgentHookConfig,
  executeAgentHook,
} from './agentHook';

// Hook Isolation
export {
  type HookIsolationMode,
  type HookIsolationClass,
  type HookIsolationContext,
  HOOK_ISOLATION_CLASSIFICATION,
  SAFETY_GATE_HOOK_EVENTS,
  CONVERSATION_HOOK_EVENTS,
  UNWIRED_HOOK_EVENTS,
  DEFAULT_HOOK_ISOLATION_CONTEXT,
  runWithHookIsolation,
  getCurrentHookIsolation,
  getHookIsolationClass,
  isSafetyGateHook,
  isHookAllowedInCurrentContext,
} from './hookIsolation';

// Hook Manager (main API)
export {
  type HookManagerConfig,
  type HookStartInfo,
  type HookTriggerResult,
  HookManager,
  createHookManager,
} from './hookManager';
