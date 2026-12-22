// ============================================================================
// useAssistantFeedbackEvents — 「正在思考」反馈态的 agent 事件订阅
// ----------------------------------------------------------------------------
// 从 ChatView 原样搬出（N-EXTHISTORY-IMPORT-CHATS-RESUME 让位给导入会话续聊的
// 发送包装，保持 ChatView 净行数不涨）：把 QUEUED_INPUT_ACTIVATED 与 agent:event
// 的关键帧折进 pendingAssistantFeedback 状态机，纯订阅、无业务分支。
// ============================================================================

import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { AgentEventEnvelope } from '@shared/contract';
import type { QueuedInputActivatedEvent } from '@shared/contract/queuedInput';
import { IPC_CHANNELS } from '@shared/ipc';
import { TOOL_FAILURE_STREAK } from '@shared/i18n/toolFailureStreak';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { toast } from '../../../hooks/useToast';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import ipcService from '../../../services/ipcService';
import { isUserDeniedStep } from '../../../utils/hostReasonPresentation';
import {
  transitionAssistantFeedback,
  type AssistantFeedbackState,
} from '../../../utils/sendWithImmediateAssistantFeedback';

interface ToolFailureOutcome {
  toolCallId?: string;
  userDenied: boolean;
}

function isExplicitUserDeniedCode(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toUpperCase();
  return normalized === 'USER_DENIED'
    || normalized === 'PERMISSION_DENIED_BY_USER'
    || normalized === 'PERMISSION_SKIPPED_AFTER_USER_DENIAL';
}

function isUserDeniedPayload(payload: Record<string, unknown> | null | undefined): boolean {
  if (!payload) return false;
  if (isUserDeniedStep(payload)) return true;
  return isExplicitUserDeniedCode(payload.reason)
    || isExplicitUserDeniedCode(payload.reasonCode)
    || isExplicitUserDeniedCode(payload.failureReason)
    || isExplicitUserDeniedCode(payload.failureCode)
    || isExplicitUserDeniedCode(payload.denialReason);
}

