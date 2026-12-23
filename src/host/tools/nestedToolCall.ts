import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { SCRIPT_RUNTIME } from '../../shared/constants/scriptRuntime';
import { NestedToolQueue } from '../agent/toolExecution/parallelStrategy';
import { watchNestedExecution } from '../agent/runtime/toolExecutionTimeout';

import type { ExecuteOptions, ToolExecutor } from './toolExecutor';
import type { ToolContext } from '../protocol/tools';
import { fileReadTracker } from './fileReadTracker';

// Legacy workflow outlives its launch turn. The host's script-run signal is
// scoped to the asynchronous child call, never accepted from script arguments.
export const workflowToolSignal = new AsyncLocalStorage<AbortSignal>();

/** Only the name and JSON arguments cross the child boundary. Keep the same
 * executor and policy ceilings, but never transfer the parent's approval. */
function bindWorkflowTool(
  executor: ToolExecutor,
  parent: string,
  options: ExecuteOptions,
): NonNullable<ToolContext['executeTool']> {
  let sequence = 0;
  let stopped = false;
  return async (name, args) => {
    const id = `${options.currentToolCallId ?? parent}:nested:${++sequence}`;
    const abortSignal = workflowToolSignal.getStore() ?? options.abortSignal;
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

const stoppedResult = { success: false, error: 'NESTED_CALL_STOPPED' };
type Invoke = NonNullable<ToolContext['executeTool']>;

export function bindNestedTool(
  executor: ToolExecutor, parent: string, options: ExecuteOptions,
  workspace: string, cwd: string,
) {
  if (parent === 'workflow') return {
    invoke: bindWorkflowTool(executor, parent, options),
    finish: async () => true,
  };
  const queue = new NestedToolQueue();
  const controller = new AbortController();
  const pending = new Set<Promise<Awaited<ReturnType<Invoke>>>>();
  const prefix = options.currentToolCallId ?? randomUUID();
  let sequence = 0;
  let closed = false;
  let filtered = false;
  const limits = new Set<AbortSignal>();
  const stop = () => {
    if (closed) return;
    closed = true;
    queue.close();
    for (const signal of limits) signal.removeEventListener('abort', stop);
    limits.clear();
    controller.abort();
  };

  const invoke: Invoke = (name, args, controls) => {
    if (closed || ++sequence > SCRIPT_RUNTIME.PROGRAMMATIC_MAX_CHILDREN) {
      stop();
      return Promise.resolve(stoppedResult);
    }
    for (const signal of [options.abortSignal, controls?.deadline, controls?.revoked, controls?.cpuLimit]) {
      if (!signal || limits.has(signal)) continue;
      if (signal.aborted) {
        stop();
        return Promise.resolve(stoppedResult);
      }
      limits.add(signal);
      signal.addEventListener('abort', stop, { once: true });
    }
    const source = controls?.signal;
    if (source?.aborted) {
      stop();
      return Promise.resolve(stoppedResult);
    }
    // EventTarget deduplicates identical listeners. A child can share its
    // signal with siblings or the owner, but only removes its own listener.
    const cancelChild = () => stop();
    source?.addEventListener('abort', cancelChild, { once: true });
    const id = `${prefix}:nested:${sequence}`;
    const slot = queue.reserve();
    const run = async () => {
      const lifecycle = options.sessionLifecycle ?? new (await import('../agent/runtime/toolResultLifecycle')).SessionToolLifecycle(
        options.sessionId ?? '', options.hookManager,
      );
      if (closed) return stoppedResult;
      let dispatched = false;
      const response = await lifecycle.nested({ name, arguments: structuredClone(args) }, async finalArgs => {
        if (closed || !await slot.enter({ id, name, arguments: finalArgs }, workspace, cwd) || closed) return stoppedResult;
        const unwatch = watchNestedExecution(id, name, controller.signal, stop);
        try {
          const child = await fileReadTracker.stageReads(() => executor.execute(name, finalArgs, {
            ...options, abortSignal: controller.signal, preApprovedTools: undefined,
            nestedToolCall: true, nestedStopped: () => closed,
            nestedOwner: { stop, parentId: options.currentToolCallId },
            currentToolCallId: id, sessionLifecycle: lifecycle,
          })).execution;
          dispatched = child.metadata?.executionStarted === true;
          if (!child.success && (!dispatched || child.metadata?.code === 'PERMISSION_DENIED')) stop();
          return closed && child.success ? stoppedResult : child;
        } finally {
          unwatch();
        }
      });
      if (!closed && response.error === 'POST_TOOL_HOOK_REJECTED') filtered = true;
      if (!response.success && (!dispatched || response.error === 'POST_TOOL_HOOK_REJECTED')) stop();
      return closed && response.success ? stoppedResult : response;
    };
    const task = run().catch(error => {
      stop();
      throw error;
    }).finally(() => {
      source?.removeEventListener('abort', cancelChild);
      pending.delete(task);
      slot.release();
    });
    pending.add(task);
    // Abandoned RPCs must not become unhandled rejections on process death.
    void task.catch(() => undefined);
    return task;
  };

  return { invoke, async finish() {
    const complete = (!closed || filtered) && !pending.size && (!sequence || !options.abortSignal?.aborted);
    stop();
    if (pending.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled(pending), new Promise<void>(resolve => {
        timer = setTimeout(resolve, SCRIPT_RUNTIME.PROGRAMMATIC_DRAIN_MS);
      })]);
      clearTimeout(timer);
    }
    return complete;
  } };
}
