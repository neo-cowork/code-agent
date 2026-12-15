// 提问卡片打开时，composer 里的文字是卡片的答案，而不是排队消息。
// 单问题 + 纯文本 → 当作该卡片的回答；多问题 / 带附件或引用 → 提示后拦下，永不入队。
import { useMemo } from 'react';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { backgroundTaskReply } from '@shared/backgroundTaskReply';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../../hooks/useI18n';
import { toast } from '../../../../hooks/useToast';
import ipcService from '../../../../services/ipcService';
import { useSessionStore } from '../../../../stores/sessionStore';

export function routeOverflowReply(sessionId: string | null, envelope: ConversationEnvelope) {
  if (!sessionId || (envelope.sessionId && envelope.sessionId !== sessionId) || !backgroundTaskReply(envelope)) return;
  const requests = useSessionStore.getState().pendingUserQuestionsBySessionId.get(sessionId);
  const cards = requests?.filter((request) => request.backgroundTaskOverflow) ?? [];
  if (cards.length > 1 || (requests?.length && !cards.length && !requests[0].requesterTaskId)) return;
  const cardId = cards[0]?.id;
  return ipcService.invokeDomain<boolean>(IPC_DOMAINS.AGENT, 'answerOverflow', { ...envelope, sessionId, cardId })
    .then((handled) => {
      // A racing click may already have closed this specific card. Never send its answer to another turn.
      if (cardId) useSessionStore.getState().clearPendingUserQuestion({ id: cardId, sessionId });
      return Boolean(cardId) || handled === true;
    });
}

/**
 * 返回 undefined = 没有待答卡片，调用方继续走原有路径（同步返回，不多引入一个 await 微任务）；
 * 否则是该次提交最终结果的 Promise。
 */
export function routeEnvelopeToQuestionCard(
  sessionId: string | null,
  envelope: ConversationEnvelope,
  hint: string,
): Promise<boolean> | undefined {
  if (!sessionId) return undefined;
  const request = useSessionStore.getState().pendingUserQuestionsBySessionId.get(sessionId)?.[0];
  if (!request) return undefined;

  const text = envelope.content.trim();
  const plainText =
    text.length > 0 &&
    !(envelope.attachments?.length) &&
    !(envelope.context?.sessionReferences?.length) &&
    !(envelope.context?.artifactReferences?.length);
  const [question] = request.questions;
  // Queue and decline use answerOverflow. An exact remaining option still
  // belongs to the card. Free text continues through normal intake.
  if (request.backgroundTaskOverflow && (!plainText || !question?.options.some(({ label }) => label === text))) {
    return undefined;
  }
  if (!plainText || request.questions.length !== 1 || !question) {
    toast.warning(hint);
    return Promise.resolve(false);
  }

  return ipcService
    .invoke(IPC_CHANNELS.USER_QUESTION_RESPONSE, {
      requestId: request.id,
      answers: { [question.header]: question.multiSelect ? [text] : text },
    })
    .then(() => {
      useSessionStore.getState().clearPendingUserQuestion({ id: request.id, sessionId });
      return true;
    })
    .catch(() => false);
}

/**
 * 提问卡片打开时的 composer 占位（与 routeEnvelopeToQuestionCard 同一条判据）：
 * 单问题 → Enter 就是作答；多问题 → 引导回卡片作答；没有待答卡片 → undefined（沿用原占位）。
 */
export function useQuestionCardPlaceholder(sessionId: string | null): string | undefined {
  const { t } = useI18n();
  const request = useSessionStore((s) => (sessionId ? s.pendingUserQuestionsBySessionId.get(sessionId)?.[0] : undefined));
  return useMemo(
    () => (request ? (request.questions.length === 1 ? t.userQuestion.composerAnswerPlaceholder : t.userQuestion.composerHint) : undefined),
    [request, t],
  );
}
