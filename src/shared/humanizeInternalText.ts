import { internalText } from './i18n/internalText';
import { currentTaskFolderLabel, readLimitInstruction } from './i18n/toolParamLabels';
import { resolveSkillName } from './resolveSkillName';
import { resolveToolUserLabel, toolUserLabel } from './utils/toolUserLabel';
import leakPatterns from './internalTextLeakPatterns.json';
import {
  detectInternalTextLeaks, CATALOG_SLUG_GLOBAL_RE,
  ENGLISH_STATE_REGEXES,
  type InternalTextFormat,
  CALL_ID_EXACT_RE, CALL_ID_GLOBAL_RE, INLINE_RAW_JSON_RE, INTERNAL_TOOL_GLOBAL_RE,
  OU_ID_EXACT_RE, OU_ID_GLOBAL_RE, PROJECT_ID_DIRECTORY_RE, SANDBOX_EXEC_COMMAND_RE, SANDBOX_EXEC_TOKEN_RE,
  SESSION_ID_EXACT_RE, SESSION_ID_GLOBAL_RE, TEMP_PATH_GLOBAL_RE, UUID_EXACT_RE, UUID_GLOBAL_RE,
} from './internalTextLeakDetect';

export type InternalTextLanguage = 'zh' | 'en';

interface CollapseIntoDetailsInstruction {
  action: 'collapse_into_details';
  label: string;
  details: string;
}

export interface HumanizedInternalTextResult {
  text: string;
  detectedFormats: InternalTextFormat[];
  collapseIntoDetails?: CollapseIntoDetailsInstruction;
}

interface EnglishStatePattern {
  regex: RegExp;
  replace: (match: string, lang: InternalTextLanguage, ...groups: string[]) => string;
}

const ENGLISH_STATE_PATTERNS: EnglishStatePattern[] = [
  {
    regex: ENGLISH_STATE_REGEXES[0],
    replace: (_match, lang) => internalText[lang].received,
  },
  {
    regex: ENGLISH_STATE_REGEXES[1],
    replace: (_match, lang, state) => {
      const normalized = (state || '').toLowerCase();
      const copy = internalText[lang];
      if (normalized === 'running') return copy.running;
      if (normalized === 'completed') return copy.completed;
      if (normalized === 'failed') return copy.failed;
      if (normalized === 'cancelled' || normalized === 'canceled') return copy.cancelled;
      return copy.queued;
    },
  },
  {
    regex: ENGLISH_STATE_REGEXES[2],
    replace: (_match, lang) =>
      internalText[lang].interrupted,
  },
  {
    regex: ENGLISH_STATE_REGEXES[3],
    replace: (_match, lang) =>
      internalText[lang].cancelledOperation,
  },
  {
    regex: ENGLISH_STATE_REGEXES[4],
    replace: (_match, lang) =>
      internalText[lang].saved,
  },
  {
    regex: ENGLISH_STATE_REGEXES[5],
    replace: (_match, lang, account, mailbox) =>
      internalText[lang].mail(account, mailbox),
  },
  {
    regex: ENGLISH_STATE_REGEXES[6],
    replace: (_match, lang) =>
      internalText[lang].noMessage,
  },
  {
    regex: ENGLISH_STATE_REGEXES[7],
    replace: (_match, lang) =>
      internalText[lang].noEvents,
  },
  {
    regex: ENGLISH_STATE_REGEXES[8],
    replace: (_match, lang) => internalText[lang].status,
  },
  {
    regex: ENGLISH_STATE_REGEXES[9],
    replace: (_match, lang) => internalText[lang].inProgress,
  },
  {
    regex: ENGLISH_STATE_REGEXES[10],
    replace: (_match, lang, count) =>
      internalText[lang].chats(count),
  },
];

