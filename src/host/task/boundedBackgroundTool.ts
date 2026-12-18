import type { AgentEvent } from '../../shared/contract';
import type { ToolExecutionResult } from '../tools/types';
import type { AgentOrchestrator } from '../agent/agentOrchestrator';
import type { BackgroundTaskRun, TaskManagerEventType } from './taskManagerTypes';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('BoundedBackgroundTool');

interface BoundedToolBoundaryCheck {
  ok: boolean;
  code?: string;
  reason?: string;
}

export interface BoundedBackgroundToolInput {
  taskId: string;
  sessionId: string;
  toolName: string;
  params: Record<string, unknown>;
  title?: string;
  turnId?: string;
  keepManagedPage?: boolean;
  onManagedPageKept?: (serviceKey: string) => void;
  validateToolCall: (toolName: string, params: Record<string, unknown>) => BoundedToolBoundaryCheck;
}

interface BoundedBackgroundToolDeps {
  initialized?: boolean;
  backgroundRuns: Map<string, BackgroundTaskRun>;
  createOrchestrator: (sessionId: string, eventKey: string, title?: string) => AgentOrchestrator;
  emitEvent: (type: TaskManagerEventType, sessionId: string, data?: unknown) => void;
  emitAgentEvent: (sessionId: string, event: AgentEvent, eventKey: string) => Promise<void>;
  release: (taskId: string) => void;
}

const activeBoundedAborts = new Map<string, AbortController>();

export function abortBoundedBackgroundTool(taskId: string): void {
  const controller = activeBoundedAborts.get(taskId);
  if (controller && !controller.signal.aborted) {
    controller.abort();
  }
}

export async function cancelBackgroundRun(
  backgroundRuns: Map<string, BackgroundTaskRun>,
  taskId: string,
  reason?: 'idle-reaped' | 'approval-withdrawn',
): Promise<boolean> {
  const run = backgroundRuns.get(taskId);
  if (!run) return false;
  abortBoundedBackgroundTool(taskId);
  Object.assign(run, { status: 'cancelling', ...(reason === 'approval-withdrawn' ? { cancellationReason: reason } : {}) });
  await run.orchestrator.cancel(reason);
  return true;
}

