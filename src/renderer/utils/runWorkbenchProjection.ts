import { WAITING_ON_USER_LABELS } from '@shared/i18n/waitingOnUserLabels';
import { defaultLanguage, type Language } from '../i18n';
import { RUN_WORKBENCH_COPY } from '../i18n/runWorkbenchCopy';
import { isUserDeniedStep } from './hostReasonPresentation';
import { classifyToolSteps, hasPendingDelegatedTask, resolveDelegatedTerminalKey, type DelegationLedgerTask } from './terminalWord';
import { stripCronPromptDecoration } from '@shared/cronRunMessage';
import { stripAppshotBlocks } from '@shared/contract/appshot';
import { getLastConversationTurnIndex, latestUserTurnItems } from './conversationTurns';
import type { TraceNode, TraceProjection, TraceTurn } from '@shared/contract/trace';
import type { SessionTask, TaskProgressData, TodoItem } from '@shared/contract';
import { isClosedTaskStatus, statusRequiresWaitReason, type TaskBlockedCategory } from '@shared/contract/planning';
import { describeTaskBlockedReason } from '@shared/taskReasonLanguage';
import type { TurnTimelineNode } from '@shared/contract/turnTimeline';
import type { ToolResult } from '@shared/contract/tool';
import type {
  LoopDecisionView,
  MemoryActivityEvent,
  OutputArtifactView,
  RunUiState,
  RunUiStatus,
  TaskRecord,
  ToolCapabilityView,
} from '../types/runWorkbench';
import { getToolCapabilitySource } from './toolExecutionPresentation';
import { mentionsRawToolName } from './humanizeToolStep';
import { toolProgressLabel } from '@shared/utils/toolProgressLabel';
import { hasCancelledRunMarker, isIdleReapedRun } from './streamingStatePresentation';
import {
  isReadOnlyArtifactOwnershipItem,
  isReadOnlyArtifactTool,
} from './artifactOwnership';

export interface BuildRunWorkbenchModelInput {
  projection: TraceProjection;
  sessionId: string | null;
  sessionStatus?: string | null;
  taskProgress?: TaskProgressData | null;
  todos?: TodoItem[];
  pendingApprovalId?: string | null;
  /** 只影响等待审批标签（取共享文案源）；缺省 zh。 */
  language?: 'zh' | 'en';
  /** Ledger tasks: a completed delegate_task naming a failed file recovers that failure; this turn's ended ones give `delegatedTerminal`. */
  backgroundTasks?: readonly DelegationLedgerTask[];
}

function latestTurn(projection: TraceProjection): TraceTurn | null {
  return projection.turns[getLastConversationTurnIndex(projection.turns)] || null;
}

function userInstructionTitle(turn: TraceTurn | null): string | undefined {
  const content = turn?.nodes.find((node) => node.type === 'user')?.content.trim();
  // 截图/图片批注带的隐藏 <appshot> 块不是用户原话：任务面板副标题只显示可见文字。
  return content ? stripCronPromptDecoration(stripAppshotBlocks(content)).trim() || undefined : undefined;
}

function getTimelineNodes(turn: TraceTurn | null): TurnTimelineNode[] {
  if (!turn) return [];
  return turn.nodes
    .map((node) => node.turnTimeline)
    .filter((node): node is TurnTimelineNode => Boolean(node));
}

function lastToolCall(turn: TraceTurn | null) {
  if (!turn) return null;
  for (let index = turn.nodes.length - 1; index >= 0; index--) {
    const toolCall = turn.nodes[index]?.toolCall;
    if (toolCall) return toolCall;
  }
  return null;
}

/** 宿主转交后台的那一步没有开始事件，实时页面里 _streaming 一直为真；结果到了就算结束。 */
function isUnfinishedCall(call: NonNullable<TraceNode['toolCall']>): boolean {
  return call.result === undefined || (call._streaming === true && call.metadata?.code !== 'HANDED_OFF_TO_BACKGROUND');
}

