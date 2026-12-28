import { isWakeApprovalRun } from '../agent/wakeRejoin';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { getDatabase } from '../services/core/databaseService';
import { getSessionManager } from '../services/infra/sessionManager';
import type { Message } from '../../shared/contract';
import { getTaskManager } from '../task/TaskManager';
import type { RunRegistry } from '../runtime/runRegistry';
import type {
  NativeRecoveryDescriptor,
  NativeRecoveryHostPorts,
  NativeRecoveryOperationInput,
  NativeRecoveryResultEvidence,
} from '../runtime/nativeRecoveryHost';
import { getProjectService } from '../services/project/projectService';
import {
  isLegacyBackgroundAuthorityScope,
  resolveBackgroundWorkspaceAuthority,
} from '../runtime/workspaceAuthority';
import type { WorkspaceScope } from '../../shared/contract/project';
import type { ToolDefinition, ToolReplaySafety, ToolResult } from '../../shared/contract';
import { getRunInterruptCause, isCalendarEnvBlock, type RunEnvelope } from '../../shared/contract/durableRun';
import { attendedRefusalMetadata, hasFreshNativeRefusal, isNativeAutomationRead, isNativeAutomationTarget, nativeToolPermissionTarget } from '../permissions/envAssist/nativeToolPermission';
import { requireParkedWriteConfirmation } from '../permissions/parkedCallApproval';
import { classifyCalendarReplayFailure } from './envBlockedContinuation';
import type { ToolExecutionResult } from '../tools/types';
import { getToolDefinitionWithCloudMeta } from '../tools/dispatch/toolDefinitions';
import { classifyToolReplaySafety } from '../tools/toolReplaySafety';
import { emitExternalAgentEvent } from '../services/agentEngine/agentEngineEventSink';
import { createLogger } from '../services/infra/logger';
import { isPlannedSessionWorkDirectory } from '../config/sessionWorkDirectory';
import { materializeRunWorkDirectoryOnce } from '../agent/runtime/workDirectoryMaterializer';
import type { TurnCostEstimateInput } from '../../shared/contract/turnCost';
import type { GoalRecoverySnapshot } from '../agent/goalModeController';
import { interruptedToolCallSettleText } from '../agent/runtime/cancelledToolCallClosure';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import { isHelperEnvBlocker, type HelperEnvBlockerTarget } from '../permissions/envAssist/EnvBlockedError';
import {
  consumeSkippedLoginToolCall,
  isSkippedLoginToolCall,
} from '../permissions/envAssist/loginRecovery';
import {
  buildRecoveredToolMessage,
  dispatchLedgerToolApproval,
  executeRecoveredLedgerTool,
  persistedToolCall,
  rejectLedgerToolApproval,
  runAsRecordedCall,
  toolResultEvidence as ledgerToolResultEvidence,
} from '../runtime/ledgerToolExecution';

const MAIL_PERMISSION_REFUSED_NOT_RUN =
  'not run: Mail automation permission was missing when this call was made, so nothing was saved or sent. '
  + 'The permission is now granted. Call this tool again once with the same arguments.';
const AUTOMATION_WRITE_NOT_RUN = 'not run: system access was missing, so nothing was changed. Now that access is granted, call this tool again once with the same arguments. Do not say it finished until the new call succeeds.';
const AUTOMATION_READ_APPROVAL_NOT_RUN = 'not run: this read still needs confirmation. Call this tool again once with the same arguments so the user can confirm.';
const HELPER_PERMISSION_REFUSED_NOT_RUN = (target: HelperEnvBlockerTarget) =>
  `not run: ${target === 'helperScreen' ? 'Screen Recording' : 'Accessibility'} permission for the computer-control helper was missing when this call was made, so nothing ran. `
  + 'Once the permission is effective, call this tool again once with the same arguments.';
const NATIVE_PERMISSION_SKIPPED_NOT_RUN = 'This step was not run because the user declined system access. Finish what you can and tell the user which part was skipped. Do not ask for access again in this task. The card offers Open System Settings for later.';

function skippedNativePermission(run: RunEnvelope, toolCallId: string): boolean {
  const note = run.envBlocked;
  return note?.toolCallId === toolCallId && (note.class === 'perm_calendars' || note.class === 'perm_automation')
    && hasFreshNativeRefusal(run.runId, note.target);
}

