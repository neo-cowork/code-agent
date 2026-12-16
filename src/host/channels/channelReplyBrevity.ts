// ============================================================================
// Channel Reply Brevity（N-CHANNEL-REPLY-BREVITY）
// ----------------------------------------------------------------------------
// IM 回复纪律：① channel 来源的 run 注入回复风格指令——由 orchestrator 在
// executeMessage 里按 messageMetadata.channel 并进 turnSystemContext，只进模型面
// 请求（<user_request> 包裹 + modelFacingUserMessage 投影），落库/展示的用户
// 消息仍是原话；桌面 run 无 metadata.channel，不注入。
// ② 出站软上限：超限不硬截断，按首个段落边界截取并附"全文在 Neo 会话里"提示，
// 全文已由会话记录持久化。Telegram splitMessage 只在软限后仍超平台上限时兜底。
// ③ 开跑回执：收到请求后经同一 send 路径回一句「收到，开始处理：…」。
// ============================================================================

import type { InboundAccessLocale } from './inboundAccessI18n';
import { channelCommandText } from './channelCommandI18n';
import { CHANNEL_REPLY_CHAR_LIMIT_DEFAULT } from '../../shared/constants';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';

export const CHANNEL_REPLY_STYLE_INSTRUCTION = [
  '[IM 回复纪律]',
  '- 单条 IM 回复不超过 150 个汉字：先给结论，再用一行写依据。',
  '- 内容较长时：第一段只写摘要（结论＋一行依据，不超过 150 个汉字），完整内容写在同一条回复的后续段落；只有第一段会发到 IM，其余留在 Neo 会话里。不要为此写文件或创建交付物；第一段里不要提工具失败或权限。用户明确要求文件/文档时除外。',
  '- 不要在 IM 里输出进度播报；只在有结果、需要用户决定、或无法完成时说话。',
].join('\n');

const CHANNEL_REPLY_FULL_TEXT_NOTE = '（完整内容见 Neo 会话）';
const CHANNEL_REPLY_FULL_TEXT_NOTE_EN = '(Full reply in the Neo conversation)';

/**
 * 软上限是「150 个汉字」，按显示宽度量：全角字符（汉字、假名、韩文、全角标点、emoji）记 1，
 * 半角字符记 0.5。按字符数量的话，同样一句话英文只剩一半篇幅——访客的英文拒绝说明还没说到
 * 「去哪放开」就被切在半个单词上（访客真跑实测「→ Allowliste」）。纯中文的量法不变。
 */
const FULL_WIDTH_CHAR = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}\p{Extended_Pictographic}]/u;

function charWidth(char: string): number {
  return FULL_WIDTH_CHAR.test(char) ? 1 : 0.5;
}

function replyWidth(text: string): number {
  let width = 0;
  for (const char of text) width += charWidth(char);
  return width;
}

