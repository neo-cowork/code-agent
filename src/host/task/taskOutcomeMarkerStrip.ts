// ============================================================================
// taskOutcomeMarkerStrip - 后台助手结局标记（__NEO_TASK_OUTCOME__）的剥除原语
// 后台助手最后一条回复的第一行是这条内部协议标记；host 读完结局后要把它从一切对外文字里去掉
// （落库的消息、转发的事件、流式快照、遥测里的模型原文）。
// 本模块零运行时依赖：会话、快照、遥测这些轻量模块都要用，不能把 task 层别的依赖带进去。
// ============================================================================

import type { Message } from '../../shared/contract';
import type { TaskOutcome } from '../../shared/contract/backgroundTask';

export const TASK_OUTCOME_MARKER = '__NEO_TASK_OUTCOME__';

export type FenceOpening = { char: '`' | '~'; len: number };

/** 这一行是不是代码块围栏的开头（Markdown 写法：三个及以上的反引号或波浪号）。 */
export function findFenceOpening(line: string): FenceOpening | null {
  const backtick = /^\s*(`{3,})[^`]*$/.exec(line);
  if (backtick) return { char: '`', len: backtick[1].length };
  const tilde = /^\s*(~{3,}).*$/.exec(line);
  if (tilde) return { char: '~', len: tilde[1].length };
  return null;
}

export function isFenceClosing(line: string, opening: FenceOpening): boolean {
  const trimmed = line.trim();
  if (trimmed.length < opening.len) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== opening.char) return false;
  }
  return true;
}

/** 文本末尾可能是标记开头的最长字符数；这一截要等后面的文字到了才知道是不是标记。 */
export function outcomeMarkerPrefixTailLength(text: string): number {
  const maxLen = Math.min(text.length, TASK_OUTCOME_MARKER.length - 1);
  for (let len = maxLen; len >= 1; len--) {
    if (TASK_OUTCOME_MARKER.startsWith(text.slice(text.length - len))) return len;
  }
  return 0;
}

