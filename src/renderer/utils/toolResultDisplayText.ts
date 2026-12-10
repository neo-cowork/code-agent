import { CONNECTOR_EXIT_PREFIX } from '../../shared/i18n/connectorReconnect';
import { stripCalendarListUids, stripReminderRowIds } from '../../shared/utils/connectorReceiptText';
import { stripCalendarReceiptUid } from '../../shared/utils/calendarReceiptText';

interface ToolResultDisplayCopy {
  globEmpty: string;
  directoryEmpty: string;
  moreResultsAvailable: string;
}

const READ_TOOL_NAMES = new Set(['read', 'readfile', 'readdocument']);
const GLOB_TOOL_NAMES = new Set(['glob']);
const DIRECTORY_TOOL_NAMES = new Set(['listdirectory']);
const GREP_TOOL_NAMES = new Set(['grep']);
const CONNECTOR_READ_TOOL_NAMES = new Set(['calendar', 'mail', 'reminders']);
const REMINDER_TOOL_NAMES = new Set(['reminders', 'remindersupdate', 'remindersdelete']);
const CALENDAR_WRITE_TOOL_NAMES = new Set(['calendarcreateevent', 'calendarupdateevent', 'calendardeleteevent']);
const HELPER_RESULT_TOOL_NAMES = new Set(['spawnagent', 'agentspawn', 'task', 'explore', 'waitagent', 'collectagent', 'agentmessage']);

const READ_DIGEST_LINE = /^Read version digest: [a-f0-9]+\r?\n/i;
const DOCUMENT_EVIDENCE_TAIL =
  /(?:\r?\n){2}<document-evidence>[^\r\n]*<\/document-evidence>[ \t]*$/;
const NEXT_READ_HINT_LINE = /(?:\r?\n)?\[next-read\][^\r\n]*(?=\r?\n|$)/g;
const NEXT_OFFSET_TAIL =
  /(\r?\n(?:\r?\n)?)nextOffset: (null|\d+)(?=(?:\r?\n\[Full output saved to:[^\r\n]*)?(?:\r?\n\r?\n\[partial\][\s\S]*)?$)/;
const DELIMITED_INTERNAL_PATH =
  /(["'`]|(?<![^\s(<（：，「【、])(?:\*{1,2}|_{1,2}))((?:file:\/\/)?(?:\/(?:Users|home|tmp|var|private|workspace|workspaces|Volumes|mnt|opt|srv)\/|[A-Za-z]:[\\/])[^\r\n]*?)\1(?:(?<=["'`])|(?![\w*/\\-]))/g;
const BARE_INTERNAL_PATH =
  /(^|[\s(<（：，「【、])((?:file:\/\/)?(?:\/(?:Users|home|tmp|var|private|workspace|workspaces|Volumes|mnt|opt|srv)\/|[A-Za-z]:[\\/])[^\s"'`<>()[\]（）：，。「」【】、]+)/g;

function normalizedToolName(toolName: string): string {
  return toolName.trim().toLowerCase().replace(/[_-]/g, '');
}

function cleanReadText(text: string): string {
  return text.replace(READ_DIGEST_LINE, '').replace(DOCUMENT_EVIDENCE_TAIL, '');
}

function cleanPaginationText(
  text: string,
  copy: ToolResultDisplayCopy,
  removeNextReadHint: boolean,
): string {
  const withoutHint = removeNextReadHint ? text.replace(NEXT_READ_HINT_LINE, '') : text;
  return withoutHint.replace(NEXT_OFFSET_TAIL, (_match, separator: string, offset: string) => (
    offset === 'null' ? '' : `${separator}${copy.moreResultsAvailable}`
  ));
}

function isHelperCallObservation(line: string, waitPreview: boolean): boolean {
  const prefix = /^[ \t]*Calling [\w.-]+\(/.exec(line);
  if (!prefix) return false;

  const payload = line.slice(prefix[0].length);
  // The wait preview can end immediately after the opening brace.
  if (waitPreview && payload === '{...') return true;
  if (!/^\{(?:"|}|$)/.test(payload)) return false;

  // The executor serializes arguments onto one physical line. Skip quoted strings
  // when looking for the closing parenthesis, including a string cut off by truncation.
  for (const token of payload.matchAll(/"(?:[^"\\]|\\.)*(?:"|\\?$)|(\))/g)) {
    if (!token[1]) continue;
    const suffix = payload.slice(token.index + 1).trim();
    // wait_agent appends an ellipsis even when its cutoff lands right after a complete call.
    return suffix === '' || (waitPreview && suffix === '...');
  }
  return true;
}

function displayExplorePaths(text: string): string {
  const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
  return text
    .replace(DELIMITED_INTERNAL_PATH, (_match, delimiter: string, path: string) => {
      // The expanded helper report is plain text, so emphasis would display as raw markers.
      const quote = /^[*_]/.test(delimiter) ? '' : delimiter;
      return `${quote}${basename(path)}${quote}`;
    })
    .replace(BARE_INTERNAL_PATH, (_match, prefix: string, path: string) => `${prefix}${basename(path)}`);
}

function cleanHelperResult(text: string, toolName: string): string {
  const lines = text.split(/\r?\n/);
  const report = lines.filter((line) => !isHelperCallObservation(
    toolName === 'collectagent' ? line.replace(/^Result: /, '') : line,
    toolName === 'waitagent',
  ));
  const cleaned = report.length === lines.length ? text : report.join('\n').trim();
  return toolName === 'explore' ? displayExplorePaths(cleaned) : cleaned;
}

/** Keeps model-facing tool output intact while hiding its internal protocol markers in the expanded card. */
export function cleanToolResultDisplayText(
  toolName: string,
  text: string,
  copy: ToolResultDisplayCopy,
): string {
  const normalizedName = normalizedToolName(toolName);
  if (HELPER_RESULT_TOOL_NAMES.has(normalizedName)) return cleanHelperResult(text, normalizedName);
  let cleaned = text;

  if (CONNECTOR_READ_TOOL_NAMES.has(normalizedName) && text.startsWith(CONNECTOR_EXIT_PREFIX)) {
    const sentenceEnd = text.indexOf('”', CONNECTOR_EXIT_PREFIX.length);
    if (sentenceEnd > CONNECTOR_EXIT_PREFIX.length) return text.slice(CONNECTOR_EXIT_PREFIX.length, sentenceEnd);
  }
  if (normalizedName === 'calendar') return stripCalendarListUids(text);
  if (REMINDER_TOOL_NAMES.has(normalizedName)) return stripReminderRowIds(text);

  if (CALENDAR_WRITE_TOOL_NAMES.has(normalizedName)) {
    return stripCalendarReceiptUid(text);
  }

  if (READ_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanReadText(text);
  } else if (GLOB_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
    if (cleaned === 'No files matched the pattern' || cleaned === '(empty page)') {
      cleaned = copy.globEmpty;
    }
  } else if (DIRECTORY_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
    if (cleaned === '(empty page)') cleaned = copy.directoryEmpty;
  } else if (GREP_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
  }

  return text.length > 0 && cleaned.length === 0 ? text : cleaned;
}
