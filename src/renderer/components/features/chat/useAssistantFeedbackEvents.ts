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
import {
  transitionAssistantFeedback,
  type AssistantFeedbackState,
} from '../../../utils/sendWithImmediateAssistantFeedback';

export function useAssistantFeedbackEvents(
  setPendingAssistantFeedback: Dispatch<SetStateAction<AssistantFeedbackState | null>>,
): void {
  useEffect(() => {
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
        // NEO-008：用户主动拒绝权限引发的同工具未执行，不应叠加「连续 N 次没有成功」警告；
        // 同一工具的连续失败按 session+toolName 原地更新同一条 toast，不堆叠多条。
        const resolvedForSession = useAppStore.getState().resolvedPermissionRequests?.[eventSessionId];
        if (Array.isArray(resolvedForSession) && resolvedForSession.length > 0) {
          const latestForTool = [...resolvedForSession]
            .reverse()
            .find((req) => req.tool === toolName);
          if (latestForTool && (latestForTool.decision === 'deny' || latestForTool.decision === 'never')) {
            return;
          }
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
