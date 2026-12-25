// ============================================================================
// taskManagerEventPersistence - agent 事件落库聚合（自 TaskManager.ts 拆出）
// ============================================================================

import type { AgentEvent, Message, MessageSnapshotData, ToolCall } from '../../shared/contract';
import { MessageDeltaAccumulator } from '../protocol/messageDeltaAccumulator';
import type { RunContext } from '../runtime/runContext';
import { recordUnfinishedRmSettlementTargets } from '../tools/modules/shell/unfinishedRmSettlementTargets';
import { createLogger } from '../services/infra/logger';
import { buildApprovalNotification } from '../services/infra/approvalNotification';
import {
  closeBackgroundRunAtTerminal,
  settleBackgroundOnTaskComplete,
  settlePrimaryRunSessionStatus,
  trackBackgroundRunTerminalError,
  trackBackgroundRunGoalAbort,
  type BackgroundRunErrorRecord,
} from './backgroundTaskTerminal';
import { getBackgroundTaskManager } from '../session/backgroundTaskManager';
import { parallelWakeOutcome } from '../session/backgroundSettlementHold';
import { didBackgroundCompletionWakeFail } from './backgroundCompletionWakeScope';
import { resolveStoredRunTerminalConclusion } from './runTerminalConclusion';

const logger = createLogger('TaskManager');
const CONTEXT_ASSEMBLY_PERSISTED_MESSAGE = Symbol.for('code-agent.contextAssembly.persistedMessage');

function wasMessagePersistedByContextAssembly(message: Message): boolean {
  // marker 标记（同 systemContextStack.ts）：以 symbol 键读取，显式收窄到 symbol 索引类型而非 any
  return Boolean((message as unknown as Record<symbol, unknown>)[CONTEXT_ASSEMBLY_PERSISTED_MESSAGE]);
}

export interface TurnState {
  messageId: string;
  turnId?: string;
  toolCalls: ToolCall[];
  content: string;
  reasoning?: string;
}

export interface TaskManagerEventPersistenceDeps {
  turnStateBySession: Map<string, TurnState>;
  backgroundPermissionOwners: Map<string, string>;
  backgroundRunTerminalErrors: Map<string, BackgroundRunErrorRecord>;
  messageDeltaAccumulator: MessageDeltaAccumulator;
  isPrimaryRunActive?: () => boolean;
  primaryRunId?: string;
  /** Live run lookup: a delete record is keyed by the run id its settlement reads (primary run or task id). */
  getRunContext?: (runId: string) => RunContext | undefined;
}

/**
 * Persist agent events to session storage (moved from createAgentRuntime.ts, then TaskManager.ts)
 * Handles message aggregation, tool call results, and desktop notifications.
 */
