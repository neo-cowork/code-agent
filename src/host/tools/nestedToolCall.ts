import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { SCRIPT_RUNTIME } from '../../shared/constants/scriptRuntime';
import { NestedToolQueue } from '../agent/toolExecution/parallelStrategy';
import { watchNestedExecution } from '../agent/runtime/toolExecutionTimeout';

import type { ExecuteOptions, ToolExecutor } from './toolExecutor';
import type { ProgramFailure, ProgrammaticDeclaration, ToolContext, ToolSchema } from '../protocol/tools';
import type { WorkspaceScope } from '../../shared/contract/project';
import { getUntrustedContentPolicy } from '../memory/automaticMemoryPolicy';
import { definitionOrigin, getToolDefinitionWithCloudMeta } from './dispatch/toolDefinitions';
import { fileReadTracker } from './fileReadTracker';
import { ProgramCoverage } from './programCoverage';
import { pageAdapters } from './programmaticDeclaration';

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

/** What one attempt tells the host, beyond the result a script may see. */
interface Attempt {
  ledger: ProgramCoverage;
  record?: ReturnType<ProgramCoverage['open']>;
  code?: unknown;
  dispatched?: boolean;
  /** The handler ran to a definite result, delivered or not. */
  settled?: boolean;
  /** The handler proved that it never opened its source. */
  notStarted?: boolean;
  /** Child governance marked this call untrusted/tainted or hook-modified. */
  tainted?: boolean;
}

// Asking beyond the authorization is not an ordinary error a script may branch on.
// The system refusing a read is the same denial, whichever check said no.
const UNAUTHORIZED = new Set<unknown>(['PERMISSION_DENIED', 'RUN_WORKSPACE_BOUNDARY', 'EACCES', 'EPERM']);
const stableCode = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(value) ? value : undefined;

/** Undefined for tools that are not programs. A program without a declaration gets no child at all. */
function programChildren(parent: string, origin?: ToolSchema): ProgrammaticDeclaration['children'] | undefined {
  if (origin && 'children' in origin) return (origin as ProgrammaticDeclaration).children;
  return parent === SCRIPT_RUNTIME.PROGRAMMATIC_PARENT ? [] : undefined;
}

