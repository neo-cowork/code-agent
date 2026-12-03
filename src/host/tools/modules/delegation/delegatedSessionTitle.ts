// ============================================================================
// delegatedSessionTitle — delegate_session create_new 的确定性会话标题
// 新会话的侧栏标题（createSession）与回执 targetName 共用这一个短主题；
// 纯文本变换，不读时钟、数据库或 IO。
// 不加 `...` 后缀：isProvisionalAutoTitle 会把「首行前缀 + ...」当自动临时档，
// 让智能标题回头改写；单个 `…`（U+2026）没有这个形状，标题落库后保持稳定。
// ============================================================================

import { hostDelegatedSessionTitleCopy } from '../../../../shared/i18n/hostDelegatedSessionTitleCopy';
import type { HostUiLocale } from '../../../config/hostUiLocale';

/** 标题上限，按 code points 数（不是 UTF-16 单元），emoji 与增补平面字符安全。 */
const MAX_TITLE_CODE_POINTS = 20;

/** 末词是文件扩展名时，允许整段保留的上限（仍按 code points）。 */
const MAX_EXTENSION_TITLE_CODE_POINTS = 24;

/** 句读断点：第一个断点符处截断，断点符与其后的内容不进标题。
 * `.` 只在后面是空白或行尾时才算断点，文件名里的点（weekly.md、v1.2）不断。 */
const CLAUSE_BREAK = /(?:\.(?=\s|$)|[!?;，。！？；])/;

