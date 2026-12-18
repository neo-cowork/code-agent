// ============================================================================
// 模型路径 queue_when_full 的认账（N-FIX-BGTASK-QUEUE-WHEN-FULL-ACCEPTED-WITHOUT-USER-CHOICE）
//
// delegate_task 的 queue_when_full: true 只是模型的说法，本身不是授权。宿主只在两处
// 真的「满了也排队」：
//   · 用户点击或在会话中回答满槽卡/回执：answerOverflow 与卡片共用原任务的处理逻辑。
//   · 用户照未答回执回了一句「排队」：这里核对过了，才把 flag 交给 SessionCommandCenter.spawn。
// 核对只认宿主自己的两样记录：
//   1. 本 run 的发起话（permissions/runPolicySnapshot 的 K2 盖章）。只有用户在聊天里打的那句
//      才有发起话；唤醒轮、定时任务、IM 通道、恢复的 run、后台任务里都没有。整句只能是
//      「排队」：引用回执原话、夹着别的请求、模型自己写的「用户已同意排队」都对不上。
//      已配对 IM 另核对本轮通道原文与回执发起人，不借用权限发起话。
//   2. 本会话的未答回执（卡超时、被取消、没处显示时宿主落的那条「请回复排队」）。用户回话时
//      它已经在会话里——所以取本轮之前最近的一张，本轮自己落的回执晚于这句回话，不算；
//      且必须是同一件任务（lane_key 或 submission_key 相同）。
// 一条回执只认一次：认过即作废。同一轮里拿它再排一件别的任务、或换个 submission_key 再排
// 一次，都回到选择卡。卡一旦被回答（排队 / 替换 / 暂不创建），同一件任务的未答回执一并作废。
// 回执只存内存：宿主重启后用户再回「排队」，会重新看到选择卡，点一下即可。
// ============================================================================

import type { ConversationEnvelope } from '../../../../shared/contract/conversationEnvelope';
import { backgroundTaskReply } from '../../../../shared/backgroundTaskReply';
import {
  OVERFLOW_QUEUE_REPLY_MAX_CHARS,
  OVERFLOW_RECEIPT_MAX_SESSIONS,
  OVERFLOW_RECEIPTS_PER_SESSION,
} from '../../../../shared/constants/sessionCommandCenter';
import { buildBackgroundTaskOverflowQuestion } from '../../../../shared/i18n/backgroundTaskOverflow';

/**
 * 模型带了 queue_when_full 而宿主不认的原因；稳定值，只进日志。
 *   no-user-typed-turn             本 run 没有用户打字的发起话：唤醒轮、定时任务、IM 通道、恢复的 run、后台任务。
 *   turn-not-queue-reply           发起话不是一句「排队」；同一轮里卡没等到回答后模型自己重调，就是这一种。
 *   no-open-overflow-receipt       本轮之前没有可答的未答回执：从没出过卡、回执已被认过或作废。
 *   overflow-receipt-task-mismatch 有未答回执，但不是这件任务的（lane_key 与 submission_key 都不同）。
 */
type QueueWhenFullIgnoredReason =
  | 'no-user-typed-turn'
  | 'turn-not-queue-reply'
  | 'no-open-overflow-receipt'
  | 'overflow-receipt-task-mismatch';

type QueueReplyDecision =
  | { authorized: true; receiptId: string }
  | { authorized: false; reason: QueueWhenFullIgnoredReason };

type Choice = 'queue' | 'decline';
interface OverflowReceipt {
  reply?: (choice: Choice) => Promise<void>;
  /** 落进会话记录的那条回执消息的 id，只进日志。 */
  id: string;
  channelAuthor?: string;
  channelMessage?: string;
  laneKey: string;
  submissionKey: string;
  /** 落下这张回执的 run。本轮发起话早于本轮自己落的回执，那句「排队」不是在答它。 */
  openedByRunId: string | undefined;
  /** 已认账的 (runId, submissionKey)：同轮原样幂等重调不告警，换键或换任务不再认第二次。 */
  consumedBy?: { runId: string; submissionKey: string };
}

type TaskIdentity = Pick<OverflowReceipt, 'laneKey' | 'submissionKey'>;

const cards = new Map<string, { sessionId: string; turnId?: string; answer: (choice: Choice) => void }>();

export function bindOverflowCard(sessionId: string, id: string, turnId: string | undefined, answer: (choice: Choice) => void) {
  cards.set(id, { sessionId, turnId, answer });
  return () => { cards.delete(id); };
}

/** Claim synchronously before any asynchronous work. A stale card must never answer its successor. */
export async function answerOverflow(envelope: ConversationEnvelope, requestId?: string): Promise<boolean> {
  const { sessionId } = envelope;
  const choice = backgroundTaskReply(envelope);
  if (!sessionId || !choice) return false;
  const pending = [...cards.entries()].filter(([, card]) => card.sessionId === sessionId);
  if (pending.length || requestId) {
    if (pending.length !== 1 || (requestId && pending[0][0] !== requestId)) return false;
    const [, card] = pending[0];
    if (envelope.expectedTurnId && card.turnId !== envelope.expectedTurnId) return false;
    card.answer(choice);
    return true;
  }
  if (envelope.expectedTurnId) return false;
  const unanswered = receiptsBySession.get(sessionId)?.filter((receipt) => !receipt.consumedBy);
  const receipt = unanswered?.length === 1 ? unanswered[0] : undefined;
  if (!receipt?.reply) return false;
  closeOverflowReceipts(sessionId, receipt);
  await receipt.reply(choice);
  return true;
}

