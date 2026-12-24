import type { Response } from 'express';
import type { AgentEvent, SessionStatus } from '../../shared/contract';
import { HostReasonCode } from '../../shared/contract';
import { RUN_ERROR_CODE_MAX_ITERATIONS } from '../../shared/constants';
import type { BackgroundRunSettlementInput } from '../../host/session/backgroundRunSettlement';
import { IPC_CHANNELS } from '../../shared/ipc';
import { notificationService } from '../../host/services/infra/notificationService';
import { buildApprovalNotification } from '../../host/services/infra/approvalNotification';
import { MessageDeltaAccumulator } from '../../host/protocol/messageDeltaAccumulator';
import { attachSessionIdToAgentEventData, createAgentRunSSEBatcher } from '../helpers/agentRunSSEBatcher';
import { shouldMirrorPermissionRequest } from '../crossWindowAnswerSync';
import { broadcastSSE, sendSSE } from '../helpers/sse';
import { envelopeWebAgentEvent, nextWebAgentEventSeq } from '../helpers/agentStreamCursor';
import type { AgentSessionManagerLike } from './agentRouteTypes';
import type { WebRouteLogger } from './routeTypes';
import type { RunHandle } from '../../host/runtime/runContext';
import {
  shouldDeliverAgentEvent,
  type AgentEventFilter,
} from '../../host/protocol/events/eventFilter';

import { initRunDag, syncDAGStatus } from '../../host/agent/orchestratorDagSync';

interface AgentRunControllerDeps {
  res: Response;
  runId: string;
  sessionId: string;
  runHandle?: RunHandle;
  logger: WebRouteLogger;
  tryGetSessionManager: () => Promise<AgentSessionManagerLike | null>;
  /**
   * 这一轮没有直连客户端（队列抽干跑的就是这种：res 是个丢弃水槽）时置 true。
   * 事件除了写进 res，还要走全局 broadcast，否则正连着的前端一个字都收不到——
   * 消息照样落库、模型照样计费，但转录区不长东西、排队卡片也不消失。
   * 直连轮不能开：客户端已经从自己的响应流拿到了，再广播就是重复投递。
   */
  mirrorToBroadcast?: boolean;
  originClientInstanceId?: string;
  eventFilter?: AgentEventFilter;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isTerminalErrorEvent(event: AgentEvent): boolean {
  if (event.type !== 'error') return false;
  const payload = event.data && typeof event.data === 'object'
    ? event.data as Record<string, unknown>
    : {};
  return payload.level !== 'warning'
    && payload.severity !== 'warning'
    && payload.terminal !== false;
}

export class AgentRunController {
  private chatDagId?: string;

  private runSettled = false;
  /** SSE 断开后 run 继续，事件改走全局广播，供重连客户端接收。 */
  private detachedForBackground = false;
  private runHadTerminalError = false;
  private goalAbortCode?: string;
  private terminalFailure: unknown = null;
  private terminalErrorData: Record<string, unknown> | null = null;
  private terminalCompletionEmitted = false;
  private readonly messageAccumulator = new MessageDeltaAccumulator();
  private readonly agentSSEBatcher;

  readonly cancelForDisconnect = (): void => {
    if (this.runSettled || this.detachedForBackground) return;
    // 传输断线不代表用户停止；显式 Stop 仍只走 POST /api/cancel。
    this.detachedForBackground = true;
    this.deps.logger.info(
      `[AgentRouter] SSE client disconnected, run ${this.deps.runId} continues detached`,
    );
  };

  constructor(private readonly deps: AgentRunControllerDeps) {
    this.agentSSEBatcher = createAgentRunSSEBatcher(
      (event, data) => this.emitSSE(event, data),
      deps.sessionId,
    );
  }

  get detached(): boolean {
    return this.detachedForBackground;
  }

  /** run 是否已收线（markSettled 之后）。岛在收线后抛审批时据此挂回注册表。 */
  get settled(): boolean {
    return this.runSettled;
  }

  get hadTerminalError(): boolean {
    return this.runHadTerminalError;
  }

  get lastTerminalFailure(): unknown {
    return this.terminalFailure;
  }

  /**
   * 本轮终态失败事件的完整载荷（message/code/details/failure…）。
   * 落库失败卡要用它做分类（classifyAgentError），只给 failure 标记不够。
   */
  get lastTerminalErrorData(): Record<string, unknown> | null {
    return this.terminalErrorData;
  }

  backgroundSettlementInput<T extends BackgroundRunSettlementInput>(input: T): T | BackgroundRunSettlementInput {
    if (input.status !== 'interrupted' && this.goalAbortCode === HostReasonCode.GoalAbortTurnLimit) {
      return { status: 'error', errorCode: RUN_ERROR_CODE_MAX_ITERATIONS };
    }
    return input;
  }

