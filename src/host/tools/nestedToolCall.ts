import { AsyncLocalStorage } from 'node:async_hooks';

import type { ExecuteOptions, ToolExecutor } from './toolExecutor';
import type { ToolContext } from '../protocol/tools';
import { fileReadTracker } from './fileReadTracker';

// Legacy workflow outlives its launch turn. The host's script-run signal is
// scoped to the asynchronous child call, never accepted from script arguments.
export const workflowToolSignal = new AsyncLocalStorage<AbortSignal>();

/** Only the name and JSON arguments cross the child boundary. Keep the same
 * executor and policy ceilings, but never transfer the parent's approval. */
export function bindNestedTool(
  executor: ToolExecutor,
  parent: string,
  options: ExecuteOptions,
): NonNullable<ToolContext['executeTool']> {
  let sequence = 0;
  let stopped = false;
  return async (name, args) => {
    const id = `${options.currentToolCallId ?? parent}:nested:${++sequence}`;
    const abortSignal = (parent === 'workflow' ? workflowToolSignal.getStore() : undefined) ?? options.abortSignal;
    if (stopped || abortSignal?.aborted) return { success: false, error: 'NESTED_CALL_STOPPED' };
    const lifecycle = options.sessionLifecycle ?? new (await import('../agent/runtime/toolResultLifecycle')).SessionToolLifecycle(
      options.sessionId ?? '', options.hookManager,
    );
    let dispatched = false;
    try {
      const response = await lifecycle.nested({ name, arguments: structuredClone(args) }, async finalArgs => {
        if (stopped || abortSignal?.aborted) return { success: false, error: 'NESTED_CALL_STOPPED' };
        const child = await fileReadTracker.stageReads(() => executor.execute(name, finalArgs, {
          ...options,
          abortSignal,
          preApprovedTools: undefined,
          nestedToolCall: true,
          nestedStopped: () => stopped,
          currentToolCallId: id,
        })).execution;
        dispatched = child.metadata?.executionStarted === true;
        if (!child.success && (!dispatched || child.metadata?.code === 'PERMISSION_DENIED')) stopped = true;
        return child;
      });
      if (!response.success && (!dispatched || response.error === 'POST_TOOL_HOOK_REJECTED')) stopped = true;
      return response;
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
}
