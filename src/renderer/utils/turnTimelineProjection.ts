import type { TraceNode, TraceProjection, TraceTurn } from '@shared/contract/trace';
import type { SwarmLaunchRequest } from '@shared/contract/swarm';
import type { ToolCall } from '@shared/contract/tool';
import type {
  TurnHookActivity,
  TurnSkillActivity,
  TurnSkillActivityAction,
  TurnTimelineNode,
  TurnRoutingEvidence,
} from '@shared/contract/turnTimeline';
import { extractSkillIdFromToolCall } from '@shared/contract/workbenchTools';
import {
  snapshotFromWorkbenchMetadata,
} from '@shared/contract/turnTimeline';
import type { WorkbenchCapabilities } from '../hooks/useWorkbenchCapabilities';
import type { HookActivityEvent, HookRunningEvent, RoutingEvidenceEvent } from '../stores/turnExecutionStore';
import type { SwarmTimelineEvent } from '../stores/swarmStore';
import { defaultLanguage, type Language } from '../i18n';
import type { Translations } from '../i18n/zh';
import { getHookEventLabel } from '../i18n/hookEventLabels';
import { interpolate, interpolatePlural } from '../i18n/interpolate';
import { TURN_TIMELINE_COPY } from '../i18n/runWorkbenchCopy';
import { buildArtifactOwnershipItems } from './artifactOwnership';
import { buildWorkbenchCapabilityScope } from './workbenchScopeInspector';

interface ProjectionArgs {
  projection: TraceProjection;
  capabilities: WorkbenchCapabilities;
  launchRequests: SwarmLaunchRequest[];
  swarmEvents: SwarmTimelineEvent[];
  routingEvents: RoutingEvidenceEvent[];
  hookEvents?: HookActivityEvent[];
  /** 当前会话正在执行的 hook 批次（hook_started 未配对 hook_trigger）。 */
  hookRunning?: HookRunningEvent | null;
  /** 会话工作目录：只用于产物去重键的词法对齐，不参与任何展示路径。 */
  workingDirectory?: string | null;
  /** Hooks 折叠行摘要的文案（按界面语言传入；投影函数自己不带任何语言的字面量）。 */
  hookCopy: HookSummaryCopy;
  /** 界面语言（缺省回退中文，保持存量调用与测试一致）。 */
  language?: Language;
}

type HookSummaryCopy = Pick<
  Translations['turnHooks'],
  'blockedCount' | 'errored' | 'timedOut' | 'momentCount' | 'hookCount' | 'eventLabels' | 'otherEvent'
>;

interface TurnWindow {
  start: number;
  end: number;
}

function getTurnWindow(turns: TraceTurn[], index: number): TurnWindow {
  return {
    start: turns[index]?.startTime ?? 0,
    end: turns[index + 1]?.startTime ?? Number.POSITIVE_INFINITY,
  };
}

function isWithinWindow(timestamp: number | undefined, window: TurnWindow): boolean {
  if (timestamp === undefined) {
    return false;
  }

  return timestamp >= window.start && timestamp < window.end;
}

function hasRuntimeTurnId(turn: TraceTurn, runtimeTurnId: string): boolean {
  if (turn.turnId === runtimeTurnId) {
    return true;
  }
  return turn.nodes.some((node) => (
    node.metadata?.correlation?.turnId === runtimeTurnId
    || node.id === runtimeTurnId
    || node.id.startsWith(`${runtimeTurnId}-`)
  ));
}

function getTurnEventWindow(turn: TraceTurn, window: TurnWindow): TurnWindow {
  const userTimestamp = turn.nodes.find((node) => node.type === 'user')?.timestamp;
  const boundedEnd = turn.status !== 'streaming' && typeof turn.endTime === 'number'
    ? Math.min(window.end, turn.endTime + 1)
    : window.end;
  return {
    start: Math.min(window.start, userTimestamp ?? window.start),
    end: boundedEnd,
  };
}

const TERMINAL_HOOK_EVENTS = new Set(['Stop', 'SessionEnd']);
const STARTUP_HOOK_EVENTS = new Set(['UserPromptSubmit', 'SessionStart']);

