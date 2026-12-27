const APPEND_INTENT = /(?:^|[,:.!?]\s+|\bplease\s+)append\b|\b(?:add|insert|type|write)\b[^\r\n]*\b(?:at|to) the end\b/i;
const INLINE_LINE = /\bappend (?:the )?line ([^\r\n.]+?) to the only editable document text area, preserving its existing text\./i;
const REFERENTIAL_LINE = /\bappend the requested\b[^.\r\n]*\bline at the end of the document\b/i;

const QUOTES = /"[^"\r\n]*"(?!\w)|“[^“”\r\n]*”|(?<!\w)'[^'\r\n]*'(?!\w)|‘[^‘’\r\n]*’|「[^「」\r\n]*」|『[^『』\r\n]*』/g;
// Left over after masking: nested, unclosed or multi-line quotes. English apostrophes are not quotes.
const UNPAIRED_QUOTE = /[“”‘「」『』]|(?<!\w)’/;
const END = /末尾|文末|结尾|最后(?!一行(?:的|中|里|内)|一步|在)/;
const VERB = '(?:追加|添加|新增|附加|插入(?!光标|点|符)|加(?![载粗密深重快])|(?<![改重覆大小拼])写|输入|键入)';
const ADD = new RegExp(VERB);
const NEGATED = new RegExp(`(?:不(?:要|许|得|能|用|必|可|准|想|需要?|应|该)|禁止|无需|避免|勿|(?<![特分个级区])别).*?${VERB}|不(?:再|(?:在|往|向).*?)?${VERB}`);
// Wording that contains a negative without cancelling the append in the same clause.
const HARMLESS_NEGATIVE = /(?:不(?:要|许|得|能|用)?|禁止|无需|别|勿)(?:再|去)?(?:替换|覆盖|修改|改动|删除|更改|[加带](?:引号|标点))|(?:不要|别|勿)忘(?:记|了)?|([能可要])不\1以?/g;
const CLAUSE_BREAK = /[，,。；;！？!?]/;