export async function persistTaskManagerEvent(
  deps: TaskManagerEventPersistenceDeps,
  sessionId: string,
  event: AgentEvent,
  snapshot?: MessageSnapshotData | null,
  eventKey = sessionId,
): Promise<void> {
  try {
    // run 级终态 error/goal_complete 记账必须在首个 await 之前同步落账：主跑抛错时
    // AgentOrchestrator.finally 会同步调用 takeApprovedRmLeftovers(check=false) 清掉删除记录，
    // 等动态 import 回来再拍快照就晚了（可恢复 error 不记，r4 决策表见 backgroundTaskTerminal）。
    if (event.type === 'goal_complete' && eventKey === sessionId) {
      trackBackgroundRunGoalAbort(deps.backgroundRunTerminalErrors, sessionId, event.data);
    }
    if (event.type === 'error' && eventKey === sessionId) {
      trackBackgroundRunTerminalError(deps.backgroundRunTerminalErrors, sessionId, event.data, deps.primaryRunId);
    }

    const { getSessionManager, notificationService } = await import('../services');

    const sessionManager = getSessionManager();

    if (event.type === 'turn_start') {
      deps.turnStateBySession.set(eventKey, {
        messageId: '',
        turnId: event.data.turnId,
        toolCalls: [],
        content: '',
      });
    }

    if (event.type === 'message_delta' && event.data.role === 'assistant') {
      let turnState = deps.turnStateBySession.get(eventKey);
      if (!turnState) {
        turnState = {
          messageId: '',
          turnId: event.data.turnId,
          toolCalls: [],
          content: '',
        };
        deps.turnStateBySession.set(eventKey, turnState);
      }
      if (event.data.turnId && !turnState.turnId) turnState.turnId = event.data.turnId;
      if (event.data.path === 'reasoning') {
        turnState.reasoning = event.data.op === 'replace'
          ? event.data.text
          : (turnState.reasoning || '') + event.data.text;
      } else {
        turnState.content = event.data.op === 'replace'
          ? event.data.text
          : turnState.content + event.data.text;
      }
    }

    // Aggregate assistant messages within a single turn
    if (event.type === 'message' && event.data?.role === 'assistant') {
      const message = event.data;

      let turnState = deps.turnStateBySession.get(eventKey);
      if (!turnState) {
        turnState = { messageId: '', toolCalls: [], content: '' };
        deps.turnStateBySession.set(eventKey, turnState);
      }

      // The reply the host closes a turn with after sealing its tool calls is saved as a row of its own:
      // writing it into the sealed calls' row too would show it twice after a reload.
      if (turnState.messageId && turnState.messageId !== message.id && !message.toolCalls?.length
        && wasMessagePersistedByContextAssembly(message)) return;

      if (message.toolCalls && message.toolCalls.length > 0) {
        turnState.toolCalls.push(...message.toolCalls);
      }

      // An empty snapshot can be authoritative when model text was entirely reasoning.
      turnState.content = message.content || (snapshot?.content ?? turnState.content);
      turnState.reasoning = message.reasoning || snapshot?.reasoning || turnState.reasoning;

      if (!turnState.messageId) {
        turnState.messageId = message.id;
        if (!wasMessagePersistedByContextAssembly(message)) {
          await sessionManager.addMessageToSession(sessionId, {
            ...message,
            toolCalls: turnState.toolCalls.length > 0 ? [...turnState.toolCalls] : undefined,
            content: turnState.content,
            reasoning: turnState.reasoning,
          });
        }
      } else {
        await sessionManager.updateMessage(turnState.messageId, {
          toolCalls: turnState.toolCalls.length > 0 ? [...turnState.toolCalls] : undefined,
          content: turnState.content,
          reasoning: turnState.reasoning,
        });
      }
    }

    // Update tool call results
    if (event.type === 'tool_call_end' && event.data) {
      const turnState = deps.turnStateBySession.get(eventKey);
      const toolCallId = event.data.toolCallId;

      if (turnState?.messageId) {
        const idx = turnState.toolCalls.findIndex((tc) => tc.id === toolCallId);
        if (idx !== -1) {
          turnState.toolCalls[idx] = { ...turnState.toolCalls[idx], result: event.data };
        }
        const runId = eventKey === sessionId ? deps.primaryRunId : eventKey;
        const run = runId ? deps.getRunContext?.(runId) : undefined;
        if (run) recordUnfinishedRmSettlementTargets(sessionId, run.runId, [turnState], event.data, run.cwd);
        await sessionManager.updateMessage(turnState.messageId, {
          toolCalls: [...turnState.toolCalls],
        });
      }
    }

    // Reset turn state when turn ends or agent completes
    if (event.type === 'turn_end' || event.type === 'agent_complete' || event.type === 'agent_cancelled') {
      deps.turnStateBySession.delete(eventKey);
      deps.messageDeltaAccumulator.clear(eventKey);
    }

    // Send desktop notification on permission request (needs user input)
    if (event.type === 'permission_request' && event.data) {
      const req = event.data as { tool?: string; command?: string; resolved?: boolean };
      if (!req.resolved) {
        if (eventKey !== sessionId && 'id' in event.data && typeof event.data.id === 'string') {
          deps.backgroundPermissionOwners.set(event.data.id, eventKey);
        }
        notificationService.notifyNeedsInput({
          sessionId,
          ...buildApprovalNotification(req.tool, undefined, sessionId),
          tool: req.tool,
          dedupeKey: typeof event.data.id === 'string' ? event.data.id : undefined,
        });
      } else if (typeof event.data.id === 'string') {
        // 审批已裁决（超时/被顶替/别处应答）：把之前投递的那条 needs-input 通知撤回，
        // 错过横幅的用户回来不再收到已处理完的「需要授权」补提醒（没投递过则 no-op）。
        notificationService.retractNeedsInput(event.data.id);
      }
    }

    // task_complete 收口 + 后台条目终态收线（逻辑在 backgroundTaskTerminal：本文件贴
    // effective-line 硬限；task_complete 与 agent 终态两收口点共用 running-guard 幂等）。
    if (event.type === 'task_complete' && event.data) {
      const terminalConclusion = eventKey === sessionId
        ? await resolveStoredRunTerminalConclusion(sessionId, deps.primaryRunId)
        : { status: 'completed' as const };
      // A foreground helper has no background row to emit the failure at agent_complete.
      // Preserve its failed wake notice here, before the withheld-banner fallback runs.
      const foregroundFailure = eventKey === sessionId
        && (didBackgroundCompletionWakeFail(sessionId) || parallelWakeOutcome(sessionId)?.failed)
        && !getBackgroundTaskManager().isInBackground(sessionId);
      if (terminalConclusion.status !== 'error' || foregroundFailure) {
        await settleBackgroundOnTaskComplete(sessionId, eventKey, event.data, deps.isPrimaryRunActive, deps.primaryRunId, deps.backgroundRunTerminalErrors.get(sessionId));
      }
    }
    if ((event.type === 'agent_complete' || event.type === 'agent_cancelled') && eventKey === sessionId) {
      // 主跑终态先落 session 状态并广播（settlePrimaryRunSessionStatus 只读 error 账，
      // 必须排在会消费账目的 closeBackgroundRunAtTerminal 之前——顺序见该函数头注释）。
      await settlePrimaryRunSessionStatus(sessionId, event.type, deps.backgroundRunTerminalErrors, deps.primaryRunId);
      await closeBackgroundRunAtTerminal(sessionId, event.type, deps.backgroundRunTerminalErrors, deps.primaryRunId);
    }
  } catch (error) {
    logger.error(`Failed to persist event for session ${sessionId}`, error);
  }
}