function statusFromInput(args: BuildRunWorkbenchModelInput, turn: TraceTurn | null): RunUiStatus {
  if (args.pendingApprovalId) return 'waiting_approval';
  if (args.sessionStatus === 'cancelling') return 'cancelled';
  if (args.sessionStatus === 'cancelled') return 'cancelled';
  if (args.sessionStatus === 'queued') return 'planning';
  if (args.taskProgress?.phase === 'failed' || args.sessionStatus === 'error') return 'blocked';
  if (turn?.status === 'error') return 'blocked';
  if (turn && hasCancelledRunMarker(turn)) return 'cancelled';

  const timelines = getTimelineNodes(turn);
  if (timelines.some((timeline) => timeline.tone === 'error')) return 'blocked';
  // 还在写的工具保持 using_tools，哪怕回合对象已经标成 completed。
  // 前台「还没写完的成功」不能把更早的失败收成终态词（terminalWord.recovery）。
  // 脱离后台拒绝后结果对不上、秒表不停，改由表头看 runtime 已 idle 来停，不改这里。
  if (args.taskProgress?.phase === 'tool_pending' || args.taskProgress?.phase === 'tool_running') {
    return 'using_tools';
  }

  const toolCall = lastToolCall(turn);
  if (toolCall && isUnfinishedCall(toolCall)) return 'using_tools';
  if (turn?.status === 'streaming' || args.sessionStatus === 'running') return 'running';
  if (args.taskProgress?.phase === 'completed' || turn?.status === 'completed') return 'completed';
  // A missing turn also occurs between Send and the first stream event.
  // Empty sessions stay empty because the overview requires a turnId.
  return 'planning';
}

const TASK_PHASE_WORDS = new Set(['thinking', 'tool_pending', 'tool_running', 'generating', 'completed', 'failed']);

/** 工具阶段的 step 若带着工具 id 或阶段枚举词，换成人话进行时；其余阶段与已是人话的 step 原样返回。 */
function humanTaskStep(progress: TaskProgressData | null | undefined, language: 'zh' | 'en'): string | undefined {
  if (!progress) return undefined;
  const step = progress.step?.trim();
  const tool = progress.tool?.trim();
  if (progress.phase !== 'tool_pending' && progress.phase !== 'tool_running') return step || undefined;
  if (!step) return tool ? toolProgressLabel(tool, language) : undefined;
  const mentionsTool = Boolean(tool) && mentionsRawToolName(step, tool as string);
  if (mentionsTool || TASK_PHASE_WORDS.has(step)) return toolProgressLabel(tool, language);
  return step;
}

function phaseFromStatus(status: RunUiStatus, taskProgress: TaskProgressData | null | undefined, language: Language): string {
  const humanStep = humanTaskStep(taskProgress, language);
  if (humanStep) return humanStep;
  if (taskProgress?.tool?.trim()) return toolProgressLabel(taskProgress.tool, language);
  if (status === 'waiting_approval') return WAITING_ON_USER_LABELS[language].approval;
  return RUN_WORKBENCH_COPY[language].phase[status];
}

/**
 * run / tool / decision 三条轨的阻塞原因来自 raw 工具输出（stack trace、API 响应体），
 * 直接渲染就是把机器噪音怼给非程序员协作者看。统一过任务轨那套语义化清洗层：
 * 认得出的人话留下，认不出的置空由 UI 用类别文案兜底。
 */
function describeBlocked(raw: string | undefined): {
  blockedReason?: string;
  blockedReasonCategory?: TaskBlockedCategory;
} {
  if (!raw?.trim()) return {};
  const described = describeTaskBlockedReason(raw);
  return {
    blockedReason: described.reason || undefined,
    blockedReasonCategory: described.category,
  };
}

function firstBlockedReason(turn: TraceTurn | null): string | undefined {
  for (const timeline of getTimelineNodes(turn)) {
    if (timeline.tone === 'error' || timeline.tone === 'warning') {
      const blocked = timeline.capabilityScope?.blocked?.[0] || timeline.blockedCapabilities?.[0];
      if (blocked) return blocked.detail || blocked.hint || blocked.code;
      const routingWarning = timeline.routingEvidence?.steps.find((step) => step.tone === 'warning' || step.tone === 'error');
      if (routingWarning) return routingWarning.detail || routingWarning.label;
    }
  }
  return undefined;
}

function completionSignal(turn: TraceTurn | null, language: Language): string | undefined {
  const copy = RUN_WORKBENCH_COPY[language];
  const artifactCount = getTimelineNodes(turn)
    .find((timeline) => timeline.kind === 'artifact_ownership')
    ?.artifactOwnership?.filter((item) => !isReadOnlyArtifactOwnershipItem(item)).length ?? 0;
  if (artifactCount > 0) return copy.artifactCount(artifactCount);
  if (turn?.status === 'completed') return copy.finalReplyReady;
  return undefined;
}