function extractOptionalString(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

export function useAssistantFeedbackEvents(
  setPendingAssistantFeedback: Dispatch<SetStateAction<AssistantFeedbackState | null>>,
): void {
  useEffect(() => {
    // 仅追踪当前运行期内的调用关联（按 sessionId 隔离，run 边界清空），
    // 避免凭工具历史残留的 deny/never 压制后续无拒绝事件的真实连续失败。
    const toolNameByCallKey = new Map<string, string>();
    const outcomeByCallKey = new Map<string, ToolFailureOutcome>();
    const latestOutcomeByToolKey = new Map<string, ToolFailureOutcome>();

    const clearSessionToolTracking = (sessionId: string) => {
      const prefix = `${sessionId}\u0000`;
      for (const key of toolNameByCallKey.keys()) {
        if (key.startsWith(prefix)) toolNameByCallKey.delete(key);
      }
      for (const key of outcomeByCallKey.keys()) {
        if (key.startsWith(prefix)) outcomeByCallKey.delete(key);
      }
      for (const key of latestOutcomeByToolKey.keys()) {
        if (key.startsWith(prefix)) latestOutcomeByToolKey.delete(key);
      }
    };

    const isWarningCausedByUserDenial = (
      sessionId: string,
      toolName: string,
      warning: Record<string, unknown>,
    ): boolean => {
      if (isUserDeniedPayload(warning)) return true;

      const requestId = extractOptionalString(warning, ['permissionRequestId', 'requestId']);
      if (requestId) {
        const resolvedForSession = useAppStore.getState().resolvedPermissionRequests?.[sessionId];
        if (Array.isArray(resolvedForSession)) {
          const matched = resolvedForSession.find((req) => req.id === requestId);
          if (matched) {
            return matched.decision === 'deny' || matched.decision === 'never';
          }
        }
        const toolCallId = extractOptionalString(warning, ['toolCallId', 'callId']);
        if (toolCallId) {
          const callOutcome = outcomeByCallKey.get(`${sessionId}\u0000${toolCallId}`);
          return Boolean(callOutcome?.userDenied);
        }
        return false;
      }

      const toolCallId = extractOptionalString(warning, ['toolCallId', 'callId']);
      if (toolCallId) {
        const callOutcome = outcomeByCallKey.get(`${sessionId}\u0000${toolCallId}`);
        if (callOutcome) return callOutcome.userDenied;
        return false;
      }

      const latestToolOutcome = latestOutcomeByToolKey.get(`${sessionId}\u0000${toolName}`);
      return Boolean(latestToolOutcome?.userDenied);
    };

    const unsubscribeActivated = ipcService.on(
      IPC_CHANNELS.QUEUED_INPUT_ACTIVATED,
      (activation: QueuedInputActivatedEvent) => {
        setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
          type: 'durable_activated',
          clientMessageId: activation.id,
          sessionId: activation.sessionId,
        }));
      },
    );
    const unsubscribeAgentEvent = ipcService.on('agent:event', (event: AgentEventEnvelope) => {
      const eventType: string = event.type;
      const eventSessionId = event.sessionId
        ?? (event.data && typeof event.data === 'object' && 'sessionId' in event.data
          ? String(event.data.sessionId)
          : undefined);
      if (!eventSessionId) return;
      if (eventType === 'tool_warning') {
        if (eventSessionId !== useSessionStore.getState().currentSessionId) return;
        const warning = event.data as unknown as Record<string, unknown> | undefined;
        if (warning?.code !== 'tool_failure_streak' || warning.sessionId !== eventSessionId) return;
        const { toolName, count, message } = warning;
        if (typeof toolName !== 'string' || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 2) return;
        // NEO-008：仅当当前警告绑定到显式 USER_DENIED / 拒绝原因 / 对应请求或当次被拒绝调用时才抑制；
        // 无拒绝事件的新工具连续失败必须照常提示，且同一工具按 session+toolName 原地更新同一条 toast。
        if (isWarningCausedByUserDenial(eventSessionId, toolName, warning)) {
          return;
        }
        const dedupeKey = `tool_failure_streak:${eventSessionId}:${toolName}`;
        // Only display the shared copy, even when connected to a host sending raw errors.
        for (const locale of ['zh', 'en'] as const) {
          const label = toolUserLabel(toolName, locale);
          const copy = TOOL_FAILURE_STREAK[locale];
          if (message === copy(label, count, false) || message === copy(label, count, true)) {
            toast.warning(message, undefined, undefined, dedupeKey);
            break;
          }
        }
        return;
      }
      if (eventType === 'task_start') {
        clearSessionToolTracking(eventSessionId);
        const clientMessageId = event.data && typeof event.data === 'object'
          && 'clientMessageId' in event.data && typeof event.data.clientMessageId === 'string'
          ? event.data.clientMessageId
          : undefined;
        if (!clientMessageId) return;
        setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
          type: 'durable_activated',
          clientMessageId,
          sessionId: eventSessionId,
        }));
        return;
      }
      if (eventType === 'tool_call_start') {
        const data = event.data as unknown as Record<string, unknown> | undefined;
        const callId = extractOptionalString(data, ['id', 'toolCallId']);
        const name = extractOptionalString(data, ['name', 'toolName']);
        if (callId && name) {
          toolNameByCallKey.set(`${eventSessionId}\u0000${callId}`, name);
        }
      }
      if (eventType === 'tool_call_end') {
        const data = event.data as unknown as Record<string, unknown> | undefined;
        const callId = extractOptionalString(data, ['toolCallId', 'id']);
        const callKey = callId ? `${eventSessionId}\u0000${callId}` : undefined;
        const toolName = extractOptionalString(data, ['toolName', 'name'])
          ?? (callKey ? toolNameByCallKey.get(callKey) : undefined);
        const metadata = data?.metadata && typeof data.metadata === 'object'
          ? data.metadata as Record<string, unknown>
          : undefined;
        if (data?.success === true) {
          if (callKey) outcomeByCallKey.delete(callKey);
          if (toolName) latestOutcomeByToolKey.delete(`${eventSessionId}\u0000${toolName}`);
        } else if (data?.success === false) {
          const userDenied = isUserDeniedPayload(metadata) || isUserDeniedPayload(data);
          const outcome: ToolFailureOutcome = { toolCallId: callId, userDenied };
          if (callKey) outcomeByCallKey.set(callKey, outcome);
          if (toolName) latestOutcomeByToolKey.set(`${eventSessionId}\u0000${toolName}`, outcome);
        }
      }
      if (eventType === 'message_delta' || eventType === 'stream_chunk'
        || eventType === 'stream_tool_call_start' || eventType === 'tool_call_start'
        || eventType === 'tool_call_end' || eventType === 'permission_request') {
        setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
          type: eventType === 'message_delta' ? 'model_delta' : 'run_live',
          sessionId: eventSessionId,
        }));
        return;
      }
      if (eventType === 'error' || eventType === 'agent_cancelled' || eventType === 'stream_end' || eventType === 'agent_complete') {
        clearSessionToolTracking(eventSessionId);
        setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
          type: eventType === 'agent_complete' ? 'run_finished' : 'send_failed',
          sessionId: eventSessionId,
        }));
      }
    });
    return () => {
      unsubscribeActivated?.();
      unsubscribeAgentEvent?.();
    };
  }, []);
}