/** 最后一个空白分隔的词以文件扩展名结尾（`.md`、`.csv`）。 */
const FILE_EXTENSION_TOKEN = /\.[A-Za-z0-9]{1,5}$/;
// A conjunction followed by another absolute path can end a file token.
const ABSOLUTE_FILE_PATH = /(^|[\s:：,，、。!?！？;；()（）"'`“”‘’「」『』]|以及|[和与或及跟])((?:[A-Za-z]:[\\/]|\/)(?![\\/])[^\s,，、。!?！？;；()（）"'`“”‘’「」『』]*?\.[A-Za-z0-9]{1,5}\.?)(?=$|[\s,，、。!?！？;；()（）"'`“”‘’「」『』]|(?:以及|[和与或及跟])(?:[A-Za-z]:[\\/]|\/)(?![\\/]))/g;
const FILE_PATH_NOTE = /^\s*[（(](?:文件名|相对工作区路径(?:为)?)\s*([^\s,，()（）]+)(?:[，,]\s*位于工作区根目录(?:[，,]\s*已确认存在)?)?[）)]/u;
const CJK_LETTER = /(?=\p{Letter})[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const DIRECT_FILE_DELETE = /^(?:please\s+)?(?:(?:delete|remove|erase)(?:\s+(?:only|the|a|this|temporary|file|named|called))*|rm(?:\s+--?[\w-]*)*)$/i;
const DIRECT_CHINESE_FILE_DELETE = /^(?:请\s*)?(?:只|仅)?(?:删除|删掉)\s*(?:(?:工作区(?:里|内|中)?的)?(?:这个|一个|指定的)?文件)?\s*(?:[（(]用户已明确要求删除(?:[，,]\s*走删除确认卡片即可)?[）)]\s*)?(?:[:：]\s*)?(?:绝对路径\s*)?$/u;
const DELETE_SENTENCE_END = /[。!?！？]|\.(?=\s|$)/u;
const CHINESE_DELETE_FOLLOW_UP = /^(?:用户已明确要求删除该文件|删除后请?确认(?:该)?文件已?不存在(?:[，,]\s*并(?:报告|汇报)结果)?|只(?:需)?删(?:除)?这一个文件(?:[，,]\s*不要动其他(?:内容|文件))?)$/u;

/** 两端要去掉的引号（直弯、中西式）。 */
const EDGE_QUOTES = /^["'`“”‘’「」『』《》〈〉]+|["'`“”‘’「」『』《》〈〉]+\s*$/g;

/** 行首列表标记：符号弹点（`- ` 等），或编号（`1. ` / `1)` / `1、`）。 */
const LEADING_SYMBOL_MARKER = /^[-*•·–+]\s+/;
const LEADING_NUMBER_MARKER = /^\d{1,3}(?:[．.]\s+|[、)]\s*)/;

function stripEdges(value: string): string {
  let current = value.trim();
  for (;;) {
    const next = current
      .replace(LEADING_SYMBOL_MARKER, '')
      .replace(LEADING_NUMBER_MARKER, '')
      .replace(EDGE_QUOTES, '')
      .trim();
    if (next === current) return current;
    current = next;
  }
}

function keepsFileExtension(topic: string, pointCount: number): boolean {
  if (pointCount > MAX_EXTENSION_TITLE_CODE_POINTS) return false;
  const lastToken = topic.split(/\s+/).at(-1) ?? '';
  return FILE_EXTENSION_TOKEN.test(lastToken);
}

function localizeChineseTopic(topic: string, hasMultipleAbsolutePaths: boolean): string {
  const tokens = topic.split(/[\s:：]+/);
  const files: Array<{ name: string; index: number }> = [];
  const words = tokens.filter((token, index) => {
    const name = token.replace(/,$/, '').replace(EDGE_QUOTES, '').split(/[/\\]/).at(-1) ?? '';
    if (!FILE_EXTENSION_TOKEN.test(name)) return true;
    files.push({ name, index });
    return false;
  }).join(' ');
  // A single compact CJK topic like 看报告.pdf is also a valid short title.
  if (CJK_LETTER.test(words) || (!words && files.length === 1 && CJK_LETTER.test(topic))) return topic;
  const copy = hostDelegatedSessionTitleCopy.zh;
  const [file] = files;
  return !hasMultipleAbsolutePaths && files.length === 1 && DIRECT_FILE_DELETE.test(tokens.slice(0, file.index).join(' '))
    ? copy.deleteFile(file.name)
    : copy.fallback;
}

function readTopic(line: string): string {
  const beforeBreak = line.split(CLAUSE_BREAK, 1)[0];
  return stripEdges(beforeBreak).replace(/\s+/g, ' ').trim();
}

function truncateTopic(topic: string): string {
  const points = [...topic];
  if (points.length <= MAX_TITLE_CODE_POINTS || keepsFileExtension(topic, points.length)) return topic;
  return `${points.slice(0, MAX_TITLE_CODE_POINTS - 1).join('')}…`;
}

function deriveChineseTitle(line: string, singleLine: boolean): string {
  const files: Array<{ name: string; before: string; after: string }> = [];
  const shortLine = line.replace(ABSOLUTE_FILE_PATH, (match, prefix: string, path: string, offset: number) => {
    const period = path.endsWith('.') ? '.' : '';
    const name = path.split(/[/\\]/).at(-1)?.replace(/\.$/, '') ?? '';
    if (!FILE_EXTENSION_TOKEN.test(name)) return match;
    files.push({ name, before: line.slice(0, offset + prefix.length), after: period + line.slice(offset + match.length) });
    return `${prefix}${name}${period}`;
  });
  const file = files.length === 1 ? files[0] : undefined;
  const noteMatch = file && FILE_PATH_NOTE.exec(file.after);
  const note = file && noteMatch?.[1] === file.name ? noteMatch[0] : '';
  const topic = readTopic(file && note ? file.before + file.name : shortLine);
  const title = truncateTopic(localizeChineseTopic(topic, files.length > 1));
  if (!file || !singleLine || title.includes(file.name) || !DIRECT_CHINESE_FILE_DELETE.test(file.before)) return title;
  // Text attached to the file can change the action or add another target.
  const [attached, ...followUps] = file.after.slice(note.length).split(DELETE_SENTENCE_END);
  if (attached.trim() || followUps.some((sentence) => sentence.trim() && !CHINESE_DELETE_FOLLOW_UP.test(sentence.trim()))) return title;
  return truncateTopic(hostDelegatedSessionTitleCopy.zh.deleteFile(file.name));
}

/** 把任务文本压成短主题：首行 → 掐掉行首列表标记与两端引号
 * → 第一个句读断点处截断 → 压缩空白。结果为空时使用对应语言的默认标题。
 * 普通文本超过 20 个 code points 时截到 19 位补一个 `…`（U+2026，绝不写 `...`）。
 * 例外：主题不超过 24 个 code points，且最后一个空白分隔的词以文件扩展名结尾时，整段保留。 */
export function deriveDelegatedSessionTitle(taskText: string | null | undefined, locale: HostUiLocale = 'en'): string {
  const firstLine = (taskText ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) return hostDelegatedSessionTitleCopy[locale].fallback;
  const line = stripEdges(firstLine);
  if (locale === 'zh') return deriveChineseTitle(line, !(taskText ?? '').trim().includes('\n'));
  return truncateTopic(readTopic(line) || hostDelegatedSessionTitleCopy.en.fallback);
}