/** 本轮（最近一条用户消息之后）已收尾的工具步骤，按调用顺序。 */
function finishedToolSteps(turn: TraceTurn | null) {
  if (!turn) return [];
  return latestUserTurnItems(turn.nodes, (item) => item.type === 'user').flatMap((node) => {
    const call = node.toolCall;
    if (!call || isUnfinishedCall(call)) return [];
    const metadata = call.metadata;
    return [{
      id: call.id,
      name: call.name,
      arguments: call.args,
      success: call.success,
      deniedByUser: isUserDeniedStep(metadata),
      ...(metadata?.skipped === true ? { skipped: true } : {}),
      ...(metadata?.executed === true ? { executed: true } : {}),
      ...(metadata?.code === 'HANDED_OFF_TO_BACKGROUND' && typeof metadata.handoffTaskToolCallId === 'string'
        ? { handoffTaskToolCallId: metadata.handoffTaskToolCallId } : {}),
    }];
  });
}

export function buildRunUiState(args: BuildRunWorkbenchModelInput): RunUiState {
  const turn = latestTurn(args.projection);
  const toolCall = lastToolCall(turn);
  const status = statusFromInput(args, turn);
  const runId = turn?.turnId ?? args.sessionId ?? null;
  const steps = finishedToolSteps(turn);
  // 账本是全部会话的任务；toolCallId 只在会话内去重，跨会话对上的不算本轮的。
  const sessionBackgroundTasks = args.backgroundTasks?.filter((task) => (
    task.sessionId === undefined || task.sessionId === args.sessionId
  ));
  const delegatedTerminal = resolveDelegatedTerminalKey(steps, sessionBackgroundTasks);
  const delegatedPending = hasPendingDelegatedTask(steps, sessionBackgroundTasks);

  const language: Language = args.language ?? defaultLanguage;
  return {
    identity: {
      sessionId: args.sessionId,
      turnId: turn?.turnId ?? null,
      runId,
      streamRunId: turn?.status === 'streaming' ? `${runId}:stream` : null,
      status,
    },
    title: userInstructionTitle(turn),
    status,
    phase: phaseFromStatus(status, args.taskProgress, language),
    activeToolName: toolCall?.name,
    waitingApprovalId: args.pendingApprovalId || undefined,
    ...describeBlocked(firstBlockedReason(turn)),
    completionSignal: completionSignal(turn, language),
    ...(status === 'cancelled' && turn ? { terminalReason: turn.nodes.some((node) => node.metadata?.workbench?.runCancellation?.reason === 'client_disconnect') ? 'client_disconnect' as const : isIdleReapedRun(turn) ? 'idle_reaped' as const : undefined } : {}),
    toolStepOutcome: classifyToolSteps(steps, args.backgroundTasks),
    delegatedPending,
    ...(delegatedTerminal ? { delegatedTerminal } : {}),
    startedAt: turn?.startTime,
    endedAt: turn?.endTime,
  };
}

export function buildLoopDecisionViews(
  projection: TraceProjection,
  language: Language = defaultLanguage,
): LoopDecisionView[] {
  const turn = latestTurn(projection);
  if (!turn) return [];
  const copy = RUN_WORKBENCH_COPY[language].decision;
  const runId = turn.turnId;
  const decisions: LoopDecisionView[] = [];

  for (const timeline of getTimelineNodes(turn)) {
    if (timeline.kind === 'capability_scope' && timeline.capabilityScope) {
      const scope = timeline.capabilityScope;
      decisions.push({
        runId,
        step: decisions.length + 1,
        action: copy.capabilityScope,
        reason: copy.capabilityScopeReason(scope.selected.length, scope.allowed.length, scope.invoked.length),
        expectedNextAction: scope.blocked.length > 0 ? copy.resolveBlockedCapabilities : copy.continueAllowedCapabilities,
        blockedReason: scope.blocked[0]?.detail,
      });
    }

    if (timeline.kind === 'routing_evidence' && timeline.routingEvidence) {
      const lastStep = timeline.routingEvidence.steps[timeline.routingEvidence.steps.length - 1];
      decisions.push({
        runId,
        step: decisions.length + 1,
        action: copy.routing,
        reason: timeline.routingEvidence.summary,
        expectedNextAction: lastStep?.label,
        blockedReason: lastStep?.tone === 'error' || lastStep?.tone === 'warning'
          ? lastStep.detail || lastStep.label
          : undefined,
      });
    }

    if (timeline.kind === 'artifact_ownership' && timeline.artifactOwnership?.length) {
      decisions.push({
        runId,
        step: decisions.length + 1,
        action: copy.artifactOwnership,
        reason: copy.artifactOwnershipReason(timeline.artifactOwnership.length),
        expectedNextAction: copy.waitUserReviewOrIterate,
      });
    }
  }

  for (const node of turn.nodes) {
    if (node.type !== 'tool_call' || !node.toolCall) continue;
    const result = node.toolCall.result;
    decisions.push({
      runId,
      step: decisions.length + 1,
      action: result === undefined || node.toolCall._streaming ? copy.toolRunning : copy.toolCompleted,
      reason: usableToolDescription(node.toolCall) || copy.toolStepFallback,
      expectedNextAction: result === undefined ? copy.waitToolResult : copy.summarizeToolOutput,
      ...describeBlocked(node.toolCall.success === false ? node.toolCall.userMessage ?? node.toolCall.result : undefined),
    });
  }

  return decisions.slice(-8);
}