export async function runBoundedBackgroundTool(
  deps: BoundedBackgroundToolDeps,
  input: BoundedBackgroundToolInput,
): Promise<ToolExecutionResult> {
  if (deps.initialized === false) throw new Error('TaskManager not initialized. Call initialize() first.');
  const { taskId, sessionId, toolName, params, title, turnId, validateToolCall } = input;
  const precheck = validateToolCall(toolName, params);
  if (!precheck.ok) {
    return {
      success: false,
      error: precheck.reason ?? 'Tool call is not permitted in bounded execution',
      metadata: { code: precheck.code ?? 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED', executionStarted: false },
    };
  }
  if (deps.backgroundRuns.has(taskId)) {
    throw new Error(`Background task ${taskId} is already running`);
  }

  const orchestrator = deps.createOrchestrator(sessionId, taskId, title);
  const abortController = new AbortController();
  activeBoundedAborts.set(taskId, abortController);
  deps.backgroundRuns.set(taskId, {
    taskId,
    sessionId,
    orchestrator,
    status: 'running',
  });
  deps.emitEvent('task_started', sessionId, { taskId });

  const toolCallId = `${taskId}:tool-1`;
  let emittedToolStart = false;
  let cancelledInDispatch = false;

  const [{ ToolExecutor }, { getApplicationRunRegistry }, { getConfiguredSurfaceExecutionRuntime }] =
    await Promise.all([
      import('../tools/toolExecutor'),
      import('../app/applicationRunRegistry'),
      import('../services/surfaceExecution/SurfaceExecutionRuntime'),
    ]);
  const registry = getApplicationRunRegistry();
  const cwd = orchestrator.getWorkingDirectory();
  const executor = new ToolExecutor({
    requestPermission: (request) => orchestrator.requestInteractiveToolPermission(request),
    workingDirectory: cwd,
    ledgerOrigin: 'desktop',
    dispatchTool: async (executionToolName, executionParams) => {
      const boundary = validateToolCall(executionToolName, executionParams);
      if (!boundary.ok) {
        return {
          success: false,
          error: boundary.reason ?? 'Tool call rejected by bounded executor boundary',
          metadata: { code: boundary.code ?? 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED', executionStarted: false },
        };
      }
      const live = deps.backgroundRuns.get(taskId);
      if (abortController.signal.aborted || live?.status === 'cancelling') {
        cancelledInDispatch = true;
        return {
          success: false,
          error: 'Bounded action cancelled before execution',
          metadata: { code: 'CANCELLED', cancelled: true, executionStarted: false },
        };
      }
      emittedToolStart = true;
      await deps.emitAgentEvent(sessionId, {
        type: 'tool_call_start',
        data: { id: toolCallId, name: executionToolName, arguments: executionParams },
      }, taskId);
      return null;
    },
  });

  let owner: ReturnType<typeof registry.startAuxiliary> | undefined;
  try {
    owner = registry.startAuxiliary({ runId: taskId, sessionId, cwd });
    await owner.attach({ cancel: () => abortController.abort() });
    const raw = await executor.execute(toolName, params, {
      sessionId,
      runId: taskId,
      turnId: turnId ?? taskId,
      currentToolCallId: toolCallId,
      abortSignal: abortController.signal,
    });
    // The isolated surface otherwise dies in endRun immediately after navigation.
    // Keep only this run's successful result, using the standard ownership and profile checks.
    if (input.keepManagedPage && raw.success && emittedToolStart && getConfiguredSurfaceExecutionRuntime()
      && params.action === 'navigate' && params.engine === 'managed') {
      try {
        const { getManagedBrowserProviderAdapter, managedBrowserServiceKey } = await import('../services/surfaceExecution/ManagedBrowserProviderAdapter');
        const { executeKeepResultPage } = await import('../tools/vision/browserKeepResultPage');
        const identity = { conversationId: sessionId, runId: taskId, agentId: 'primary', turnId };
        const binding = getManagedBrowserProviderAdapter().getBinding(identity);
        if (!abortController.signal.aborted && binding?.serviceKey === managedBrowserServiceKey(identity)
          && binding.browserService.listTabs().length === 1) {
          const kept = await executeKeepResultPage({
            identity, browserService: binding.browserService, context: { sessionId }, params,
          });
          if (kept.success) input.onManagedPageKept?.(binding.serviceKey);
          else logger.warn('Could not retain bounded navigation result', { taskId, reason: kept.error });
        }
      } catch {
        // Retention failure must not turn an executed navigation into a retryable action.
        logger.warn('Could not retain bounded navigation result', { taskId });
      }
    }
    const result: ToolExecutionResult = {
      ...raw,
      metadata: {
        ...raw.metadata,
        executionStarted: emittedToolStart,
        ...(cancelledInDispatch ? { cancelled: true } : {}),
      },
    };
    if (emittedToolStart) {
      await deps.emitAgentEvent(sessionId, {
        type: 'tool_call_end',
        data: {
          toolCallId,
          success: result.success,
          output: result.output,
          error: result.error,
          metadata: result.metadata,
        },
      }, taskId);
    }
    const live = deps.backgroundRuns.get(taskId);
    if (cancelledInDispatch || abortController.signal.aborted || live?.status === 'cancelling') {
      deps.emitEvent('task_cancelled', sessionId, { taskId });
    } else if (result.success && emittedToolStart) {
      deps.emitEvent('task_completed', sessionId, { taskId });
    } else {
      deps.emitEvent('task_error', sessionId, { taskId, error: result.error ?? 'Bounded action failed' });
    }
    return result;
  } catch (error) {
    const live = deps.backgroundRuns.get(taskId);
    if (abortController.signal.aborted || live?.status === 'cancelling') {
      deps.emitEvent('task_cancelled', sessionId, { taskId });
      return {
        success: false,
        error: 'Bounded action cancelled',
        metadata: { code: 'CANCELLED', cancelled: true, executionStarted: emittedToolStart },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    deps.emitEvent('task_error', sessionId, { taskId, error: message });
    return {
      success: false,
      error: message,
      metadata: { executionStarted: emittedToolStart },
    };
  } finally {
    try {
      if (owner) {
        await getConfiguredSurfaceExecutionRuntime()?.endRun({
          conversationId: sessionId, runId: taskId, agentId: 'primary',
        });
      }
    } catch (error) {
      // The action outcome is already settled and announced; cleanup must not replace it.
      logger.warn('Surface session was not ended with the bounded run', {
        runId: taskId,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (owner) registry.unregister(taskId, owner);
      activeBoundedAborts.delete(taskId);
      deps.release(taskId);
    }
  }
}
