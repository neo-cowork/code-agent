import { internalText } from './i18n/internalText';
import { currentTaskFolderLabel, readLimitInstruction } from './i18n/toolParamLabels';
import { resolveSkillName } from './resolveSkillName';
import { toolUserLabel } from './utils/toolUserLabel';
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

const INTERNAL_TOOL_LABELS: Record<string, { zh: string; en: string }> = {
  ReadDocument: { zh: '读取文档', en: 'Read document' },
  read_pdf: { zh: '读取文档', en: 'Read document' },
  ListDirectory: { zh: toolUserLabel('listdirectory', 'zh'), en: toolUserLabel('listdirectory', 'en') },
  read_file: { zh: toolUserLabel('read', 'zh'), en: toolUserLabel('read', 'en') },
  write_file: { zh: toolUserLabel('write', 'zh'), en: toolUserLabel('write', 'en') },
  edit_file: { zh: toolUserLabel('edit', 'zh'), en: toolUserLabel('edit', 'en') },
  list_directory: { zh: '查看目录', en: 'List directory' },
  web_fetch: { zh: toolUserLabel('webfetch', 'zh'), en: toolUserLabel('webfetch', 'en') },
  todo_write: { zh: '更新待办清单', en: 'Update checklist' },
  spawn_agent: { zh: '启动协作助手', en: 'Start helper' },
  agent_message: { zh: '发送协作消息', en: 'Send helper message' },
  delegate_task: { zh: '委派子任务', en: 'Delegate subtask' },
  declare_deliverables: { zh: '列出交付文件', en: 'List deliverables' },
  library_add: { zh: toolUserLabel('library_add', 'zh'), en: toolUserLabel('library_add', 'en') },
  meeting_records: { zh: '查看会议记录', en: 'View meeting records' },
  schedule_task: { zh: '安排定时任务', en: 'Schedule a task' },
  sleep_until: { zh: toolUserLabel('sleep_until', 'zh'), en: toolUserLabel('sleep_until', 'en') },
  task_create: { zh: toolUserLabel('task_create', 'zh'), en: toolUserLabel('task_create', 'en') },
  task_update: { zh: toolUserLabel('task_update', 'zh'), en: toolUserLabel('task_update', 'en') },
  wake_on: { zh: toolUserLabel('wake_on', 'zh'), en: toolUserLabel('wake_on', 'en') },
  wake_on_event: { zh: toolUserLabel('wake_on_event', 'zh'), en: toolUserLabel('wake_on_event', 'en') },
  task_status: { zh: '查看任务进度', en: 'Check task status' },
  steer_task: { zh: '调整任务方向', en: 'Steer task' },
  cancel_task: { zh: '停止任务', en: 'Stop task' },
  memory_store: { zh: '保存记忆', en: 'Save memory' },
  memory_search: { zh: toolUserLabel('memorysearch', 'zh'), en: toolUserLabel('memorysearch', 'en') },
  tool_search: { zh: '查找可用工具', en: 'Find available tools' },
  computer_use: { zh: '操作桌面界面', en: 'Control desktop screen' },
  browser_action: { zh: '操作浏览器', en: 'Control browser' },
  plan_update: { zh: '更新执行计划', en: 'Update plan' },
  plan_read: { zh: '查看执行计划', en: 'Read plan' },
  findings_write: { zh: '记录关键发现', en: 'Record findings' },
  AskUserQuestion: { zh: '向你确认问题', en: 'Ask a clarifying question' },
  NotebookEdit: { zh: '编辑笔记本', en: 'Edit notebook' },
  MultiEdit: { zh: '批量编辑文件', en: 'Batch-edit files' },
  ToolSearch: { zh: '查找可用工具', en: 'Find available tools' },
  AgentSpawn: { zh: '启动协作助手', en: 'Start helper' },
  TaskManager: { zh: '管理后台任务', en: 'Manage background tasks' },
  delegate_session: { zh: '转交到另一个会话', en: 'Hand off to another chat' },
  list_session_candidates: { zh: '查找可转交的会话', en: 'Find chats to hand off to' },
  delegate_existing: { zh: '转交到已有会话', en: 'Hand off to an existing chat' },
  create_new: { zh: '新建会话', en: 'Create a new chat' },
  candidateSetId: { zh: '候选会话', en: 'candidate chats' },
  MemoryRead: { zh: '读取记忆', en: 'Read memory' },
  Glob: { zh: '按名称查找文件', en: 'Find files by name' },
  propose_role: { zh: toolUserLabel('propose_role', 'zh'), en: toolUserLabel('propose_role', 'en') },
  wake_proposals: { zh: '建议卡片', en: 'suggestion card' },
  new_role_suggestion: { zh: '新角色建议', en: 'new role suggestion' },
  create_role: { zh: '新建角色', en: 'new role' },
  initialRoutine: { zh: '初始例行工作', en: 'initial routine' },
};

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