export function buildToolCapabilityViews(projection: TraceProjection): ToolCapabilityView[] {
  const turn = latestTurn(projection);
  if (!turn) return [];
  const byId = new Map<string, ToolCapabilityView>();

  for (const timeline of getTimelineNodes(turn)) {
    const scope = timeline.capabilityScope;
    if (!scope) continue;
    for (const item of scope.selected) {
      const blocked = scope.blocked.find((reason) => reason.kind === item.kind && reason.id === item.id);
      byId.set(`${item.kind}:${item.id}`, {
        id: item.id,
        label: item.label,
        source: item.kind,
        callable: !blocked,
        permissionLevel: 'unknown',
        blockedReason: blocked?.detail,
        activatedForTurn: true,
      });
    }
  }

  for (const node of turn.nodes) {
    if (node.type !== 'tool_call' || !node.toolCall) continue;
    const id = `tool:${node.toolCall.name}`;
    const resultFailed = node.toolCall.success === false;
    byId.set(id, {
      id,
      label: node.toolCall.name,
      source: getToolCapabilitySource(node.toolCall.name),
      callable: !resultFailed,
      permissionLevel: 'unknown',
      ...(resultFailed && isUserDeniedStep(node.toolCall.metadata)
        ? { deniedByUser: true }
        : describeBlocked(resultFailed ? node.toolCall.userMessage ?? node.toolCall.result : undefined)),
      activatedForTurn: true,
    });
  }

  return Array.from(byId.values()).slice(-12);
}

/** Session overview aggregation: keep the latest view of every tool/capability across all runs. */
export function buildSessionToolCapabilityViews(projection: TraceProjection): ToolCapabilityView[] {
  const byId = new Map<string, ToolCapabilityView>();
  for (const turn of projection.turns) {
    const turnProjection = { ...projection, turns: [turn] };
    for (const view of buildToolCapabilityViews(turnProjection)) {
      byId.delete(view.id);
      byId.set(view.id, view);
    }
  }
  return Array.from(byId.values());
}

type TraceToolCall = NonNullable<TraceTurn['nodes'][number]['toolCall']>;
type MemoryAction = MemoryActivityEvent['action'];

function stringValue(record: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function numberValue(record: Record<string, unknown> | undefined, keys: string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function booleanValue(record: Record<string, unknown> | undefined, keys: string[]): boolean | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'boolean') return value;
  }
  return undefined;
}

function lastPathSegment(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.split(/[\\/]/).filter(Boolean).pop() || value;
}

function memoryFilenameFromToolCall(toolCall: TraceToolCall): string | undefined {
  const filename = stringValue(toolCall.args, ['filename'])
    || stringValue(toolCall.metadata, ['filename']);
  const pathLike = filename
    || stringValue(toolCall.args, ['path', 'file_path'])
    || stringValue(toolCall.metadata, ['path', 'filePath']);
  const segment = lastPathSegment(pathLike);
  return segment?.toLowerCase().endsWith('.md') ? segment : undefined;
}

function actionFromText(value: string | undefined): MemoryAction | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  if (lower.includes('delete') || lower.includes('forget') || lower.includes('remove')) return 'deleted';
  if (lower.includes('update') || lower.includes('edit') || lower.includes('overwrite')) return 'updated';
  if (lower.includes('write') || lower.includes('store') || lower.includes('add') || lower.includes('create')) return 'created';
  if (lower.includes('read') || lower.includes('search') || lower.includes('recall') || lower.includes('load')) return 'used';
  return null;
}