/** 含标记的开围栏只保留围栏定界符本身，去掉夹带标记的信息串。 */
function cleanFenceOpening(line: string): string {
  return /^(\s*[`~]{3,})/.exec(line)?.[1] ?? '';
}

/**
 * 含标记的行整行去掉。标记独占一个代码块围栏时（去掉标记后围栏里只剩空白），围栏两行也一起去掉，
 * 否则会给用户留下一个空代码块。开围栏那一行本身带标记时，围栏仍有正文就只留干净的定界符（闭合时）
 * 或省去未闭合的开围栏，绝不把信息串里的标记放出去。
 */
function dropOutcomeMarkerLines(source: string): string {
  const lines = source.split('\n');
  const kept: string[] = [];
  let fence: { opening: FenceOpening; open: string; openHadMarker: boolean; inner: string[]; hadMarker: boolean } | null = null;

  const closeFence = (closeLine?: string): void => {
    if (!fence) return;
    const markerOnly = fence.hadMarker && fence.inner.every((line) => line.trim() === '');
    if (!markerOnly) {
      if (!fence.openHadMarker || closeLine !== undefined) {
        kept.push(fence.open);
      }
      kept.push(...fence.inner);
      if (closeLine !== undefined) kept.push(closeLine);
    }
    fence = null;
  };

  for (const line of lines) {
    if (fence) {
      if (isFenceClosing(line, fence.opening)) {
        closeFence(line);
      } else if (line.includes(TASK_OUTCOME_MARKER)) {
        fence.hadMarker = true;
      } else {
        fence.inner.push(line);
      }
      continue;
    }
    const opening = findFenceOpening(line);
    if (opening) {
      const openHadMarker = line.includes(TASK_OUTCOME_MARKER);
      fence = {
        opening,
        open: openHadMarker ? cleanFenceOpening(line) : line,
        openHadMarker,
        inner: [],
        hadMarker: openHadMarker,
      };
    } else if (!line.includes(TASK_OUTCOME_MARKER)) {
      kept.push(line);
    }
  }
  closeFence();
  return kept.join('\n');
}

/** 剥掉含结局标记的行；文本里没有标记时原样返回。 */
export function stripTaskOutcomeMarker(text: string): string {
  if (!text.includes(TASK_OUTCOME_MARKER)) return text;
  return dropOutcomeMarkerLines(text).trim();
}

/** 句子里的结局标记，连同它后面那段 JSON（花括号最多套一层）和两侧的空格、制表符。 */
const OUTCOME_MARKER_TOKEN = new RegExp(
  `[ \\t]*${TASK_OUTCOME_MARKER}(?:\\s*\\{(?:[^{}]|\\{[^{}]*\\})*\\})?[ \\t]*`,
  'g',
);
const CJK_PUNCTUATION = /[\u3000-\u303f\uff00-\uffef]/;

/**
 * 句子里夹着的结局标记抠掉，其余文字保留。结局 reason 这种「一句话就是全部内容」的字段不能按行丢
 * （stripTaskOutcomeMarker 会把有用的话一起丢掉）：这里只抠标记本身，连同它后面那段 JSON；
 * 标记两侧原本有空白时并成一个空格，紧挨中文标点的那一侧不留。标记独占一行时这一行整行去掉。
 * 没有标记时原样返回。
 */
export function removeTaskOutcomeMarkerTokens(text: string): string {
  if (!text.includes(TASK_OUTCOME_MARKER)) return text;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes(TASK_OUTCOME_MARKER)) {
      kept.push(line);
      continue;
    }
    const cleaned = line.replace(OUTCOME_MARKER_TOKEN, (token: string, offset: number) => {
      const before = line.slice(0, offset);
      const after = line.slice(offset + token.length);
      const hadSpace = /^[ \t]/.test(token) || /[ \t]$/.test(token);
      const flush = CJK_PUNCTUATION.test(before.at(-1) ?? '') || CJK_PUNCTUATION.test(after[0] ?? '');
      return hadSpace && !flush && before && after ? ' ' : '';
    });
    if (cleaned.trim()) kept.push(cleaned);
  }
  return kept.join('\n').trim();
}

/**
 * 出错文案里的结局标记抠掉。异常文案会引到助手原话（把助手回复当 JSON 解析时的报错就带原文片段），
 * 而出错文案是直接给用户看的：进会话状态、终态事件之前先抠，订阅出错事件的每一方拿到的都是干净文字。
 * 没有标记时原样返回（空串也原样）；抠完什么都不剩时用 fallback。
 */
export function stripTaskOutcomeMarkerFromError(message: string, fallback = 'Unknown error'): string {
  if (!message.includes(TASK_OUTCOME_MARKER)) return message;
  return removeTaskOutcomeMarkerTokens(message) || fallback;
}

/** 进行中的流式文本：除了完整标记行，末尾那半截可能是标记的文字也先不显示。 */
export function stripStreamingTaskOutcomeMarker(text: string, isFinal = false): string {
  const stripped = stripTaskOutcomeMarker(text);
  if (isFinal) return stripped;
  const tail = outcomeMarkerPrefixTailLength(stripped);
  if (tail === 0) return stripped;
  const head = stripped.slice(0, stripped.length - tail);
  const nonBlank = head.split('\n').filter((line) => line.trim() !== '');
  // 切掉半截标记后只剩一个开围栏：这个围栏同样先不显示。
  if (nonBlank.length === 1 && findFenceOpening(nonBlank[0])) return '';
  return head;
}

const OUTCOME_STATUSES = new Set(['done', 'partial', 'failed']);
const OUTCOME_REASON_MAX_CHARS = 300;

/** 读第一行的结构化结局标记并返回剥掉标记后的文本；别处出现的标记只剥不认。 */
export function extractTaskOutcome(text: string | undefined): { text: string; outcome?: TaskOutcome; remainingWork?: true; otherWork?: string } {
  const source = text?.trim() ?? '';
  if (!source.includes(TASK_OUTCOME_MARKER)) return { text: source };
  const lines = source.split('\n');
  let outcome: TaskOutcome | undefined;
  let remainingWork: true | undefined;
  let otherWork: string | undefined;
  const first = lines[0]?.trim() ?? '';
  if (first.startsWith(TASK_OUTCOME_MARKER)) {
    try {
      const parsed = JSON.parse(first.slice(TASK_OUTCOME_MARKER.length)) as Partial<Record<'status' | 'reason' | 'remainingWork' | 'otherWork', unknown>>;
      if (typeof parsed.status === 'string' && OUTCOME_STATUSES.has(parsed.status)) {
        const reason = typeof parsed.reason === 'string'
          ? removeTaskOutcomeMarkerTokens(parsed.reason).trim().slice(0, OUTCOME_REASON_MAX_CHARS)
          : '';
        outcome = { status: parsed.status as TaskOutcome['status'], ...(reason ? { reason } : {}) };
        if (parsed.remainingWork === true) remainingWork = true;
        if (typeof parsed.otherWork === 'string') otherWork = parsed.otherWork.trim();
      }
    } catch {
      // 标记坏了：仍然剥掉，不当作任何结局。
    }
  }
  const kept = stripTaskOutcomeMarker(source);
  return { text: kept, outcome, remainingWork, otherWork };
}


function cloneWithPropertyDescriptors<T extends object>(source: T): T {
  return Object.create(Object.getPrototypeOf(source) as object | null, Object.getOwnPropertyDescriptors(source)) as T;
}

/**
 * 助手消息去掉结局标记后的副本：正文、分段正文、思考原文里的标记行都剥掉。
 * 需要改时返回新对象，绝不原地改调用方传入的消息（编排器内存里那份还要留给结局判定读标记）；
 * 没有标记时返回原对象。不可枚举属性原样带过去（含「已由上下文装配落库」的 symbol 标记）。
 * 没带 role 的补丁按助手正文处理。
 */
export function withoutTaskOutcomeMarker<T extends Partial<Message>>(message: T): T {
  if (message.role !== undefined && message.role !== 'assistant') return message;

  const content = typeof message.content === 'string' ? stripTaskOutcomeMarker(message.content) : message.content;
  const thinking = typeof message.thinking === 'string' ? stripTaskOutcomeMarker(message.thinking) : message.thinking;
  const reasoning = typeof message.reasoning === 'string' ? stripTaskOutcomeMarker(message.reasoning) : message.reasoning;

  let contentParts = message.contentParts;
  if (message.contentParts) {
    const nextParts: NonNullable<Message['contentParts']> = [];
    let partsChanged = false;
    for (const part of message.contentParts) {
      if (part.type !== 'text') {
        nextParts.push(part);
        continue;
      }
      const text = stripTaskOutcomeMarker(part.text);
      partsChanged ||= text !== part.text;
      if (text) nextParts.push(text === part.text ? part : { ...part, text });
    }
    if (partsChanged) contentParts = nextParts;
  }

  if (content === message.content && thinking === message.thinking && reasoning === message.reasoning && contentParts === message.contentParts) {
    return message;
  }

  const copy = cloneWithPropertyDescriptors(message);
  const parsed = typeof message.content === 'string' ? extractTaskOutcome(message.content) : undefined;
  if (parsed?.outcome) {
    copy.metadata = {
      ...copy.metadata,
      taskOutcome: {
        ...parsed.outcome,
        ...(parsed.remainingWork ? { remainingWork: true as const } : {}),
        ...(parsed.otherWork ? { otherWork: parsed.otherWork } : {}),
      },
    };
  }
  if (content !== message.content) copy.content = content;
  if (thinking !== message.thinking) copy.thinking = thinking;
  if (reasoning !== message.reasoning) copy.reasoning = reasoning;
  if (contentParts !== message.contentParts) copy.contentParts = contentParts;
  return copy;
}
