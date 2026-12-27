const APPEND_INTENT = /(?:^|[,:.!?]\s+|\bplease\s+)append\b|\b(?:add|insert|type|write)\b[^\r\n]*\b(?:at|to) the end\b/i;
const INLINE_LINE = /\bappend (?:the )?line ([^\r\n.]+?) to the only editable document text area, preserving its existing text\./i;
const REFERENTIAL_LINE = /\bappend the requested\b[^.\r\n]*\bline at the end of the document\b/i;

const QUOTES = /"[^"\r\n]*"(?!\w)|“[^“”\r\n]*”|(?<!\w)'[^'\r\n]*'(?!\w)|‘[^‘’\r\n]*’|「[^「」\r\n]*」|『[^『』\r\n]*』/g;
// Left over after masking: nested, unclosed or multi-line quotes. English apostrophes are not quotes.
const UNPAIRED_QUOTE = /["“”‘「」『』]|(?<!\w)’/;
const CLAUSE_BREAK = /[，,。；;！？!?]/;

const END = /末尾|文末|结尾|最后(?!一行(?:的|中|里|内)|一步|在)/;
const ADD_VERB = '(?:追加|添加|新增|附加|插入(?!光标|点|符)|加(?![载粗密深重快]))';
const TYPE_VERB = '(?:输入|键入|(?<![改重覆大小拼])写入?)';
const VERB = `(?:${ADD_VERB}|${TYPE_VERB})`;
const ADD = new RegExp(VERB);
const NEGATED = new RegExp(`(?:不(?:要|许|得|能|用|必|可|准|想|需要?|应|该)|禁止|无需|避免|勿|(?<![特分个级区识类差鉴辨])别).*?${VERB}|不(?:再|(?:在|往|向).*?)?${VERB}`);
// Wording that contains a negative without cancelling the append in the same clause.
const HARMLESS_NEGATIVE = /(?:不(?:要|许|得|能|用)?|禁止|无需|别|勿)(?:再|去)?(?:替换|覆盖|修改|改动|删除|更改|[加带](?:引号|标点))|(?:不要|别|勿)忘(?:记|了)?|([能可要])不\1以?/g;
const REWRITE = '(?:改写|重写|覆盖|修改|替换|改成|改为|换成|删|清空|清除|去掉|移除|重新)';
const REWRITES_LAST_LINE = new RegExp(`${REWRITE}.*最后一行|最后一行.*${REWRITE}`);

// Text counts as the line only where the wording says so. Everything else is some other input.
const LINE = '(?:以下|下面|这|另|下列)?一?新?的?行(?:文字|文本|内容)?';
const PASSAGE = '(?:以下|下面|这段?|下列)?的?(?:内容|文字|文本)';
const STATES_LINE = new RegExp(`(?:${ADD_VERB}(?:上|了)?\\s*(?:${LINE}|${PASSAGE})?|${TYPE_VERB}(?:上|了)?\\s*${LINE})\\s*$`);
const TYPES_TEXT = new RegExp(`${TYPE_VERB}(?:上|了)?\\s*(?:${PASSAGE})?\\s*$`);
const PLAIN_TYPING_STEP = new RegExp(`^\\s*(?:\\d+\\s*[.、)）]\\s*)?(?:请|先|再|然后|接着|随后|并|用键盘|直接|只|仅)*\\s*${TYPES_TEXT.source}`);
const LAST_LINE = /最后一行\s*(?:是|为|应为|应该是)\s*[：:]?\s*$/;
const EXISTING_LINE = /原|现有|已有|当前|目前|现在/;
const OTHER_PLACE = /(?<![现正])[在往向给]/;
const OTHER_PURPOSE = /^\s*(?:这个|的|作为|当作|用作)?\s*(?:文件|窗口|文档|标题|搜索|关键)/;
const FILE_OR_KEY_NAME = /\S\.[a-z][a-z0-9]{0,8}[。.]?$|^(?:(?:command|cmd|control|ctrl|option|alt|shift|fn)\s*[+-]|[⌘⌃⌥⇧]|(?:end|home|return|enter|esc|tab)$)/i;

// Notes on how to type the line, as in “输入这一行，一字不差，只输入一次，不要加引号或多余空格：”.
const TYPED_MARK = '(?:多余的?)?(?:引号|空格|标点|换行)';
const TYPING_NOTE = new RegExp(`^\\s*(?:一字不[差漏改]|逐字|原样|照抄|(?:只|仅)(?:${VERB})?一[次遍]|(?:不要?|勿|别|无需|不用)(?:加|带|有|多)?${TYPED_MARK}(?:(?:或|和|及|、)${TYPED_MARK})*)\\s*$`);
const FOLLOWING_INSTRUCTION = /^\s*[。.！!，,；;、（(]{1,2}\s*(?:请|并|且|然后|再)*(?:不|只|仅|勿|别|保留|保持|完成|保存|按|确认|其他|其它|其余)/;
const ALTERNATIVE = /^\s*(?:[，,。；;、（(]|和|或|以及|并)/;

const OTHER_FIELD = /搜索|查找|检索|文件名|窗口名|文档名|另存|命名|面板|弹窗|选择器|(?<!编辑|文本)[框栏]|(?:(?:command|cmd|control|ctrl)\s*[+-]|⌘)\s*(?:shift\s*[+-]\s*|⇧\s*)?[fos]\b/i;
const DOCUMENT_PLACE = /正文|文末|末尾|结尾|最后|文档|文本/;
const DOCUMENT_FIELD = /正文|文末|末尾|结尾|文本区|编辑区|(?:回到|切回|点击)文档|追加|添加|新增|(?:输入|键入|写入)这一行/;
const NEW_LINE_STEP = /换行|另起一行|(?:按|敲)(?:一次|一下|下)?\s*(?:return|enter|回车)键?\s*$/i;

type Field = 'document' | 'other' | 'unknown';

function lastClause(text: string): string {
  return text.split(CLAUSE_BREAK).at(-1) ?? '';
}

function isNegated(clause: string): boolean {
  return NEGATED.test(clause.replace(HARMLESS_NEGATIVE, ''));
}

function chineseAppend(masked: string): boolean {
  return masked.split(/[，,。；;！？!?\r\n]/).some((clause) =>
    END.test(clause) && ADD.test(clause) && !isNegated(clause)
    && !REWRITES_LAST_LINE.test(clause.replace(HARMLESS_NEGATIVE, '')));
}

export function isAppendIntent(task: string): boolean {
  const masked = task.replace(QUOTES, ' ');
  return APPEND_INTENT.test(masked) || chineseAppend(masked);
}

/** Follows which field the steps are working in. Another field stays selected until the document is named. */
function fieldAfter(text: string, field: Field): Field {
  for (const clause of text.split(CLAUSE_BREAK)) {
    if (OTHER_FIELD.test(clause)) field = 'other';
    else if (DOCUMENT_FIELD.test(clause)) field = 'document';
    else if (field === 'other' || !clause.trim()) continue;
    else if (NEW_LINE_STEP.test(clause)) field = 'document';
    else if (!TYPING_NOTE.test(clause) && clause.replace(HARMLESS_NEGATIVE, '') === clause) field = 'unknown';
  }
  return field;
}

/** `stated`: the clause names the line. `typed`: a plain typing step right after a step in the document. */
function introducesLine(before: string, field: Field): 'stated' | 'typed' | undefined {
  const clause = lastClause(before);
  if (isNegated(clause) || fieldAfter(before, field) === 'other') return undefined;
  const inDocument = END.test(clause) || clause.includes('正文');
  if (TYPES_TEXT.test(clause) && inDocument) return 'stated';
  if (STATES_LINE.test(clause) && (!OTHER_PLACE.test(clause) || inDocument || DOCUMENT_PLACE.test(clause))) return 'stated';
  const previous = fieldAfter(before.slice(0, before.length - clause.length), field);
  return PLAIN_TYPING_STEP.test(clause) && previous === 'document' ? 'typed' : undefined;
}

function withoutTypingNotes(before: string): string {
  const note = lastClause(before);
  return note !== before && TYPING_NOTE.test(note)
    ? withoutTypingNotes(before.slice(0, before.length - note.length - 1)) : before;
}

/** Returns more than one reading when a quoted line cannot be told apart from the text after it. */
function linesAfterColon(rest: string): { lines: string[]; quoted: boolean } {
  const span = rest.match(QUOTES)?.[0];
  if (!span || !rest.startsWith(span)) {
    return { lines: rest && !/^["'“‘「『]/.test(rest) ? [rest] : [], quoted: false };
  }
  const line = span.slice(1, -1);
  const tail = rest.slice(span.length);
  if (OTHER_PURPOSE.test(tail)) return { lines: [], quoted: true };
  if (/^\s*[。.!！]?\s*$/.test(tail) || FOLLOWING_INSTRUCTION.test(tail)) return { lines: [line], quoted: true };
  return ALTERNATIVE.test(tail) ? { lines: [line, rest], quoted: true } : { lines: [rest], quoted: false };
}

function isBadlyQuoted(row: string, masked: string): boolean {
  return UNPAIRED_QUOTE.test(masked)
    || (row.match(QUOTES) ?? []).some(span => span[0] === '"' && (span === '""' || span.slice(1, -1).trim() !== span.slice(1, -1)));
}

function candidates(task: string): Set<string> {
  const lines = new Set<string>();
  const inline = INLINE_LINE.exec(task)?.[1];
  if (inline) {
    const quoted = inline.match(QUOTES)?.[0];
    lines.add(quoted === inline ? inline.slice(1, -1) : inline);
  }
  let field: Field = 'unknown';
  for (const row of task.split(/\r?\n/)) {
    // Preserve offsets so punctuation inside a quotation never becomes an instruction.
    const masked = row.replace(QUOTES, span => '■'.repeat(span.length));
    // A fragment of a badly quoted line must never stand in for the whole line.
    if (isBadlyQuoted(row, masked)) continue;
    let previousEnd: number | undefined;
    for (const quote of row.matchAll(QUOTES)) {
      const text = quote[0].slice(1, -1);
      const before = masked.slice(0, quote.index);
      const after = masked.slice(quote.index + quote[0].length);
      if (OTHER_PURPOSE.test(after)) continue;
      const clause = lastClause(before);
      const nextClause = after.split(CLAUSE_BREAK, 1)[0];
      const coordinated = previousEnd !== undefined && /^\s*(?:和|或|、|以及)\s*$/.test(before.slice(previousEnd));
      const introduced = introducesLine(before, field);
      if (coordinated || introduced === 'stated'
        || (introduced === 'typed' && !nextClause.trim() && !FILE_OR_KEY_NAME.test(text))
        || /\b(?:append|add) (?:the |a |this )?(?:new )?line\s*$/i.test(before)
        || /\b(?:append|add)\s*$/i.test(before) && /^\s*(?:at|to) the end\b/i.test(after)
        || (LAST_LINE.test(before) && !EXISTING_LINE.test(clause))
        || (/(?:把|将)\s*$/.test(before) && !isNegated(clause + nextClause)
          && /^\s*(?:这行)?(?:追加|添加|附加|插入|加|写入?|输入|键入)(?:到|至|在|进)/.test(after)
          && DOCUMENT_PLACE.test(nextClause) && !OTHER_FIELD.test(nextClause))) {
        lines.add(text);
        previousEnd = quote.index + quote[0].length;
      }
    }
    let instructions = masked;
    for (const colon of masked.matchAll(/[：:]/g)) {
      const introduced = introducesLine(withoutTypingNotes(masked.slice(0, colon.index)), field);
      if (!introduced) continue;
      const found = linesAfterColon(row.slice(colon.index + 1).trimStart());
      for (const line of found.lines) {
        if (introduced === 'stated' || !FILE_OR_KEY_NAME.test(line)) lines.add(line);
      }
      // Unquoted text runs to the end of the row and says nothing about later steps.
      if (!found.quoted) {
        instructions = masked.slice(0, colon.index);
        break;
      }
    }
    field = fieldAfter(instructions, field);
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