function isMemoryTool(toolCall: TraceToolCall): boolean {
  // 同 StreamingIndicator：name 契约必填，但畸形节点会带 undefined 进渲染路径。
  const lower = toolCall.name?.toLowerCase() ?? '';
  return lower.includes('memory') || lower.includes('remember') || lower.includes('recall');
}

function memoryActionFromToolCall(toolCall: TraceToolCall): MemoryAction | null {
  if (!isMemoryTool(toolCall)) return null;

  const lowerName = toolCall.name?.toLowerCase() ?? '';
  const explicitAction = stringValue(toolCall.args, ['action', 'operation', 'op']);
  const metadataAction = stringValue(toolCall.metadata, ['action', 'operation', 'op']);
  const action = actionFromText(explicitAction) || actionFromText(metadataAction);

  if (lowerName.includes('memorywrite') || lowerName.includes('memory_write')) {
    if (action === 'deleted') return 'deleted';
    const existed = booleanValue(toolCall.metadata, ['existed', 'alreadyExisted']);
    if (existed === true) return 'updated';
    if (action === 'updated') return 'updated';
    return 'created';
  }

  if (lowerName.includes('memoryread') || lowerName.includes('memory_read')) {
    return 'used';
  }

  if (action) return action;

  const nameAction = actionFromText(toolCall.name);
  if (nameAction) return nameAction;
  return 'used';
}

function summarizeMemoryTitle(toolCall: TraceToolCall): string {
  const title = stringValue(toolCall.args, ['name', 'title', 'filename', 'memoryId', 'id', 'query', 'path', 'file_path'])
    || stringValue(toolCall.metadata, ['name', 'title', 'filename', 'memoryId', 'id', 'path']);
  if (title) return title.slice(0, 80);

  const content = stringValue(toolCall.args, ['description', 'content'])
    || stringValue(toolCall.metadata, ['description', 'summary']);
  if (content) return content.slice(0, 80);

  return 'memory activity';
}

function memoryIdFromToolCall(toolCall: TraceToolCall): string {
  return stringValue(toolCall.args, ['filename', 'memoryId', 'id', 'path', 'file_path'])
    || stringValue(toolCall.metadata, ['filename', 'memoryId', 'id', 'path'])
    || toolCall.id;
}

/** 模型描述里带原始工具名（"Use task_status"）时视为不可用，不外露内部名。 */
function usableToolDescription(toolCall: TraceToolCall): string {
  const text = toolCall.shortDescription?.trim() ?? '';
  return text && !mentionsRawToolName(text, toolCall.name) ? text : '';
}

function memoryReason(toolCall: TraceToolCall, action: MemoryAction, language: Language): string {
  const described = usableToolDescription(toolCall);
  if (described) return described;
  const filename = stringValue(toolCall.args, ['filename'])
    || stringValue(toolCall.metadata, ['filename'])
    || undefined;
  const label = RUN_WORKBENCH_COPY[language].memoryAction[action];
  return filename ? `${label}: ${filename}` : label;
}

export function buildMemoryActivityEvents(
  projection: TraceProjection,
  language: Language = defaultLanguage,
): MemoryActivityEvent[] {
  const turn = latestTurn(projection);
  if (!turn) return [];
  const events: MemoryActivityEvent[] = [];

  for (const node of turn.nodes) {
    if (node.type !== 'tool_call' || !node.toolCall) continue;
    const action = memoryActionFromToolCall(node.toolCall);
    if (!action) continue;
    events.push({
      runId: turn.turnId,
      action,
      memoryId: memoryIdFromToolCall(node.toolCall),
      filename: memoryFilenameFromToolCall(node.toolCall),
      title: summarizeMemoryTitle(node.toolCall),
      reason: memoryReason(node.toolCall, action, language),
      sourceSessionId: stringValue(node.toolCall.args, ['sourceSessionId', 'sourceSession'])
        || stringValue(node.toolCall.metadata, ['sourceSessionId', 'sourceSession']),
      targetPath: stringValue(node.toolCall.args, ['path', 'file_path'])
        || stringValue(node.toolCall.metadata, ['path', 'filePath']),
      confidence: numberValue(node.toolCall.args, ['confidence'])
        ?? numberValue(node.toolCall.metadata, ['confidence']),
    });
  }

  return events.slice(-8);
}

