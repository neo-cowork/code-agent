// ============================================================================
// GoalNoticeJournal — /goal 开始卡与回执的落库出口
//
// 两张卡都是 role:'system' 的落库行，内容放在 metadata.goalNotice，正文恒空：
// 只供界面展示（搜索、文本导出带不出内部结构），也不进 ctx.messages（模型历史按该键
// 整行排除）。以前它们只活在 renderer 内存里——切走会话、重启、目标在别的会话里
// 结束时都会丢。回执只存状态和显示字段：校验摘要、命令、进程输出和 evidence id
// 留在事件里，不进会话库。
// ============================================================================

import {
  HostReasonCode,
  goalNoticeMessageId,
  isHostReasonPayload,
  type AgentEvent,
  type GoalGateVerificationCard,
  type Message,
} from '../../../shared/contract';
import { isTurnOpeningMessage } from '../../../shared/contract/message';
import type { SystemEventMessageMetadata } from '../../../shared/contract/systemEventRegistry';
import { isInferenceHistoryMessage } from '../../context/inferenceHistory';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('AgentLoop');

type GoalCompleteData = Extract<AgentEvent, { type: 'goal_complete' }>['data'];

interface Opening {
  userMessageId: string;
  /** 目标开始跑的时刻；回执上的耗时从它起算。 */
  startedAt: number;
}

interface GoalNoticeJournalDeps {
  goal: string;
  /** 隐藏轮、无人值守轮、委派轮没有用户看得见的开启话，不落卡。 */
  visible: boolean;
  /** 恢复续跑：开始卡原 run 已写过，这次只补回执。 */
  resumed: boolean;
  /** 恢复续跑时快照里已用的耗时（ms）。 */
  resumedElapsedMs: number | undefined;
  messages: Message[];
  persist: ((message: Message) => Promise<void>) | undefined;
  emit: (event: AgentEvent) => void;
}

/** 运行失败的中止：错误卡紧随其后说明原因，这里不落卡。 */
function isRuntimeFailure(data: GoalCompleteData): boolean {
  return data.status === 'aborted'
    && isHostReasonPayload(data.reason)
    && data.reason.code === HostReasonCode.GoalAbortRuntimeFailure;
}

export class GoalNoticeJournal {
  private opening: Opening | undefined;
  private latestVerificationCard: GoalGateVerificationCard | undefined;
  private receiptWritten = false;
  private receiptWrite: Promise<void> = Promise.resolve();

  constructor(private readonly deps: GoalNoticeJournalDeps) {}

  /** 循环开跑之前调用：记住这句开启话，并写下开始卡（续跑时原 run 已写过，不重复）。 */
  async open(userMessage: string, displayPrompt?: string): Promise<void> {
    const source = this.resolveOpening(userMessage, displayPrompt);
    if (!source) return;
    this.opening = {
      userMessageId: source.id,
      startedAt: Date.now() - (this.deps.resumedElapsedMs ?? 0),
    };
    if (this.deps.resumed) return;
    await this.write({
      id: goalNoticeMessageId('start', source.id),
      role: 'system',
      content: '',
      // 与开启话同一时间戳。这一行是紧接着开启话追加的：会话分支账本按追加顺序记，审计按「时间戳、
      // 行号」读，同戳加更大的行号两种顺序才一致（早一毫秒会让两种顺序对调，整个会话被隔离，
      // 从回复建分支、回退都用不了）。画面上的位置不靠时间戳：投影按 id 把开始卡挂在开启话上方。
      timestamp: source.timestamp,
      metadata: { goalNotice: { kind: 'start', goal: this.deps.goal } } satisfies SystemEventMessageMetadata,
    });
  }

  /** 每个宿主事件都经过这里：记下最近一次校验结果，目标结束时写回执。子代理的闸与终态不算。 */
  observe(event: AgentEvent): void {
    if (event.type === 'goal_gate') {
      if (!event.data.parentToolUseId && event.data.verificationCard) this.latestVerificationCard = event.data.verificationCard;
      return;
    }
    if (event.type !== 'goal_complete' || event.data.parentToolUseId || !this.opening || this.receiptWritten) return;
    const data = event.data;
    if (isRuntimeFailure(data)) return;
    this.receiptWritten = true;
    const completedAt = Date.now();
    const card = this.latestVerificationCard;
    // 校验命令没过或没跑起来时，降级原因里带着命令和进程输出：这一种原因不落库。
    const commandFailure = card?.status === 'failed' || (card?.status === 'not_run' && Boolean(card.commands?.length));
    const receipt: Message = {
      id: goalNoticeMessageId('end', this.opening.userMessageId),
      role: 'system',
      content: '',
      timestamp: completedAt,
      metadata: {
        goalNotice: data.status === 'met' ? {
          kind: 'met',
          goal: this.deps.goal,
          turns: data.turns,
          tokensUsed: data.tokensUsed,
          durationMs: Math.max(0, completedAt - this.opening.startedAt),
          degraded: data.degraded,
          degradedReason: data.degraded && !commandFailure ? data.degradedReason : undefined,
          // 只存校验状态：摘要、命令、evidence id 留在事件里，不进会话库。
          verificationCard: card ? { status: card.status } : undefined,
        } : {
          // 中止卡不带计数，也不带模型原话：只存稳定原因码，文案由 renderer 按当前界面语言取。
          kind: 'aborted',
          goal: '',
          reasonCode: isHostReasonPayload(data.reason) ? data.reason.code : undefined,
        },
      } satisfies SystemEventMessageMetadata,
    };
    this.receiptWrite = this.write(receipt).then(() => {
      try {
        this.deps.emit({ type: 'message', data: receipt });
      } catch (error) {
        // Transport failure must not skip AgentLoop's run cleanup. The row can still be reloaded.
        logger.warn('[AgentLoop] goal notice not emitted', {
          messageId: receipt.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /** 回执写入在目标结束时已开工；run 收尾前等它落定，调用方随后关库也不会丢这一行。 */
  settle(): Promise<void> {
    return this.receiptWrite;
  }

  /** 由可见用户消息开启的目标：这句开启话在历史末尾；续跑时它后面跟着中断前落下的回复和补充的话。 */
  private resolveOpening(userMessage: string, displayPrompt?: string): Message | undefined {
    if (!this.deps.visible) return undefined;
    const messages = this.deps.messages;
    if (this.deps.resumed) {
      return messages.findLast((message) => isTurnOpeningMessage(message) && isInferenceHistoryMessage(message));
    }
    const last = messages[messages.length - 1];
    return last?.role === 'user' && isInferenceHistoryMessage(last)
      && (last.content === (displayPrompt ?? userMessage) || last.content === userMessage)
      ? last
      : undefined;
  }

  private async write(message: Message): Promise<void> {
    try {
      await this.deps.persist?.(message);
    } catch (error) {
      logger.warn('[AgentLoop] goal notice not persisted', {
        messageId: message.id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
