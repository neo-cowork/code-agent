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

// 首行只看标题格式，后续行按自身内容区分小标题和加粗正文。
function isHeadingOnlyParagraph(paragraph: string, index: number): boolean {
  return paragraph.trim().split('\n').every((line, offset) => {
    const trimmed = line.trim();
    return isMarkdownHeading(trimmed)
      || (index === 0 && offset === 0 ? boldOnlyInner(trimmed) : boldHeadingInner(trimmed, true)) !== undefined;
  });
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
const CJK_IDEOGRAPH = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

const NUMBERED_SECTION = /^\s*第\s*[零〇一二三四五六七八九十百千万两0-9０-９]+\s*(?:章|节|部分|篇)\s*[：:]/;

/** 编号标题开头的「1. 」「2) 」：编号里的点不是句末标点 */
const LEADING_ITEM_NUMBER = /^\s*\d{1,3}[.)]\s+/;

function boldHeadingInner(line: string, leading = false): string | undefined {
  const rawInner = boldOnlyInner(line);
  if (rawInner === undefined) return undefined;
  const inner = rawInner.replace(LEADING_ITEM_NUMBER, '');
  // 只在正文之前允许一个收尾问号。带内部冒号的问句仍按正文处理。
  const check = leading && !INTERNAL_COLON.test(inner) ? inner.replace(/[？?]\s*$/, '') : inner;
  if (CLAUSE_OR_SENTENCE_PUNCTUATION.test(check)) return undefined;
  // 中文冒号说明即使后接小标题也是正文。只有显式编号的章节前缀能标明节标题。
  if (leading && INTERNAL_COLON.test(inner) && CJK_IDEOGRAPH.test(inner) && !NUMBERED_SECTION.test(inner)) {
    return undefined;
  }
  return inner;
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

/**
 * 切口前最后一个完整句子的末尾下标（句末标点，连同紧挨着它的收尾符号）；找不到返回 -1。
 * 有序列表标记「12. 」不是句末：在那里断，IM 里只剩一个孤零零的「1.」。
 */
function lastSentenceEnd(head: string): number {
  let at = Math.max(head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'), head.lastIndexOf('! '), head.lastIndexOf('? '));
  for (let dot = head.lastIndexOf('. '); dot > at; dot = head.lastIndexOf('. ', dot - 1)) {
    const line = head.slice(head.lastIndexOf('\n', dot) + 1, dot + 1);
    if (NON_SENTENCE_ABBREVIATION.test(line)) continue;
    if (/(?:^|[\s(（*_`"“'‘])(?:fig|no)\.$/i.test(line) && /^\s+\d/.test(head.slice(dot + 1))) continue;
    if (!ORDERED_ITEM_MARKER.test(line) && (line.match(/\*\*|__/g)?.length ?? 0) % 2 === 0) {
      at = dot;
      break;
    }
  }
  if (at <= 0) return -1;
  return at + (head.slice(at + 1).match(CLOSING_MARKS)?.[0].length ?? 0);
}

// 只修复切口跨过的强调。路径通配符和单词内部的双下划线是字面量。
function balanceCut(head: string, end: number, source: string): string {
  // 宽度切口可能只容得下闭合符的一部分。
  if (end === head.length && source[end] === head[end - 1] && /[*_]/.test(source[end])) {
    while (end > 0 && head[end - 1] === source[head.length]) end--;
  }
  const open = new Map<string, number>();
  for (const match of head.matchAll(/\*{2,3}|_{2,3}/g)) {
    const marker = match[0];
    const at = match.index;
    if (at > end || (at === end && source[at + marker.length] === marker[0])) break;
    const before = source[at - 1] ?? '';
    const after = source[at + marker.length] ?? '';
    if (before === '/' && after === '/') continue;
    if (marker.startsWith('_') && /\w/.test(before) && /\w/.test(after)) continue;
    if (open.has(marker)) {
      open.delete(marker);
      end = Math.max(end, at + marker.length);
    } else if (at < end && !/\s/.test(after)) {
      open.set(marker, at);
    }
  }
  let result = head.slice(0, end);
  for (const [marker, at] of [...open].reverse()) {
    if (at + marker.length === end || source.includes(marker, end)) {
      result = result.slice(0, at) + result.slice(at + marker.length);
    }
  }
  // 行内代码和链接被截断时，去掉末行不完整的部分。
  const start = result.lastIndexOf('\n') + 1;
  const line = result.slice(start);
  const link = /\[[^\]\n]*\]\([^ )\n]*$/.exec(line);
  if (link) result = result.slice(0, start + link.index);
  if ((result.slice(start).match(/`/g)?.length ?? 0) % 2 === 1) {
    const tick = result.lastIndexOf('`');
    result = tick === start ? result.slice(0, tick) + result.slice(tick + 1) : result.slice(0, tick);
  }
  return result.trimEnd();
}

function hasLeadText(lead: string, partial = true): boolean {
  const plain = lead.replace(/[*_#]/g, '').trim();
  return !!plain && !/^(?:[-+]|\d+[.)])$/.test(plain) && !(partial && /^\d+$/.test(plain));
}

// 混合段开头的标题行不占正文预算；只有后面确有非标题行时才去掉，纯标题输入保持原行为。
function skipLeadingHeadingLines(body: string): string {
  let rest = body;
  let skipped = false;
  while (rest) {
    const newline = rest.indexOf('\n');
    const line = newline >= 0 ? rest.slice(0, newline) : rest;
    if (!isHeadingOnlyParagraph(line, 1)) return skipped ? rest : body;
    if (newline < 0) return body;
    rest = rest.slice(newline + 1);
    skipped = true;
  }
  return body;
}

/**
 * 首段是标题时跟在它后面的正文开头：正文段切到 remaining 宽度；被截断时退到切口前最后
 * 一个句末标点（保留标点和紧挨着的收尾符号）或换行（去掉换行），不停在半句话、半个
 * 列表项上；两样都没有才按上限切。
 */
function bodyLeadWithin(body: string, remaining: number): string {
  const source = skipLeadingHeadingLines(body);
  if (replyWidth(source) <= remaining) return source;
  const trimmed = source.trim();
  const marker = !trimmed.includes('\n') && boldOnlyInner(trimmed) !== undefined
    ? trimmed.slice(0, 2)
    : '';
  const markerWidth = 2 * replyWidth(marker);
  const content = marker ? trimmed.replace(/[：:]\s*$/, '').slice(2, -2) : source;
  const head = sliceToWidth(content, remaining - markerWidth);
  const sentenceEnd = lastSentenceEnd(head);
  const lineEnd = head.lastIndexOf('\n');
  const end = Math.max(lineEnd, sentenceEnd + 1);
  const summary = balanceCut(head, head.slice(0, end).trim() ? end : head.length, content);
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
  // 空行和独立的标记行不能成为首个正文段。完整的数字行仍是内容。
  const sections = text.split(/\n\s*\n/).flatMap(paragraph => {
    const lines = paragraph.split('\n');
    const first = lines.findIndex(line => hasLeadText(line, false));
    if (first < 0) return [];
    const prefixWidth = lines.slice(0, first).reduce((width, line) => width + replyWidth(line + '\n'), 0);
    const content = lines.slice(first).filter(line => hasLeadText(line, false)).join('\n');
    return [{ content, prefixWidth }];
  });
  const paragraphs = sections.map(section => section.content);
  if (!paragraphs.length) return note;
  const kept: string[] = [];
  let keptWidth = 0;
  for (const paragraph of paragraphs) {
    const nextWidth = keptWidth ? keptWidth + 1 + replyWidth(paragraph) : replyWidth(paragraph);
    if (nextWidth > limit) break;
    kept.push(paragraph);
    keptWidth = nextWidth;
  }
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
    let body = firstBodyIndex > 0
      ? paragraphs[firstBodyIndex]
      : firstBodyIndex === -1
        ? (paragraphs.slice(1).find((paragraph) => !isMarkdownHeading(paragraph.trim())) ?? paragraphs[1])
        : undefined;
    let heading = paragraphs[0];
    let separator = '\n\n';
    // Markdown 标题也能直接换行接正文。只有截断时才需要为下一行留位置。
    const newline = heading.indexOf('\n');
    if (newline >= 0 && isHeadingOnlyParagraph(heading.slice(0, newline), 0)) {
      if (!body) {
        body = heading.slice(newline + 1);
        if (/^[-*+]\s/.test(body)) separator = '\n';
      }
      heading = heading.slice(0, newline);
    }
    if (body) {
      // 首次试切保留原始列表前缀占用的宽度，重试才跳过孤立标记行。
      const remaining = limit - replyWidth(heading) - 1;
      const prefixWidth = firstBodyIndex > 0 ? sections[firstBodyIndex].prefixWidth : 0;
      let lead = bodyLeadWithin(body, remaining - prefixWidth);
      if (!hasLeadText(lead)) {
        // 标题挤掉正文或只剩列表编号时，最多给标题一半宽度，保留成对的加粗标记。
        heading = bodyLeadWithin(heading, limit / 2);
        lead = bodyLeadWithin(body, limit - replyWidth(heading) - 1);
      }
      if (hasLeadText(heading) && hasLeadText(lead)) return `${heading}${separator}${lead}\n\n${note}`;
      const bodyOnly = bodyLeadWithin(body, limit);
      return hasLeadText(bodyOnly, false) ? `${bodyOnly}\n\n${note}` : note;
    }
    const head = sliceToWidth(paragraphs[0], limit);
    const completeItem = /^[-*+]\s/.test(head) ? head.lastIndexOf('\n') - 1 : -1;
    const cut = Math.max(lastSentenceEnd(head), completeItem);
    const summary = firstBodyIndex === -1 ? head : balanceCut(head, cut >= 0 ? cut + 1 : head.length, paragraphs[0]);
    const lastLine = summary.lastIndexOf('\n');
    const partial = /[.)0-9]/.test(paragraphs[0].charAt(head.length));
    if (lastLine >= 0 && !hasLeadText(summary.slice(lastLine + 1), partial)) {
      return `${summary.slice(0, lastLine)}\n\n${note}`;
    }
    return `${summary}\n\n${note}`;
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
