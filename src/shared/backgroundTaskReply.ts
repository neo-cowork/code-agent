import { OVERFLOW_QUEUE_REPLY_MAX_CHARS } from './constants/sessionCommandCenter';
import type { ConversationEnvelope } from './contract/conversationEnvelope';
import { matchOverflowReply } from './i18n/backgroundTaskOverflow';

/** Only a standalone chat answer. Do not strip quotes, questions or embedded instructions. */
export function backgroundTaskReply({ content, attachments, context, options }: ConversationEnvelope) {
  if (typeof content !== 'string' || content.length > OVERFLOW_QUEUE_REPLY_MAX_CHARS
    || attachments?.length || context?.sessionReferences?.length || context?.artifactReferences?.length
    || context?.clientSurface || context?.mcpAppSource || context?.delegationOrigin || context?.routing?.targetAgentIds?.length
    || context?.memoryTainted || context?.selectedPromptCommand || context?.pendingCommand
    || options?.goal || options?.inputSource === 'automation' || options?.historyVisibility === 'meta'
    || options?.inputHistoryVisibility === 'meta' || options?.resumeExistingDurableRun
    || options?.displayContent !== undefined || options?.initiatingUserText !== undefined) return;
  return matchOverflowReply(content);
}