const receiptsBySession = new Map<string, OverflowReceipt[]>();

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 「排队」这个说法只从选择卡文案取，这里不另抄一份。
const queueLabels = (['zh', 'en'] as const).map((locale) => escapeRegExp(
  buildBackgroundTaskOverflowQuestion({ locale, shortName: '', replaceableNames: [] }).queueLabel,
));

// 整句只能是客气话 + 「排队」（含用户照回执原样带上的引号）+ 语气词 / 客套结尾。前后都钉死，且内部分支无嵌套量词：
// 引用回执原话（请回复“排队”）、夹着别的请求、否定（不排队 / 先不排队）、疑问（排队吗）都对不上。
const QUEUE_REPLY_RE = new RegExp(
  String.raw`^(?:(?:好的|好|行|可以|嗯|请|那就|那|麻烦|帮我|加入|加|要|去|okay|ok|sure|yes|yeah|please|go ahead and|go ahead)[，,、\s]*)*`
  + String.raw`["'“”‘’「」『』]?(?:${queueLabels.join('|')})["'“”‘’「」『』]?`
  + String.raw`(?:[吧呀啊啦呗]|\s+(?:it|this|that|please|up))*(?:[，,。\s]*(?:谢谢|多谢|谢了|thanks|thank you))?[。.!！～~\s]*$`,
  'iu',
);

function save(sessionId: string, receipts: OverflowReceipt[]): void {
  if (receipts.length === 0) receiptsBySession.delete(sessionId);
  else receiptsBySession.set(sessionId, receipts);
}

/** 选择卡没等到回答、宿主落了「请回复排队」回执：同一件任务只留最新一张，条数封顶时丢最旧。 */
export function openOverflowReceipt(sessionId: string, receipt: OverflowReceipt): void {
  while (receiptsBySession.size >= OVERFLOW_RECEIPT_MAX_SESSIONS && !receiptsBySession.has(sessionId)) {
    const oldest = receiptsBySession.keys().next().value;
    if (oldest === undefined) break;
    receiptsBySession.delete(oldest);
  }
  const kept = (receiptsBySession.get(sessionId) ?? []).filter((open) => !sameTask(open, receipt));
  save(sessionId, [...kept, receipt].slice(-OVERFLOW_RECEIPTS_PER_SESSION));
}

/** 这件任务的选择卡被回答了（排队 / 替换 / 暂不创建）：它的未答回执不能再当授权。 */
export function closeOverflowReceipts(sessionId: string, task: TaskIdentity): void {
  save(sessionId, (receiptsBySession.get(sessionId) ?? []).filter((open) => !sameTask(open, task)));
}

function sameTask(left: TaskIdentity, right: TaskIdentity): boolean {
  return left.laneKey === right.laneKey || left.submissionKey === right.submissionKey;
}

/**
 * 模型带 queue_when_full 重调时的核对；认了就把那张回执标为已消费（一条回执只排一次，同轮同 submission_key 幂等）。
 * initiatingText 传本 run 顶层前台轮的 K2 发起话，不传子代理、模型参数或工具结果里的任何文字。
 */
export function takeOverflowReceiptForQueueReply(input: TaskIdentity & {
  sessionId: string;
  runId: string | undefined;
  initiatingText: string | undefined;
  channel?: import('../../../channels/channelOverflowTurn').ChannelOverflowTurn;
}): QueueReplyDecision {
  const text = (input.channel ? input.channel.content : input.initiatingText)?.trim();
  if (!text) return { authorized: false, reason: 'no-user-typed-turn' };
  if (text.length > OVERFLOW_QUEUE_REPLY_MAX_CHARS || !QUEUE_REPLY_RE.test(text)) {
    return { authorized: false, reason: 'turn-not-queue-reply' };
  }
  const receipts = receiptsBySession.get(input.sessionId) ?? [];
  if (input.runId !== undefined) {
    const idempotent = receipts.findLast(
      (open) => open.consumedBy?.runId === input.runId && open.consumedBy?.submissionKey === input.submissionKey,
    );
    if (idempotent) return { authorized: true, receiptId: idempotent.id };
  }
  const receipt = receipts.findLast((open) => !open.consumedBy && open.openedByRunId !== input.runId);
  if (!receipt) return { authorized: false, reason: 'no-open-overflow-receipt' };
  if (input.channel && (receipt.channelAuthor !== input.channel.senderId || receipt.channelMessage === input.channel.messageId)) {
    return { authorized: false, reason: 'no-open-overflow-receipt' };
  }
  if (!sameTask(receipt, input)) return { authorized: false, reason: 'overflow-receipt-task-mismatch' };
  if (input.runId !== undefined) {
    receipt.consumedBy = { runId: input.runId, submissionKey: input.submissionKey };
  } else {
    save(input.sessionId, receipts.filter((open) => open !== receipt));
  }
  return { authorized: true, receiptId: receipt.id };
}
