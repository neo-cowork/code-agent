const APPEND_INTENT = /(?:^|[,:.!?]\s+|\bplease\s+)append\b|\b(?:add|insert|type|write)\b[^\r\n]*\b(?:at|to) the end\b/i;
const INLINE_LINE = /\bappend (?:the )?line ([^\r\n.]+?) to the only editable document text area, preserving its existing text\./i;
const REFERENTIAL_LINE = /\bappend the requested\b[^.\r\n]*\bline at the end of the document\b/i;

const QUOTES = /"[^"\r\n]*"|“[^”\r\n]*”|'[^'\r\n]*'|‘[^’\r\n]*’|「[^」\r\n]*」|『[^』\r\n]*』/g;
const END = /末尾|文末|结尾|最后(?!一行(?:的|中|里|内))/;
const ADD = /追加|添加|新增|加(?!载)|(?<!改|重|覆)写|输入/;
const NEGATED = /(?:不|禁止|无需|别|勿).*?(?:追加|添加|新增|加|写|输入)/;
const PRESERVE = /(?:不(?:要|许|得|能|用)?|禁止|无需|别|勿)(?:再|去)?(?:替换|覆盖|修改|改动|删除|更改)/g;
const LINE_PREFIX = /(?:追加|添加|新增|加|写入?|输入|键入)(?:上|了)?\s*(?:(?:以下|下面|这|另|下列)?一?新?的?(?:行|行文字|行文本|行内容|内容|文字|文本))?\s*$/;
const LAST_LINE = /最后一行\s*(?:是|为|应为|应该是)\s*[：:]?\s*$/;

function chineseAppend(masked: string): boolean {
  return masked.replace(PRESERVE, '').split(/[，,。；;！？!?\r\n]/).some((clause) =>
    END.test(clause) && ADD.test(clause) && !NEGATED.test(clause)
    && !/(?:改写|重写|覆盖|修改|替换).*最后一行|最后一行.*(?:改成|改为|替换|改写|重写)/.test(clause));
}

export function isAppendIntent(task: string): boolean {
  const masked = task.replace(QUOTES, ' ');
  return APPEND_INTENT.test(masked) || chineseAppend(masked);
}

const SEARCH_CONTEXT = /搜索|查找|检索|文件名|窗口名|文档名/;
const CLAUSE_BREAK = /[，,。；;！？!?]/;

const DOCUMENT_CONTEXT = /正文|文末|文档末尾|文本区|(?:回到|切回|点击)文档|追加|添加|新增|(?:输入|键入|写入)这一行/;

// Punctuation alone does not move focus from a search field to the document.
function targetsSearch(text: string, searching: boolean): boolean {
  for (const clause of text.split(CLAUSE_BREAK)) {
    if (SEARCH_CONTEXT.test(clause)) searching = true;
    else if (DOCUMENT_CONTEXT.test(clause)) searching = false;
  }
  return searching;
}

function introducesDocumentLine(before: string, searching: boolean): boolean {
  return LINE_PREFIX.test(before) && !targetsSearch(before, searching);
}

function candidates(task: string): Set<string> {
  const lines = new Set<string>();
  const inline = INLINE_LINE.exec(task)?.[1];
  if (inline) {
    const quoted = inline.match(QUOTES)?.[0];
    lines.add(quoted === inline ? inline.slice(1, -1) : inline);
  }
  let searching = false;
  for (const row of task.split(/\r?\n/)) {
    // Preserve offsets so punctuation inside a quotation never becomes an instruction.
    const masked = row.replace(QUOTES, span => '■'.repeat(span.length));
    let previousEnd: number | undefined;
    for (const quote of row.matchAll(QUOTES)) {
      const before = masked.slice(0, quote.index);
      const after = masked.slice(quote.index + quote[0].length);
      if (/^\s*(?:这个|的)?(?:文件|窗口|文档)/.test(after)) continue;
      const coordinated = previousEnd !== undefined && /^\s*(?:和|或|、|以及)\s*$/.test(before.slice(previousEnd));
      if (coordinated || /\b(?:append|add) (?:the |a |this )?(?:new )?line\s*$/i.test(before)
        || /\b(?:append|add)\s*$/i.test(before) && /^\s*(?:at|to) the end\b/i.test(after)
        || introducesDocumentLine(before, searching) || LAST_LINE.test(before)
        || (/(?:把|将)\s*$/.test(before) && /^\s*(?:这行)?(?:追加|添加|加|写入|输入)(?:到|至)/.test(after)
          && !SEARCH_CONTEXT.test(after.split(CLAUSE_BREAK, 1)[0]))) {
        lines.add(quote[0].slice(1, -1));
        previousEnd = quote.index + quote[0].length;
      }
    }
    for (const colon of masked.matchAll(/[：:]/g)) {
      if (!introducesDocumentLine(masked.slice(0, colon.index), searching)) continue;
      const rest = row.slice(colon.index + 1).trimStart();
      const quoted = rest.match(QUOTES)?.[0];
      if (quoted && rest.startsWith(quoted) && /^[。.!！]?$/.test(rest.slice(quoted.length))) {
        lines.add(quoted.slice(1, -1));
      } else if (rest) {
        lines.add(rest);
      }
      break;
    }
    searching = targetsSearch(masked, searching);
  }
  return lines;
}

export function appendLiteral(task: string): string | undefined {
  const lines = candidates(task);
  return lines.size === 1 ? lines.values().next().value : undefined;
}

export function carryAppendLiteral(task: string, userRequest: string): string | undefined {
  if (candidates(task).size || !(REFERENTIAL_LINE.test(task) || chineseAppend(task.replace(QUOTES, ' ')))) {
    return undefined;
  }
  // Use the user's request before any supplied tool-call JSON or fixture instructions.
  const request = userRequest.split(/\r?\n\s*\r?\n/, 1)[0] ?? '';
  return isAppendIntent(request) ? appendLiteral(request) : undefined;
}