  canWriteSSE(): boolean {
    return !this.deps.res.writableEnded && !this.deps.res.destroyed;
  }

  /**
   * per-run 流已经写不动了（用户点取消 = 关 SSE，或响应已 end），但这条事件必须到得了 renderer。
   *
   * surface_execution 是唯一一类「宿主还在往下跑、renderer 必须知道」的事件：surface 投影的
   * 唯一进货渠道是「收到事件 → 拉全量快照」，终态/cleanup 事件丢了，行内紧凑条、composer
   * 「执行中」、chrome 条绿点就一起冻在 running（2026-08-02 排查报告 §2.2 腿 A）。
   * permission_request 同理（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO）：后台任务/子代理
   * lane 的审批可以在 run 收线**之后**才抛（前台已回「已启动」，后台 Bash 才走到 ask），
   * 流已关、mirrorToBroadcast 又因页面在线而为 false ⇒ 卡在两头都看不见。收线后补播
   * permission_request 是安全的：流开着时它已经走流送达，关流后补播的只有本来就会丢的
   * 那些条；renderer 按 requestId 去重（applyPermissionQueueEvent hasPermissionRequest）。
   * 直连轮已经关流 ⇒ 广播不会重复投递（canWriteSSE() 为真时不走这条）。
   */
  private shouldBroadcastAfterStreamClosed(event: string): boolean {
    if (this.canWriteSSE() || this.deps.mirrorToBroadcast) return false;
    // suggestions_update 在 run() 收线之后才由快模型返回。直连响应已经 end，
    // 不补广播的话打开着的页面永远等不到回复后的建议芯片。
    // subagent_run_end（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1）：后台 lane 在前台收线后才结束，
    // renderer 靠它收线该 lane 的成员行与残卡；不补播就只能等刷新。
    // Live desktop signals (takeover and teaching marks) can originate in that same background lane.
    return event === 'surface_execution' || event === 'permission_request' || event === 'suggestions_update'
      || event === 'subagent_run_end' || event === 'cua_takeover' || event === 'screen_annotation';
  }

  private broadcastAgentEventEnvelope(
    event: string,
    data: unknown,
    broadcastsEverything: boolean,
  ): void {
    // 必须包成 agent:event 信封再广播，不能把原始事件名当 channel 直接发。
    // 直连轮也把事件镜像到其他 `/api/events` 连接（排除发起窗口的 clientInstanceId），
    // 这样先打开的窗口不用刷新就能实时看到本轮对话和审批卡，同时发起窗口不会收到重复帧；
    // 无 clientInstanceId（外部 /api/run 调用方）或 broadcastsEverything 时推给全部连接。
    const payload = isRecord(data) ? data : undefined;
    const sessionId = typeof payload?.sessionId === 'string'
      ? payload.sessionId
      : this.deps.sessionId;
    const envelope = envelopeWebAgentEvent(sessionId, {
      type: event as AgentEvent['type'],
      data: data as AgentEvent['data'],
      // 这几个调用方（task_start / tool_call_local / 直连轮镜像 user message）
      // 不过 batcher，data 里没有预分配 seq；缺 sessionId 时 renderer 会误算到当前会话头上。
    } as AgentEvent, typeof payload?.seq === 'number' ? payload.seq : undefined);
    if (!broadcastsEverything && this.deps.originClientInstanceId) {
      broadcastSSE(IPC_CHANNELS.AGENT_EVENT, envelope, {
        excludeClientInstanceId: this.deps.originClientInstanceId,
      });
    } else {
      broadcastSSE(IPC_CHANNELS.AGENT_EVENT, envelope);
    }
  }

