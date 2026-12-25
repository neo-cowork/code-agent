import { HostReasonCode, isHostReasonPayload, type AgentEvent, type Message } from '../../shared/contract';
import { TOOL_FAILURE_STREAK } from '../../shared/i18n/toolFailureStreak';
import { toolUserLabel } from '../../shared/utils/toolUserLabel';
import { resolveSessionTaskResultLocale } from '../../host/services/commandCenter/sessionTaskResultLocale';
import { createLogger } from '../../host/services/infra/logger';
import type { CachedToolCall } from '../helpers/sessionCache';
import { ensureFailedToolResultError } from '../../host/tools/toolResultError';

const logger = createLogger('AgentRunEventCollector');

export type AgentRunContentPart =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; toolCallId: string };

interface AgentRunEventCollectorDeps {
  sessionId: string;
  emitToolWarning: (data: {
    code: 'tool_failure_streak';
    toolName: string;
    count: number;
    message: string;
    level: 'warning';
    sessionId: string;
    toolCallId?: string;
    requestId?: string;
    reason?: string;
  }) => void;
}

interface TrackedPermissionRequest {
  requestId: string;
  callId?: string;
  decision?: string;
}

function readOptionalNonEmptyString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function isUserDeniedReasonCode(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toUpperCase();
  return normalized === 'USER_DENIED'
    || normalized === HostReasonCode.PermissionDeniedByUser
    || normalized === HostReasonCode.PermissionSkippedAfterUserDenial;
}

function deriveToolFailureReason(
  metadata: Record<string, unknown> | undefined,
  trackedPermission: TrackedPermissionRequest | undefined,
): string | undefined {
  if (metadata?.denialSource === 'user') {
    return 'USER_DENIED';
  }
  const hostReason = metadata && 'hostReason' in metadata ? metadata.hostReason : undefined;
  if (isHostReasonPayload(hostReason)) {
    if (
      hostReason.code === HostReasonCode.PermissionDeniedByUser
      || hostReason.code === HostReasonCode.PermissionSkippedAfterUserDenial
    ) {
      return 'USER_DENIED';
    }
    return hostReason.code;
  }
  if (trackedPermission?.decision === 'deny' || trackedPermission?.decision === 'never') {
    return 'USER_DENIED';
  }
  const explicitReason = readOptionalNonEmptyString(metadata, [
    'reason',
    'reasonCode',
    'failureReason',
    'failureCode',
    'denialReason',
    'errorCode',
  ]);
  if (explicitReason) {
    return isUserDeniedReasonCode(explicitReason) ? 'USER_DENIED' : explicitReason;
  }
  return undefined;
}

export class AgentRunEventCollector {
  assistantText = '';
  assistantThinking = '';
  /** message 事件上最后一次出现的 assistant metadata（turnQuality 徽标数据），落库时对称带上 */
  assistantMetadata: Message['metadata'] | undefined;
  readonly assistantToolCalls: CachedToolCall[] = [];
  /**
   * loop 最后 emit 的 assistant 消息 id。兜底判定只认「终轮」是否落库：
   * 早轮已落库不能抑制兜底，否则终轮落库失败时内容+metadata 静默丢失（Codex audit HIGH1）。
   */
  lastLoopAssistantMessageId: string | undefined;
  lastTaskTurnId: string | undefined;
  lastTurnId: string | undefined;
  readonly contentParts: AgentRunContentPart[] = [];
  runCancelled = false;

  private consecutiveToolFailures = 0;
  // Undefined for a mixed streak, even if the latest tool fails again.
  private singleFailedTool?: string;
  private lastPartType: AgentRunContentPart['type'] | null = null;
  private assistantTextFromLoopMessage = false;
  private readonly inFlightCallIdsByTool = new Map<string, string[]>();
  private readonly permissionByCallId = new Map<string, TrackedPermissionRequest>();
  private readonly permissionByRequestId = new Map<string, TrackedPermissionRequest>();

  constructor(private readonly deps: AgentRunEventCollectorDeps) {}

  observe(event: AgentEvent, emitted: boolean): void {
    if (!emitted) return;

    if (event.type === 'agent_cancelled') {
      this.runCancelled = true;
      return;
    }

    if (event.type === 'task_progress' || event.type === 'task_complete') {
      this.lastTaskTurnId = event.data.turnId;
      return;
    }

    if (event.type === 'turn_start') {
      const turnId = event.data?.turnId;
      if (typeof turnId === 'string' && turnId.trim()) this.lastTurnId = turnId.trim();
      return;
    }

    if (event.type === 'message') {
      this.recordLoopMessage(event.data);
      return;
    }

    if (event.type === 'message_delta') {
      if (event.data.text && event.data.path === 'content') {
        this.appendText(event.data.text);
      } else if (event.data.text && event.data.path === 'reasoning') {
        this.assistantThinking += event.data.text;
      }
      return;
    }

    if (event.type === 'stream_chunk') {
      if (event.data.content) this.appendText(event.data.content);
      return;
    }

    if (event.type === 'stream_reasoning') {
      if (event.data.content) this.assistantThinking += event.data.content;
      return;
    }

    if (event.type === 'permission_request') {
      this.recordPermissionRequest(event.data);
      return;
    }

    if (event.type === 'tool_call_start') {
      this.recordToolCallStart(event.data.id, event.data.name);
      return;
    }

    if (event.type === 'tool_call_end') {
      this.recordToolCallEnd(event.data);
    }
  }

  hasAssistantOutput(): boolean {
    return this.assistantText.length > 0 || this.assistantToolCalls.length > 0;
  }