function isNonBlockingTimeoutOnlyEvent(event: HookActivityEvent): boolean {
  const errorCount = event.errorCount ?? 0;
  if (event.action === 'block' || errorCount <= 0) return false;
  const failures = event.failures ?? [];
  return failures.length >= errorCount && failures.every((failure) => failure.kind === 'timeout');
}

function buildHookActivity(
  turn: TraceTurn,
  window: TurnWindow,
  hookEvents: HookActivityEvent[] = [],
  hookRunning: HookRunningEvent | null | undefined,
  copy: HookSummaryCopy,
): TurnHookActivity | undefined {
  const eventWindow = getTurnEventWindow(turn, window);
  const candidateEvents = hookEvents
    .filter((event) => {
      if (event.hookCount <= 0) return false;
      if (event.turnId) return hasRuntimeTurnId(turn, event.turnId);
      return isWithinWindow(event.timestamp, eventWindow);
    })
    .sort((left, right) => left.timestamp - right.timestamp);

  // Prevent untagged startup hooks from a subsequent or delegated background run
  // from leaking into a turn that has already reached a terminal Stop/SessionEnd hook.
  const firstTerminalTimestamp = candidateEvents.find((event) => TERMINAL_HOOK_EVENTS.has(event.event))?.timestamp;
  const relevantEvents = firstTerminalTimestamp === undefined
    ? candidateEvents
    : candidateEvents.filter((event) => (
      Boolean(event.turnId)
      || !STARTUP_HOOK_EVENTS.has(event.event)
      || event.timestamp <= firstTerminalTimestamp
    ));

  // 在跑的批次归属判断与落账事件同一套口径：优先 turnId，退回时间窗。
  const running = hookRunning && (
    hookRunning.turnId
      ? hasRuntimeTurnId(turn, hookRunning.turnId)
      : isWithinWindow(hookRunning.timestamp, eventWindow)
        && (
          firstTerminalTimestamp === undefined
          || !STARTUP_HOOK_EVENTS.has(hookRunning.event)
          || hookRunning.timestamp <= firstTerminalTimestamp
        )
  )
    ? { event: hookRunning.event, ...(hookRunning.names?.length ? { names: hookRunning.names } : {}) }
    : undefined;

  if (relevantEvents.length === 0) {
    return running ? { summary: '', items: [], running } : undefined;
  }

  const totalHooks = relevantEvents.reduce((sum, event) => sum + event.hookCount, 0);
  const blockedCount = relevantEvents.filter((event) => event.action === 'block').length;
  const erroredEvents = relevantEvents.filter((event) => (event.errorCount || 0) > 0);
  const errorCount = erroredEvents.reduce((sum, event) => sum + (event.errorCount || 0), 0);
  const timeoutOnlyErrors = errorCount > 0 && erroredEvents.every(isNonBlockingTimeoutOnlyEvent);
  const events = Array.from(new Set(relevantEvents.map((event) => event.event)));
  const head = events.length === 1
    ? getHookEventLabel(copy, events[0])
    : interpolatePlural(copy.momentCount, events.length);
  const tail = interpolatePlural(copy.hookCount, totalHooks);
  const alert = blockedCount > 0
    ? `${interpolate(copy.blockedCount, { count: blockedCount })} · `
    : errorCount > 0
      ? `${interpolate(timeoutOnlyErrors ? copy.timedOut : copy.errored, { count: errorCount })} · `
      : '';

  return {
    summary: `${alert}${head} · ${tail}`,
    items: relevantEvents.map((event) => ({
      timestamp: event.timestamp,
      event: event.event,
      action: event.action,
      hookCount: event.hookCount,
      durationMs: event.durationMs,
      sources: event.sources,
      hookType: event.hookType,
      ...(event.names?.length ? { names: event.names } : {}),
      ...(event.modified ? { modified: true } : {}),
      ...(event.failures?.length ? { failures: event.failures } : {}),
      ...(event.errorCount ? { errorCount: event.errorCount } : {}),
      ...(event.reason ? { reason: event.reason } : {}),
      ...(event.toolName ? { toolName: event.toolName } : {}),
      ...(event.matcher ? { matcher: event.matcher } : {}),
    })),
    ...(running ? { running } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function extractSkillNameFromStatusContent(content: string): string | undefined {
  const nameMatch = content.match(/<command-name>(.+?)<\/command-name>/);
  return nameMatch?.[1]?.trim() || undefined;
}

function getSkillLabel(skillId: string, capabilities: WorkbenchCapabilities): string {
  return capabilities.skills.find((skill) => skill.id === skillId)?.label || skillId;
}

function skillActivityActionRank(action: TurnSkillActivityAction): number {
  switch (action) {
    case 'selected':
      return 0;
    case 'triggered':
      return 1;
    case 'written':
      return 2;
    default:
      return 3;
  }
}

function addSkillActivityItem(
  items: TurnSkillActivity['items'],
  item: TurnSkillActivity['items'][number],
): void {
  const existingIndex = items.findIndex((existing) =>
    existing.action === item.action && existing.skillId === item.skillId
  );
  if (existingIndex < 0) {
    items.push(item);
    return;
  }

  const existing = items[existingIndex];
  items[existingIndex] = {
    ...existing,
    timestamp: Math.min(existing.timestamp, item.timestamp),
    detail: existing.detail || item.detail,
    source: existing.source || item.source,
  };
}

function buildSkillActivity(
  turn: TraceTurn,
  capabilities: WorkbenchCapabilities,
  language: Language,
): TurnSkillActivity | undefined {
  const copy = TURN_TIMELINE_COPY[language];
  // 「挂载」项不展示（2026-07-29 产品反馈）：用户挂载的 skill 由模型在回答里自然说明，
  // 卡片只保留模型真实触发/写入 skill 的记录。
  const items: TurnSkillActivity['items'] = [];

  for (const node of turn.nodes) {
    if (node.subtype === 'skill_status') {
      const skillId = node.metadata?.skill?.skillName || extractSkillNameFromStatusContent(node.content);
      if (skillId) {
        addSkillActivityItem(items, {
          timestamp: node.timestamp,
          skillId,
          label: getSkillLabel(skillId, capabilities),
          action: 'triggered',
          detail: copy.skillStatusDetail,
        });
      }
      continue;
    }

    if (node.type !== 'tool_call' || !node.toolCall) {
      continue;
    }

    const metadata = asRecord(node.toolCall.metadata);
    const metadataSkillId =
      typeof metadata?.skillName === 'string' ? metadata.skillName :
        typeof metadata?.command === 'string' ? metadata.command :
          undefined;
    const skillId = metadataSkillId || extractSkillIdFromToolCall({
      name: node.toolCall.name,
      arguments: node.toolCall.args,
    });

    if (!skillId) {
      continue;
    }

    const source = typeof metadata?.source === 'string' ? metadata.source : undefined;
    const executionContext = typeof metadata?.executionContext === 'string'
      ? metadata.executionContext
      : undefined;

    addSkillActivityItem(items, {
      timestamp: node.timestamp,
      skillId,
      label: getSkillLabel(skillId, capabilities),
      action: 'triggered',
      detail: executionContext ? `${executionContext} skill tool` : 'skill tool',
      source,
    });

    const skillResult = asRecord(metadata?.skillResult);
    const newMessages = Array.isArray(skillResult?.newMessages) ? skillResult.newMessages : [];
    const wroteInstructions = newMessages.some((message) => (
      Boolean(asRecord(message)?.isMeta)
    ));

    if (wroteInstructions) {
      addSkillActivityItem(items, {
        timestamp: node.timestamp,
        skillId,
        label: getSkillLabel(skillId, capabilities),
        action: 'written',
        detail: copy.skillWrittenDetail,
        source,
      });
    }
  }

  if (items.length === 0) {
    return undefined;
  }

  const orderedItems = items.sort((left, right) =>
    left.timestamp - right.timestamp || skillActivityActionRank(left.action) - skillActivityActionRank(right.action)
  );
  const selectedCount = orderedItems.filter((item) => item.action === 'selected').length;
  const triggeredCount = orderedItems.filter((item) => item.action === 'triggered').length;
  const writtenCount = orderedItems.filter((item) => item.action === 'written').length;
  const namesOf = (action: TurnSkillActivityAction) =>
    orderedItems.filter((item) => item.action === action).map((item) => item.label);
  // 纯文字描述（「挂载了 xxx skill」），不堆 挂载/触发/写入 这类技术计数
  const summaryParts = [
    triggeredCount > 0 ? copy.skillTriggered(namesOf('triggered').join(copy.listSep)) : '',
    writtenCount > 0 ? copy.skillWritten(namesOf('written').join(copy.listSep)) : '',
    selectedCount > 0 ? copy.skillSelected(namesOf('selected').join(copy.listSep)) : '',
  ].filter(Boolean);

  return {
    summary: `Skill ${summaryParts.join(copy.clauseSep)}`,
    items: orderedItems,
  };
}

function buildTurnTimelineTraceNode(turnTimeline: TurnTimelineNode): TraceNode {
  return {
    id: turnTimeline.id,
    type: 'turn_timeline',
    content: '',
    timestamp: turnTimeline.timestamp,
    turnTimeline,
  };
}

function extractTurnToolCalls(turn: TraceTurn): ToolCall[] {
  return turn.nodes.flatMap((node) => {
    if (node.type !== 'tool_call' || !node.toolCall) {
      return [];
    }

    return [{
      id: node.toolCall.id,
      name: node.toolCall.name,
      arguments: node.toolCall.args,
    }];
  });
}

function buildDirectRoutingEvidence(
  turn: TraceTurn,
  window: TurnWindow,
  routingEvents: RoutingEvidenceEvent[],
  language: Language,
): TurnRoutingEvidence | undefined {
  const copy = TURN_TIMELINE_COPY[language];
  const userNode = turn.nodes.find((node) => node.type === 'user');
  const metadata = userNode?.metadata?.workbench;
  if (metadata?.routingMode !== 'direct') {
    return undefined;
  }

  const event = routingEvents
    .filter((entry) => entry.kind === 'direct')
    .find((entry) => entry.turnMessageId === userNode?.id)
    || routingEvents
      .filter((entry) => entry.kind === 'direct' && isWithinWindow(entry.timestamp, window))
      .slice(-1)[0];

  const deliveredTargetIds = event?.kind === 'direct'
    ? event.deliveredTargetIds
    : metadata.directRoutingDelivery?.deliveredTargetIds
      || (metadata.routingMode === 'direct' ? [] : metadata.targetAgentIds || []);
  const deliveredNames = event?.kind === 'direct'
    ? (event.targetAgentNames.length > 0 ? event.targetAgentNames : event.targetAgentIds)
    : metadata.directRoutingDelivery?.deliveredTargetNames?.length
      ? metadata.directRoutingDelivery.deliveredTargetNames
      : metadata.targetAgentNames?.length
        ? metadata.targetAgentNames
        : deliveredTargetIds;
  const missingTargetIds = event?.kind === 'direct'
    ? event.missingTargetIds
    : metadata.directRoutingDelivery?.missingTargetIds || [];
  const missingNames = event?.kind === 'direct' ? event.missingTargetNames : undefined;
  const evidenceTimestamp = event?.kind === 'direct'
    ? event.timestamp
    : userNode?.timestamp;

  if (deliveredTargetIds.length === 0 && missingTargetIds.length === 0) {
    return undefined;
  }

  const steps: TurnRoutingEvidence['steps'] = [];
  if (deliveredTargetIds.length > 0) {
    steps.push({
      status: 'delivered',
      label: deliveredNames.length > 0
        ? copy.directDeliveredStep(deliveredNames.join(copy.listSep))
        : copy.directDeliveredFallbackStep,
      tone: 'success',
      timestamp: evidenceTimestamp,
    });
  }

  if (missingTargetIds.length > 0) {
    steps.push({
      status: 'missing',
      label: copy.directMissingStep((missingNames ?? missingTargetIds).join(copy.listSep)),
      tone: 'warning',
      timestamp: evidenceTimestamp,
    });
  }

  return {
    mode: 'direct',
    summary: missingTargetIds.length > 0
      ? copy.directSummaryPartial
      : deliveredNames.length > 0
        ? copy.directSummaryDelivered(deliveredNames.join(copy.listSep))
        : copy.directSummaryFallback,
    agentIds: deliveredTargetIds,
    agentNames: deliveredNames,
    steps,
  };
}

function buildAutoRoutingEvidence(
  turn: TraceTurn,
  window: TurnWindow,
  routingEvents: RoutingEvidenceEvent[],
  language: Language,
): TurnRoutingEvidence | undefined {
  const copy = TURN_TIMELINE_COPY[language];
  const metadata = turn.nodes.find((node) => node.type === 'user')?.metadata?.workbench;
  if (metadata?.routingMode !== 'auto') {
    return undefined;
  }

  const event = routingEvents
    .filter((entry) => entry.kind === 'auto' && isWithinWindow(entry.timestamp, window))
    .slice(-1)[0];

  if (event?.kind !== 'auto') {
    return undefined;
  }

  const fallbackToDefault = Boolean(event.fallbackToDefault);
  // 显式选择降级：用户点名的 agent 没生效（解析失败回落 default，或被自动路由兜到其他 agent）
  const degradedFromExplicit = Boolean(event.requestedAgentId && event.requestedAgentId !== event.agentId);
  const explicitHit = event.mode === 'explicit' && !degradedFromExplicit;

  const summary = degradedFromExplicit
    ? (event.agentId === 'default'
      ? copy.autoDegradedDefault(event.requestedAgentId ?? '')
      : copy.autoDegradedRerouted(event.requestedAgentId ?? '', event.agentName))
    : explicitHit
      ? copy.autoExplicitHit(event.agentName)
      : fallbackToDefault
        ? copy.autoFallbackDefault
        : copy.autoRouted(event.agentName);

  return {
    mode: 'auto',
    autoFallbackToDefault: fallbackToDefault && !event.requestedAgentId,
    summary,
    agentIds: [event.agentId],
    agentNames: [event.agentName],
    reason: event.reason,
    score: event.score,
    steps: [{
      status: degradedFromExplicit || fallbackToDefault ? 'fallback' : 'resolved',
      label: degradedFromExplicit
        ? copy.autoStepDegraded(event.requestedAgentId ?? '')
        : explicitHit
          ? copy.autoStepExplicit(event.agentName)
          : fallbackToDefault
            ? copy.autoStepKeep(event.agentName)
            : copy.autoStepRouted(event.agentName),
      detail: event.reason,
      tone: degradedFromExplicit || fallbackToDefault ? 'warning' : 'info',
      timestamp: event.timestamp,
    }],
  };
}

function buildParallelRoutingEvidence(
  turn: TraceTurn,
  window: TurnWindow,
  launchRequests: SwarmLaunchRequest[],
  swarmEvents: SwarmTimelineEvent[],
  language: Language,
): TurnRoutingEvidence | undefined {
  const copy = TURN_TIMELINE_COPY[language];
  const metadata = turn.nodes.find((node) => node.type === 'user')?.metadata?.workbench;
  if (metadata?.routingMode !== 'parallel') {
    return undefined;
  }

  const turnLaunchRequestIds = new Set(
    turn.nodes
      .filter((node) => node.type === 'swarm_launch_request')
      .map((node) => node.launchRequest?.id)
      .filter((id): id is string => Boolean(id)),
  );

  const relevantRequests = launchRequests.filter((request) =>
    turnLaunchRequestIds.has(request.id)
    || isWithinWindow(request.requestedAt, window)
    || isWithinWindow(request.resolvedAt, window)
  );
  const latestRequest = relevantRequests
    .sort((left, right) => left.requestedAt - right.requestedAt)
    .slice(-1)[0];

  const relevantEvents = swarmEvents.filter((event) =>
    isWithinWindow(event.timestamp, window)
    && (
      event.type === 'swarm:launch:requested'
      || event.type === 'swarm:launch:approved'
      || event.type === 'swarm:launch:rejected'
      || event.type === 'swarm:started'
    )
  );

  const steps: TurnRoutingEvidence['steps'] = [];

  if (latestRequest || relevantEvents.some((event) => event.type === 'swarm:launch:requested')) {
    steps.push({
      status: 'requested',
      label: latestRequest?.summary || copy.parallelRequested,
      tone: 'warning',
      timestamp: latestRequest?.requestedAt || relevantEvents.find((event) => event.type === 'swarm:launch:requested')?.timestamp,
    });
  }

  if (latestRequest?.status === 'approved' || relevantEvents.some((event) => event.type === 'swarm:launch:approved')) {
    steps.push({
      status: 'approved',
      label: latestRequest?.feedback || copy.parallelApproved,
      tone: 'success',
      timestamp: latestRequest?.resolvedAt || relevantEvents.find((event) => event.type === 'swarm:launch:approved')?.timestamp,
    });
  }

  if (latestRequest?.status === 'rejected' || relevantEvents.some((event) => event.type === 'swarm:launch:rejected')) {
    steps.push({
      status: 'rejected',
      label: latestRequest?.feedback || copy.parallelRejected,
      tone: 'error',
      timestamp: latestRequest?.resolvedAt || relevantEvents.find((event) => event.type === 'swarm:launch:rejected')?.timestamp,
    });
  }

  const startedEvent = relevantEvents.find((event) => event.type === 'swarm:started');
  if (startedEvent) {
    steps.push({
      status: 'started',
      label: startedEvent.summary || copy.parallelStarted,
      tone: 'success',
      timestamp: startedEvent.timestamp,
    });
  }

  if (steps.length === 0) {
    const hasExecutionNodes = turn.nodes.some((node) => node.type === 'assistant_text' || node.type === 'tool_call');
    if (!hasExecutionNodes) {
      return undefined;
    }

    return {
      mode: 'parallel',
      summary: copy.parallelIntentOnlySummary,
      steps: [{
        status: 'requested',
        label: copy.parallelIntentOnlyStep,
        tone: 'warning',
      }],
    };
  }

  const summary = steps.some((step) => step.status === 'started')
    ? copy.parallelStarted
    : steps.some((step) => step.status === 'rejected')
      ? copy.parallelRejected
      : steps.some((step) => step.status === 'approved')
        ? copy.parallelApproved
        : copy.parallelWaiting;

  return {
    mode: 'parallel',
    summary,
    steps,
  };
}

function buildRoutingEvidence(
  turn: TraceTurn,
  window: TurnWindow,
  launchRequests: SwarmLaunchRequest[],
  swarmEvents: SwarmTimelineEvent[],
  routingEvents: RoutingEvidenceEvent[],
  language: Language,
): TurnRoutingEvidence | undefined {
  return buildDirectRoutingEvidence(turn, window, routingEvents, language)
    || buildAutoRoutingEvidence(turn, window, routingEvents, language)
    || buildParallelRoutingEvidence(turn, window, launchRequests, swarmEvents, language);
}

// 注意：userNode 的 metadata.workbench 必须原样保留——遥测/能力审计与 skill 活动卡
// 都直接读它。workbench_snapshot 时间线节点在主对话流里渲染为 null
// （TraceNodeRenderer TurnTimelineNodeRenderer），剥掉 metadata 只会丢数据，不会让画面更干净。
function enrichTurn(
  turn: TraceTurn,
  index: number,
  turns: TraceTurn[],
  args: Omit<ProjectionArgs, 'projection'>,
): TraceTurn {
  const window = getTurnWindow(turns, index);
  const userIndex = turn.nodes.findIndex((node) => node.type === 'user');
  if (userIndex < 0) {
    return turn;
  }

  const userNode = turn.nodes[userIndex];
  const snapshot = snapshotFromWorkbenchMetadata(userNode.metadata?.workbench);
  const capabilityScope = buildWorkbenchCapabilityScope({
    snapshot,
    capabilities: args.capabilities,
    toolCalls: extractTurnToolCalls(turn),
    timestamp: turn.endTime || turn.startTime,
  });
  const language = args.language ?? defaultLanguage;
  const routingEvidence = buildRoutingEvidence(
    turn,
    window,
    args.launchRequests,
    args.swarmEvents,
    args.routingEvents,
    language,
  );
  const hookActivity = buildHookActivity(turn, window, args.hookEvents, args.hookRunning, args.hookCopy);
  const skillActivity = buildSkillActivity(turn, args.capabilities, language);
  const artifactOwnership = buildArtifactOwnershipItems(turn, routingEvidence, args.workingDirectory);

  if (!snapshot && !capabilityScope && !routingEvidence && !hookActivity && !skillActivity && artifactOwnership.length === 0) {
    return turn;
  }

  const nextNodes: TraceNode[] = [];

  turn.nodes.forEach((node, nodeIndex) => {
    nextNodes.push(node);

    if (nodeIndex !== userIndex) {
      return;
    }

    if (snapshot) {
      nextNodes.push(buildTurnTimelineTraceNode({
        id: `${turn.turnId}-workbench-snapshot`,
        kind: 'workbench_snapshot',
        timestamp: node.timestamp,
        tone: 'info',
        snapshot,
      }));
    }

    if (capabilityScope) {
      nextNodes.push(buildTurnTimelineTraceNode({
        id: `${turn.turnId}-capability-scope`,
        kind: 'capability_scope',
        timestamp: node.timestamp,
        tone: capabilityScope.blocked.some((reason) => reason.severity === 'error')
          ? 'error'
          : capabilityScope.blocked.length > 0
            ? 'warning'
            : 'info',
        capabilityScope,
      }));
    }

    if (hookActivity) {
      nextNodes.push(buildTurnTimelineTraceNode({
        id: `${turn.turnId}-hook-activity`,
        kind: 'hook_activity',
        timestamp: hookActivity.items[0]?.timestamp || node.timestamp,
        tone: hookActivity.items.some((item) => item.action === 'block' || (item.errorCount || 0) > 0)
          ? 'warning'
          : hookActivity.items.some((item) => item.modified)
            ? 'info'
            : 'success',
        hookActivity,
      }));
    }

    if (skillActivity) {
      nextNodes.push(buildTurnTimelineTraceNode({
        id: `${turn.turnId}-skill-activity`,
        kind: 'skill_activity',
        timestamp: skillActivity.items[0]?.timestamp || node.timestamp,
        tone: skillActivity.items.some((item) => item.action === 'triggered' || item.action === 'written')
          ? 'success'
          : 'info',
        skillActivity,
      }));
    }
  });

  if (routingEvidence) {
    nextNodes.push(buildTurnTimelineTraceNode({
      id: `${turn.turnId}-routing-evidence`,
      kind: 'routing_evidence',
      timestamp: turn.endTime || turn.startTime,
      tone: routingEvidence.steps.some((step) => step.tone === 'error')
        ? 'error'
        : routingEvidence.steps.some((step) => step.tone === 'warning')
          ? 'warning'
          : routingEvidence.steps.some((step) => step.tone === 'success')
            ? 'success'
            : 'info',
      routingEvidence,
    }));
  }

  if (artifactOwnership.length > 0) {
    nextNodes.push(buildTurnTimelineTraceNode({
      id: `${turn.turnId}-artifact-ownership`,
      kind: 'artifact_ownership',
      timestamp: turn.endTime || turn.startTime,
      tone: 'success',
      artifactOwnership,
    }));
  }

  return {
    ...turn,
    nodes: nextNodes,
  };
}

export function buildTurnExecutionClarityProjection(args: ProjectionArgs): TraceProjection {
  const sessionId = args.projection.sessionId;
  const launchRequests = sessionId
    ? args.launchRequests.filter((request) => request.sessionId === sessionId)
    : args.launchRequests;
  const swarmEvents = sessionId
    ? args.swarmEvents.filter((event) => event.sessionId === sessionId)
    : args.swarmEvents;

  return {
    ...args.projection,
    turns: args.projection.turns.map((turn, index, turns) => enrichTurn(turn, index, turns, {
      capabilities: args.capabilities,
      launchRequests,
      swarmEvents,
      routingEvents: args.routingEvents,
      hookEvents: args.hookEvents || [],
      hookRunning: args.hookRunning ?? null,
      hookCopy: args.hookCopy,
      workingDirectory: args.workingDirectory,
      language: args.language,
    })),
  };
}