function describeToolReferences(text: string, lang: InternalTextLanguage): string {
  return text.replace(TOOL_REFERENCE_RE, (reference, offset: number) => {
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
      .replace(INTERNAL_TOOL_GLOBAL_RE, names => humanizeToolToken(names, lang))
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

function humanizeMcpToolName(rawName: string, lang: InternalTextLanguage): string {
  const parts = rawName.replace(/^mcp__/, '').split('__').filter(Boolean);
  const tail = parts[parts.length - 1] || rawName;
  const readableTail = tail.replace(/[_-]+/g, ' ').trim();
  return internalText[lang].plugin(readableTail);
}

function humanizeToolToken(token: string, lang: InternalTextLanguage): string {
  // Joined alternatives can share one label, so name it once.
  if (token.includes('/')) {
    return [...new Set(token.split('/').map((name) => humanizeToolToken(name, lang)))].join(' / ');
  }
  const known = INTERNAL_TOOL_LABELS[token];
  if (known) {
    return known[lang];
  }
  if (token.startsWith('mcp__')) {
    return humanizeMcpToolName(token, lang);
  }
  return token;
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
  options: { omitIds?: boolean } = {},
): HumanizedInternalTextResult {
  if (!input) {
    return { text: input, detectedFormats: [] };
  }

  if (input.trim() === 'Done' && lang === 'zh') {
    return { text: internalText.zh.done, detectedFormats: ['english_state_word'] };
  }

  if (options.omitIds) {
    const withoutIds = input.replace(UUID_GLOBAL_RE, '').replace(SESSION_ID_GLOBAL_RE, '')
      .replace(CALL_ID_GLOBAL_RE, '').replace(OU_ID_GLOBAL_RE, '');
    const cleanName = withoutIds === input ? input : withoutIds
      .replace(/[（(]\s*(?:工单|ID|record|ticket|issue)?\s*[）)]/gi, '')
      .replace(/(?:\s*[·:：,，;；|—-]\s*)+$/g, '').replace(/\s{2,}/g, ' ').trim();
    return humanizeInternalText(cleanName, lang);
  }

  // Keep ordinary verbs intact outside explicit calls and tool inventories.
  input = input.replace(/\b(?:[Uu]se[ \t]+)?Read[ \t]+(?:with[ \t]+)?limit[ \t]*=[ \t]*([1-9]\d*)\b(?!\.\d)/g,
    (_, lines: string) => readLimitInstruction(lines, lang));
  input = input.replace(/\b(?:tools available|available tools|tool list):[ \t]*\w+(?:,[ \t]*\w+)+(?=[.\n]|$)/gi,
    (list) => list.replace(/\b(?:Edit|Read)\b/g, (name) => toolUserLabel(name, lang)));

  // A field name, so it can stand in a list such as `name/responsibilities/initialRoutine`.
  input = input.replace(/(?<![\w-])initialRoutine(?![\w-]|\.\w)/g, (name) => INTERNAL_TOOL_LABELS[name][lang]);
  input = input.replace(VERB_TOOL_NOUN_RE, (name) => toolUserLabel(name, lang));
  input = describeToolReferences(input, lang);

  input = input.replace(ISOLATED_TASK_FOLDER, (_, slash: string | undefined) =>
    slash ? '' : currentTaskFolderLabel[lang]);
  input = input.replace(TASK_WORKSPACE_PREFIX, '');
  input = input.replace(ABBREVIATED_HOME_PATH_RE, (_, name: string) => name);
  const leaks = detectInternalTextLeaks(input);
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

  if (SESSION_ID_EXACT_RE.test(trimmed)) {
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
  next = next.replace(INTERNAL_TOOL_GLOBAL_RE, (token) =>
    humanizeToolToken(token, lang),
  );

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