/** Model-visible text for a skipped login call (S7): honest "not run", no user copy. */
const LOGIN_SKIPPED_NOT_RUN = (target: string) =>
  `skipped: The user chose to skip signing in to ${target} for now, so this call did not run. `
  + 'Continue with whatever you can do without it, and briefly note what was skipped.';
/** Model-visible text after the same run re-authorized (S7): the parked call replays once. */
const LOGIN_RECOVERED_NOT_RUN = (target: string) =>
  `not run: Sign-in for ${target} had expired when this call was made, so nothing ran. `
  + 'Sign-in is now complete. Call this tool again once with the same arguments.';

// A shell command held back until a runtime finished installing never started either. The wording is also what the
// renderer recognises as "no result of this call exists" (toolExecutionPresentation.isToolInterruptionPlaceholder).
const RUNTIME_READY_NOT_RUN =
  'not run: the component this command needs was still being prepared when this call was made, so nothing was executed '
  + 'and no result was recorded. It should be ready now. Call this same command again once, naming the program plainly (soffice) '
  + 'rather than a fixed application path; if it still reports the component is being prepared, wait for the card to say it is ready.';

interface NativeModelContinuationSessions {
  getMessages(sessionId: string, limit?: number): Promise<Message[]>;
  updateMessage(messageId: string, updates: Partial<Message>): Promise<void>;
}

interface NativeModelContinuationTasks {
  resumeExistingDurableRun(
    sessionId: string,
    runId: string,
    messages: Message[],
    options?: {
      mode: 'normal';
      modelSpec?: { provider: string; model: string };
      disableAutoAgent?: boolean;
      goalRecoverySnapshot?: GoalRecoverySnapshot;
      recoveredWorkingDirectory?: string;
    },
    messageMetadata?: Message['metadata'],
    clientMessageId?: string,
  ): Promise<void>;
}

interface ApplicationNativeRecoveryDependencies {
  sessions: NativeModelContinuationSessions;
  tasks: NativeModelContinuationTasks;
  now(): number;
  resolveToolDefinition(name: string): ToolDefinition | undefined;
  executeTool(input: {
    name: string;
    arguments: Record<string, unknown>;
    sessionId: string;
    runId?: string;
    sourceMessageId: string;
    toolCallId: string;
    workingDirectory: string;
    signal?: AbortSignal;
  }): Promise<ToolExecutionResult>;
  persistToolMessage(sessionId: string, message: Message): Promise<void>;
  toolExecutions(sessionId: string): ReturnType<ReturnType<typeof getDatabase>['getToolExecutionsBySession']>;
  storedToolReplaySafety(sessionId: string, executionId?: string): ToolReplaySafety | null;
  acknowledgeToolRecovery(sessionId: string, executionId: string | undefined, toolName: string): void;
  recordModelRecoveryUsage(input: TurnCostEstimateInput): void;
}

const MODEL_RECOVERY_MESSAGE_LIMIT = 500;
const PERSISTED_STREAM_INTERRUPTION_MARKER = /\[\s*(?:连接中断|生成中断)\s*[—-]\s*部分回答已保留\s*\]/u;

const logger = createLogger('NativeRecoveryHost');

function recoveryAutoResumeCount(input: NativeRecoveryOperationInput): number {
  return getRunInterruptCause(input.plan.envelope) === 'crash_or_quit'
    ? Math.max(1, input.plan.envelope.autoResumeCount ?? 0)
    : (input.plan.envelope.autoResumeCount ?? 0);
}

function isInterruptedModelPartial(message: Message): boolean {
  return message.role === 'assistant'
    && (PERSISTED_STREAM_INTERRUPTION_MARKER.test(message.content)
      || message.metadata?.streamInterruptionReason === 'app-restart'
      || message.metadata?.streamInterruptionReason === 'stream-break');
}

function modelResumeHistory(messages: Message[]): Message[] {
  return messages.filter((message) => !isInterruptedModelPartial(message));
}

function preparedModelEvidence(
  messages: Message[],
  descriptor: NativeRecoveryDescriptor,
): NativeRecoveryResultEvidence | null {
  const sourceIndex = messages.findIndex((message) => message.id === descriptor.sourceMessageId);
  if (sourceIndex < 0) return null;
  const source = messages[sourceIndex];
  if (source.role !== 'user' || source.metadata?.correlation?.turnId !== descriptor.logicalOperationId) {
    return null;
  }
  const nextTurnOffset = messages.slice(sourceIndex + 1)
    .findIndex((message) => message.role === 'user');
  const turnEnd = nextTurnOffset < 0 ? messages.length : sourceIndex + 1 + nextTurnOffset;
  const result = messages.slice(sourceIndex + 1, turnEnd).find((message) => (
    message.role === 'assistant'
      && message.visibility !== 'rewound'
      && !isInterruptedModelPartial(message)
  ));
  return result ? { resultRef: `message-ledger:${result.id}` } : null;
}