  emitSSE(event: string, data: unknown): void {
    // Direct run frames and their broadcast mirrors must share one cursor.
    // Otherwise ipcService drops the initiating window's unsequenced warning.
    if (event === 'tool_warning') {
      const { sessionId } = this.deps;
      data = attachSessionIdToAgentEventData(data, sessionId, nextWebAgentEventSeq(sessionId));
    }
    const broadcastsEverything = this.deps.mirrorToBroadcast || this.detachedForBackground
      || this.shouldBroadcastAfterStreamClosed(event);
    // 审批请求是唯一要让「同会话的其他窗口」也看到的直连轮事件：直连轮的事件只写发起窗口的
    // 响应流，别的窗口（先打开、或在审批卡出现前就连上的）永远收不到，行上就不会标「需要授权」，
    // 静默 2 分钟后被误报「暂无进展」（N-WF-STALL-SPAWN-AGENT-RW1201）。
    // 走独立通道 PERMISSION_SYNC、不带 seq：agent:event 共用一本会话序号账，发起窗口的派发器见到
    // 更大的 seq 就会把还没读到的更小 seq 流事件当重复丢掉，并触发整会话重灌。发起窗口会收到两份
    // （流上一份、同步通道一份），renderer 按请求 id 去重，decision 等内容两份一致。
    if (!broadcastsEverything && shouldMirrorPermissionRequest(event) && isRecord(data) && typeof data.id === 'string') {
      broadcastSSE(IPC_CHANNELS.PERMISSION_SYNC, {
        sessionId: typeof data.sessionId === 'string' ? data.sessionId : this.deps.sessionId,
        request: data,
      });
    }
    // 审批收口（含超时、改向撤销）后，行上的「等你确认」由宿主重算，让每个窗口重读会话列表。
    if (event === 'permission_request' && isRecord(data) && data.resolved === true) {
      broadcastSSE(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
    }
    this.broadcastAgentEventEnvelope(event, data, broadcastsEverything);
    if (!this.canWriteSSE()) return;
    try {
      sendSSE(this.deps.res, event, data);
    } catch (error) {
      this.deps.logger.warn(`[AgentRouter] Failed to write SSE event ${event} for ${this.deps.sessionId}:`, error);
    }
  }

  /**
   * 广播已落库的用户消息：
   * - 无直连客户端（队列抽干 / 断连后续跑）：走 emitSSE 同时写响应流并广播给全部 `/api/events`；
   * - 直连轮：发起页已有本地乐观气泡，不往直连 res 回写，但排除 originClientInstanceId 后以同 id
   *   镜像 `agent:event`（type='message'）给其他连接。与 task_start 相同，该镜像帧分配的会话 seq
   *   不出现在发起页的 `/api/run` 流上，仅服务于其他 `/api/events` 连接的连续序号流。
   */
  emitUserMessage(data: Record<string, unknown>): void {
    if (!this.chatDagId && !data.isMeta && typeof data.id === 'string' && typeof data.content === 'string') {
      this.chatDagId = initRunDag({
        sessionId: this.deps.sessionId,
        runId: this.deps.runId,
        messageId: data.id,
        content: data.content,
      }).dagId;
    }
    const broadcastsEverything = this.deps.mirrorToBroadcast || this.detachedForBackground;
    if (broadcastsEverything) {
      this.emitSSE('message', data);
      return;
    }
    this.broadcastAgentEventEnvelope('message', data, false);
  }

  /**
   * 前台桌面链路的 needs-input 横幅（N-NOTIFY-FAILURE-FOREGROUND-BANNER-FU3-FU1）。
   * TaskManager 落库口（taskManagerEventPersistence）只覆盖后台任务；前台路由的
   * permission_request 此前没有通知出口——用户切到别的会话或收起聊天列（专注模式）时，
   * 审批卡就挂在屏幕外无人知晓。文案与 dedupeKey（请求 id）和落库口保持一致：
   * 同一条请求从停车口/落库口/这里多路到达时，notificationService 同键只投一条。
   * resolved:true（超时/被取代/companion 收口）不是待办，绝不通知；且这些收口事件
   * 只经此出口（落库口看不见），必须像落库口一样按 id 撤回已投递的横幅——否则用户
   * 回到前台还会被一条指向已失效审批的「需要授权」补提醒误导。没投递过则
   * retractNeedsInput 自身是 no-op。
   */
  private maybeNotifyNeedsInput(event: AgentEvent): void {
    if (event.type !== 'permission_request' || !event.data) return;
    const data = event.data as { id?: unknown; tool?: unknown; command?: unknown; resolved?: unknown };
    if (typeof data.id !== 'string' || data.id.length === 0) return;
    try {
      if (data.resolved) {
        notificationService.retractNeedsInput(data.id);
        return;
      }
      const notice = buildApprovalNotification(typeof data.tool === 'string' ? data.tool : undefined, undefined, this.deps.sessionId);
      notificationService.notifyNeedsInput({
        sessionId: this.deps.sessionId,
        ...notice,
        tool: typeof data.tool === 'string' ? data.tool : undefined,
        dedupeKey: data.id,
      });
      this.deps.logger.info('Needs-input notification sent', notice);
    } catch (error) {
      this.deps.logger.warn(`[AgentRouter] Failed to sync needs-input notification for ${this.deps.sessionId}:`, error);
    }
  }

  emitAgentEvent(event: AgentEvent): boolean {
    if (this.chatDagId && event.type === 'turn_start') syncDAGStatus(this.chatDagId, event);
    this.maybeNotifyNeedsInput(event);
    if (event.type === 'goal_complete' && event.data.status === 'aborted') {
      this.goalAbortCode = typeof event.data.reason === 'object' ? event.data.reason.code : undefined;
    }
    if (isTerminalErrorEvent(event)) {
      this.runHadTerminalError = true;
      const payload = event.data && typeof event.data === 'object'
        ? event.data as { failure?: unknown }
        : {};
      if (payload.failure) this.terminalFailure = payload.failure;
      // 完整载荷留给落库失败卡分类用。引擎（runFinalizer）先发的那份带
      // provider/model details，catch 里裸发的 `{message}` 不覆盖它。
      if (!this.terminalErrorData || typeof this.terminalErrorData.message !== 'string') {
        this.terminalErrorData = payload as Record<string, unknown>;
      }
    }
    if (event.type === 'agent_complete' || event.type === 'agent_cancelled') {
      if (this.terminalCompletionEmitted) {
        return false;
      }
      this.terminalCompletionEmitted = true;
    }

    const snapshot = this.messageAccumulator.apply(this.deps.sessionId, event);
    if (event.type === 'message_delta' && !snapshot) {
      return false;
    }

    const finalSnapshot = (
      event.type === 'turn_end'
      || event.type === 'agent_complete'
      || event.type === 'agent_cancelled'
    )
      ? this.messageAccumulator.getSnapshot(this.deps.sessionId, true)
      : null;
    if (finalSnapshot && shouldDeliverAgentEvent('message_snapshot', this.deps.eventFilter)) {
      this.agentSSEBatcher.emit({ type: 'message_snapshot', data: finalSnapshot });
    }
    if (shouldDeliverAgentEvent(event, this.deps.eventFilter)) {
      // N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO：run 收线清理会 destroy 批处理器，
      // 而后台 lane 的审批（含沙箱升级确认）可以在那之后才抛——批处理器 destroy 后
      // emit 是静默丢弃。收线后的 permission_request 绕过批处理器直发：流已关时走
      // shouldBroadcastAfterStreamClosed 的补播通道进全局广播，卡必须到得了 renderer。
      // cua_takeover 同理：后台任务可以在收线之后才开始操作电脑。
      if ((event.type === 'permission_request' || event.type === 'suggestions_update' || event.type === 'subagent_run_end'
        || event.type === 'cua_takeover') && this.runSettled) {
        this.emitSSE(event.type, event.data);
      } else if ((event.type === 'surface_execution' || event.type === 'screen_annotation') && this.runSettled) {
        // Use the conversation ID and next stream cursor, as the live batcher would.
        // The annotation is transient; don't persist or replay a stale mark.
        const { sessionId } = this.deps;
        this.emitSSE(event.type, attachSessionIdToAgentEventData(event.data, sessionId, nextWebAgentEventSeq(sessionId)));
      } else {
        this.agentSSEBatcher.emit(event);
      }
    }
    if (finalSnapshot) {
      this.messageAccumulator.clear(this.deps.sessionId);
    }
    return true;
  }

  flush(): void {
    this.agentSSEBatcher.flush();
  }

  async updateSessionStatus(status: SessionStatus): Promise<void> {
    // A recoverable loop error can precede success, and agent_complete also
    // closes failed streams. Project only the route's terminal verdict.
    if (this.chatDagId) {
      const type = status === 'completed' ? 'agent_complete'
        : status === 'error' ? 'error'
        : status === 'interrupted' || status === 'cancelled' ? 'agent_cancelled' : undefined;
      if (type) {
        syncDAGStatus(this.chatDagId, { type });
        this.chatDagId = undefined;
      }
    }
    const updates = { status, updatedAt: Date.now() };
    try {
      const sm = await this.deps.tryGetSessionManager();
      if (sm?.updateSession) {
        await sm.updateSession(this.deps.sessionId, updates);
      } else {
        const { getDatabase } = await import('../../host/services/core/databaseService');
        const db = getDatabase();
        if (db.isReady) {
          db.updateSession(this.deps.sessionId, updates);
        }
      }
      broadcastSSE('session:updated', { sessionId: this.deps.sessionId, updates });
      broadcastSSE('session:list-updated', undefined);
    } catch (error) {
      this.deps.logger.warn(`[AgentRouter] Failed to persist session status ${status} for ${this.deps.sessionId}:`, error);
    }
  }

  markSettled(): void {
    this.runSettled = true;
  }

  destroy(): void {
    this.agentSSEBatcher.destroy();
  }

  endResponseIfOpen(): void {
    if (this.canWriteSSE()) {
      this.deps.res.end();
    }
  }
}
