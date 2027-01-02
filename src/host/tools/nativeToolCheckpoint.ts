import type { ToolDefinition } from '../../shared/contract';
import { getConfiguredApplicationRunRegistry } from '../app/applicationRunRegistry';
import { getDatabase } from '../services/core/databaseService';
import { hasNativeToolSideEffect } from './toolReplaySafety';
import { isExternalSideEffectTool } from './externalSideEffect';
import { createLogger } from '../services/infra/logger';
import type { GoalRecoverySnapshot } from '../agent/goalModeController';
import type { RunRegistry } from '../runtime/runRegistry';

const logger = createLogger('NativeToolCheckpoint');

export interface NativeToolCheckpoint {
  complete(success: boolean): Promise<void>;
}

/**
 * A run counts as active only with a durable owner AND a live handle (same rule as
 * agentOrchestrator / TaskManager). After a restart, recoverDurable registers the durable
 * owner of a run parked `waiting` without registering a RunHandle; checkpointNativeToolOperation
 * throws "Native Durable Run … is not active" for exactly that state.
 */
function hasLiveDurableRun(registry: RunRegistry, runId: string): boolean {
  return registry.hasDurableOwner(runId) && Boolean(registry.get(runId));
}

export async function prepareNativeToolCheckpoint(input: {
  runId?: string;
  sessionId?: string;
  sourceMessageId?: string;
  toolName: string;
  toolDefinition: ToolDefinition;
  toolCallId?: string;
  executionId: string;
  startedAt: number;
  goalRecoverySnapshot?: GoalRecoverySnapshot;
}): Promise<NativeToolCheckpoint> {
  const runId = input.runId;
  const registry = runId ? getConfiguredApplicationRunRegistry() : null;
  // A one-shot tool call approved after a restart (parkedApprovalResume / approval.dispatchPrepared)
  // runs under the recovered run id with no live run to book progress against: treat it like a
  // non-durable run instead of rejecting the approved call before the tool gets to execute.
  // Its at-most-once fence is not a tool operation (there is no handle to book one under): whoever
  // dispatches it (NativeRecoveryHost.recover, parkedApprovalResume) moves the run's approval
  // operation out of `waiting` before the side effect, when the run carries one.
  const active = Boolean(registry && runId && hasLiveDurableRun(registry, runId));
  if (!runId || !registry || !active) {
    return { complete: async () => {} };
  }

  const sourceMessageId = input.sourceMessageId ?? (input.sessionId
    ? [...getDatabase().getMessages(input.sessionId)]
      .reverse()
      .find((message) => message.role === 'user')?.id
    : undefined);
  if (!sourceMessageId) {
    throw new Error('Native Durable tool checkpoint requires a stable source message id');
  }

  const sideEffect = hasNativeToolSideEffect(input.toolDefinition);
  const canDeduplicate = !isExternalSideEffectTool(input.toolName);
  const operation = {
    runId,
    sourceMessageId,
    toolName: input.toolName,
    logicalOperationId: input.toolCallId ?? input.executionId,
    providerOperationId: input.executionId,
    sideEffect,
    canDeduplicate,
  };

  await registry.checkpointNativeToolOperation({
    ...operation,
    status: 'dispatched',
    now: input.startedAt,
    isGoalRun: input.goalRecoverySnapshot !== undefined,
    goalState: input.goalRecoverySnapshot,
  });

  return {
    complete: async (success) => {
      const skip = (reason: 'parent_run_not_durable' | 'parent_run_not_active') => logger.info('Native tool checkpoint skipped after parent owner ended', {
        runId: operation.runId, toolName: input.toolName, executionId: input.executionId,
        reason,
      });
      if (!registry.hasDurableOwner(operation.runId)) { skip('parent_run_not_durable'); return; }
      // The handle may have been unregistered while the tool was in flight.
      if (!registry.get(operation.runId)) { skip('parent_run_not_active'); return; }
      try {
        await registry.checkpointNativeToolOperation({
          ...operation,
          status: success ? 'succeeded' : 'failed',
          resultRef: `tool-ledger:${input.executionId}`,
          isGoalRun: input.goalRecoverySnapshot !== undefined,
          goalState: input.goalRecoverySnapshot,
        });
      } catch (error) {
        // A terminal mutation may have been queued between the check and the write.
        if (hasLiveDurableRun(registry, operation.runId)) throw error;
        skip(registry.hasDurableOwner(operation.runId) ? 'parent_run_not_active' : 'parent_run_not_durable');
      }
    },
  };
}