/** Session overview aggregation: memory activity is cumulative across every run in this session. */
export function buildSessionMemoryActivityEvents(
  projection: TraceProjection,
  language: Language = defaultLanguage,
): MemoryActivityEvent[] {
  const byId = new Map<string, MemoryActivityEvent>();
  for (const turn of projection.turns) {
    const turnProjection = { ...projection, turns: [turn] };
    for (const event of buildMemoryActivityEvents(turnProjection, language)) {
      byId.delete(event.memoryId);
      byId.set(event.memoryId, event);
    }
  }
  return Array.from(byId.values());
}

function outputPathFromResult(result?: ToolResult, toolName?: string): string | undefined {
  if (!result) return undefined;
  if (isReadOnlyArtifactTool(toolName)) return undefined;
  if (result.outputPath) return result.outputPath;
  const meta = result.metadata;
  if (!meta) return undefined;
  for (const key of ['filePath', 'imagePath', 'videoPath', 'outputPath', 'pptxPath', 'pdfPath']) {
    const value = meta[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function basename(pathOrUrl?: string): string {
  return lastPathSegment(pathOrUrl) || 'Output';
}

export function buildOutputArtifactViews(projection: TraceProjection): OutputArtifactView[] {
  const turn = latestTurn(projection);
  if (!turn) return [];
  const outputs = new Map<string, OutputArtifactView>();

  for (const timeline of getTimelineNodes(turn)) {
    if (timeline.kind !== 'artifact_ownership') continue;
    for (const item of timeline.artifactOwnership || []) {
      if (isReadOnlyArtifactOwnershipItem(item)) continue;
      const pathOrUrl = item.path || item.url;
      const id = pathOrUrl || `${item.kind}:${item.label}:${item.ownerLabel}`;
      outputs.set(id, {
        id,
        runId: turn.turnId,
        kind: item.kind,
        title: item.label,
        pathOrUrl,
        previewState: pathOrUrl ? 'available' : 'unknown',
        provenance: item.ownerLabel,
      });
    }
  }

  for (const node of turn.nodes) {
    if (node.type !== 'tool_call' || !node.toolCall?.result) continue;
    const pathOrUrl = outputPathFromResult({
      toolCallId: node.toolCall.id,
      success: node.toolCall.success ?? true,
      output: node.toolCall.result,
      outputPath: node.toolCall.outputPath,
      duration: node.toolCall.duration,
      metadata: node.toolCall.metadata,
    }, node.toolCall.name);
    if (!pathOrUrl) continue;
    outputs.set(pathOrUrl, {
      id: pathOrUrl,
      runId: turn.turnId,
      kind: 'file',
      title: basename(pathOrUrl),
      pathOrUrl,
      previewState: 'available',
      provenance: node.toolCall.name,
    });
  }

  return Array.from(outputs.values()).slice(-10);
}

function todoStatus(status: TodoItem['status']): TaskRecord['steps'][number]['status'] {
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  return 'pending';
}

function sessionTaskPersistentStatus(status: SessionTask['status']): TaskRecord['steps'][number]['status'] {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed') return 'blocked';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'blocked') return 'blocked';
  if (status === 'needs_decision') return 'needs_decision';
  if (status === 'user_action') return 'user_action';
  return 'pending';
}

function isSessionTaskClosed(task: SessionTask | undefined): boolean {
  return Boolean(task && isClosedTaskStatus(task.status));
}

function addDependency(
  incomingByTask: Map<string, Set<string>>,
  outgoingByTask: Map<string, Set<string>>,
  blockerId: string,
  blockedId: string,
): void {
  if (blockerId === blockedId) return;
  if (!incomingByTask.has(blockedId)) incomingByTask.set(blockedId, new Set());
  if (!outgoingByTask.has(blockerId)) outgoingByTask.set(blockerId, new Set());
  incomingByTask.get(blockedId)!.add(blockerId);
  outgoingByTask.get(blockerId)!.add(blockedId);
}

function buildSessionTaskDependencyMaps(tasks: SessionTask[]): {
  incomingByTask: Map<string, Set<string>>;
  outgoingByTask: Map<string, Set<string>>;
} {
  const incomingByTask = new Map<string, Set<string>>();
  const outgoingByTask = new Map<string, Set<string>>();

  for (const task of tasks) {
    incomingByTask.set(task.id, new Set());
    outgoingByTask.set(task.id, new Set());
  }

  for (const task of tasks) {
    for (const blockerId of task.blockedBy ?? []) {
      addDependency(incomingByTask, outgoingByTask, blockerId, task.id);
    }
    for (const blockedId of task.blocks ?? []) {
      addDependency(incomingByTask, outgoingByTask, task.id, blockedId);
    }
  }

  return { incomingByTask, outgoingByTask };
}

function taskIdsToTitles(taskIds: string[], tasksById: Map<string, SessionTask>): string[] {
  return taskIds.map((taskId) => {
    const task = tasksById.get(taskId);
    return task ? taskDisplayTitle(task) : taskId;
  });
}

function getBlockingTaskIds(
  task: SessionTask,
  tasksById: Map<string, SessionTask>,
  incomingByTask: Map<string, Set<string>>,
): string[] {
  if (task.status === 'completed' || task.status === 'cancelled') {
    return [];
  }
  return Array.from(incomingByTask.get(task.id) ?? []).filter((taskId) => {
    const blockingTask = tasksById.get(taskId);
    return blockingTask ? !isSessionTaskClosed(blockingTask) : true;
  });
}

function getBlockedTaskIds(
  task: SessionTask,
  tasksById: Map<string, SessionTask>,
  outgoingByTask: Map<string, Set<string>>,
): string[] {
  if (task.status === 'completed' || task.status === 'cancelled') {
    return [];
  }
  return Array.from(outgoingByTask.get(task.id) ?? []).filter((taskId) => {
    const blockedTask = tasksById.get(taskId);
    return blockedTask ? !isSessionTaskClosed(blockedTask) : true;
  });
}

function taskDisplayTitle(task: SessionTask): string {
  if (task.status === 'in_progress' && task.activeForm?.trim()) {
    return task.activeForm.trim();
  }
  return task.subject.trim() || task.description.trim() || task.id;
}

function buildSessionTaskRecordFromSessionTasks(args: {
  sessionId: string | null;
  runId: string | null;
  sessionTasks: SessionTask[];
  taskProgress?: TaskProgressData | null;
  language?: 'zh' | 'en';
}): TaskRecord | null {
  const tasks = args.sessionTasks.filter((task) => task.subject?.trim() || task.description?.trim());
  if (tasks.length === 0) return null;

  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const { incomingByTask, outgoingByTask } = buildSessionTaskDependencyMaps(tasks);
  const blockedIdsByTask = new Map<string, string[]>();
  const blocksIdsByTask = new Map<string, string[]>();
  for (const task of tasks) {
    blockedIdsByTask.set(task.id, getBlockingTaskIds(task, tasksById, incomingByTask));
    blocksIdsByTask.set(task.id, getBlockedTaskIds(task, tasksById, outgoingByTask));
  }

  const steps = tasks.map((task) => {
    const blockedByIds = blockedIdsByTask.get(task.id) ?? [];
    const blocksIds = blocksIdsByTask.get(task.id) ?? [];
    const blockedByTitles = taskIdsToTitles(blockedByIds, tasksById);
    const blockedTaskTitles = taskIdsToTitles(blocksIds, tasksById);
    return {
      title: taskDisplayTitle(task),
      status: blockedByIds.length > 0 ? 'blocked' as const : sessionTaskPersistentStatus(task.status),
      blockedByTitles: blockedByTitles.length > 0 ? blockedByTitles : undefined,
      blockedTaskTitles: blockedTaskTitles.length > 0 ? blockedTaskTitles : undefined,
      ...(statusRequiresWaitReason(task.status)
        ? {
            blockedReason: task.blockedReason || undefined,
            blockedReasonCategory: task.blockedReasonCategory,
          }
        : {}),
    };
  });

  const nonCancelledTasks = tasks.filter((task) => task.status !== 'cancelled');
  const allActionableCompleted = nonCancelledTasks.length > 0
    && nonCancelledTasks.every((task) => task.status === 'completed');
  const allCancelled = tasks.every((task) => task.status === 'cancelled');
  const hasBlocked = steps.some((step) => step.status === 'blocked');
  const hasNeedsDecision = tasks.some((task) => task.status === 'needs_decision');
  const hasUserAction = tasks.some((task) => task.status === 'user_action');
  const hasInProgress = tasks.some((task) => task.status === 'in_progress');
  const actionablePendingTask = tasks.find((task) => (
    task.status === 'pending'
    && (blockedIdsByTask.get(task.id) ?? []).length === 0
  ));
  const activeTask = tasks.find((task) => task.status === 'in_progress')
    ?? tasks.find((task) => task.status === 'needs_decision')
    ?? tasks.find((task) => task.status === 'user_action')
    ?? actionablePendingTask
    ?? tasks.find((task) => task.status === 'pending')
    ?? tasks[0];

  let status: TaskRecord['status'] = 'pending';
  if (allActionableCompleted) {
    status = 'completed';
  } else if (allCancelled) {
    status = 'cancelled';
  } else if (hasInProgress) {
    status = 'in_progress';
  } else if (hasNeedsDecision) {
    status = 'needs_decision';
  } else if (hasUserAction) {
    status = 'user_action';
  } else if (actionablePendingTask) {
    status = 'pending';
  } else if (hasBlocked) {
    status = 'blocked';
  }

  return {
    id: `${args.sessionId || 'session'}:session-tasks`,
    scope: 'session',
    title: taskDisplayTitle(activeTask),
    status,
    steps,
    ownerRunId: args.runId,
    sourceThreadId: args.sessionId,
    resumeHint: taskProgressHint(args.taskProgress, args.language ?? defaultLanguage),
  };
}

function taskProgressHint(progress: TaskProgressData | null | undefined, language: 'zh' | 'en'): string | undefined {
  if (!progress) return undefined;
  const details: string[] = [];
  if (progress.toolTotal && progress.toolTotal > 1) {
    const index = Math.min((progress.toolIndex ?? 0) + 1, progress.toolTotal);
    details.push(RUN_WORKBENCH_COPY[language].progressActionOf(index, progress.toolTotal));
  }
  const step = humanTaskStep(progress, language);
  if (step) details.unshift(step);
  return details.length > 0 ? details.join(' · ') : undefined;
}

export function buildSessionTaskRecord(args: {
  sessionId: string | null;
  runId: string | null;
  runStatus?: RunUiStatus;
  sessionTasks?: SessionTask[];
  todos?: TodoItem[];
  taskProgress?: TaskProgressData | null;
  language?: 'zh' | 'en';
}): TaskRecord | null {
  if (args.sessionTasks && args.sessionTasks.length > 0) {
    return buildSessionTaskRecordFromSessionTasks({
      sessionId: args.sessionId,
      runId: args.runId,
      sessionTasks: args.sessionTasks,
      taskProgress: args.taskProgress,
      language: args.language,
    });
  }

  const todos = args.todos || [];
  const completed = todos.filter((todo) => todo.status === 'completed').length;
  const allTodosCompleted = todos.length > 0 && completed === todos.length;
  const runIsQuietFinished = args.runStatus === 'completed' || args.runStatus === 'cancelled';
  const hasLiveTaskProgress = Boolean(args.taskProgress && args.taskProgress.phase !== 'completed');
  const shouldPreserveCompletedTodos = args.runStatus === 'completed' && allTodosCompleted;
  if (runIsQuietFinished && !hasLiveTaskProgress && !shouldPreserveCompletedTodos) return null;

  // C2（2026-08-05）：没有结构化 todos 时不再拿 taskProgress.step 伪造一条 Todo。
  // 那个 step 的兜底串来自 toolExecutionEngine 的 `执行 ${toolCall.name}`，于是
  // 概览 Todo 长期显示「执行 bash」这种工具流水——工具执行只进任务行指针
  // （OverviewRunHeader），不进 Todo。运行中的零反馈由 TaskDashboardSummary 的
  // active-run-placeholder 兜，不需要伪造条目。
  if (todos.length === 0) return null;
  const active = todos.find((todo) => todo.status === 'in_progress') || todos.find((todo) => todo.status !== 'completed');
  const objective = todos.find((todo) => /^(?:(?:明确)?任务目标[:：]|Goal:)/.test(todo.content.trim()));

  return {
    id: `${args.sessionId || 'session'}:todos`,
    scope: 'session',
    title: objective?.content || active?.activeForm || active?.content || `${completed}/${todos.length} tasks`,
    status: completed === todos.length ? 'completed' : active?.status === 'in_progress' ? 'in_progress' : 'pending',
    steps: todos.map((todo) => ({
      title: todo.activeForm || todo.content,
      status: todoStatus(todo.status),
    })),
    ownerRunId: args.runId,
    sourceThreadId: args.sessionId,
    resumeHint: taskProgressHint(args.taskProgress, args.language ?? defaultLanguage),
  };
}
