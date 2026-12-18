// ============================================================================
// 会话标题占位判断与无模型降级标题
// 自动起标题、遥测回填、CLI 回填只允许覆盖这一档。
// ============================================================================

import { stripAppshotBlocks } from './contract/appshot';
import leakPatterns from './internalTextLeakPatterns.json';
import { isTelemetryRecoveryNoticeResidue, stripTelemetryRecoveryNoticeOrResidue } from './telemetryRecovery';

const INTERNAL_TOOL_SET: ReadonlySet<string> = new Set(leakPatterns.internalToolNames);
const ZH_LEADING_TOOL_DIRECTIVE =
  /^(?:请你帮我|请帮我|请你|请|帮我|麻烦你|麻烦)?\s*(?:让[^\s，,（(]{1,8}\s*)?(?:先)?(?:用|使用|调用|通过|以)\s*[`'"]?([A-Za-z][A-Za-z0-9_-]*)[`'"]?(?:\s*(?:工具|方法))?(?:\s*(?:（[^）]*）|\([^)]*\)))?[，,、:：;；\s]*/u;
const EN_LEADING_TOOL_DIRECTIVE =
  /^(?:(?:please|can you|could you|would you|help me(?:\s+to)?)\s+)*(?:(?:have|ask|let)\s+(?:a\s+|an\s+|the\s+)?[a-z-]+\s+)?(?:use|using|call|calling|invoke|invoking|via|with)\s+[`'"]?([A-Za-z][A-Za-z0-9_-]*)[`'"]?(?:\s+(?:tool|function))?(?:\s+(?:with|in)\s+[A-Za-z_][A-Za-z0-9_]*(?:\s*[:=]\s*[^\s,;)）]+|\s+(?:true|false)))?(?:\s*(?:\([^)]*\)|（[^）]*）))?(?:\s+to\b|[，,、:：;；\s])*/i;
const TOOL_CONSTRAINT_PAREN =
  /\s*(?:（[^）]*(?:\b[A-Za-z_][A-Za-z0-9_]*\s*[:=]|\b(?:Read|Write|Edit|Bash|Glob|Grep|WebFetch|WebSearch|shell)\b)[^）]*）|\([^)]*(?:\b[A-Za-z_][A-Za-z0-9_]*\s*[:=]|\b(?:Read|Write|Edit|Bash|Glob|Grep|WebFetch|WebSearch|shell)\b)[^)]*\))/g;

function isInternalToolToken(token: string): boolean {
  return INTERNAL_TOOL_SET.has(token) || /^mcp__[A-Za-z0-9_-]+(?:__[A-Za-z0-9_-]+)*$/.test(token);
}

function stripLeadingInternalToolDirective(input: string): string {
  const trimmed = input.trimStart();
  const match = ZH_LEADING_TOOL_DIRECTIVE.exec(trimmed) ?? EN_LEADING_TOOL_DIRECTIVE.exec(trimmed);
  if (!match || !isInternalToolToken(match[1] ?? '')) return input;
  const rest = trimmed.slice(match[0].length);
  const newlineIdx = rest.indexOf('\n');
  const firstLine = (newlineIdx >= 0 ? rest.slice(0, newlineIdx) : rest).replace(TOOL_CONSTRAINT_PAREN, '');
  const rebuilt = newlineIdx >= 0 ? `${firstLine}${rest.slice(newlineIdx)}` : firstLine;
  return rebuilt.replace(/^[，,、:：;；\s]+/u, '');
}

const SHELL_COMMAND_WORD = '(?:ls|cat|head|tail|grep|find|rm|cp|mv|mkdir|curl|wget|chmod|cd|du|df|ps|open)';
const SHELL_OPTION = '--?[A-Za-z0-9]';
// Keep English purpose phrases while allowing filenames such as "for.csv" as arguments.
const SHELL_PLAIN_TOKEN = '(?:(?:[A-Za-z0-9_/@~%+=*-]|\\.(?=[A-Za-z0-9_./-]))+|\\.{1,2}(?=[ \\t;|&]|$))';
const SHELL_HTTP_URL = 'https?://[A-Za-z0-9.-]+(?::[0-9]+)?(?:[/?#](?:[A-Za-z0-9_./~%+=:@?#-]|&(?!&))*)?';
const SHELL_ARGUMENT = `(?!(?:[Tt]o|[Ff]or|[Tt]hen|[Aa]nd|[Ss]o|[Pp]lease)[ \\t])(?:${SHELL_HTTP_URL}|${SHELL_PLAIN_TOKEN})`;
const SHELL_COMMAND_FRAGMENT = new RegExp(
  `\`${SHELL_COMMAND_WORD}(?=[ \\t\`])[^\`\\r\\n]*\`` +
  `|(?<![\\w./-])${SHELL_COMMAND_WORD}(?=[ \\t]+${SHELL_OPTION})(?:[ \\t]+${SHELL_ARGUMENT})+`,
  'g',
);
const SHELL_RUN_VERB = /(?:跑|运行|執行|運行|执行)(?:[ \t]*一下)?[ \t]*$|\b(?:please[ \t]+)?(?:run|execute)[ \t]*$/iu;
const SHELL_SEPARATOR = '(?:;|\\|\\|?|&&)';
const SHELL_TRAILING_CONNECTOR = new RegExp(`^(?:[ \\t]*${SHELL_SEPARATOR}|[ \\t]+(?:to|for)(?=[ \\t]+[a-z])|[ \\t]*的(?=输出|结果))?[ \\t]*`, 'i');
const SHELL_DANGLING_SEPARATOR = new RegExp(`${SHELL_SEPARATOR}$`);

function stripShellCommandFragments(input: string): string {
  let result = '';
  let end = 0;
  for (const match of input.matchAll(SHELL_COMMAND_FRAGMENT)) {
    const start = match.index;
    const left = input.slice(end, start);
    const before = left.replace(SHELL_RUN_VERB, '').replace(/[ \t]+$/, '');
    // Reconsider a gap inserted before an adjacent command using the text after the chain.
    const continuesChain = !before && result.endsWith(' ');
    if (continuesChain) result = result.slice(0, -1);
    end = start + match[0].length;
    result += before;
    const spacing = input.slice(end).match(SHELL_TRAILING_CONNECTOR)?.[0] ?? '';
    end += spacing.length;
    const next = input[end] ?? '';
    if ((continuesChain || spacing || /[ \t]$/.test(left)) && /\S$/.test(result)
      && /[\p{L}\p{N}_]/u.test(next) && (/[\w:;,]$/.test(result) || /\w/.test(next))) {
      result += ' ';
    }
  }
  return end === input.length ? result.replace(SHELL_DANGLING_SEPARATOR, '') : result + input.slice(end);
}

/** 纯 appshot 会话的固定名（按语言）。存量行里的中文名在展示层经 localizeAppshotSessionTitle 转换。 */
const APPSHOT_SESSION_TITLE = { zh: 'Appshot 会话', en: 'Appshot conversation' } as const;
type TitleLanguage = keyof typeof APPSHOT_SESSION_TITLE;

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const QUOTED_TITLE_PATH_SPAN_RE =
  /(["'`])((?:\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/])[^"'`\r\n]+)\1/g;
const BARE_TITLE_PATH_START_RE =
  /(?<![A-Za-z0-9_./\\~:-])(?:\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/])(?:\\ |[^\s"'`“”‘’「」『』()（）[\]【】{}｛｝<>《》，。；：！？、,;:!?~])+/g;
const TITLE_PATH_PREFIX_START_RE = /^(?:\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/])/;
const TITLE_PATH_PREFIX_ANY_RE = /\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/]/;
const BARE_PATH_STOP_RE = /[\s"'`“”‘’「」『』()（）[\]【】{}｛｝<>《》，。；：！？、,;:!?~]/u;
const FILE_EXTENSION_END_RE = /\.[A-Za-z0-9]{1,10}$/;
const TITLE_PATH_ROOT_RE = /(?<![A-Za-z0-9_./\\~:-])(?:\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/])/;
/** Last `/` or `\` (an escaped space `\ ` is not a separator) and everything after it. */
const LAST_PATH_SEPARATOR_RE = /(?:\/|\\(?! ))(?:\\ |[^/\\])*$/;
/** First word that ends with a file extension, before trailing dots or a character a file name does not continue with. */
const FILE_NAME_WORD_END_RE = /\S\.[A-Za-z0-9]{1,10}(?=\.*(?:$|[^A-Za-z0-9_.\\-]))/;
const SPACED_PROSE_TOKEN_START_RE = /^(?:的|里|中|下|和|与)/u;
/** The only words that can end a spaced bare path, matched case-insensitively (see `startsConnectorClause`). */
const PATH_CLAUSE_CONNECTOR_RE = /^(?:and|then|or|plus|please|also|并|然后|和|再)/iu;
/** Starts lowercase, or with CJK text (which has no Capitalized form). */
const PROSE_WORD_START_RE = /^[\p{Ll}\u3400-\u9fff\uf900-\ufaff]/u;
const PURE_PATH_JOINER_RE = /^(?:[\s,、]+|和|与|\band\b)+$/iu;

function detectTitleLanguage(text: string): TitleLanguage {
  return CJK_CHAR_RE.test(text) ? 'zh' : 'en';
}

function isTitlePathPrefixAt(text: string): boolean {
  return TITLE_PATH_PREFIX_START_RE.test(text);
}

function isBarePathTokenChar(char: string): boolean {
  return !BARE_PATH_STOP_RE.test(char);
}

/** One word of a bare path: path-safe characters up to the next space or separator. */
function readPathWord(input: string, start: number): string {
  let end = start;
  while (end < input.length) {
    const char = input[end];
    if (!char || char === ' ' || char === '/' || char === '\\' || !isBarePathTokenChar(char)) break;
    end += 1;
  }
  return input.slice(start, end);
}

/**
 * The single word-level boundary of a spaced bare path: a connector ends the path when the
 * word after it starts lowercase (`and edit src/main.ts`, `AND edit …`) or when nothing but
 * another path follows it. A Capitalized next word keeps the connector inside a folder name
 * (`Research and Development`, `Plan then Review Notes`). Chinese is not space-delimited, so
 * a CJK connector may be glued to its next word (`并编辑`).
 */
function startsConnectorClause(input: string, wordStart: number): boolean {
  const word = readPathWord(input, wordStart);
  const connector = PATH_CLAUSE_CONNECTOR_RE.exec(word)?.[0];
  if (!connector) return false;
  const glued = word.slice(connector.length);
  if (glued) return CJK_CHAR_RE.test(connector) && PROSE_WORD_START_RE.test(glued);
  const after = wordStart + word.length;
  if (after >= input.length) return true;
  if (input[after] !== ' ') return false;
  return isTitlePathPrefixAt(input.slice(after + 1)) || PROSE_WORD_START_RE.test(readPathWord(input, after + 1));
}

/**
 * A single unescaped space continues a bare path by default (`Demo Person`, `Accounts to be
 * reviewed`). It ends the path only before a connector clause, Chinese prose particles,
 * another path, or text that cannot be part of a path (a second space, punctuation, the end).
 */
function continuesPathAfterSpace(input: string, spaceIndex: number): boolean {
  const wordStart = spaceIndex + 1;
  if (isTitlePathPrefixAt(input.slice(wordStart))) return false;
  const word = readPathWord(input, wordStart);
  return word !== '' && !SPACED_PROSE_TOKEN_START_RE.test(word) && !startsConnectorClause(input, wordStart);
}

/** Consume a bare path body, including single-space continuations. */
function consumeBarePathBody(input: string): string {
  let end = 0;
  let segmentStart = 0;
  while (end < input.length) {
    const char = input[end];
    if (!char) break;

    if (char === ' ') {
      if (input[end - 1] !== '\\') {
        // Only the word before this space matters, so each space costs one word, not the whole segment.
        const wordStart = Math.max(segmentStart, input.lastIndexOf(' ', end - 1) + 1);
        if (FILE_EXTENSION_END_RE.test(input.slice(wordStart, end))) break;
        // A CJK connector glued onto the path word (`project并编辑 src/main.ts`) is the next word too.
        let cjkStart = end;
        while (cjkStart > wordStart && CJK_CHAR_RE.test(input[cjkStart - 1] ?? '')) cjkStart -= 1;
        if (cjkStart > wordStart && cjkStart < end && startsConnectorClause(input, cjkStart)) break;
        if (!continuesPathAfterSpace(input, end)) break;
      }
      end += 1;
      continue;
    }

    if (!isBarePathTokenChar(char)) break;
    if ((char === '和' || char === '与') && isTitlePathPrefixAt(input.slice(end + 1))) break;
    if ((char === '/' || char === '\\') && input[end + 1] !== ' ') {
      segmentStart = end + 1;
    }
    end += 1;
  }
  return input.slice(0, end);
}

/** Last separator that starts a name: one followed by a path character (`q3/` before a space does not). */
function lastNamingSeparator(range: string): number {
  let found = -1;
  for (let i = 0; i < range.length; i += 1) {
    const next = range[i + 1] ?? '';
    const separator = range[i] === '/' || (range[i] === '\\' && next !== ' ');
    if (separator && next && next !== '/' && next !== '\\' && isBarePathTokenChar(next)) found = i;
  }
  return found;
}

/**
 * Spaces make the end of a bare path undecidable, so privacy wins (owner decision 2026-12-18):
 * a path's range runs from its root to the next root, the line end or the title end, and nothing
 * before its last separator is shown. With a file-extension word in the range, that separator is
 * the last one before the range's last such word (a later date such as `12/18` cannot pull it
 * back), and the file name ends with the first such word after it. A directory keeps `scanEnd`
 * unless the scan stopped before the last separator that starts a name; then the path runs
 * through that name.
 */
function measurePathRange(input: string, rootLength: number, scanEnd: number): number {
  const nextRoot = new RegExp(TITLE_PATH_ROOT_RE.source, 'g');
  nextRoot.lastIndex = rootLength;
  const range = input.slice(0, nextRoot.exec(input)?.index ?? input.length).split(/[\r\n]/, 1)[0] ?? '';
  const lastFileWord = [...range.matchAll(new RegExp(FILE_NAME_WORD_END_RE.source, 'g'))].pop();
  if (lastFileWord) {
    const nameStart = (LAST_PATH_SEPARATOR_RE.exec(range.slice(0, lastFileWord.index + 1))?.index ?? 0) + 1;
    const fileName = FILE_NAME_WORD_END_RE.exec(range.slice(nameStart));
    if (fileName) return nameStart + fileName.index + fileName[0].length;
  }
  const separator = lastNamingSeparator(range);
  if (separator < scanEnd) return scanEnd;
  let end = separator + 1;
  while (end < range.length && isBarePathTokenChar(range[end] ?? '')) end += 1;
  return end;
}

/** `hidePrefixByRange: false` is the scan alone, the rule before 2026-12-18. */
function trimBarePathMatch(raw: string, afterMatch: string, hidePrefixByRange: boolean): string {
  const prefixMatch = TITLE_PATH_PREFIX_START_RE.exec(raw);
  if (!prefixMatch) return raw;
  const prefixLen = prefixMatch[0].length;
  const rawBody = raw.slice(prefixLen);
  // Stop before a second path glued via Chinese joiner without whitespace (e.g. `x.pdf和/Users/...`).
  const gluedNextPath = /(?:和|与)(?=\/(?:Users|home|Volumes)\/|~\/|[A-Za-z]:[\\/])/.exec(`${rawBody}${afterMatch.slice(0, 12)}`);
  const scanSource = `${rawBody}${afterMatch}`;
  const scanLimit = gluedNextPath && gluedNextPath.index > 0 && gluedNextPath.index < rawBody.length
    ? gluedNextPath.index
    : scanSource.length;
  let body = consumeBarePathBody(scanSource.slice(0, scanLimit));
  // Keep sentence-ending periods outside the path unless the whole remainder is dots (`...`).
  const withoutDots = body.replace(/\.+$/, '');
  if (withoutDots.length > 0) {
    body = withoutDots;
  }
  // Slice off CJK prose glued right after an ASCII file extension (`report.pdf的数据`) or trailing slash.
  const extProse = /(\.[A-Za-z0-9]{1,10})([\u3400-\u9fff\uf900-\ufaff]+)$/.exec(body);
  if (extProse && extProse.index + extProse[1].length > 0) {
    body = body.slice(0, extProse.index + extProse[1].length);
  } else {
    const slashProse = /([\\/])((?:的|里|中|下|和|与)[\u3400-\u9fff\uf900-\ufaff]*)$/.exec(body);
    if (slashProse && slashProse.index > 0) {
      body = body.slice(0, slashProse.index + 1);
    }
  }
  const scanned = `${prefixMatch[0]}${body}`;
  if (!hidePrefixByRange) return scanned;
  const input = `${raw}${afterMatch}`;
  return input.slice(0, measurePathRange(input, prefixLen, scanned.length));
}

function extractTitlePathBasename(rawPath: string): string {
  const unescaped = rawPath.replace(/\\ /g, ' ');
  const trimmed = unescaped.replace(/[\\/]+$/, '');
  const segments = trimmed.split(/[\\/]+/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last || last === '~' || /^[A-Za-z]:$/.test(last)) return rawPath;
  if ((last === 'Users' || last === 'home' || last === 'Volumes') && segments.length === 1) return '';
  return last;
}

/**
 * 把标题里的绝对路径（`/Users/...`、`/home/...`、`/Volumes/...`、`~/...`、Windows 盘符路径）改写为文件名；
 * 出现 2 个及以上路径时合并为首路径位置处的计数短语（`N 个文件` / `N files`）并去掉中间连接词。
 */
export function rewriteSessionTitlePaths(text: string): string {
  return rewriteTitlePaths(text, true);
}

function rewriteTitlePaths(text: string, hidePrefixByRange: boolean): string {
  if (!text || !TITLE_PATH_PREFIX_ANY_RE.test(text)) return text;

  const spans: Array<{ start: number; end: number; rawPath: string }> = [];
  for (const match of text.matchAll(QUOTED_TITLE_PATH_SPAN_RE)) {
    const inner = match[2] ?? '';
    const afterPrefix = inner.replace(TITLE_PATH_PREFIX_START_RE, '');
    if (!afterPrefix || TITLE_PATH_PREFIX_ANY_RE.test(afterPrefix)) continue;
    const start = match.index ?? 0;
    spans.push({ start, end: start + match[0].length, rawPath: inner });
  }
  const bareRe = new RegExp(BARE_TITLE_PATH_START_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = bareRe.exec(text)) !== null) {
    const start = match.index;
    const trimmedRaw = trimBarePathMatch(match[0], text.slice(start + match[0].length), hidePrefixByRange);
    const end = start + trimmedRaw.length;
    if (trimmedRaw.length !== match[0].length && end > start) {
      bareRe.lastIndex = end;
    }
    if (spans.some((s) => start < s.end && end > s.start)) continue;
    spans.push({ start, end, rawPath: trimmedRaw });
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a.start - b.start);

  if (spans.length === 1) {
    const [only] = spans;
    if (!only) return text;
    return `${text.slice(0, only.start)}${extractTitlePathBasename(only.rawPath)}${text.slice(only.end)}`;
  }

  const [firstSpan] = spans;
  const lastSpan = spans[spans.length - 1];
  if (!firstSpan || !lastSpan) return text;
  const countPhrase = detectTitleLanguage(text) === 'zh' ? `${spans.length} 个文件` : `${spans.length} files`;
  let out = `${text.slice(0, firstSpan.start)}${countPhrase}`;
  for (let i = 0; i < spans.length - 1; i += 1) {
    const cur = spans[i];
    const next = spans[i + 1];
    if (!cur || !next) continue;
    const gap = text.slice(cur.end, next.start);
    if (PURE_PATH_JOINER_RE.test(gap)) continue;
    const cleanedGap = gap
      .replace(/^[\s,、]*(?:(?:和|与|\band\b)(?=\s|$))?\s*/iu, ' ')
      .replace(/\s*(?:(?:^|\s)(?:和|与|\band\b))?[\s,、]*$/iu, '');
    if (cleanedGap.trim()) out += cleanedGap;
  }
  out += text.slice(lastSpan.end);
  return out.replace(/[ \t]{2,}/g, ' ');
}

/** `/init-memory` 会话的确定性标题（斜杠展开只在模型面，小模型只看得到字面命令，会编出像内部提示名的标题）。 */
const INIT_MEMORY_SESSION_TITLE = { zh: '初始化项目记忆', en: 'Set up project memory' } as const;
const INIT_MEMORY_COMMAND = /^\/init-memory(?:\s|$)/;

/** 首条消息是 `/init-memory`（可带参数）时返回确定性标题，否则 null。folderName 缺省则不带文件夹部分。 */
export function deriveInitMemorySessionTitle(
  message: string,
  language: TitleLanguage,
  folderName?: string,
): string | null {
  if (!INIT_MEMORY_COMMAND.test(message.trim())) return null;
  const base = INIT_MEMORY_SESSION_TITLE[language];
  const folder = folderName?.trim();
  return folder ? `${folder} · ${base}` : base;
}

/** 英文 UI 下把存量/新写入的 Appshot 固定名显示成英文；其它标题原样返回。 */
export function localizeAppshotSessionTitle(title: string, language: TitleLanguage): string {
  return title === APPSHOT_SESSION_TITLE.zh || title === APPSHOT_SESSION_TITLE.en
    ? APPSHOT_SESSION_TITLE[language]
    : title;
}

const EXACT_PLACEHOLDER_TITLES = new Set([
  'New Chat',
  'New Session',
  'New conversation',
  '新对话',
  '新会话',
  'CLI Session',
]);

/** 空白、默认档、以及 `Session ` / `CLI Session ` 前缀都还没被命过名。 */
export function isPlaceholderSessionTitle(title: string | null | undefined): boolean {
  const named = title?.trim() ?? '';
  if (!named) return true;
  if (EXACT_PLACEHOLDER_TITLES.has(named)) return true;
  return named.startsWith('Session ') || named.startsWith('CLI Session ');
}

/** 首轮草稿标题与后台通知共用可见正文和截断规则。 */
export function buildSessionTitle(prompt: string, attachmentName?: string): string {
  const strippedAppshot = stripAppshotBlocks(prompt).trim();
  const visibleMessage = stripShellCommandFragments(stripLeadingInternalToolDirective(strippedAppshot)).trim();
  const rawSource = visibleMessage || attachmentName || '';
  const source = rewriteSessionTitlePaths(rawSource).trim();
  return source.length > 30 ? source.substring(0, 30) + '...' : source;
}

/**
 * 剥掉旧恢复提示前缀与 appshot 块后留给小模型和降级标题的正文。纯 appshot 用固定名。
 * 只剩恢复提示（含截断残留）时返回空串：调用方按「不起标题、保留占位」处理。
 */
export function sessionTitleSource(sourceText: string, language: TitleLanguage = 'zh'): string {
  const cleaned = stripTelemetryRecoveryNoticeOrResidue(sourceText);
  const visibleMessage = stripShellCommandFragments(stripLeadingInternalToolDirective(stripAppshotBlocks(cleaned))).trim();
  return visibleMessage || (cleaned.trim().startsWith('<appshot') ? APPSHOT_SESSION_TITLE[language] : '');
}

/**
 * 「未定档」标题：占位档，或 web 预写层为防 sidebar 闪「新对话」先升成的
 * 「prompt 头部 + ...」临时档（buildSessionTitle 的 30 字截断，
 * deriveFallbackSessionTitle 的 50 字降级同形）。两者都是自动产物不是用户命名，
 * 智能标题到位后应替换；不认临时档时 web 会话的占位门槛会永远拦住
 * maybeUpdateTitleForSession，智能标题结构性不可达（N-DELIVERABLE-WORKDIR-LAZY-FU3 实测）。
 */
export function isProvisionalAutoTitle(title: string | null | undefined, sourceText: string): boolean {
  if (isPlaceholderSessionTitle(title)) return true;
  const named = (title ?? '').trim();
  // 旧预写层把恢复提示截进了临时标题：来源经 sessionTitleSource 剥掉前缀后，前缀比对必失配；
  // 但以提示开头的标题必是自动产物而非用户命名，仍按未定档处理，好让干净标题顶上。
  if (named && isTelemetryRecoveryNoticeResidue(named)) return true;
  // web 预写层对 <=30 字的 prompt 整句写入、不带 `...`：与首行相同同样是自动产物。
  const strippedSource = stripLeadingInternalToolDirective(sourceText);
  const strippedAppshotSource = stripShellCommandFragments(stripLeadingInternalToolDirective(stripAppshotBlocks(sourceText)));
  const baseCandidates = [sourceText, strippedSource, stripShellCommandFragments(strippedSource), strippedAppshotSource];
  const candidates = Array.from(new Set(baseCandidates.flatMap((src) => {
    const firstLine = src.trimStart().split('\n')[0] ?? '';
    return [
      src,
      rewriteSessionTitlePaths(src),
      rewriteSessionTitlePaths(firstLine),
      // Drafts already stored under the rule before 2026-12-18 (cloud rows too) are still automatic.
      rewriteTitlePaths(src, false),
      rewriteTitlePaths(firstLine, false),
    ];
  })));
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  if (named && candidates.some((src) => flat(named) === flat(src.trimStart().split('\n')[0] ?? ''))) return true;
  if (!named.endsWith('...')) return false;
  const slice = named.slice(0, -3);
  if (!slice) return false;
  return candidates.some((src) => src.startsWith(slice) || src.trimStart().startsWith(slice));
}

/**
 * 云端 sessions 行回灌本地的标题守卫（FB-1089）：云端行只在新会话时写过 web 首轮的
 * 自动标题（buildSessionTitle 30 字截断；≤30 字 prompt 原样入列不带 `...`），此后
 * 每轮只顶 updated_at——时间戳上永远「更新」。本地标题已定档（智能标题或用户命名，
 * 非占位、非截断）而云端仍是这类自动产物时保留本地；云端是真改名（非自动档）时
 * 照旧云端取胜。sourceText 传会话第一条可见用户消息原文。
 */
export function shouldKeepLocalTitleOverCloud(
  localTitle: string | null | undefined,
  cloudTitle: string | null | undefined,
  sourceText: string,
): boolean {
  const cloudIsAutoTitle = isProvisionalAutoTitle(cloudTitle, sourceText)
    || (typeof cloudTitle === 'string' && cloudTitle.trim() === sourceText.trim());
  if (!cloudIsAutoTitle) return false;
  return !isProvisionalAutoTitle(localTitle, sourceText);
}

/** 小模型不可用时的标题：首行，最多 50 字，超出加 `...`。来源只剩恢复提示时返回空串 = 不起标题，保留占位。 */
export function deriveFallbackSessionTitle(sourceText: string, language?: TitleLanguage): string {
  const source = sessionTitleSource(sourceText, language ?? 'zh');
  if (!source.trim()) return '';
  const firstLine = rewriteSessionTitlePaths(source.trim().split('\n')[0] ?? '').trim();
  if (!firstLine) return '';
  const title = firstLine.slice(0, 50);
  return firstLine.length > 50 ? `${title}...` : title;
}

const TITLE_RULE_MAX_CHARS = 20;
const TITLE_ECHO_EXEMPT_MAX_CHARS = 8;
/** 会话标题在 20 字词边界之后继续补整词的上限（码点）。文件夹命名不走这条。 */
const TITLE_FRAGMENT_MAX_CHARS = 40;
/** 英文功能词。截在这些词上会留下 `Write the` 这种半截标题；中文无空格，不另做虚词表。 */
const FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'at',
  'with', 'by', 'from', 'into', 'about', 'as', 'is', 'are', 'be',
]);
const CLAUSE_SPLIT = /[，。；：！？,;:!?\n]|\.(?=\s|$)/;
const REQUEST_BOILERPLATE =
  /^(?:我把|把(?!握|关|控|玩|门|头|手|柄|戏|脉|守|持|式|舵|酒|风|稳|子)|请你帮我|请帮我|请你|请|帮我|麻烦你|麻烦|能不能|可不可以|能否|可以|我想要|我想|我需要你|我需要|please|can you|could you|would you|help me|i need you to|i want you to|i'd like you to|i need|i want)(?![a-z])\s*/i;

function firstLineOf(sourceText: string): string {
  return sourceText.trim().split('\n')[0]?.trim() ?? '';
}

/** 标题是否只是首条消息的前缀（或反过来）：即「回声」。斜杠命令与 <=8 字首行豁免。 */
function isEchoSessionTitle(title: string, sourceText: string): boolean {
  const first = firstLineOf(sourceText);
  if (/^\/[\w:.-]+$/.test(first) || Array.from(first).length <= TITLE_ECHO_EXEMPT_MAX_CHARS) return false;
  const tn = title.replace(/(?:\.\.\.|…)+$/, '').trim();
  if (!tn) return false;
  if (tn.length < 10 && tn === title.trim()) return false;
  const fun = sourceText.replace(/\s*\n\s*/g, ' ').trim();
  return [first, fun].some((f) => f.startsWith(tn) || (f.length >= 6 && tn.startsWith(f)));
}

function isFunctionWord(word: string): boolean {
  return FUNCTION_WORDS.has(word.toLowerCase());
}

/** 无空格（中文）不算碎片。有空格时，停在功能词上或实词不足两个，侧栏读起来像半截。 */
function isTitleFragment(title: string): boolean {
  if (!title.includes(' ')) return false;
  const words = title.split(' ').filter((word) => word.length > 0);
  const last = words[words.length - 1];
  if (!last) return false;
  const contentWords = words.filter((word) => !isFunctionWord(word)).length;
  return isFunctionWord(last) || contentWords < 2;
}

/**
 * 20 字词边界之后：碎片且后面还有整词，就继续补，直到落在实词上且至少两个实词。
 * 补完会超过 40 个码点则退回 50 字降级标题。
 */
function avoidFunctionWordFragment(
  cut: string,
  clause: string,
  sourceText: string,
  language: TitleLanguage,
): string {
  if (!isTitleFragment(cut)) return cut;
  const clauseWords = clause.split(' ').filter((word) => word.length > 0);
  let included = 0;
  let prefix = '';
  for (const word of clauseWords) {
    const next = prefix ? `${prefix} ${word}` : word;
    if (cut === next || cut.startsWith(`${next} `)) {
      prefix = next;
      included += 1;
      continue;
    }
    break;
  }
  if (included >= clauseWords.length) return cut;

  const words = clauseWords.slice(0, included);
  for (let index = included; index < clauseWords.length; index += 1) {
    const word = clauseWords[index];
    if (word === undefined) break;
    const candidate = [...words, word].join(' ');
    if (Array.from(candidate).length > TITLE_FRAGMENT_MAX_CHARS) {
      return deriveFallbackSessionTitle(sourceText, language);
    }
    words.push(word);
    if (!isTitleFragment(candidate)) return candidate;
  }
  return words.join(' ');
}

/** Remove leading request boilerplate from a title clause. */
export function stripTitleRequestBoilerplate(clause: string): string {
  for (let i = 0; i < 3; i++) {
    const next = clause.replace(REQUEST_BOILERPLATE, '').trim();
    if (next === clause) break;
    clause = next;
  }
  return clause;
}

/** 无模型 / 模型仍回声时的规则摘要：首行首个分句去掉请求套话，最多 20 字，不带 `...`。来源只剩恢复提示时返回空串。 */
export function deriveRuleSummaryTitle(
  sourceText: string,
  language?: TitleLanguage,
  options?: { avoidFragment?: boolean },
): string {
  const resolvedLanguage = language ?? detectTitleLanguage(sourceText);
  const source = sessionTitleSource(sourceText, language ?? 'zh');
  if (!source.trim()) return '';
  const first = rewriteSessionTitlePaths(firstLineOf(source)).trim() || APPSHOT_SESSION_TITLE[language ?? 'zh'];
  const clause = stripTitleRequestBoilerplate((first.split(CLAUSE_SPLIT).find((part) => part.trim()) ?? first).trim());
  const chars = Array.from(clause || first);
  if (chars.length <= TITLE_RULE_MAX_CHARS) return chars.join('');
  const cut = chars.slice(0, TITLE_RULE_MAX_CHARS).join('');
  // 拉丁文按词截，不把单词劈在半截；中文无空格照字截。
  const lastSpace = cut.lastIndexOf(' ');
  const bounded = chars[TITLE_RULE_MAX_CHARS] !== ' ' && lastSpace >= 8 ? cut.slice(0, lastSpace) : cut.trimEnd();
  if (!options?.avoidFragment) return bounded;
  return avoidFunctionWordFragment(bounded, clause || first, sourceText, resolvedLanguage);
}

export interface SessionTitleModelAnswer {
  title: string | null;
  /** 小模型本身不可用（区别于调用了但没产出）。 */
  unavailable?: boolean;
}

interface SessionTitleLog {
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
}

/** 模型标题 -> 回声检查 -> 带更严指令重试一次 -> 规则摘要；每次降级都留痕。 */
export async function resolveSessionTitle(
  sourceText: string,
  language: TitleLanguage,
  ask: (strict: boolean) => Promise<SessionTitleModelAnswer>,
  log: SessionTitleLog,
): Promise<string> {
  const first = await ask(false);
  if (first.unavailable) {
    log.warn('quick model unavailable -> rule summary');
    return deriveRuleSummaryTitle(sourceText, language, { avoidFragment: true });
  }
  const firstHasCommand = first.title !== null && stripShellCommandFragments(first.title) !== first.title;
  if (first.title && !firstHasCommand && !isEchoSessionTitle(first.title, sourceText)) {
    log.info('title from quick model', { title: first.title });
    return first.title;
  }
  if (!first.title) {
    log.warn('quick model returned no title -> rule summary');
    return deriveRuleSummaryTitle(sourceText, language, { avoidFragment: true });
  }
  log.warn(firstHasCommand ? 'title contains shell command -> retry' : 'title echo detected -> retry', { title: first.title });
  const retry = await ask(true);
  const retryHasCommand = retry.title !== null && stripShellCommandFragments(retry.title) !== retry.title;
  if (retry.title && !retryHasCommand && !isEchoSessionTitle(retry.title, sourceText)) {
    log.info('title from quick model (strict retry)', { title: retry.title });
    return retry.title;
  }
  log.warn(retryHasCommand ? 'title contains shell command -> rule summary' : 'retry still echo -> rule summary', { title: retry.title });
  return deriveRuleSummaryTitle(sourceText, language, { avoidFragment: true });
}