  hasInterleaving(): boolean {
    return this.contentParts.length > 1
      || (this.contentParts.length === 1 && this.assistantToolCalls.length > 0 && this.assistantText.length > 0);
  }

  private appendText(text: string): void {
    if (this.assistantTextFromLoopMessage) {
      this.assistantText = '';
      this.assistantTextFromLoopMessage = false;
    }
    if (this.lastPartType !== 'text') {
      this.contentParts.push({ type: 'text', text: '' });
      this.lastPartType = 'text';
    }
    const lastPart = this.contentParts[this.contentParts.length - 1];
    if (lastPart?.type === 'text') lastPart.text += text;
    this.assistantText += text;
  }

  private recordLoopMessage(message: Message): void {
    if (message.role !== 'assistant') return;
    if (message.content && (!this.assistantText || this.assistantTextFromLoopMessage)) {
      this.assistantText = message.content;
      this.assistantTextFromLoopMessage = true;
    }
    if (message.id) {
      this.lastLoopAssistantMessageId = message.id;
    }
    if (message.metadata) {
      this.assistantMetadata = message.metadata;
    }
    const correlatedTurnId = message.metadata?.correlation?.turnId?.trim();
    if (correlatedTurnId) this.lastTurnId = correlatedTurnId;
  }

  private recordPermissionRequest(
    data: Extract<AgentEvent, { type: 'permission_request' }>['data'],
  ): void {
    const requestId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : undefined;
    if (!requestId) return;
    const existing = this.permissionByRequestId.get(requestId);
    const decision = data.resolved && typeof data.decision === 'string' ? data.decision : existing?.decision;
    if (existing) {
      existing.decision = decision;
      return;
    }
    const toolName = typeof data.tool === 'string' && data.tool.trim() ? data.tool.trim() : undefined;
    const inFlight = toolName ? this.inFlightCallIdsByTool.get(toolName) : undefined;
    const boundCallId = inFlight
      ? [...inFlight].reverse().find((candidate) => !this.permissionByCallId.has(candidate))
        ?? inFlight[inFlight.length - 1]
      : undefined;
    const tracked: TrackedPermissionRequest = {
      requestId,
      callId: boundCallId,
      decision,
    };
    this.permissionByRequestId.set(requestId, tracked);
    if (boundCallId) {
      this.permissionByCallId.set(boundCallId, tracked);
    }
  }

  private recordToolCallStart(id?: string, name?: string): void {
    const toolCallId = id || `tool-${this.assistantToolCalls.length}`;
    const toolName = name || 'unknown';
    this.assistantToolCalls.push({
      id: toolCallId,
      name: toolName,
    });
    const inFlight = this.inFlightCallIdsByTool.get(toolName);
    if (inFlight) {
      inFlight.push(toolCallId);
    } else {
      this.inFlightCallIdsByTool.set(toolName, [toolCallId]);
    }
    this.contentParts.push({ type: 'tool_call', toolCallId });
    this.lastPartType = 'tool_call';
  }

  private recordToolCallEnd(data: Extract<AgentEvent, { type: 'tool_call_end' }>['data']): void {
    const callId = data.toolCallId;
    const toolCall = callId ? this.assistantToolCalls.find((candidate) => candidate.id === callId) : undefined;
    const metadata = data.metadata as Record<string, unknown> | undefined;
    const resolvedCallId = (typeof callId === 'string' && callId.trim() ? callId.trim() : undefined) ?? toolCall?.id;
    const trackedPermission = resolvedCallId ? this.permissionByCallId.get(resolvedCallId) : undefined;
    if (resolvedCallId) {
      this.permissionByCallId.delete(resolvedCallId);
      if (trackedPermission) {
        this.permissionByRequestId.delete(trackedPermission.requestId);
      }
      if (toolCall?.name) {
        const inFlight = this.inFlightCallIdsByTool.get(toolCall.name);
        if (inFlight) {
          const idx = inFlight.lastIndexOf(resolvedCallId);
          if (idx >= 0) inFlight.splice(idx, 1);
          if (inFlight.length === 0) this.inFlightCallIdsByTool.delete(toolCall.name);
        }
      }
    }
    if (toolCall) {
      toolCall.result = ensureFailedToolResultError(toolCall.name, {
        success: !!data.success,
        output: data.success ? String(data.output || '').substring(0, 200) : undefined,
        error: data.success ? undefined : data.error,
        metadata,
      });
    }

    if (!data.success) {
      const toolName = toolCall?.name ?? 'unknown';
      const count = ++this.consecutiveToolFailures;
      if (count === 1) {
        this.singleFailedTool = toolName;
      } else {
        if (this.singleFailedTool !== toolName) this.singleFailedTool = undefined;
        const locale = resolveSessionTaskResultLocale();
        const requestId = readOptionalNonEmptyString(metadata, ['permissionRequestId', 'requestId'])
          ?? trackedPermission?.requestId;
        const reason = deriveToolFailureReason(metadata, trackedPermission);
        logger.warn('Consecutive tool failures', { toolName, count, error: data.error, toolCallId: resolvedCallId, requestId, reason });
        this.deps.emitToolWarning({
          code: 'tool_failure_streak',
          toolName,
          count,
          message: TOOL_FAILURE_STREAK[locale](toolUserLabel(toolName, locale), count, this.singleFailedTool === undefined),
          level: 'warning',
          sessionId: this.deps.sessionId,
          ...(resolvedCallId ? { toolCallId: resolvedCallId } : {}),
          ...(requestId ? { requestId } : {}),
          ...(reason ? { reason } : {}),
        });
      }
    } else {
      this.consecutiveToolFailures = 0;
      this.singleFailedTool = undefined;
    }
  }
}