const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_CONTAINED_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const INTERNAL_DIRECTORY_IN_TEXT_RE = new RegExp(
  `${UUID_SEGMENT_RE.source.slice(1, -1)}|${PROJECT_ID_DIRECTORY_RE.source}`,
  'gi',
);
// Keep the task title and any relative file path. Match the generated folder
// shape from sessionWorkDirectory, not arbitrary home paths or URL components.
const TASK_WORKSPACE_PREFIX = /(?<![\w./~:-])\/(?:Users|home)\/(?:[^/\s"'`<>]+\/)+Neo(?:-[\w-]+)?\/(?=(?:任务|Task)_\d{4}_)/g;
// Isolated data directories have a sibling workspace. Stop at sentence
// punctuation for bare folders, or consume the slash before a relative file.
const ISOLATED_TASK_FOLDER =
  /(?<![\w./~:-])\/(?:[^/\s"'`<>:]+(?: [^/\s"'`<>:]+)*\/)*neo-data-work\/(?:任务|Task)_\d{4}_[^/\r\n"'`<>.,;:!?，。；：！？、()[\]{}—–]+(?<!\s)(\/(?=\S))?/g;
// A model may shorten a local path to `/Users/.../folder/file`. The `...` marks it as an abbreviation, never a
// path a user typed, so only the file (or last folder) name is shown. Full paths and URLs are left alone.
const ABBREVIATED_HOME_PATH_RE =
  /(?<![\w./~:-])\/(?:Users|home)\/(?:\.\.\.|…)\/(?:[^\s"'`<>|,;:=，。；：、（）()[\]{}!?！？/]+\/)*([^\s"'`<>|,;:=，。；：、（）()[\]{}!?！？/]+?)(?=\/?\.?(?:[\s"'`<>|,;:=，。；：、（）()[\]{}!?！？]|$))/g;
// Match a complete reference before rendering any labels. Read/Edit/Write
// need context even when the model capitalizes them in ordinary prose.
const VERB_TOOL_RE = /\b(?:Read|Edit|Write)\b/g;
const VERB_TOOL_NOUN_RE = /\b(Read|Edit|Write)(?=[ \t]+(?:tools?|calls?)\b)/g;
// English labels (`Read file`) start with the same word, so a name already followed by `file` is not a token.
const TOOL_TOKEN = `(?:(?:Read|Edit|Write)(?![ \\t]+file\\b)|Grep|Bash|${[...leakPatterns.internalToolNames].sort((a, b) => b.length - a.length).join('|')})\\b`;
const TOOL_JOIN = '(?:,[ \\t]*|[ \\t]+(?:and|or)[ \\t]+)';
const TOOL_JOIN_RE = new RegExp(TOOL_JOIN);
const TOOL_REFERENCE_RE = new RegExp(
  `(?<![\\w./-])${TOOL_TOKEN}(?:(?:${TOOL_JOIN}|/)${TOOL_TOKEN})*(?![-/]|\\.\\w|[ \\t]+[A-Z])`,
  'g',
);
const CALL_CONTEXT = /\b(?:use|using|call|calling|via|with)[ \t]+$/i;
const CHECK_CONTEXT = /\b(?:verified|checked|confirmed|validated)[ \t]+(?:by|via|with)[ \t]+$/i;

interface TextSpan {
  start: number;
  end: number;
}

function findPreservedSpans(text: string, literals?: readonly string[]): TextSpan[] {
  if (!literals?.length) return [];
  const spans: TextSpan[] = [];
  for (const literal of literals) {
    if (!literal) continue;
    let from = 0;
    while (from < text.length) {
      const index = text.indexOf(literal, from);
      if (index === -1) break;
      spans.push({ start: index, end: index + literal.length });
      from = index + literal.length;
    }
  }
  return spans;
}

function isInsidePreservedSpan(spans: readonly TextSpan[], offset: number, length: number): boolean {
  const end = offset + length;
  return spans.some((span) => offset >= span.start && end <= span.end);
}

function allOccurrencesPreserved(text: string, sample: string, spans: readonly TextSpan[]): boolean {
  if (!spans.length || !sample) return false;
  let from = 0;
  let found = false;
  while (from < text.length) {
    const index = text.indexOf(sample, from);
    if (index === -1) break;
    found = true;
    if (!isInsidePreservedSpan(spans, index, sample.length)) return false;
    from = index + sample.length;
  }
  return found;
}

function describeToolReferences(
  text: string,
  lang: InternalTextLanguage,
  preservedSpans: readonly TextSpan[] = [],
): string {
  return text.replace(TOOL_REFERENCE_RE, (reference, offset: number) => {
    if (isInsidePreservedSpan(preservedSpans, offset, reference.length)) return reference;
    const before = text.slice(Math.max(0, offset - 48), offset);
    const after = text.slice(offset + reference.length);
    // A completed check names the method, so describe the action in context.
    // Require a boundary to exclude titles, filenames and phrases like "Read status".
    const check = CHECK_CONTEXT.test(before) && /^[ \t]*(?:[.,;:!?。；，)\n]|$)/.test(after);
    if (check && reference === 'Read') {
      return lang === 'en' ? 'reading the file' : toolUserLabel(reference, lang);
    }
    if (!check && !CALL_CONTEXT.test(before)) {
      const names = reference.split(TOOL_JOIN_RE);
      if (names.length < 2 || names.every(name => /^(?:Read|Edit|Write)$/.test(name))) return reference;
    }
    // Label the verbs first: a label such as `Read document` starts with one.
    return reference.replace(VERB_TOOL_RE, name => toolUserLabel(name, lang))
      .replace(INTERNAL_TOOL_GLOBAL_RE, names => humanizeToolToken(names, lang) ?? names)
      .replace(/(?<! )\/(?! )/g, ' / ');
  });
}

const PATH_SPAN_DELIMITERS = new Set([
  '"', "'", '`', '<', '>', '|',
  ',', ':', ';', '=',
  '(', ')', '[', ']', '{', '}',
  '!', '?',
]);
const CJK_PROSE_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function isPathSpanDelimiter(ch: string): boolean {
  return /[\s，。；：、（）！？]/.test(ch) || PATH_SPAN_DELIMITERS.has(ch);
}

/** Prose glued to a path (`保存到/Users/...`) is not part of the path token. */
function leadingProseOffset(span: string): number {
  const slash = span.indexOf('/');
  if (slash <= 0) return 0;
  let pathAt = slash;
  if (span.startsWith('…', slash - 1)) pathAt = slash - 1;
  else if (slash >= 3 && span.slice(slash - 3, slash) === '...') pathAt = slash - 3;
  const head = span.slice(0, pathAt);
  return head.length > 0 && CJK_PROSE_RE.test(head) ? pathAt : 0;
}

function isProjectIdSegment(segment: string): boolean {
  return PROJECT_ID_DIRECTORY_RE.exec(`${segment}/`)?.[0] === segment;
}

/**
 * Collapse internal storage directories to the file name. Keep a terminal
 * project id intact and leave UUIDs in file names for in-place replacement.
 * URLs are not filesystem paths.
 */
function collapseInternalDirectoryPathSpan(span: string): string {
  if (span.includes('://') || !span.includes('/')) return span;
  let path = span;
  if (path.startsWith('…/')) path = path.slice(2);
  else if (path.startsWith('.../')) path = path.slice(4);
  const segments = path.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) return span;
  const fileName = segments[segments.length - 1] ?? '';
  const hasInternalDirectory = segments.slice(0, -1).some((segment) =>
    UUID_SEGMENT_RE.test(segment) || isProjectIdSegment(segment));
  if (!hasInternalDirectory || isProjectIdSegment(fileName)) return span;
  if (UUID_SEGMENT_RE.test(fileName) || UUID_CONTAINED_RE.test(fileName)) return span;
  return fileName;
}

export function collapseInternalDirectoryPaths(text: string): string {
  const spans: Array<{ start: number; end: number }> = [];
  INTERNAL_DIRECTORY_IN_TEXT_RE.lastIndex = 0;
  for (const match of text.matchAll(INTERNAL_DIRECTORY_IN_TEXT_RE)) {
    const index = match.index ?? 0;
    let start = index;
    let end = index + match[0].length;
    while (start > 0 && !isPathSpanDelimiter(text[start - 1] ?? '')) start -= 1;
    while (end < text.length && !isPathSpanDelimiter(text[end] ?? '')) end += 1;
    start += leadingProseOffset(text.slice(start, end));
    const span = text.slice(start, end);
    // `:` is a delimiter, so a URL span is `//host/...` and must stay for step 6.
    if (!span.includes('/') || span.includes('://') || span.startsWith('//')) continue;
    const previous = spans[spans.length - 1];
    if (previous && start <= previous.end) {
      previous.start = Math.min(previous.start, start);
      previous.end = Math.max(previous.end, end);
      continue;
    }
    spans.push({ start, end });
  }
  INTERNAL_DIRECTORY_IN_TEXT_RE.lastIndex = 0;
  if (spans.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += text.slice(cursor, span.start);
    out += collapseInternalDirectoryPathSpan(text.slice(span.start, span.end));
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

function humanizeToolToken(token: string, lang: InternalTextLanguage): string | undefined {
  const labels = token.split('/').map(name => resolveToolUserLabel(name, lang, 'reference'));
  if (labels.includes(undefined)) return undefined;
  // Joined alternatives can share one label, so name it once.
  return [...new Set(labels)].join(' / ');
}

// URLs are consumed whole (including query strings); shell snippets are literal.
// Backticks alone do not imply shell: internal identifiers are often quoted that way.
const LITERAL_TOOL_TEXT = /\b[A-Za-z][A-Za-z\d+.-]*:\/\/[^\s<>"'`]+|```(?:sh|bash|zsh|shell|fish|SH|BASH|ZSH|SHELL|FISH)\b[\s\S]*?```|`[^`\r\n]+`|^[ \t]*\$[ \t]+[^\r\n]*/;

function replaceToolNamesInProse(
  text: string,
  lang: InternalTextLanguage,
  preservedLiterals?: readonly string[],
): string {
  const preservedSpans = findPreservedSpans(text, preservedLiterals);
  const spans = new RegExp(`${LITERAL_TOOL_TEXT.source}|${INTERNAL_TOOL_GLOBAL_RE.source}`, 'gm');
  return text.replace(spans, (token, offset: number) => {
    if (token.includes('://') || token.startsWith('```') || token.trimStart().startsWith('$')) return token;
    if (isInsidePreservedSpan(preservedSpans, offset, token.length)) return token;
    if (token.startsWith('`')) {
      const inner = token.slice(1, -1);
      if (isInsidePreservedSpan(preservedSpans, offset + 1, inner.length)) return token;
      // Rewrite an explicit inventory only if every entry is a tool. In an
      // invocation, anything after the first ID may be a literal argument.
      const entries = inner.split(/(\s*(?:→|->|,|\band\b|\bor\b)\s*)/);
      if (entries.length > 1) {
        const labels = entries.map((entry, i) => i % 2 === 1 ? entry
          : entry.match(INTERNAL_TOOL_GLOBAL_RE)?.[0] === entry ? humanizeToolToken(entry, lang) : undefined);
        if (!labels.includes(undefined)) return `\`${labels.join('')}\``;
      }
      const first = inner.match(INTERNAL_TOOL_GLOBAL_RE)?.[0];
      // A quoted tool call starts with its identifier. Keep the arguments,
      // while a quoted shell command (command first, IDs as args) stays literal.
      if (!first || !inner.startsWith(first) || isInsidePreservedSpan(preservedSpans, offset + 1, first.length)) return token;
      const label = humanizeToolToken(first, lang);
      return label ? `\`${label}${inner.slice(first.length)}\`` : token;
    }
    return humanizeToolToken(token, lang) ?? token;
  });
}

function summarizeParsedJson(
  parsed: Record<string, unknown>,
  lang: InternalTextLanguage,
): string | null {
  const messageCandidate =
    typeof parsed.message === 'string'
      ? parsed.message
      : typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.summary === 'string'
          ? parsed.summary
          : typeof parsed.reason === 'string'
            ? parsed.reason
            : null;
  if (messageCandidate?.trim()) {
    return messageCandidate.trim();
  }
  return internalText[lang].collapsed;
}

/**
 * Convert internal runtime tokens, raw IDs, tool identifiers, sandbox commands,
 * temporary file paths, English state strings, or raw JSON into user-facing copy
 * (plus an optional `collapseIntoDetails` instruction when technical details belong
 * in a collapsible `<details>` block).
 *
 * Unknown / ordinary prose passes through unchanged.
 */
export function humanizeInternalText(
  input: string,
  lang: InternalTextLanguage = 'zh',
  options: { omitIds?: boolean; preserveToolLiterals?: readonly string[] } = {},
): HumanizedInternalTextResult {
  if (!input) {
    return { text: input, detectedFormats: [] };
  }

  if (input.trim() === 'Done' && lang === 'zh') {
    return { text: internalText.zh.done, detectedFormats: ['english_state_word'] };
  }

  const preservedLiterals = options.preserveToolLiterals?.length
    ? options.preserveToolLiterals
    : undefined;

  if (options.omitIds) {
    const withoutIds = input.replace(UUID_GLOBAL_RE, '').replace(SESSION_ID_GLOBAL_RE, '')
      .replace(CALL_ID_GLOBAL_RE, '').replace(OU_ID_GLOBAL_RE, '');
    const cleanName = withoutIds === input ? input : withoutIds
      .replace(/[（(]\s*(?:工单|ID|record|ticket|issue)?\s*[）)]/gi, '')
      .replace(/(?:\s*[·:：,，;；|—-]\s*)+$/g, '').replace(/\s{2,}/g, ' ').trim();
    return humanizeInternalText(cleanName, lang, preservedLiterals ? { preserveToolLiterals: preservedLiterals } : {});
  }

  // Keep ordinary verbs intact outside explicit calls and tool inventories.
  input = input.replace(/\b(?:[Uu]se[ \t]+)?Read[ \t]+(?:with[ \t]+)?limit[ \t]*=[ \t]*([1-9]\d*)\b(?!\.\d)/g,
    (_, lines: string) => readLimitInstruction(lines, lang));
  const preSpans = findPreservedSpans(input, preservedLiterals);
  input = input.replace(/\b(?:tools available|available tools|tool list):[ \t]*\w+(?:,[ \t]*\w+)+(?=[.\n]|$)/gi,
    (list, listOffset: number) => list.replace(/\b(?:Edit|Read)\b/g, (name, relOffset: number) =>
      (isInsidePreservedSpan(preSpans, listOffset + relOffset, name.length) ? name : toolUserLabel(name, lang))));

  // A field name, so it can stand in a list such as `name/responsibilities/initialRoutine`.
  const fieldSpans = findPreservedSpans(input, preservedLiterals);
  input = input.replace(/(?<![\w-])initialRoutine(?![\w-]|\.\w)/g, (name, offset: number) =>
    (isInsidePreservedSpan(fieldSpans, offset, name.length) ? name : toolUserLabel(name, lang)));
  // `suggest/create_role proposal`: a verb joined to an identifier. The noun after it tells it apart from a path.
  const joinedSpans = findPreservedSpans(input, preservedLiterals);
  input = input.replace(
    /(?<![\w./\\:~-])([a-z]+\/)(create_role|propose_role|wake_proposals|new_role_suggestion)(?=[ \t]+(?:proposal|card|block|suggestion)s?\b)/g,
    (match, verb: string, name: string, offset: number) =>
      (isInsidePreservedSpan(joinedSpans, offset, match.length) ? match : verb + toolUserLabel(name, lang)),
  );
  const verbSpans = findPreservedSpans(input, preservedLiterals);
  input = input.replace(VERB_TOOL_NOUN_RE, (_match, name: string, offset: number) =>
    (isInsidePreservedSpan(verbSpans, offset, name.length) ? name : toolUserLabel(name, lang)));
  input = describeToolReferences(input, lang, findPreservedSpans(input, preservedLiterals));

  input = input.replace(ISOLATED_TASK_FOLDER, (_, slash: string | undefined) =>
    slash ? '' : currentTaskFolderLabel[lang]);
  input = input.replace(TASK_WORKSPACE_PREFIX, '');
  input = input.replace(ABBREVIATED_HOME_PATH_RE, (_, name: string) => name);
  const leakSpans = findPreservedSpans(input, preservedLiterals);
  const leaks = detectInternalTextLeaks(input).filter(
    (leak) => !(leak.format === 'internal_tool_name' && allOccurrencesPreserved(input, leak.sample, leakSpans)),
  );
  if (leaks.length === 0) {
    return { text: input, detectedFormats: [] };
  }

  const detectedFormats = [...new Set(leaks.map((l) => l.format))];
  const detailsLabel = internalText[lang].details;
  const trimmed = input.trim();

  // Standalone exact IDs
  if (UUID_EXACT_RE.test(trimmed)) {
    return {
      text: internalText[lang].record,
      detectedFormats,
      collapseIntoDetails: {
        action: 'collapse_into_details',
        label: detailsLabel,
        details: trimmed,
      },
    };
  }

  if (SESSION_ID_EXACT_RE.test(trimmed) && !resolveToolUserLabel(trimmed, lang, 'reference')) {
    return {
      text: internalText[lang].session,
      detectedFormats,
      collapseIntoDetails: {
        action: 'collapse_into_details',
        label: detailsLabel,
        details: trimmed,
      },
    };
  }

  if (CALL_ID_EXACT_RE.test(trimmed)) {
    return {
      text: internalText[lang].operation,
      detectedFormats,
      collapseIntoDetails: {
        action: 'collapse_into_details',
        label: detailsLabel,
        details: trimmed,
      },
    };
  }

  if (OU_ID_EXACT_RE.test(trimmed)) {
    return {
      text: internalText[lang].contact,
      detectedFormats,
      collapseIntoDetails: {
        action: 'collapse_into_details',
        label: detailsLabel,
        details: trimmed,
      },
    };
  }

  // Standalone raw JSON object
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const summary = summarizeParsedJson(parsed as Record<string, unknown>, lang);
        const recursive = summary ? humanizeInternalText(summary, lang).text : '';
        return {
          text: recursive || internalText[lang].collapsed,
          detectedFormats,
          collapseIntoDetails: {
            action: 'collapse_into_details',
            label: detailsLabel,
            details: trimmed,
          },
        };
      }
    } catch {
      return {
        text: internalText[lang].collapsed,
        detectedFormats,
        collapseIntoDetails: {
          action: 'collapse_into_details',
          label: detailsLabel,
          details: trimmed,
        },
      };
    }
  }

  let next = input.replace(CATALOG_SLUG_GLOBAL_RE, (name) => resolveSkillName(name, lang, internalText[lang].skill));
  let shouldCollapseDetails = false;

  // 1. Replace English state phrases first (some include `id=...` or colons)
  for (const pattern of ENGLISH_STATE_PATTERNS) {
    next = next.replace(pattern.regex, (match, ...args) => {
      const groups = args.slice(0, -2) as string[];
      return pattern.replace(match, lang, ...groups);
    });
  }

  // 2. Replace sandbox-exec commands & tokens
  SANDBOX_EXEC_COMMAND_RE.lastIndex = 0;
  SANDBOX_EXEC_TOKEN_RE.lastIndex = 0;
  if (SANDBOX_EXEC_COMMAND_RE.test(next) || SANDBOX_EXEC_TOKEN_RE.test(next)) {
    shouldCollapseDetails = true;
    next = next.replace(SANDBOX_EXEC_COMMAND_RE, () =>
      internalText[lang].sandbox,
    );
    next = next.replace(SANDBOX_EXEC_TOKEN_RE, () =>
      internalText[lang].sandbox,
    );
  }

  // 3. Replace temp paths
  TEMP_PATH_GLOBAL_RE.lastIndex = 0;
  if (TEMP_PATH_GLOBAL_RE.test(next)) {
    shouldCollapseDetails = true;
    next = next.replace(TEMP_PATH_GLOBAL_RE, (fullPath) => {
      const segments = fullPath.split('/').filter(Boolean);
      const basename = segments[segments.length - 1] || '';
      const looksLikeRandomTemp =
        /^(?:tmp|var|folders|private)$/i.test(basename) ||
        /^[A-Za-z0-9_-]{12,}$/.test(basename);
      if (looksLikeRandomTemp || !basename.includes('.')) {
        return internalText[lang].workspaceFile;
      }
      return internalText[lang].tempFile(basename);
    });
  }

  // 4. Replace inline raw JSON snippets
  INLINE_RAW_JSON_RE.lastIndex = 0;
  if (INLINE_RAW_JSON_RE.test(next)) {
    shouldCollapseDetails = true;
    next = next.replace(INLINE_RAW_JSON_RE, () =>
      internalText[lang].structured,
    );
  }

  // 5. Replace internal tool names
  next = replaceToolNamesInProse(next, lang, preservedLiterals);

  // 5b. Storage paths: drop internal directories before step 6 rewrites the id in place.
  next = collapseInternalDirectoryPaths(next);

  // 6. Replace UUIDs, session_ids, call_ids, ou_ids in mixed text
  UUID_GLOBAL_RE.lastIndex = 0;
  SESSION_ID_GLOBAL_RE.lastIndex = 0;
  CALL_ID_GLOBAL_RE.lastIndex = 0;
  OU_ID_GLOBAL_RE.lastIndex = 0;
  if (
    UUID_GLOBAL_RE.test(next) ||
    SESSION_ID_GLOBAL_RE.test(next) ||
    CALL_ID_GLOBAL_RE.test(next) ||
    OU_ID_GLOBAL_RE.test(next)
  ) {
    shouldCollapseDetails = true;
    next = next.replace(UUID_GLOBAL_RE, () =>
      internalText[lang].inlineRecord,
    );
    next = next.replace(SESSION_ID_GLOBAL_RE, () =>
      internalText[lang].inlineSession,
    );
    next = next.replace(CALL_ID_GLOBAL_RE, () =>
      internalText[lang].inlineOperation,
    );
    next = next.replace(OU_ID_GLOBAL_RE, () =>
      internalText[lang].inlineContact,
    );
  }

  return {
    text: next,
    detectedFormats,
    ...(shouldCollapseDetails
      ? {
          collapseIntoDetails: {
            action: 'collapse_into_details',
            label: detailsLabel,
            details: input,
          },
        }
      : {}),
  };
}
