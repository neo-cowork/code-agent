import type { Message } from '../../../shared/contract';
import { detectReplyEgressLeaks } from '../../../shared/replyEgressLeakDetect';
import { isToolResultEcho } from '../../../shared/toolResultEcho';

/**
 * 中文对话里，工具调用间的英文过渡句不给用户看（不翻译、不重写，原文留在 metadata）。
 * 只认「带工具调用 + english_reply_to_zh」；最终答复与用户要求英文的情形仍走观测。
 */
export function isEnglishNarrationForZh(content: string, userPrompt: string, hasToolCalls: boolean): boolean {
  if (!hasToolCalls || !content) return false;
  return detectReplyEgressLeaks(content, userPrompt, { hasToolCalls: true }).categories.includes('english_reply_to_zh');
}

/** 落库/发事件给用户看的副本：被抑制的旁白正文清空，原文放 metadata。内存里给模型的原消息不动。 */
export function userFacingMessage(message: Message): Message {
  if (!message.metadata?.narrationSuppressed) return message;
  return {
    ...message,
    content: '',
    ...(message.contentParts
      ? { contentParts: message.contentParts.map((part) => (part.type === 'text' ? { ...part, text: '' } : part)) }
      : {}),
    metadata: { ...message.metadata, suppressedNarration: message.content },
  };
}

/** Text persisted for the chat, excluding ordered tool-only parts and result echoes. */
export function visibleAssistantText(message: Message): string {
  if (message.role !== 'assistant' || message.isMeta) return '';
  const { content, contentParts } = userFacingMessage(message);
  if (!contentParts?.some((part) => part.type === 'tool_call')) {
    return isToolResultEcho(content) ? '' : content.trim();
  }
  const textParts = contentParts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : []);
  const texts = !textParts.some(Boolean) && textParts.length ? [content.trim()] : textParts;
  return texts.filter((text) => text && !isToolResultEcho(text)).join('\n\n');
}

const CJK_RE = /[\u3400-\u9fff]/;
const COMPLETE_LINE_OR_SENTENCE_RE = /[\n。！？；]|[.!?;](?=\s|$)/;
const ENGLISH_PROBE = 'This is a plain English sentence used to probe the language the user asked for.';

/**
 * 中文请求先缓冲流式正文。累计文本出现中文、代码围栏，或到达句尾或行尾且未命中旁白检测时，
 * 按原序放出缓冲并转为直通。收尾时对仍在缓冲的文本执行整段检测，仅丢弃带工具调用的英文旁白。
 * 用户是英文 / 要求英文时（探针句不被判英文旁白）整个闸门不启用。
 */
export function createNarrationHold(userPrompt: string, emit: (text: string) => void): {
  emit(text: string): void;
  settle(hasToolCalls: boolean): void;
} {
  const held: string[] = [];
  let all = '';
  let passing = !isEnglishNarrationForZh(ENGLISH_PROBE, userPrompt, true);
  const release = (): void => { for (const piece of held.splice(0)) emit(piece); };
  return {
    emit(text) {
      if (passing) { emit(text); return; }
      held.push(text);
      all += text;
      if (CJK_RE.test(all) || all.includes('```') || (
        COMPLETE_LINE_OR_SENTENCE_RE.test(all) && all.trim() && !isEnglishNarrationForZh(all, userPrompt, true)
      )) {
        passing = true;
        release();
      }
    },
    settle(hasToolCalls) {
      if (!(hasToolCalls && isEnglishNarrationForZh(all, userPrompt, true))) release();
      held.length = 0;
    },
  };
}