function sliceToWidth(text: string, limit: number): string {
  let width = 0;
  let end = 0;
  for (const char of text) {
    width += charWidth(char);
    if (width > limit) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** 「完整内容见 Neo 会话」跟着回复本身的语言走，英文回复后面不挂中文。 */
function fullTextNote(text: string): string {
  return detectMessageLanguage(text) === 'en' ? CHANNEL_REPLY_FULL_TEXT_NOTE_EN : CHANNEL_REPLY_FULL_TEXT_NOTE;
}

/** 回执里携带的请求开头长度（字符） */
const ACK_REQUEST_HEAD_CHARS = 30;

export function resolveChannelReplyLimit(configured: unknown): number {
  return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : CHANNEL_REPLY_CHAR_LIMIT_DEFAULT;
}

// 首段只看标题格式，不用长度或标点猜测标题。后续段仍需区分加粗的正文句子。
function isHeadingOnlyParagraph(paragraph: string, index: number): boolean {
  const trimmed = paragraph.trim();
  if (trimmed.includes('\n')) return false;
  return isMarkdownHeading(trimmed) || (index === 0 ? boldOnlyInner(trimmed) : boldHeadingInner(trimmed)) !== undefined;
}

/** 1–6 个 # 加空白起头的 Markdown 标题行 */
function isMarkdownHeading(line: string): boolean {
  return /^#{1,6}\s/.test(line);
}

/**
 * 整行是一对 `**…**` / `__…__` 包住的加粗行时返回里面的文字（收尾的冒号去掉，在标记
 * 里面还是外面都一样）：内部有可见文字，且不再含同一种定界符——`**A** and **B**`、
 * `**Update** — three items` 这类夹着正文的行不算。
 */
function boldOnlyInner(line: string): string | undefined {
  const marked = line.replace(/[：:]\s*$/, '');
  const marker = marked.startsWith('**') ? '**' : marked.startsWith('__') ? '__' : '';
  if (!marker || !marked.endsWith(marker)) return undefined;
  const inner = marked.slice(marker.length, marked.length - marker.length).replace(/[：:]\s*$/, '');
  return /[^\s*_]/.test(inner) && !inner.includes(marker) ? inner : undefined;
}

/** 子句或句末标点（版本号里的点不算）：带逗号、分号或句末标点的加粗行是正文，不是标题 */
const CLAUSE_OR_SENTENCE_PUNCTUATION = /[，,；;。！？!?]|\.(?:\s|$)/;
const INTERNAL_COLON = /[：:]/;

/** 编号标题开头的「1. 」「2) 」：编号里的点不是句末标点 */
const LEADING_ITEM_NUMBER = /^\s*\d{1,3}[.)]\s+/;

function boldHeadingInner(line: string): string | undefined {
  const rawInner = boldOnlyInner(line);
  if (rawInner === undefined) return undefined;
  const inner = rawInner.replace(LEADING_ITEM_NUMBER, '');
  return CLAUSE_OR_SENTENCE_PUNCTUATION.test(inner) ? undefined : inner;
}

// 正文之后仍保留带内部冒号的加粗说明。
function isDroppableHeading(paragraph: string): boolean {
  const trimmed = paragraph.trim();
  if (trimmed.includes('\n')) return false;
  if (isMarkdownHeading(trimmed)) return true;
  const inner = boldHeadingInner(trimmed);
  return inner !== undefined && !INTERNAL_COLON.test(inner);
}

/** 有序列表标记「12. 」：行首的，或列表里夹在括号、空格后面的内联编号 */
const ORDERED_ITEM_MARKER = /(?:^|[\s(（])\d+\.$/;

/** 英文常见缩写里的点（vs. / e.g. / i.e. / Dr. 等）不是句末标点 */
const NON_SENTENCE_ABBREVIATION = /(?:^|[\s(（*_`"“'‘])(?:vs|e\.g|i\.e|mr|mrs|ms|dr|prof|sr|jr|st|approx|dept|est)\.$/i;

/** 句末标点后面紧挨着的收尾符号：引号、括号 */
const CLOSING_MARKS = /^[」』）)】\]”’]*/;

const DOUBLE_UNDERSCORE_TOKEN = /(?<![A-Za-z0-9])__|__(?![A-Za-z0-9])/g;
const UNCLOSED_MARKDOWN_LINK = /\[[^\]\n]*\]\([^)\n]*$/;

function findUnclosedInlineMarker(line: string): { index: number; length: number } | undefined {
  const candidates: Array<{ index: number; length: number }> = [];
  const checkEven = (regex: RegExp, length: number) => {
    let count = 0;
    let lastIndex = -1;
    for (const match of line.matchAll(regex)) {
      count += 1;
      lastIndex = match.index ?? -1;
    }
    if (count % 2 === 1 && lastIndex >= 0) {
      candidates.push({ index: lastIndex, length });
    }
  };
  checkEven(/\*\*/g, 2);
  checkEven(DOUBLE_UNDERSCORE_TOKEN, 2);
  checkEven(/~~/g, 2);
  checkEven(/`/g, 1);

  const linkMatch = UNCLOSED_MARKDOWN_LINK.exec(line);
  if (linkMatch) {
    candidates.push({ index: linkMatch.index, length: linkMatch[0].length });
  }

  if (candidates.length === 0) return undefined;
  return candidates.reduce((earliest, item) => (item.index < earliest.index ? item : earliest));
}

function hasUnclosedInlineMarkdown(line: string): boolean {
  return findUnclosedInlineMarker(line) !== undefined;
}

/** 硬切时修剪半截 Markdown 标记（如切在 `**` 中间或留下未闭合加粗/代码/链接） */
function trimUnclosedTrailingMarkdown(head: string, fullText: string): string {
  let text = head;
  if (text.length < fullText.length) {
    const lastChar = text[text.length - 1];
    if ((lastChar === '*' || lastChar === '_' || lastChar === '~') && fullText[text.length] === lastChar && text[text.length - 2] !== lastChar) {
      text = text.slice(0, -1);
    }
  }
  const lineStart = text.lastIndexOf('\n') + 1;
  const unclosed = findUnclosedInlineMarker(text.slice(lineStart));
  if (!unclosed) return text.trimEnd();

  const cutAt = lineStart + unclosed.index;
  const beforeOnLine = text.slice(lineStart, cutAt).trim();
  if (beforeOnLine && !/^(?:[-*+]|\d+[.)]?)$/.test(beforeOnLine)) {
    return text.slice(0, cutAt).trimEnd();
  }
  // 本行开头就带未闭合定界符（如 `- **超长未闭合加粗...`）：只剥掉那枚定界符保留正文
  if (unclosed.length <= 2) {
    return (text.slice(0, cutAt) + text.slice(cutAt + unclosed.length)).trimEnd();
  }
  return text.trimEnd();
}

/**
 * 切口前最后一个完整句子的末尾下标（句末标点，连同紧挨着它的收尾符号）；找不到返回 -1。
 * 跳过有序列表标记（`1.`）、常见缩写（`vs.`、`e.g.`）以及会留下未闭合行内 Markdown 的切点。
 */
function lastSentenceEnd(head: string): number {
  for (let i = head.length - 1; i > 0; i -= 1) {
    const ch = head[i];
    const isCjk = ch === '。' || ch === '！' || ch === '？';
    const isAscii = ch === '.' || ch === '!' || ch === '?';
    if (!isCjk && !isAscii) continue;

    const lineStart = head.lastIndexOf('\n', i) + 1;
    let end = i + (head.slice(i + 1).match(CLOSING_MARKS)?.[0].length ?? 0);
    // 句号后面的 `**`/`__` 是在关门还是在开门：本行它前面有没配对的定界符，就是在关门，跟着句子走
    const beforePunct = head.slice(lineStart, i);
    if ((beforePunct.match(/\*\*/g)?.length ?? 0) % 2 === 1 && head.startsWith('**', end + 1)) {
      end += 2;
    } else if ((beforePunct.match(DOUBLE_UNDERSCORE_TOKEN)?.length ?? 0) % 2 === 1 && head.startsWith('__', end + 1)) {
      end += 2;
    }

    if (isAscii) {
      const next = head[end + 1];
      if (!next || !/\s/.test(next)) continue;
    }
    if (ch === '.') {
      const lineUpToDot = head.slice(lineStart, i + 1);
      if (ORDERED_ITEM_MARKER.test(lineUpToDot) || NON_SENTENCE_ABBREVIATION.test(lineUpToDot)) continue;
      if (/(?:^|[\s(（*_`"“'‘])(?:fig|no)\.$/i.test(lineUpToDot) && /^\s+\d/.test(head.slice(i + 1))) continue;
    }
    if (hasUnclosedInlineMarkdown(head.slice(lineStart, end + 1))) continue;
    return end;
  }
  return -1;
}

function selectHeadExcerpt(head: string, fullText: string, preserveRawFallback: boolean): string {
  const sentenceEnd = lastSentenceEnd(head);
  const lineEnd = head.lastIndexOf('\n');
  const usableLineEnd = lineEnd > 0 && !isHeadingOnlyParagraph(head.slice(0, lineEnd), 0) ? lineEnd : -1;
  const lead = usableLineEnd > sentenceEnd
    ? head.slice(0, usableLineEnd)
    : sentenceEnd >= 0
      ? head.slice(0, sentenceEnd + 1)
      : '';
  if (lead.trim()) return lead.trimEnd();
  return preserveRawFallback ? head : trimUnclosedTrailingMarkdown(head, fullText);
}

/**
 * 首段是标题时跟在它后面的正文开头：正文段切到 remaining 宽度；被截断时退到切口前最后
 * 一个句末标点（保留标点和紧挨着的收尾符号）或换行（去掉换行），不停在半句话、半个
 * 列表项上；两样都没有才按上限切。
 */
function bodyLeadWithin(body: string, remaining: number): string {
  if (replyWidth(body) <= remaining) return body;
  const trimmed = body.trim();
  const marker = !trimmed.includes('\n') && boldOnlyInner(trimmed) !== undefined
    ? trimmed.slice(0, 2)
    : '';
  const markerWidth = 2 * replyWidth(marker);
  const content = marker ? trimmed.replace(/[：:]\s*$/, '').slice(2, -2) : body;
  const head = sliceToWidth(content, remaining - markerWidth);
  const summary = selectHeadExcerpt(head, content, marker !== '').trimEnd();
  return summary ? `${marker}${summary}${marker}` : '';
}

/**
 * 回复不超限原样返回；超限则按段落累积不超限的前几段，首段本身超限时在该段内
 * 取最近的句末标点（找不到才按上限切），最后附固定提示。正文被截断时，甩在截
 * 断点前的尾部标题段（下面已没有内容）一并丢弃，避免群里出现孤标题；首段是标题
 * 而正文进不来时，标题后面带上正文开头，不只剩一个标题。
 */
export function softLimitChannelReply(text: string, limit: number): string {
  if (replyWidth(text) <= limit) return text;
  const note = fullTextNote(text);
  const paragraphs = text.split(/\n\s*\n/);
  const kept: string[] = [];
  let keptWidth = 0;
  for (const paragraph of paragraphs) {
    const nextWidth = keptWidth ? keptWidth + 1 + replyWidth(paragraph) : replyWidth(paragraph);
    if (nextWidth > limit) break;
    kept.push(paragraph);
    keptWidth = nextWidth;
  }
  // 首个正文段前的标题可以有内部冒号。正文之后仍保留带冒号的加粗说明。
  const firstBodyIndex = paragraphs.findIndex((paragraph, index) => !isHeadingOnlyParagraph(paragraph, index));
  if (kept.length < paragraphs.length) {
    while (kept.length > 0) {
      const last = kept.length - 1;
      if (firstBodyIndex >= 0 && last >= firstBodyIndex && !isDroppableHeading(kept[last])) break;
      kept.pop();
    }
  }
  if (kept.length === 0) {
    // 安全网：即便全部段落都被判成标题（firstBodyIndex === -1），只要首标题后还有段落，
    // 就取后续首个段落做摘要正文；仅当整条回复确实只有唯一一段时才只输出标题。
    const body = firstBodyIndex > 0
      ? paragraphs[firstBodyIndex]
      : firstBodyIndex === -1
        ? (paragraphs.slice(1).find((paragraph) => !isMarkdownHeading(paragraph.trim())) ?? paragraphs[1])
        : undefined;
    if (body) {
      let heading = paragraphs[0];
      let lead = bodyLeadWithin(body, limit - replyWidth(heading) - 1);
      if (!lead || /^(?:[-*+]|\d+[.)]?)$/.test(lead)) {
        // 标题挤掉正文或只剩列表编号时，最多给标题一半宽度，保留成对的加粗标记。
        heading = bodyLeadWithin(heading, limit / 2);
        lead = bodyLeadWithin(body, limit - replyWidth(heading) - 1);
      }
      if (heading && lead) return `${heading}\n\n${lead}\n\n${note}`;
    }
    const head = sliceToWidth(paragraphs[0], limit);
    return `${selectHeadExcerpt(head, paragraphs[0], firstBodyIndex === -1)}\n\n${note}`;
  }
  return `${kept.join('\n\n')}\n\n${note}`;
}

/** 开跑回执：「收到，开始处理：<请求前 30 字>」。空请求返回空串（调用方跳过回执）。 */
export function buildChannelAckText(locale: InboundAccessLocale | undefined, content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return '';
  const head = trimmed.slice(0, ACK_REQUEST_HEAD_CHARS);
  const ellipsized = head + (trimmed.length > head.length ? '…' : '');
  return channelCommandText(locale, 'ackStart').replace('{request}', ellipsized);
}