const LINE_NOUN = '(?:(?:以下|下面|这|另|下列)?一?新?的?(?:行|行文字|行文本|行内容|内容|文字|文本))';
const LINE_PREFIX = new RegExp(`(?:${VERB}|写入)(?:上|了)?\\s*${LINE_NOUN}?\\s*$`);
const LAST_LINE = /最后一行\s*(?:是|为|应为|应该是)\s*[：:]?\s*$/;
const EXISTING_LINE = /原|现有|已有|当前|目前|现在/;
// How to type the line, as in “输入这一行，一字不差，只输入一次，不要加引号：”.
const TYPING_NOTE = /一字不|逐字|原样|照抄|一[次遍]|引号|空格|标点/;
const OTHER_TEXT = /原文|原有|已有|现有|保留|[以这]下|行/;
const FOLLOWING_INSTRUCTION = /^\s*[。.！!，,；;、（(]{1,2}\s*(?:请|并|且|然后|再)*(?:不|只|仅|勿|别|保留|保持|完成|保存|按|确认|其他|其它|其余)/;
const ALTERNATIVE = /^\s*(?:[，,。；;、（(]|和|或|以及|并)/;

const OTHER_FIELD = /搜索|查找|检索|文件名|窗口名|文档名|另存|命名|面板|弹窗|选择器|(?<!编辑|文本)[框栏]|(?:(?:command|cmd|control|ctrl)\s*[+-]|⌘)\s*(?:shift\s*[+-]\s*|⇧\s*)?[fos]\b/i;
const DOCUMENT_PLACE = /正文|文末|末尾|结尾|最后|文档|文本/;
const DOCUMENT_CONTEXT = /正文|文末|文档末尾|文本区|(?:回到|切回|点击)文档|追加|添加|新增|(?:输入|键入|写入)这一行/;
const FILE_NAME = /\S\.[a-z][a-z0-9]{0,8}$/i;
const BARE_INPUT = /(?:输入|键入|写入?)(?:上|了)?\s*$/;

function isNegated(clause: string): boolean {
  return NEGATED.test(clause.replace(HARMLESS_NEGATIVE, ''));
}

function chineseAppend(masked: string): boolean {
  return masked.split(/[，,。；;！？!?\r\n]/).some((clause) =>
    END.test(clause) && ADD.test(clause) && !isNegated(clause)
    && !/(?:改写|重写|覆盖|修改|替换).*最后一行|最后一行.*(?:改成|改为|替换|改写|重写)/.test(clause));
}

export function isAppendIntent(task: string): boolean {
  const masked = task.replace(QUOTES, ' ');
  return APPEND_INTENT.test(masked) || chineseAppend(masked);
}

// Punctuation alone does not move focus from a search or file field to the document.
function targetsOtherField(text: string, elsewhere: boolean): boolean {
  for (const clause of text.split(CLAUSE_BREAK)) {
    if (OTHER_FIELD.test(clause)) elsewhere = true;
    else if (DOCUMENT_CONTEXT.test(clause)) elsewhere = false;
  }
  return elsewhere;
}

function introducesDocumentLine(before: string, elsewhere: boolean): boolean {
  return LINE_PREFIX.test(before) && !isNegated(before.split(CLAUSE_BREAK).at(-1) ?? '')
    && !targetsOtherField(before, elsewhere);
}

function isFileInput(text: string, before: string): boolean {
  return FILE_NAME.test(text) && BARE_INPUT.test(before) && !END.test(before.split(CLAUSE_BREAK).at(-1) ?? '');
}

/** Drops notes on how to type the line, which can stand between the instruction and its colon. */
function withoutTypingNotes(before: string): string {
  const note = /^(.*)[，,]([^，,。；;！？!?]*)$/.exec(before);
  return note && TYPING_NOTE.test(note[2]) && !OTHER_TEXT.test(note[2]) ? withoutTypingNotes(note[1]) : before;
}

/** Returns more than one reading when a quoted line cannot be told apart from the text after it. */
function linesAfterColon(rest: string): string[] {
  const quoted = rest.match(QUOTES)?.[0];
  if (!quoted || !rest.startsWith(quoted)) return rest ? [rest] : [];
  const line = quoted.slice(1, -1);
  const tail = rest.slice(quoted.length);
  if (/^\s*[。.!！]?\s*$/.test(tail) || FOLLOWING_INSTRUCTION.test(tail)) return [line];
  return ALTERNATIVE.test(tail) ? [line, rest] : [rest];
}

function candidates(task: string): Set<string> {
  const lines = new Set<string>();
  const inline = INLINE_LINE.exec(task)?.[1];
  if (inline) {
    const quoted = inline.match(QUOTES)?.[0];
    lines.add(quoted === inline ? inline.slice(1, -1) : inline);
  }
  let elsewhere = false;
  for (const row of task.split(/\r?\n/)) {
    // Preserve offsets so punctuation inside a quotation never becomes an instruction.
    const masked = row.replace(QUOTES, span => '■'.repeat(span.length));
    // A fragment of a badly quoted line must never stand in for the whole line.
    if (UNPAIRED_QUOTE.test(masked) || /""/.test(row)) continue;
    let context = masked;
    let previousEnd: number | undefined;
    for (const quote of row.matchAll(QUOTES)) {
      const text = quote[0].slice(1, -1);
      const before = masked.slice(0, quote.index);
      const after = masked.slice(quote.index + quote[0].length);
      if (/^\s*(?:这个|的)?(?:文件|窗口|文档)/.test(after)) continue;
      const clause = before.split(CLAUSE_BREAK).at(-1) ?? '';
      const nextClause = after.split(CLAUSE_BREAK, 1)[0];
      if (isFileInput(text, before)) continue;
      const coordinated = previousEnd !== undefined && /^\s*(?:和|或|、|以及)\s*$/.test(before.slice(previousEnd));
      if (coordinated || /\b(?:append|add) (?:the |a |this )?(?:new )?line\s*$/i.test(before)
        || /\b(?:append|add)\s*$/i.test(before) && /^\s*(?:at|to) the end\b/i.test(after)
        || introducesDocumentLine(before, elsewhere)
        || (LAST_LINE.test(before) && !EXISTING_LINE.test(clause))
        || (/(?:把|将)\s*$/.test(before) && !isNegated(clause + nextClause)
          && /^\s*(?:这行)?(?:追加|添加|附加|插入|加|写入?|输入|键入)(?:到|至|在|进)/.test(after)
          && DOCUMENT_PLACE.test(nextClause) && !OTHER_FIELD.test(nextClause))) {
        lines.add(text);
        previousEnd = quote.index + quote[0].length;
      }
    }
    for (const colon of masked.matchAll(/[：:]/g)) {
      const before = withoutTypingNotes(masked.slice(0, colon.index));
      if (!introducesDocumentLine(before, elsewhere)) continue;
      const found = linesAfterColon(row.slice(colon.index + 1).trimStart()).filter(line => !isFileInput(line, before));
      for (const line of found) lines.add(line);
      // The requested text says nothing about which field later steps use.
      if (found.length) context = masked.slice(0, colon.index);
      break;
    }
    elsewhere = targetsOtherField(context, elsewhere);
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
