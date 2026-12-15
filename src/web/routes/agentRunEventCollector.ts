import type { AgentEvent, Message } from '../../shared/contract';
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
  }) => void;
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

  private recordToolCallStart(id?: string, name?: string): void {
    const toolCallId = id || `tool-${this.assistantToolCalls.length}`;
    this.assistantToolCalls.push({
      id: toolCallId,
      name: name || 'unknown',
    });
    this.contentParts.push({ type: 'tool_call', toolCallId });
    this.lastPartType = 'tool_call';
  }

  private recordToolCallEnd(data: Extract<AgentEvent, { type: 'tool_call_end' }>['data']): void {
    const callId = data.toolCallId;
    const toolCall = callId ? this.assistantToolCalls.find((candidate) => candidate.id === callId) : undefined;
    if (toolCall) {
      toolCall.result = ensureFailedToolResultError(toolCall.name, {
        success: !!data.success,
        output: data.success ? String(data.output || '').substring(0, 200) : undefined,
        error: data.success ? undefined : data.error,
        metadata: data.metadata as Record<string, unknown> | undefined,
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
        logger.warn('Consecutive tool failures', { toolName, count, error: data.error });
        this.deps.emitToolWarning({
          code: 'tool_failure_streak',
          toolName,
          count,
          message: TOOL_FAILURE_STREAK[locale](toolUserLabel(toolName, locale), count, this.singleFailedTool === undefined),
          level: 'warning',
          sessionId: this.deps.sessionId,
        });
      }
    } else {
      this.consecutiveToolFailures = 0;
      this.singleFailedTool = undefined;
    }
  }
}
