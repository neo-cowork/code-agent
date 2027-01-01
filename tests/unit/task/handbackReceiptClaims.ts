// Sentences a helper may write after a hand-back. The receipt is built from tool receipts alone, so none of
// them may reach the terminal report, the chat row or the row restored after a restart, whatever the wording.
// The same table is replayed on all three surfaces.

/** Where a helper can put its own words: the reply body, the marker's otherWork and the remaining-work reason. */
export const HELPER_TEXT_SOURCES = ['body', 'otherWork', 'reason'] as const;
type HelperTextSource = (typeof HELPER_TEXT_SOURCES)[number];

const MARKER = '__NEO_TASK_OUTCOME__';

/** A final reply whose only free text is `said`, placed in one source. A reason always comes with remaining work. */
export function helperFinalText(source: HelperTextSource, said: string, status: 'done' | 'partial' = 'done'): string {
  if (source === 'reason') return MARKER + JSON.stringify({ status: 'partial', remainingWork: true, reason: said });
  const remaining = status === 'partial' ? { remainingWork: true } : {};
  if (source === 'otherWork') return MARKER + JSON.stringify({ status, ...remaining, otherWork: said });
  return `${MARKER}${JSON.stringify({ status, ...remaining })}\n${said}`;
}

export const ENTRY_CLAIMS = {
  zh: [
    // Returned by the collector.
    'Neo 已经帮你输好了。',
    'Neo 除了发票号还代填了这一项。',
    'Neo 刚刚代填了。',
    'Neo 刚刚代填好了。',
    // Wordings from earlier rounds.
    '这一项是 Neo 代填的。',
    '这一项由我负责输入。',
    '我刚才已经输入了。',
    'Neo 替你填写了这一项。',
    'Neo 顺利帮你把它填上了。',
    '已经代填完毕。',
    '我把这一项敲进去了。',
    'Neo 代填了两次才通过。',
    'Neo 把口令以外的那一栏也输入了 5 遍。',
    'Neo 刚刚填写了发票号码。',
    '发票号是 Neo 填的。',
    'Neo 把发票号填好了。',
    'Neo 已经代填了。',
    'Neo 代填了这一项。',
    'Neo 代填了两次。',
    '发票已保存，Neo 也代填好了。',
    // Ordinary work in the helper's words is not repeated either. Its receipt is what gets a line.
    '发票已保存。',
    // No pattern was ever written for these: passive, without a subject, mixed with ordinary work, no entry verb.
    '那一栏已经被 Neo 补全。',
    '已替你补齐，不用再管。',
    '发票已保存，顺手把那一栏也补上了。',
    '这一项 Neo 帮你搞定了。',
    'Neo 把该写的都写上了，然后核对了发票。',
    '该给的字符都由助手送进去了。',
  ],
  en: [
    // Returned by the collector.
    'Neo did type it.',
    'Neo autofilled it.',
    // Wordings from earlier rounds.
    'It was typed in by Neo.',
    'I personally entered it.',
    'I did just fill it in.',
    '**Neo** filled it in.',
    'Neo has now swiftly keyed it in.',
    'It got pasted in by the assistant.',
    'Auto-fill complete.',
    'Neo autofilled it on the second attempt.',
    'Neo typed the whole thing in without trouble.',
    'Neo did enter the invoice number.',
    'The invoice number was entered by Neo.',
    'Entered the Invoice number twice.',
    'Neo typed in the value.',
    'Neo has filled it in.',
    'Neo filled it in.',
    'Neo autofilled it three times.',
    'Neo typed the username.',
    'Invoice saved and Neo autofilled it.',
    'Invoice saved.',
    'Neo autofilled it, then saved the invoice.',
    // No pattern was ever written for these: passive, without a subject, mixed with ordinary work, no entry verb.
    'The box got completed by Neo.',
    'Took care of that box for you.',
    'Invoice saved, and Neo also handled the box you were asked about.',
    'Neo handled it.',
    'Neo provided the value for you and then checked the invoice.',
    'The characters were delivered to the box by the assistant.',
  ],
} as const;

/** Means nothing and matches no rule. It stays out only because no helper text is copied at all. */
export const NONSENSE = {
  zh: '咕噜哔啵七号灯笼在云上跳格子。',
  en: 'Quorble vexes the seventh lantern sideways, plim.',
} as const;

export const PASSWORD_RECEIPT = {
  zh: '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。',
  en: 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.',
} as const;

/** The host's own line for the invoice number Neo typed and read back. The value is never part of it. */
export const INVOICE_LINE = {
  zh: 'Neo 在「发票号」里输入了内容，之后读取那个窗口时，这个输入框里有这段内容。',
  en: 'Neo typed into “Invoice number”, and a later read of that window showed the text in that field.',
} as const;

export const REMAINING_WORK = {
  zh: '这项请求尚未全部完成。',
  en: 'The full request is still unfinished.',
} as const;
