import { createSubagentResultImageCollector } from './subagentResultImages';
import path from 'node:path';
import type { ToolCall } from '../../shared/contract';
import {
  captureTurnDiff,
  captureWorkspaceMutationSnapshot,
  listWorkspacePathsChangedSince,
  type WorkspaceMutationSnapshot,
} from '../services/checkpoint/turnDiffService';
import {
  getModifiedFilePath,
  isFileMutationTool,
} from './runtime/toolArtifactRepairPolicy';
import { isWorkspaceDiscoveryMutationTool } from './runtime/toolFileMutationTracking';
import { TurnTraceRecorder, type TraceEventDataMap } from './runtime/turnTrace';
import {
  createSubagentEventScope,
  type SubagentEventIdentity,
  type SubagentRunEndStatus,
} from './subagentLifecycleEvents';
import { SUBAGENT_FILES_CHANGED_MAX } from '../../shared/constants';
import { wasActionExecuted } from '../services/commandCenter/executedTaskActions';
import { noteStreamProgress } from './stallObserver';
import type { SubagentCompletionFacts } from './subagentCompletionFacts';
import type { SubagentEventPort } from './subagentExecutorTypes';
import { extractWorkbenchReferenceFromToolCall } from '../../shared/contract/workbenchTools';

export type { SubagentRunEndStatus } from './subagentLifecycleEvents';

