import { CONNECTOR_EXIT_PREFIX } from '../../shared/i18n/connectorReconnect';
import { stripCalendarListUids, stripReminderRowIds } from '../../shared/utils/connectorReceiptText';
import { stripCalendarReceiptUid } from '../../shared/utils/calendarReceiptText';
import { interpolate } from '../i18n/interpolate';

interface ToolResultDisplayCopy {
  globEmpty: string;
  directoryEmpty: string;
  moreResultsAvailable: string;
  partialFileRead: string;
  longFileReadPreview: string;
  pdfReadTitle: string;
  pdfFileLine: string;
  pdfPagesLine: string;
  pdfMethodLine: string;
  pdfMethodText: string;
  pdfMethodVision: string;
  pdfSelectableText: string;
  pdfTextlessPages: string;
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
// Match only the two-line footer emitted by incompleteReadNotice, never numbered file lines.
const INCOMPLETE_READ_TAIL =
  /(?:\r?\n){2}\[Read incomplete\] Showed lines \d+-\d+ \(\d+ lines\)\. (?:1 line remains unread and was not returned|\d+ lines remain unread and were not returned)\. Continue with Read offset=\d+(?:, encoding: 'gbk')? and an explicit limit\. Do not treat this result as the whole file\.\r?\n\.\.\. \(\d+ more lines\)$/;
const DOCUMENT_EVIDENCE_TAIL =
  /(?:(?:\r?\n){2}<source-notes>\r?\n(?:(?!<\/?source-notes>)[\s\S])*<\/source-notes>)?(?:\r?\n){2}<document-evidence>[^\r\n]*<\/document-evidence>[ \t]*$/;
const NEXT_READ_HINT_LINE = /(?:\r?\n)?\[next-read\][^\r\n]*(?=\r?\n|$)/g;
const NEXT_OFFSET_TAIL =
  /(\r?\n(?:\r?\n)?)nextOffset: (null|\d+)(?=(?:\r?\n\[Full output saved to:[^\r\n]*)?(?:\r?\n\r?\n\[partial\][\s\S]*)?$)/;
// Only paired quotes can enclose spaces. Emphasis can span several independent tokens.
const QUOTED_INTERNAL_PATH =
  /(["'`])((?:file:\/\/)?(?:\/(?:Users|home|tmp|var|private|workspace|workspaces|Volumes|mnt|opt|srv)\/|[A-Za-z]:[\\/])[^\r\n]*?)\1/g;
const BARE_INTERNAL_PATH =
  /((?:^|[\s(<（：，「【、])[*_]*)((?:file:\/\/)?(?:\/(?:Users|home|tmp|var|private|workspace|workspaces|Volumes|mnt|opt|srv)\/|[A-Za-z]:[\\/])(?:[^\s"'`*_<>()[\]（）：，。「」【】、]|_(?=[^\s"'`*.,;:!?<>()[\]（）：，。「」【】、]))+)/g;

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
    .replace(QUOTED_INTERNAL_PATH, (_match, quote: string, path: string) => `${quote}${basename(path)}${quote}`)
    .replace(BARE_INTERNAL_PATH, (_match, prefix: string, path: string) => `${prefix}${basename(path)}`);
}

// Require a framed receipt with both operation counts. Extra prose, even on the
// same line, may be a finding and must not be discarded.
function isExecutionConstraint(clause: string): boolean {
  if (/^未(?:使用|调用)\s*(?:Glob|Grep|Bash)(?:[、/](?:Glob|Grep|Bash))*$/i.test(clause.trim())) return true;
  return /^未(?:修改\s*[\w./-]+(?: 或其他文件)?|(?:运行|执行)任何 shell 命令|(?:创建|改动|修改|写入?)其他文件|委派子代理|改动 [\w./-]+ 或其他文件)$/i.test(clause.trim());
}

// Both formats capture source, source note and destination in that order.
// Keep commas inside notes intact and validate the whole suffix before hiding anything.
function projectExecutionReceipt(line: string): string | undefined {
  const frame = /^ {0,3}(?:执行说明|执行记录|操作记录)([:：])\s*/.exec(line);
  if (!frame) return;
  const receipt = line.slice(frame[0].length).trimEnd().replace(/[。.]$/, '');
  const calls = /^(?:按要求)?(?:各|仅|只)?调用了?[一1]次\s*Read(?:（读取\s*([`\w./-]+)(?:[，,]([^（）]+))?）)?\s*(?:和|、)[一1]次\s*Write(?:（写入\s*([`\w./-]+)）)?/i;
  const files = /^(?:([\w./-]+)\s*)?[仅只]?读取?[一1]次(?:（([^（）]+)）)?[，,]\s*(?:([\w./-]+)\s*)?[仅只]?写入?[一1]次（(?:工具返回\s*)?Created file[，,]\s*\d+ chars?）/i;
  const pair = calls.exec(receipt) ?? files.exec(receipt);
  if (!pair) return;
  const [counts, source, note, destination] = pair;
  const [suffix, ...constraints] = receipt.slice(counts.length).split(/[，,]/);
  if (suffix || !constraints.every(isExecutionConstraint)) return;
  if (!note || /^(?:原文为单行(?:英文|中文)|内容为一段(?:英文|中文)周记)$/.test(note)) return '';
  const finding = source ? plainReportLine(source) + frame[1] + note : note;
  return destination ? finding + '\n' + plainReportLine(destination) : finding;
}

function plainReportLine(line: string): string {
  // Preserve quoted examples, escaped syntax and multi-backtick code spans.
  if (/^(?: {4}|\t|\s*[>“「"'])|\\[`*]|``/.test(line)) return line;
  return line.replace(/`([^`]+)`|\*\*([^*`]+)\*\*/g, (match, code: string | undefined, bold: string | undefined) => {
    if (bold) return bold;
    // Keep inline expressions opaque. Only unwrap a filename or relative path.
    return code && /^[\p{L}\d_./ -]+\.\w+$/u.test(code) ? code : match;
  });
}

// Only a complete read/write pair at the start of a structured report is
// bookkeeping. A warning or explanation after the counts makes it substantive.
function completionPreamble(line: string): string | undefined {
  const frame = /^(?:任务)?(?:已完成|完成|已)(?:[。！:：])?/.exec(line);
  if (!frame) return;
  const [intro, file] = line.split(/[，,](?=(?:文件|写入)?路径[:：])/);
  const path = file && line.slice(intro.length + 1);
  // Word order varies (filename first, count first, or count in parentheses).
  // Require both operations and explicit counts, then reject any unknown prose.
  const operations = intro.slice(frame[0].length)
    .replace(/[`"']?[\w/-]+(?:\.[\w-]+)+[`"']?/g, '')
    .replace(/[\s，、,:：（）「」。()]/g, '');
  if (!/(?:读取?|Read)/i.test(operations) || !/(?:写入?|Write)/i.test(operations)) return;
  const counts = operations.match(/[一1]次/g)?.length;
  if (counts !== 2 && !(path && counts === 1)) return;
  const remaining = operations
    .replace(/未(?:被?(?:修改|改动|创建)(?:其他文件)?|做任何其他读写或命令执行)/g, '')
    .replace(/未(?:运行|执行)(?:任何)?(?:shell(?:命令)?|命令)(?:或(?:修改|改动|创建)其他文件)?/gi, '')
    .replace(/(?:[两二2]次文件操作|全程|严格|总共|共|仅|只|各|调用|使用|并且?|然后|再|和|了|[一1]次|读取?|写入?|Read|Write)/gi, '');
  if (!remaining) return path ?? '';
}

function stripFileReceipt(line: string): string {
  if (!/^(?:修改的文件|变更文件|写入路径|写入状态)[:：]/.test(line)) return line;
  // Keep the delivery sentence, including its filename and creation status.
  return line
    .replace(/(。)\s*[\w./-]+\s*[仅只]读取?(?:一|1)次[，,]未做任何改动(?:[，,]未执行任何 shell 命令)?。$/, '$1')
    .replace(/（工具返回(?:确认)?[:： ]*Created file[，,]\s*\d+\s*(?:字符|chars?)(?:[，,]含(?:简短)?标题\s*\+\s*(?:恰好)?[一二三四五六七八九十\d]+条要点)?）(?=。?$)/i, '');
}

// Numbered success receipts can also contain the source description or a
// warning. Drop only the count, duplicate path and size inside the parentheses.
function plainFileStatus(line: string): string {
  const status = /^(\d+[.)]\s+([\w./-]+)\s+(?:读取|写入)[:：]成功)(（)(?:一|1)次\s*(?:Read|Write)([，,])(.+)(）)$/i.exec(line);
  if (!status) {
    // Remove only a trailing size in a file receipt. A quoted heading may
    // itself contain a count, and is part of the report.
    if (/^(?:输出|写入)?(?:的)?(?:文件)?路径[:：]/.test(line)) {
      return line
        .replace(/[（(](?:共\s*)?\d+\s*(?:个?字符|chars?)[）)](?=。?$)/i, '')
        .replace(/[，,]\s*(?:共\s*)?\d+\s*(?:个?字符|chars?)(?=[）)]。?$)/i, '');
    }
    // A creation receipt may include a useful description of the deliverable.
    if (!/^[\w./-]+\s*已写入[:：]/.test(line)) return line;
    return line.replace(/(（新建文件)[，,]\s*\d+\s*字符(?:[，,]\s*标题「[^」]+」\s*\+\s*[一二三四五六七八九十\d]+条 Markdown 列表)?(）)/, '$1$2');
  }
  const [, label, filename, open, separator, body, close] = status;
  const details = body.split(/[，,]/).filter(part =>
    /^路径\s+(.+)$/.exec(part.trim())?.[1] !== filename && !/^\d+\s*(?:字符|chars?)$/.test(part.trim()));
  return details.length ? label + open + details.join(separator) + close : label;
}

function readableHelperReport(text: string): string {
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex(line => !!line.trim());
  const last = lines.findLastIndex(line => !!line.trim());
  const structured = lines.some(line => /^ {0,3}(?:\d+[.)]|[-+*])\s+/.test(line));
  const preamble = structured ? completionPreamble(plainReportLine(lines[first] ?? '')) : undefined;
  let fence = '';
  let changed = false;
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (index === last && index > 0) {
      const constraintsOnly = structured && /^未(?:执行|运行)任何 shell 命令[，,]/i.test(line)
        && line.replace(/。$/, '').split(/[，,]/).every(isExecutionConstraint);
      const receipt = constraintsOnly ? '' : projectExecutionReceipt(line);
      if (receipt !== undefined) {
        lines[index] = receipt;
        changed = true;
        break;
      }
    }
    if (!structured) continue;
    const plain = plainFileStatus(plainReportLine(line));
    if (/^文件清单[:：]$/.test(lines[index - 1] ?? '')) {
      lines[index] = plain.replace(/^- 读取[:：]\s*([\w./-]+)（未修改）$/, '- $1');
    } else if (index === first && preamble !== undefined) {
      lines[index] = preamble;
    } else {
      lines[index] = index === last ? stripFileReceipt(plain) : plain;
    }
    changed ||= lines[index] !== line;
  }
  if (!changed) return text;
  const result = lines.join('\n').trim();
  // Retain both filenames when the report opens with a read/write ledger.
  return preamble !== undefined ? result.replace(
    /^(文件路径[:：]\n)- 读取[:：]\s*([\w./-]+)\n- 写入[:：]\s*([\w./-]+)(?=\n|$)/,
    '$1- $2\n- $3',
  ) : result;
}

function cleanHelperResult(text: string, toolName: string): string {
  const lines = text.split(/\r?\n/);
  const report = lines.filter((line) => !isHelperCallObservation(
    toolName === 'collectagent' ? line.replace(/^Result: /, '') : line,
    toolName === 'waitagent',
  ));
  const cleaned = report.length === lines.length ? text : report.join('\n').trim();
  return readableHelperReport(toolName === 'explore' ? displayExplorePaths(cleaned) : cleaned);
}

// read_pdf records where its generated header ends. Rebuild that header in the UI language and keep the document text.
function localizePdfReadResult(
  text: string,
  metadata: Record<string, unknown>,
  copy: ToolResultDisplayCopy,
): string | undefined {
  const { processingMethod: method, fileName, fileSizeMB, pageCount, allPagesHaveText, textlessPages, sourceTextOffset: offset, visionModel } = metadata;
  if (method !== 'text' && method !== 'vision') return;
  if (typeof fileName !== 'string' || typeof fileSizeMB !== 'number' || typeof offset !== 'number') return;
  if (!Number.isInteger(offset) || offset < 1 || offset > text.length || text[offset - 1] !== '\n') return;
  const methodText = method === 'text'
    ? copy.pdfMethodText
    : interpolate(copy.pdfMethodVision, { model: typeof visionModel === 'string' ? visionModel : '' });
  return [
    copy.pdfReadTitle,
    interpolate(copy.pdfFileLine, { name: fileName, size: fileSizeMB.toFixed(2) }),
    ...(typeof pageCount === 'number' && pageCount > 0 ? [interpolate(copy.pdfPagesLine, { count: pageCount })] : []),
    interpolate(copy.pdfMethodLine, { method: methodText }),
    ...(allPagesHaveText === true ? [copy.pdfSelectableText] : []),
    ...(Array.isArray(textlessPages) && textlessPages.length > 0
      ? [interpolate(copy.pdfTextlessPages, { pages: textlessPages.join(', ') })]
      : []),
    '',
    cleanReadText(text.slice(offset)),
  ].join('\n');
}

/** Keeps model-facing tool output intact while hiding its internal protocol markers in the expanded card. */
export function cleanToolResultDisplayText(
  toolName: string,
  text: string,
  copy: ToolResultDisplayCopy,
  metadata?: Record<string, unknown>,
): string {
  // The event stream replaces a long file read with a preview for the model. Only the flag and the original length mark it.
  if (metadata?.artifactRepairPreview === true && typeof metadata.originalOutputLength === 'number') {
    return copy.longFileReadPreview;
  }
  const pdfText = metadata && localizePdfReadResult(text, metadata, copy);
  if (pdfText !== undefined) return pdfText;
  const normalizedName = normalizedToolName(toolName);
  if (HELPER_RESULT_TOOL_NAMES.has(normalizedName)) return cleanHelperResult(text, normalizedName);
  let cleaned = text;

  if (CONNECTOR_READ_TOOL_NAMES.has(normalizedName) && text.startsWith(CONNECTOR_EXIT_PREFIX)) {
    const rest = text.slice(CONNECTOR_EXIT_PREFIX.length);
    const closeQuote = /”/.exec(rest);
    if (closeQuote && closeQuote.index > 0) return rest.slice(0, closeQuote.index);
  }
  if (normalizedName === 'calendar') return stripCalendarListUids(text);
  if (REMINDER_TOOL_NAMES.has(normalizedName)) return stripReminderRowIds(text);

  if (CALENDAR_WRITE_TOOL_NAMES.has(normalizedName)) {
    return stripCalendarReceiptUid(text);
  }

  if (READ_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanReadText(text);
    if (normalizedName !== 'readdocument') {
      cleaned = cleaned.replace(INCOMPLETE_READ_TAIL, `\n\n${copy.partialFileRead}`);
    }
  } else if (GLOB_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
    if (cleaned === 'No files matched the pattern' || cleaned === '(empty page)') {
      cleaned = copy.globEmpty;
    }
  } else if (DIRECTORY_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
    if (
      cleaned === '(empty page)'
      || cleaned === '(empty — this task folder has no files yet)'
      || cleaned === '(empty — this folder has no files yet)'
    ) {
      cleaned = copy.directoryEmpty;
    }
  } else if (GREP_TOOL_NAMES.has(normalizedName)) {
    cleaned = cleanPaginationText(text, copy, true);
  }

  return text.length > 0 && cleaned.length === 0 ? text : cleaned;
}