function toolResultEvidence(
  messages: Message[],
  toolCallId: string,
): NativeRecoveryResultEvidence | null {
  return ledgerToolResultEvidence(messages, toolCallId);
}

function approvalToolCallIds(input: NativeRecoveryOperationInput): string[] {
  const ids = [
    input.descriptor.logicalOperationId,
    input.operation.operationId,
    input.descriptor.approvalId,
    input.operation.providerOperationId,
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .flatMap((value) => [value, value.replace(/^approval:/, '')]);
  return [...new Set(ids)];
}

function approvalPayloadToolCallId(approvalId: string | undefined): string | undefined {
  if (!approvalId) return undefined;
  try {
    const approval = getDatabase().getPendingApprovalRepo().getById(approvalId);
    if (!approval || approval.kind === 'user_question') return undefined;
    const payload = JSON.parse(approval.payloadJson) as { toolCallId?: unknown };
    return typeof payload.toolCallId === 'string' && payload.toolCallId.length > 0
      ? payload.toolCallId
      : undefined;
  } catch (error) {
    logger.warn('Native approval payload could not be parsed', { approvalId, error });
    return undefined;
  }
}

function findApprovalToolCall(messages: Message[], input: NativeRecoveryOperationInput) {
  const toolCallIds = [
    ...approvalToolCallIds(input),
    approvalPayloadToolCallId(input.descriptor.approvalId),
  ].filter((value): value is string => Boolean(value));
  for (const toolCallId of [...new Set(toolCallIds)]) {
    const persisted = persistedToolCall(messages, toolCallId);
    if (persisted) return persisted;
  }
  return null;
}

async function checkpointToolReplayFence(
  registry: Pick<RunRegistry, 'checkpointDurable'>,
  input: NativeRecoveryOperationInput,
  now: number,
): Promise<void> {
  const autoResumeCount = recoveryAutoResumeCount(input);
  await registry.checkpointDurable(input.plan.envelope.runId, {
    now,
    status: 'running',
    state: input.descriptor,
    engineCursor: input.plan.checkpoint?.cursor.engineCursor,
    pendingOperations: input.plan.pendingOperations.map((operation) => (
      operation.operationId === input.operation.operationId
        ? { ...operation, status: 'unknown' as const, updatedAt: now }
        : operation
    )),
    childRuns: input.plan.childRuns,
    interruptCause: getRunInterruptCause(input.plan.envelope) ?? 'crash_or_quit',
    autoResumeCount,
    events: [{
      type: 'native_tool_recovery_dispatch_fenced',
      payload: { operationId: input.operation.operationId },
      recordedAt: now,
    }],
  });
}

async function checkpointModelDispatchFence(
  registry: Pick<RunRegistry, 'checkpointDurable'>,
  input: NativeRecoveryOperationInput,
  now: number,
): Promise<void> {
  const autoResumeCount = recoveryAutoResumeCount(input);
  const pendingOperations = input.plan.pendingOperations.map((operation) => (
    operation.operationId === input.operation.operationId
      ? {
          ...operation,
          // The resumed live loop owns this turn from here. Settle the fenced
          // operation before entering the loop; otherwise a later crash leaves
          // it `unknown` and recoverOperation parks for review (ADR-075 ③.2
          // would then never reach the 3rd crash Continue path).
          status: 'abandoned' as const,
          resultRef: `model-recovery:superseded-by-live-loop:${operation.operationId}`,
          updatedAt: now,
        }
      : operation
  ));
  await registry.checkpointDurable(input.plan.envelope.runId, {
    now,
    status: 'running',
    state: input.descriptor,
    engineCursor: input.plan.checkpoint?.cursor.engineCursor,
    pendingOperations,
    childRuns: input.plan.childRuns,
    interruptCause: getRunInterruptCause(input.plan.envelope) ?? 'crash_or_quit',
    autoResumeCount,
    events: [{
      type: 'native_model_recovery_dispatch_fenced',
      payload: {
        operationId: input.operation.operationId,
        supersededBy: 'native_live_loop',
        ...(input.operation.status === 'dispatched' ? { usageStatus: 'unknown' as const } : {}),
      },
      recordedAt: now,
    }],
  });
}

export function createApplicationNativeRecoveryPorts(
  registry?: Pick<RunRegistry, 'checkpointDurable'>,
  overrides: Partial<ApplicationNativeRecoveryDependencies> = {},
): NativeRecoveryHostPorts {
  const dependencies = (): ApplicationNativeRecoveryDependencies => ({
    sessions: overrides.sessions ?? getSessionManager(),
    tasks: overrides.tasks ?? getTaskManager(),
    now: overrides.now ?? Date.now,
    resolveToolDefinition: overrides.resolveToolDefinition ?? getToolDefinitionWithCloudMeta,
    executeTool: overrides.executeTool ?? executeRecoveredLedgerTool,
    persistToolMessage: overrides.persistToolMessage ?? (async (sessionId, message) => {
      getDatabase().addMessage(sessionId, message, { provenanceKind: 'crash-recovery' });
    }),
    toolExecutions: overrides.toolExecutions ?? ((sessionId) => getDatabase().getToolExecutionsBySession(sessionId, 500)),
    storedToolReplaySafety: overrides.storedToolReplaySafety ?? ((sessionId, executionId) => {
      if (!executionId) return null;
      return getDatabase().getToolExecutionsBySession(sessionId, 500)
        .find((event) => event.executionId === executionId && event.phase === 'begin')
        ?.replaySafety ?? null;
    }),
    acknowledgeToolRecovery: overrides.acknowledgeToolRecovery ?? ((sessionId, executionId, toolName) => {
      if (!executionId) return;
      getDatabase().appendToolExecutionComplete({
        executionId,
        sessionId,
        toolName,
        status: 'recovered',
        recordedAt: Date.now(),
      });
    }),
    recordModelRecoveryUsage: overrides.recordModelRecoveryUsage ?? ((input) => {
      try {
        getDatabase().getTurnCostRepo().insert(input);
      } catch (error) {
        logger.warn('Native model recovery usage could not be recorded', {
          sessionId: input.sessionId,
          provider: input.provider,
          modelId: input.modelId,
          error,
        });
      }
    }),
  });
  const continueLoop = async (input: NativeRecoveryOperationInput): Promise<void> => {
    const { sessions, tasks } = dependencies();
    const messages = await sessions.getMessages(
      input.plan.envelope.sessionId,
      MODEL_RECOVERY_MESSAGE_LIMIT,
    );
    const source = messages.find((message) => message.id === input.descriptor.sourceMessageId && message.role === 'user');
    if (!source) throw new Error('native recovery loop source message is unavailable');
    input.onAutoResumeStart?.();
    await tasks.resumeExistingDurableRun(
      input.plan.envelope.sessionId,
      input.plan.envelope.runId,
      modelResumeHistory(messages),
      {
        mode: 'normal',
        ...(input.operation.kind === 'model_call'
          ? { modelSpec: { provider: input.descriptor.provider, model: input.descriptor.model } }
          : {}),
        disableAutoAgent: true,
        ...(input.descriptor.goalState ? { goalRecoverySnapshot: input.descriptor.goalState } : {}),
        ...(input.descriptor.envResumePending?.class === 'offline'
          ? { recoveredWorkingDirectory: input.descriptor.workspace.cwd }
          : {}),
      },
      source.metadata,
      source.id,
    );
  };
  return {
    continuationExecutor: 'available',
    ownsWakeApproval: (id, runId) => isWakeApprovalRun(getDatabase().getDb?.(), id, runId),
    async resolveWorkspace(descriptor) {
      // A planned session folder (任务_/Task_) is created lazily by the first cwd-writing tool and recycled
      // empty at run end, so a run that only read (e.g. calendar) parks with no folder on disk. Its absence
      // means "nothing written yet", not "the user removed the workspace": recreate it before the identity check.
      // Any other missing root still fails closed below.
      if (isPlannedSessionWorkDirectory(descriptor.workspace.root) && descriptor.workspace.cwd === descriptor.workspace.root) {
        await materializeRunWorkDirectoryOnce(descriptor.workspace.root);
      }
      try {
        const [root, cwd] = await Promise.all([
          realpath(descriptor.workspace.root),
          realpath(descriptor.workspace.cwd),
        ]);
        const fingerprint = createHash('sha256').update(path.resolve(root)).digest('hex');
        return { ok: true, root: path.resolve(root), cwd: path.resolve(cwd), fingerprint };
      } catch {
        return { ok: false, reason: 'native_workspace_unavailable' };
      }
    },
    async resolveWorkspaceScopeVersion(scope: WorkspaceScope) {
      try {
        // 合成 legacy scope 不在任何项目库里（查库必得 null → 恒判 drift，把同机普通重启
        // 误伤成人工审查）。它唯一的真相来源是 primaryRoot 本身：按当前文件系统重算一遍
        // 兜底权威，根没漂移就得到同一个 version；根变得不安全（如落进 $HOME/数据目录）
        // 时重算返回 undefined → null → 照旧判 drift。
        if (isLegacyBackgroundAuthorityScope(scope)) {
          return resolveBackgroundWorkspaceAuthority({ workspace: scope.primaryRoot })?.version ?? null;
        }
        return getProjectService().getWorkspaceScope(scope.projectId)?.version ?? null;
      } catch {
        return null;
      }
    },
    model: {
      async dispatchPrepared(input) {
        if (!registry) throw new Error('native model continuation requires the application RunRegistry');
        const { sessions, tasks, now } = dependencies();
        const messages = await sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const existing = preparedModelEvidence(messages, input.descriptor);
        if (existing) return existing;

        const sourceIndex = messages.findIndex((message) => (
          message.id === input.descriptor.sourceMessageId && message.role === 'user'
        ));
        const source = messages[sourceIndex];
        if (!source) throw new Error('native model continuation source message is unavailable');
        if (messages.slice(sourceIndex + 1).some((message) => message.role === 'user')) {
          throw new Error('native model continuation source message is not the latest user turn');
        }

        await sessions.updateMessage(source.id, {
          metadata: {
            ...source.metadata,
            correlation: {
              ...source.metadata?.correlation,
              turnId: input.descriptor.logicalOperationId,
            },
          },
        });
        await checkpointModelDispatchFence(registry, input, now());

        if (input.operation.status === 'dispatched') {
          dependencies().recordModelRecoveryUsage({
            sessionId: input.plan.envelope.sessionId,
            provider: input.descriptor.provider,
            modelId: input.descriptor.model,
            inputTokens: 0,
            outputTokens: 0,
            usd: null,
            source: 'unknown',
            createdAt: now(),
          });
        }

        input.onAutoResumeStart?.();
        await tasks.resumeExistingDurableRun(
          input.plan.envelope.sessionId,
          input.plan.envelope.runId,
          modelResumeHistory(messages),
          {
            mode: 'normal',
            modelSpec: {
              provider: input.descriptor.provider,
              model: input.descriptor.model,
            },
            // The crashed run was already inside the native model path. Re-entering
            // auto-agent routing would replay a larger graph instead of this operation.
            disableAutoAgent: true,
            ...(input.descriptor.goalState ? { goalRecoverySnapshot: input.descriptor.goalState } : {}),
            ...(input.descriptor.envResumePending?.class === 'offline'
              ? { recoveredWorkingDirectory: input.descriptor.workspace.cwd }
              : {}),
          },
          {
            ...source.metadata,
            correlation: {
              ...source.metadata?.correlation,
              turnId: input.descriptor.logicalOperationId,
            },
          },
          source.id,
        );

        const replayed = preparedModelEvidence(
          await sessions.getMessages(input.plan.envelope.sessionId, MODEL_RECOVERY_MESSAGE_LIMIT),
          input.descriptor,
        );
        if (!replayed) throw new Error('native model continuation completed without result evidence');
        return { ...replayed, loopResumed: true };
      },
      async queryResult() {
        // Native providers currently persist no providerOperationId-correlated result.
        // Telemetry is keyed by a local turn id and is flushed only after completion,
        // so treating it as a provider receipt would create false exactly-once claims.
        return null;
      },
      async canRetrySafely() {
        // A dispatched model request can already have incurred cost even when no result
        // was persisted. No current provider contract proves idempotency or zero charge,
        // therefore automatic retry is never safe.
        return false;
      },
      async retrySafe() {
        throw new Error('native model safe retry is not proven by the current provider contract');
      },
    },
    tool: {
      async queryResult({ plan, providerOperationId }) {
        const completed = dependencies().toolExecutions(plan.envelope.sessionId)
          .find((event) => event.executionId === providerOperationId
            && event.phase === 'complete'
            && event.status === 'success');
        if (!completed) return null;
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(plan.envelope.sessionId, MODEL_RECOVERY_MESSAGE_LIMIT);
        const lookupToolCallId = completed.toolCallId ?? providerOperationId;
        const persisted = persistedToolCall(messages, lookupToolCallId);
        const existing = toolResultEvidence(messages, persisted?.toolCall.id ?? lookupToolCallId);
        if (existing) {
          if (persisted) {
            deps.acknowledgeToolRecovery(plan.envelope.sessionId, providerOperationId, persisted.toolCall.name);
          }
          return existing;
        }
        if (!persisted) return null;
        const result: ToolResult = {
          toolCallId: persisted.toolCall.id,
          success: true,
          output: completed.summary ?? 'Recovered successful tool execution; verify the current state before relying on it.',
          duration: 0,
        };
        const message = buildRecoveredToolMessage({
          assistantMessage: persisted.assistantMessage,
          toolCallId: persisted.toolCall.id,
          result,
          now: deps.now(),
          kind: 'replayed',
        });
        await deps.persistToolMessage(plan.envelope.sessionId, message);
        deps.acknowledgeToolRecovery(plan.envelope.sessionId, providerOperationId, persisted.toolCall.name);
        return { resultRef: `message-ledger:${message.id}` };
      },
      async classifyReplaySafety(input) {
        const { sessions, resolveToolDefinition, storedToolReplaySafety } = dependencies();
        const messages = await sessions.getMessages(input.plan.envelope.sessionId, MODEL_RECOVERY_MESSAGE_LIMIT);
        const persisted = persistedToolCall(messages, input.descriptor.logicalOperationId);
        const toolName = persisted?.toolCall.name ?? input.descriptor.model;
        if (persisted && (isSkippedLoginToolCall(input.plan.envelope.runId, persisted.toolCall.id)
          || skippedNativePermission(input.plan.envelope, persisted.toolCall.id))) {
          return { stored: 'forbidden', current: 'forbidden' };
        }
        const envNote = input.plan.envelope.envBlocked;
        if (persisted && envNote?.toolCallId === persisted.toolCall.id
          && (isHelperEnvBlocker(envNote) || (envNote.class === 'perm_automation'
            && isNativeAutomationTarget(envNote.target) && nativeToolPermissionTarget(toolName) === envNote.target
            && !isNativeAutomationRead(toolName)))) {
          return { stored: 'forbidden', current: 'forbidden' };
        }
        return {
          stored: storedToolReplaySafety(
            input.plan.envelope.sessionId,
            input.operation.providerOperationId,
          ),
          current: classifyToolReplaySafety(resolveToolDefinition(toolName)),
        };
      },
      async dispatchPrepared(input) {
        if (!registry) throw new Error('native tool continuation requires the application RunRegistry');
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const persisted = persistedToolCall(messages, input.descriptor.logicalOperationId);
        const existing = toolResultEvidence(messages, persisted?.toolCall.id ?? input.descriptor.logicalOperationId);
        if (existing) {
          if (persisted) {
            deps.acknowledgeToolRecovery(
              input.plan.envelope.sessionId,
              input.operation.providerOperationId,
              persisted.toolCall.name,
            );
          }
          return existing;
        }
        if (!persisted) throw new Error('native tool continuation payload is unavailable');
        if (classifyToolReplaySafety(deps.resolveToolDefinition(persisted.toolCall.name)) !== 'automatic') {
          throw new Error('native tool replay declaration changed before dispatch');
        }
        input.assertAttemptActive?.();
        await checkpointToolReplayFence(registry, input, deps.now());
        input.assertAttemptActive?.();
        const result = await runAsRecordedCall(messages, () => deps.executeTool({
          name: persisted.toolCall.name,
          arguments: persisted.toolCall.arguments,
          sessionId: input.plan.envelope.sessionId,
          runId: input.plan.envelope.runId,
          sourceMessageId: input.descriptor.sourceMessageId,
          toolCallId: persisted.toolCall.id,
          workingDirectory: input.descriptor.workspace.cwd,
          ...(input.attemptSignal ? { signal: input.attemptSignal } : {}),
        }));
        input.assertAttemptActive?.();
        const envNote = input.plan.envelope.envBlocked;
        if (input.calendarRecoveryFallback && isCalendarEnvBlock(envNote) && envNote.toolCallId === persisted.toolCall.id) {
          const failure = classifyCalendarReplayFailure(result);
          if (failure) throw failure;
        }
        const automationReplay = envNote?.class === 'perm_automation' && envNote.toolCallId === persisted.toolCall.id
          && envNote.target === persisted.toolCall.name && isNativeAutomationRead(persisted.toolCall.name);
        const needsApproval = automationReplay && !result.success && result.metadata?.recoveryApprovalRequired === true;
        const toolResult: ToolResult = needsApproval ? {
          toolCallId: persisted.toolCall.id, success: false, duration: 0, error: AUTOMATION_READ_APPROVAL_NOT_RUN,
          metadata: { code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false },
        } : {
          toolCallId: persisted.toolCall.id,
          success: result.success,
          ...(result.output !== undefined ? { output: result.output } : {}),
          ...(result.error !== undefined ? { error: result.error } : {}),
          ...(result.userMessage !== undefined ? { userMessage: result.userMessage } : {}),
          duration: 0,
          ...(result.metadata ? { metadata: result.metadata } : {}),
        };
        const message = buildRecoveredToolMessage({
          assistantMessage: persisted.assistantMessage,
          toolCallId: persisted.toolCall.id,
          result: toolResult,
          now: deps.now(),
          kind: needsApproval ? 'interrupted' : 'replayed',
        });
        await deps.persistToolMessage(input.plan.envelope.sessionId, message);
        if (automationReplay || (result.success && envNote?.class === 'perm_calendars' && envNote.target === 'calendar'
          && envNote.toolCallId === persisted.toolCall.id)) {
          // Publish the committed receipt with its ledger id so a live turn hydrates just like reload.
          try {
            emitExternalAgentEvent(input.plan.envelope.sessionId, { type: 'message', data: message });
          } catch (error) {
            logger.warn('Could not broadcast persisted permission replay', { messageId: message.id, error });
          }
        }
        deps.acknowledgeToolRecovery(
          input.plan.envelope.sessionId,
          input.operation.providerOperationId,
          persisted.toolCall.name,
        );
        return { resultRef: `message-ledger:${message.id}` };
      },
      async interrupt(input) {
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const existing = toolResultEvidence(messages, input.descriptor.logicalOperationId);
        if (existing) return existing;
        const persisted = persistedToolCall(messages, input.descriptor.logicalOperationId);
        if (!persisted) throw new Error('native interrupted tool payload is unavailable');
        // A blocked Apple Events call and a shell command held for a runtime
        // install are the interrupted calls whose outcome is known: nothing ran. Keyed on the stored env-blocked note
        // (the tool name only picks the wording).
        const envNote = input.plan.envelope.envBlocked;
        const parkedHere = envNote?.toolCallId === persisted.toolCall.id ? envNote : undefined;
        const automationBlocked = parkedHere?.class === 'perm_automation' && isNativeAutomationTarget(parkedHere.target)
          && nativeToolPermissionTarget(persisted.toolCall.name) === parkedHere.target;
        const refusedHelper = parkedHere && parseCuaToolName(persisted.toolCall.name) !== null
          && isHelperEnvBlocker(parkedHere);
        const runtimeReady = parkedHere && persisted.toolCall.name === 'Bash'
          && parkedHere.class === 'runtime_missing' && parkedHere.target === 'libreoffice';
        const loginBlocked = parkedHere?.class === 'login_expired';
        const loginSkipped = loginBlocked && consumeSkippedLoginToolCall(input.plan.envelope.runId, persisted.toolCall.id);
        const declined = skippedNativePermission(input.plan.envelope, persisted.toolCall.id);
        if (!declined && automationBlocked && persisted.toolCall.name !== 'mail_draft' && !isNativeAutomationRead(persisted.toolCall.name)) {
          requireParkedWriteConfirmation(input.plan.envelope.runId, persisted.toolCall.name);
        }
        const errorText = declined ? NATIVE_PERMISSION_SKIPPED_NOT_RUN
          : automationBlocked && isNativeAutomationRead(persisted.toolCall.name) ? AUTOMATION_READ_APPROVAL_NOT_RUN
          : automationBlocked ? (persisted.toolCall.name === 'mail_draft' ? MAIL_PERMISSION_REFUSED_NOT_RUN : AUTOMATION_WRITE_NOT_RUN)
          : refusedHelper ? HELPER_PERMISSION_REFUSED_NOT_RUN(parkedHere.target)
          : runtimeReady ? RUNTIME_READY_NOT_RUN
          : loginSkipped ? LOGIN_SKIPPED_NOT_RUN(parkedHere.target)
          : loginBlocked ? LOGIN_RECOVERED_NOT_RUN(parkedHere.target)
          : interruptedToolCallSettleText(persisted.toolCall.name);
        const envNotRun = declined || automationBlocked || Boolean(refusedHelper) || Boolean(runtimeReady) || Boolean(loginBlocked);
        const toolResult: ToolResult = {
          toolCallId: persisted.toolCall.id,
          success: false,
          // 存储型自动操作来自账本，必然有 begin 事件 → 恒为 OUTCOME_UNKNOWN 档
          error: errorText,
          duration: 0,
          ...(envNotRun ? {
            metadata: {
              code: 'ENV_BLOCKED_NOT_RUN',
              executionStarted: false,
              ...(declined && parkedHere?.attended ? attendedRefusalMetadata(parkedHere.target) : {}),
            },
          } : {}),
        };
        const message = buildRecoveredToolMessage({
          assistantMessage: persisted.assistantMessage,
          toolCallId: persisted.toolCall.id,
          result: toolResult,
          now: deps.now(),
          kind: 'interrupted',
        });
        await deps.persistToolMessage(input.plan.envelope.sessionId, message);
        if (envNotRun) {
          try {
            emitExternalAgentEvent(input.plan.envelope.sessionId, { type: 'message', data: message });
          } catch (error) {
            logger.warn('Could not broadcast settled env-blocked tool result', { messageId: message.id, error });
          }
        }
        deps.acknowledgeToolRecovery(
          input.plan.envelope.sessionId,
          input.operation.providerOperationId,
          persisted.toolCall.name,
        );
        return { resultRef: `message-ledger:${message.id}` };
      },
    },
    continueLoop,
    approval: {
      async read(approvalId) {
        const approval = getDatabase().getPendingApprovalRepo().getById(approvalId);
        if (!approval || approval.kind === 'user_question') return 'missing';
        if (approval.status === 'pending') return 'pending';
        if (approval.status === 'approved') return 'approved';
        if (approval.status === 'rejected') return { status: 'rejected' as const, feedback: approval.feedback };
        return 'conflict';
      },
      async queryResult(input) {
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const persisted = findApprovalToolCall(messages, input);
        return persisted ? toolResultEvidence(messages, persisted.toolCall.id) : null;
      },
      async dispatchPrepared(input) {
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const persisted = findApprovalToolCall(messages, input);
        if (!persisted) throw new Error('native approved approval payload is unavailable');
        // 与停车审批重启批准（parkedApprovalResume）共享的台账单发执行器：结果已存在即跳过。
        const outcome = await dispatchLedgerToolApproval(
          {
            executeTool: deps.executeTool,
            persistToolMessage: deps.persistToolMessage,
            now: deps.now,
          },
          {
            messages,
            toolCallId: persisted.toolCall.id,
            sessionId: input.plan.envelope.sessionId,
            runId: input.plan.envelope.runId,
            sourceMessageId: input.descriptor.sourceMessageId,
            workingDirectory: input.descriptor.workspace.cwd,
          },
        );
        if (outcome.status === 'payload_unavailable') {
          throw new Error('native approved approval payload is unavailable');
        }
        return { resultRef: outcome.resultRef };
      },
      async reject(input, feedback) {
        const deps = dependencies();
        const messages = await deps.sessions.getMessages(
          input.plan.envelope.sessionId,
          MODEL_RECOVERY_MESSAGE_LIMIT,
        );
        const persisted = findApprovalToolCall(messages, input);
        if (!persisted) throw new Error('native rejected approval payload is unavailable');
        const reason = feedback?.trim() ? `approval rejected: ${feedback.trim()}` : 'approval rejected by user';
        const outcome = await rejectLedgerToolApproval(
          {
            executeTool: deps.executeTool,
            persistToolMessage: deps.persistToolMessage,
            now: deps.now,
          },
          {
            messages,
            toolCallId: persisted.toolCall.id,
            sessionId: input.plan.envelope.sessionId,
            reason,
          },
        );
        if (outcome.status === 'payload_unavailable') {
          throw new Error('native rejected approval payload is unavailable');
        }
        return { resultRef: outcome.resultRef };
      },
    },
  };
}