function traceSlotSegment(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function getSubagentTraceFileKey(
  sessionId: string,
  identity: Pick<SubagentEventIdentity, 'agentId' | 'runId'>,
): string {
  return path.join(
    'subagents',
    traceSlotSegment(sessionId),
    traceSlotSegment(identity.agentId),
    traceSlotSegment(identity.runId),
  );
}

function createSubagentTurnTraceRecorder(input: {
  sessionId: string;
  identity: SubagentEventIdentity;
  traceDir?: string;
}): TurnTraceRecorder {
  return new TurnTraceRecorder(
    input.sessionId,
    input.traceDir,
    getSubagentTraceFileKey(input.sessionId, input.identity),
  );
}

async function emitSubagentTurnDiff(input: {
  events: SubagentEventPort;
  identity: SubagentEventIdentity;
  workingDirectory: string;
  turnId: string;
  modifiedPaths: Iterable<string>;
}): Promise<boolean> {
  const modifiedPaths = [...input.modifiedPaths];
  if (modifiedPaths.length === 0) return false;
  const turnDiff = await captureTurnDiff(
    input.workingDirectory,
    input.turnId,
    modifiedPaths,
  );
  if (!turnDiff || turnDiff.files.length === 0) return false;
  input.events.emit('turn_diff', {
    ...turnDiff,
    ...input.identity,
  });
  return true;
}

async function recordSubagentMutationPaths(input: {
  toolCall: { name: string; arguments: Record<string, unknown> };
  success: boolean;
  workingDirectory: string;
  modifiedPaths: Set<string>;
  workspaceMutationSnapshot?: WorkspaceMutationSnapshot;
}): Promise<void> {
  if (!input.success) return;
  if (isFileMutationTool(input.toolCall.name)) {
    const filePath = getModifiedFilePath(input.toolCall);
    if (filePath) input.modifiedPaths.add(filePath);
  }
  if (
    input.workspaceMutationSnapshot
    && isWorkspaceDiscoveryMutationTool(input.toolCall.name)
  ) {
    const changedPaths = await listWorkspacePathsChangedSince(
      input.workingDirectory,
      input.workspaceMutationSnapshot,
    );
    changedPaths.forEach((filePath) => input.modifiedPaths.add(filePath));
  }
}

function createSubagentMutationPathSlot(): Set<string> {
  return new Set<string>();
}

export function createSubagentTurnObservability(input: {
  sessionId: string;
  identity: SubagentEventIdentity;
  events: SubagentEventPort;
  workingDirectory: string;
  completionFacts?: SubagentCompletionFacts;
  warn: (message: string, error: unknown) => void;
  /** Override the trace ledger directory (defaults to userData/traces); used by tests. */
  traceDir?: string;
}) {
  const eventScope = createSubagentEventScope({ events: input.events, identity: input.identity });
  const recorder = createSubagentTurnTraceRecorder({
    sessionId: input.sessionId,
    identity: eventScope.identity,
    traceDir: input.traceDir,
  });
  // startSubagentLifecycle keeps a foreground child on the parent session id. Its visible
  // turn/tool events therefore advance the same composer stall clock. Detached background
  // agents (run_in_background, waitForCompletion:false, foreground-timeout adoption) are
  // marked detached and must not keep a foreground composer alive.
  const noteForegroundProgress = (): void => {
    if (!input.events.detached && !input.events.backgroundDurableAgentId) noteStreamProgress(input.sessionId);
  };
  const images = createSubagentResultImageCollector(input.workingDirectory, input.sessionId);
  let mutationPaths = createSubagentMutationPathSlot();
  // 整个 run 的去重累计（跨 turn 不重置），用于完成账本 filesChanged。
  const runChangedPaths = input.completionFacts?.changed ?? new Set<string>();
  return {
    identity: eventScope.identity,
    getImages: images.finish,
    getFilesChanged: (): string[] => [...runChangedPaths].slice(0, SUBAGENT_FILES_CHANGED_MAX),
    getToolCallCount: () => recorder.getEvents().filter((event) => event.type === 'tool_dispatch').length,
    startTurn(iteration: number): string {
      mutationPaths = createSubagentMutationPathSlot();
      recorder.setTurn(iteration);
      noteForegroundProgress();
      return eventScope.startTurn(iteration);
    },
    recordInference(data: TraceEventDataMap['inference']): void {
      recorder.record('inference', data);
      noteForegroundProgress();
    },
    recordCompaction(totalTokens: number): void {
      recorder.record('compaction', {
        layersTriggered: ['subagent_compaction'], totalTokens, commitCount: 1, autocompactNeeded: true,
      });
    },
    async beginTool(toolName: string): Promise<WorkspaceMutationSnapshot | undefined> {
      return isWorkspaceDiscoveryMutationTool(toolName)
        ? captureWorkspaceMutationSnapshot(input.workingDirectory)
        : undefined;
    },
    emitToolCallStart(toolCall: ToolCall): void {
      noteForegroundProgress();
      eventScope.emitToolCallStart(toolCall);
    },
    async recordToolResult(
      toolCall: { id: string; name: string; arguments: Record<string, unknown> },
      result: { success: boolean; outputPath?: string; userMessage?: string; error?: string; output?: string; fromCache?: boolean; metadata?: Record<string, unknown> },
      durationMs: number,
      workspaceMutationSnapshot?: WorkspaceMutationSnapshot,
    ): Promise<void> {
      recorder.record('tool_dispatch', {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        toolAction: extractWorkbenchReferenceFromToolCall(toolCall)?.action ?? null,
        success: result.success,
        durationMs,
        error: result.error ?? null,
        ...(result.userMessage !== undefined ? { userMessage: result.userMessage } : {}),
        fromCache: result.fromCache ?? false,
      });
      if (wasActionExecuted(result)) input.completionFacts?.recordAction(toolCall.name, toolCall.arguments);
      await recordSubagentMutationPaths({
        toolCall,
        success: result.success,
        workingDirectory: input.workingDirectory,
        modifiedPaths: mutationPaths,
        workspaceMutationSnapshot,
      });
      images.record(toolCall.name, result);
      mutationPaths.forEach((filePath) => runChangedPaths.add(filePath));
      noteForegroundProgress();
      eventScope.emitToolCallEnd(toolCall.id, result, durationMs);
    },
    recordToolError(
      toolCall: { id: string; name: string; arguments: Record<string, unknown> },
      error: string,
      durationMs: number,
    ): void {
      recorder.record('tool_dispatch', {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        toolAction: extractWorkbenchReferenceFromToolCall(toolCall)?.action ?? null,
        success: false,
        durationMs,
        error,
        fromCache: false,
      });
      noteForegroundProgress();
      eventScope.emitToolCallError(toolCall.id, error, durationMs);
    },
    async endTurn(turnId: string): Promise<void> {
      try {
        await emitSubagentTurnDiff({
          events: input.events,
          identity: eventScope.identity,
          workingDirectory: input.workingDirectory,
          turnId,
          modifiedPaths: mutationPaths,
        });
      } catch (error) {
        input.warn('Subagent turn diff capture failed', error);
      }
      recorder.flush();
      eventScope.endTurn(turnId);
    },
    endRun(status: SubagentRunEndStatus, error?: string): void {
      recorder.flush();
      eventScope.endRun(status, error);
    },
  };
}
