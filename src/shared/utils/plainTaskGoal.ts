// ============================================================================
// plainTaskGoal —— 把模型写给模型的任务说明收成一句给用户看的目标
// ----------------------------------------------------------------------------
// delegate_task 的 prompt 是模型间的话：会写插件 id（builtin.browserControl）、驱动库名
// （Playwright）、命令模板（`open -a "Google Chrome"`、osascript）和「严禁/不要执行」这类
// 只给模型看的守则。用户可见面只要「这件活是什么」：去掉反引号片段和带内部词的括注
// （中文说明里夹着小写英文词、带点/下划线的名字或驼峰名的括注，算写给模型的旁注；
// 「（PDF 版）」这类大写缩写保留），取第一句既不以禁令开头、也不含内部词的目标句；
// 成员没有描述性标题时，允许将第一句中的工具名换成界面标签。
// ============================================================================

import { collapseInternalDirectoryPaths } from '../humanizeInternalText';
import { toolUserLabel } from './toolUserLabel';
import { detectInternalTextLeaks } from '../internalTextLeakDetect';

const DEFAULT_MAX_CHARS = 120;
// 插件 id、浏览器驱动库、系统级打开命令模板：出现即是内部口径。
const INTERNAL_TERM_RE = /\bbuiltin\.[A-Za-z][\w.-]*|\bPlaywright\b|\bosascript\b|\bopen\s+(?:-a\b|<[^>\n]*>)|<url>/i;
// 只给模型看的守则句：以禁令开头。
const RULE_SENTENCE_RE = /^(?:不要|不得|不许|不准|不能|别|严禁|禁止|切勿|绝对不要|绝不|do not\b|don['’]t\b|never\b|must not\b|avoid\b)/i;
const LIST_MARKER_RE = /^(?:[-*•>#]+|\d+\s*[.)、．])\s*/;
const LABEL_PREFIX_RE = /^(?:任务|目标|需求|目的|task|goal|objective)\s*[:：]\s*/i;
const PARENTHESIZED_RE = /（[^（）]*）|\([^()]*\)/g;
// 中文说明里的英文旁注：小写英文词（workbench、surface）、带点/下划线/斜杠的名字、驼峰名。
const MODEL_ASIDE_RE = /\b[a-z]{4,}\b|[A-Za-z]\w*[._/]\w|[a-z][A-Z]|_/;

function hasInternalTerm(text: string): boolean {
  return INTERNAL_TERM_RE.test(text)
    || detectInternalTextLeaks(text).some(hit => hit.format === 'internal_tool_name');
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('').trimEnd()}…` : text;
}

const CONTEXT_RE = /^(?:you are\b|your role\b|(?:current )?(?:working directory|directory|workspace)\b|cwd\b|你是|你现在是|你的角色|(?:当前)?工作(?:目录|区|空间)|可用工具|工具说明|available tools\b|tools?\s*[:：])/i;
const TOOL_DESCRIPTION_RE = /\b(?:tool|capability)\b.*\b(?:registered|available|named|called|supports)\b|(?:工具|能力).*(?:名为|叫做|已注册|可用于)/i;
const LABEL_RE = /^(?:requirements?|constraints?|instructions?|steps?|files?|rules?|notes?|context|(?:硬性|具体|任务)?要求|注意事项|步骤|文件|背景|约束|限制|只读)\s*(?:[:：]|$)/i;
// A heading made entirely of instructions about how to carry out a task
// has no objective. Keep the original wording if any subject matter remains.
const ZH_INSTRUCTION_RE = /请|你的|是|说明|严格|依次|按顺序|原样|在后台|按照?|完成|执行|遵循|以下|下列|如下|的|任务|步骤|操作|指令|要求/g;
const EN_INSTRUCTION_RE = /\b(?:please|your|is|exactly|in order|word for word|in the background|follow|complete|perform|execute|do|these|the following|steps?|tasks?|instructions?)\b/gi;

function isGenericHeading(sentence: string): boolean {
  if (!/[:：]$/.test(sentence)) return false;
  const heading = sentence.slice(0, -1);
  const remaining = heading.replace(ZH_INSTRUCTION_RE, '').replace(EN_INSTRUCTION_RE, '');
  return !/[\p{L}\p{N}]/u.test(remaining);
}

const BARE_TOOL_RE = /(?<![\w./-])(?:Read|Write|Edit|Grep|Glob|Bash)(?![\w/-]|\.\w)/g;
const COMMAND_RE = /(?:^|\s)(?:[$>]\s|--[\w-]+|(?:bash|sh|curl|python3?|node|cat|ls|git|npm|echo|grep|rm|sed|awk)\s+)|\w+\s*=\s*\S|[|&]{2}/;
const UNKNOWN_TOOL_RE = /\b(?:[Uu]se|[Cc]all|named)\s+[A-Z][a-z]+[A-Z]\w*/;
const PARAMETER_RE = /\b(?:filePath|toolName|toolCallId|workingDirectory|command|args|parameters?)\s*[:=]|\b\w+_\w+\b(?!\.\w)/;
const URL_RE = /[a-z][\w+.-]*:\/\/[^\s，。；！？]+/gi;
const LOCAL_PATH_RE = /(?<![\w./\\-])(?:[A-Za-z]:[\\/]|\/(?!\/))[^\s，。；：、！？,;!?"'“”()（）]+/g;

// Preserve URLs, including query parameters and path components named like tools.
function mapProse(text: string, transform: (part: string) => string): string {
  return text.split(new RegExp('(' + URL_RE.source + ')', 'gi'))
    .map((part, index) => index % 2 ? part : transform(part)).join('');
}

function shortenPaths(text: string): string {
  return collapseInternalDirectoryPaths(text).replace(LOCAL_PATH_RE, path =>
    path.replace(/[\\/]$/, '').split(/[\\/]/).pop() ?? '');
}

// A Chinese filename alone does not make an English imperative a tool reference.
function toolNames(sentence: string, chinese: boolean): Set<string> {
  const names = new Set(detectInternalTextLeaks(sentence)
    .filter(hit => hit.format === 'internal_tool_name')
    .flatMap(hit => hit.sample.split('/'))
    .filter(name => !name.match(BARE_TOOL_RE)));
  for (const match of sentence.matchAll(BARE_TOOL_RE)) {
    const before = sentence.slice(0, match.index);
    const after = sentence.slice(match.index + match[0].length);
    if (chinese || /\b(?:use|using|call|calling|via|with|named|called)\s+(?:the\s+)?$/i.test(before)
      || /^\s+tool\b/i.test(after)) names.add(match[0]);
  }
  return names;
}

/** Only members without a descriptive task title opt into localized tool labels. */
export function toPlainTaskGoal(brief: string, maxChars = DEFAULT_MAX_CHARS, fallbackLanguage?: 'zh' | 'en'): string {
  const cjkBrief = /[\u3400-\u9fff]/.test(brief.replace(/[\p{L}\d_-]+\.\w+/gu, ''));
  const cleaned = brief
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/`([^`\n]*)`/g, (_, code: string) => hasInternalTerm(code) || code.match(BARE_TOOL_RE) || COMMAND_RE.test(code) ? code : '')
    .replace(PARENTHESIZED_RE, group => hasInternalTerm(group) || (cjkBrief && MODEL_ASIDE_RE.test(group)) ? '' : group);
  let fallback = '';
  let first = true;
  for (const part of cleaned.split(/\n|(?<=[。！？；;])|(?<=[.!?])\s+/)) {
    const sentence = part.trim().replace(LIST_MARKER_RE, '').replace(LABEL_PREFIX_RE, '')
      .replace(/\s+/g, ' ').replace(/\s+([，。！？；：、,.!?;:])/g, '$1').trim();
    if (!/[\p{L}\p{N}]/u.test(sentence) || RULE_SENTENCE_RE.test(sentence)
      || CONTEXT_RE.test(sentence) || TOOL_DESCRIPTION_RE.test(sentence) || LABEL_RE.test(sentence)
      || isGenericHeading(sentence)) continue;

    const canLabel = first ? fallbackLanguage : undefined;
    first = false;
    const goal = mapProse(sentence.replace(/[:：]$/, ''), shortenPaths);
    const prose = goal.replace(URL_RE, '');
    if (INTERNAL_TERM_RE.test(prose) || COMMAND_RE.test(prose)) continue;
    const names = toolNames(prose, cjkBrief);
    if (!names.size) {
      if (!PARAMETER_RE.test(prose) && !UNKNOWN_TOOL_RE.test(prose)) return truncate(goal, maxChars);
      continue;
    }
    if (canLabel) {
      const labeled = mapProse(goal, part => part.replace(/\b[\w-]+\b/g,
        name => names.has(name) ? toolUserLabel(name, canLabel) : name));
      const remaining = labeled.replace(URL_RE, '');
      if (!hasInternalTerm(remaining) && !PARAMETER_RE.test(remaining)
        && !/\b\w*[a-z][A-Z]\w*\b/.test(remaining)) fallback = labeled;
    }
  }
  return truncate(fallback, maxChars);
}