export function bindNestedTool(
  executor: ToolExecutor, parent: string, options: ExecuteOptions,
  workspace: string, cwd: string, origin?: ToolSchema, scope?: WorkspaceScope,
) {
  if (parent === 'workflow') return {
    invoke: bindWorkflowTool(executor, parent, options),
    finish: async () => true,
    evidence: () => undefined,
    trust: () => ({ untrusted: false, untrustedSourceRefs: [] as string[], unknownExecution: false, usedTools: [] as string[] }),
  };
  const children = programChildren(parent, origin);
  const coverage = children && new ProgramCoverage(workspace, cwd, scope);
  const queue = new NestedToolQueue();
  const controller = new AbortController();
  const pending = new Set<Promise<Awaited<ReturnType<Invoke>>>>();
  const prefix = options.currentToolCallId ?? randomUUID();
  let sequence = 0;
  let closed = false;
  let filtered = false;
  let untrusted = false;
  let unknownExecution = false;
  const untrustedSourceRefs = new Set<string>();
  const usedTools = new Set<string>();
  const limits = new Set<AbortSignal>();
  const stop = () => {
    if (closed) return;
    closed = true;
    queue.close();
    for (const signal of limits) signal.removeEventListener('abort', stop);
    limits.clear();
    controller.abort();
  };

  const submit = (
    name: string, args: Record<string, unknown>, controls: Parameters<Invoke>[2], attempt?: Attempt,
  ): ReturnType<Invoke> => {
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
        if (attempt) attempt.record = attempt.ledger.open(name, finalArgs);
        try {
          const child = await fileReadTracker.stageReads(() => executor.execute(name, finalArgs, {
            ...options, abortSignal: controller.signal, preApprovedTools: undefined,
            nestedToolCall: true, nestedStopped: () => closed,
            nestedOwner: { stop, parentId: options.currentToolCallId },
            currentToolCallId: id, sessionLifecycle: lifecycle, program: attempt?.record?.port,
          })).execution;
          dispatched = child.metadata?.executionStarted === true;
          const code = child.metadata?.code;
          if (attempt) Object.assign(attempt, {
            dispatched, notStarted: child.metadata?.notStarted === true,
            settled: child.success || (code !== undefined && code !== 'ABORTED'),
            code: code ?? (child.metadata?.denialSource ? 'PERMISSION_DENIED' : undefined),
          } satisfies Partial<Attempt>);
          if (!child.success && (!dispatched || (attempt ? UNAUTHORIZED.has(code) : code === 'PERMISSION_DENIED'))) stop();
          return closed && child.success ? stoppedResult : child;
        } finally {
          unwatch();
        }
      }, metadata => {
        if (metadata?.memoryTainted === true || metadata?.hookModified === true) {
          untrusted = true;
          if (attempt) attempt.tainted = true;
        }
      });
      if (!closed && response.error === 'POST_TOOL_HOOK_REJECTED') filtered = true;
      if (getUntrustedContentPolicy(name) !== undefined) {
        untrusted = true;
        if (attempt) attempt.tainted = true;
      }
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

  /** One program call. The script gets a page or a failure, never the ledger behind them. */
  const callPage = async (
    ledger: ProgramCoverage, name: string, args: Record<string, unknown>, controls: Parameters<Invoke>[2],
  ): ReturnType<Invoke> => {
    const failed = (code: string, execution: ProgramFailure['execution'], retryable = false) =>
      ({ success: false, error: code, result: { ok: false, code, retryable, execution } satisfies ProgramFailure });
    const declared = children?.find(child => child.schema.name === name);
    const definition = declared && getToolDefinitionWithCloudMeta(name);
    if (!declared || !definition || definitionOrigin(definition) !== declared.schema
        || pageAdapters.get(declared.schema) !== declared.version) {
      ledger.refuse('PROGRAM_TOOL_NOT_ALLOWED');
      stop();
      return failed('PROGRAM_TOOL_NOT_ALLOWED', 'not_started');
    }
    for (let retries = 0; ; retries++) {
      const attempt: Attempt = { ledger };
      const response = await submit(name, args, controls, attempt)
        .catch(() => ({ success: false, error: 'NESTED_CALL_FAILED', result: undefined }));
      const page = response.success ? attempt.record?.accept(response.result) : undefined;
      if (page) {
        usedTools.add(name);
        if (attempt.tainted || getUntrustedContentPolicy(name) !== undefined) {
          untrusted = true;
          for (const ref of page.sourceRefs) untrustedSourceRefs.add(ref);
        }
        return { success: true, result: page };
      }
      const code = response.success ? 'PROGRAM_PAGE_INVALID'
        : (response.error === stoppedResult.error ? response.error : stableCode(attempt.code) ?? stableCode(response.error))
          ?? (attempt.dispatched ? 'TOOL_FAILED' : 'TOOL_NOT_ADMITTED');
      // The handler or a later check broke the page contract. No further page can be trusted.
      if (response.success || code === 'TOOL_RESULT_TYPE_CHANGED') stop();
      (attempt.record ?? ledger.open(name, args)).fail(code, attempt.dispatched === true && !attempt.notStarted);
      const retryable = attempt.notStarted === true && !closed;
      if (!retryable || retries >= SCRIPT_RUNTIME.PROGRAMMATIC_RETRIES) {
        const execution: ProgramFailure['execution'] = attempt.notStarted || !attempt.record || attempt.dispatched === false
          ? 'not_started'
          : attempt.settled ? 'completed' : 'unknown';
        if (execution === 'unknown') unknownExecution = true;
        return failed(code, execution, retryable);
      }
      // Safe to repeat only because the read provably never began. Every repeat is
      // a full child call: permission is checked again and the budget is charged.
      await new Promise(resolve => { setTimeout(resolve, SCRIPT_RUNTIME.PROGRAMMATIC_RETRY_DELAY_MS); });
    }
  };

  const invoke: Invoke = coverage ? (name, args, controls) => {
    const task = callPage(coverage, name, args, controls).finally(() => { pending.delete(task); });
    pending.add(task);
    void task.catch(() => undefined);
    return task;
  } : submit;

  return {
    invoke,
    evidence: () => coverage?.report(sequence),
    trust: () => ({
      untrusted,
      untrustedSourceRefs: [...untrustedSourceRefs],
      unknownExecution,
      usedTools: [...usedTools],
    }),
    async finish() {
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
