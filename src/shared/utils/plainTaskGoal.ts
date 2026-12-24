// ============================================================================
// plainTaskGoal —— 把模型写给模型的任务说明收成一句给用户看的目标
// ----------------------------------------------------------------------------
// delegate_task 的 prompt 是模型间的话：会写插件 id（builtin.browserControl）、驱动库名
// （Playwright）、命令模板（`open -a "Google Chrome"`、osascript）和「严禁/不要执行」这类
// 只给模型看的守则。用户可见面只要「这件活是什么」：去掉反引号片段和带内部词的括注
// （中文说明里夹着小写英文词、带点/下划线的名字或驼峰名的括注，算写给模型的旁注；
// 「（PDF 版）」这类大写缩写保留），取第一句既不以禁令开头、也不含内部词的目标句；
// 一句都不剩就返回空串，调用方只显示标题。
// ============================================================================

import { collapseInternalDirectoryPaths } from '../humanizeInternalText';
import { INTERNAL_TOOL_GLOBAL_RE } from '../internalTextLeakDetect';

const DEFAULT_MAX_CHARS = 120;
// 插件 id、浏览器驱动库、系统级打开命令模板：出现即是内部口径。
const INTERNAL_TERM_RE = /\bbuiltin\.[A-Za-z][\w.-]*|\bPlaywright\b|\bosascript\b|\bopen\s+(?:-a\b|<[^>\n]*>)|<url>/i;
const INTERNAL_TOOL_RE = new RegExp(INTERNAL_TOOL_GLOBAL_RE.source);
// 只给模型看的守则句：以禁令开头。
const RULE_SENTENCE_RE = /^(?:不要|不得|不许|不准|不能|别|严禁|禁止|切勿|绝对不要|绝不|do not\b|don['’]t\b|never\b|must not\b|avoid\b)/i;
const LIST_MARKER_RE = /^(?:[-*•>#]+|\d+\s*[.)、．])\s*/;
const LABEL_PREFIX_RE = /^(?:任务|目标|需求|目的|task|goal|objective)\s*[:：]\s*/i;
const PARENTHESIZED_RE = /（[^（）]*）|\([^()]*\)/g;
// 中文说明里的英文旁注：小写英文词（workbench、surface）、带点/下划线/斜杠的名字、驼峰名。
const MODEL_ASIDE_RE = /\b[a-z]{4,}\b|[A-Za-z]\w*[._/]\w|[a-z][A-Z]|_/;

function hasInternalTerm(text: string): boolean {
  return INTERNAL_TERM_RE.test(text) || INTERNAL_TOOL_RE.test(text);
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('').trimEnd()}…` : text;
}

/** 一句给用户看的任务目标；没有可展示的目标句时返回空串。 */
export function toPlainTaskGoal(brief: string, maxChars = DEFAULT_MAX_CHARS): string {
  const cjkBrief = /[\u3400-\u9fff]/.test(brief);
  const cleaned = brief
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/`[^`\n]*`/g, '')
    .replace(PARENTHESIZED_RE, (group) => (hasInternalTerm(group) || (cjkBrief && MODEL_ASIDE_RE.test(group)) ? '' : group));
  const sentences = cleaned
    .split(/\n|(?<=[。！？；!?;])|(?<=\.)\s+/)
    .map((sentence) => sentence
      .replace(LIST_MARKER_RE, '')
      .replace(LABEL_PREFIX_RE, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([，。！？；：、,.!?;:])/g, '$1')
      .trim());
  const goal = sentences.find((sentence) => (
    /[\p{L}\p{N}]/u.test(sentence)
    && !/[：:]$/.test(sentence)
    && !RULE_SENTENCE_RE.test(sentence)
    && !hasInternalTerm(sentence)
  ));
  // Truncating an upload UUID first would leave an unrecognizable absolute path.
  return goal ? truncate(collapseInternalDirectoryPaths(goal), maxChars) : '';
}
