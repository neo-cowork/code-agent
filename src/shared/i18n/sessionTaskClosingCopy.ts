// 后台任务「已取消 / 被拒绝 / 最后一条命令没跑成功」时给用户看的收线说明（语言包，放 i18n/ 目录以免被 CJK 棘轮当成硬编码）。
// 文本原样迁自 shared/constants/sessionCommandCenter.ts；那边的 format*/is* 导出与行为不变。
export const SESSION_TASK_USER_DENIED_MESSAGES = {
  zh: '你拒绝了这一步，任务已停止。',
  en: 'You declined this step, so the task was stopped.',
} as const;

/** 后台任务自称做完，但没有一次实际操作成功：内容照给，先说清楚没有核实过。 */
export const SESSION_TASK_UNVERIFIED_REPORT_LEAD = {
  zh: '这个任务没有完成任何实际操作，下面是它自己写的内容，请核对：',
  en: 'This task did not complete any action. The text below is its own account, so please check it:',
} as const;

export const SESSION_TASK_CANCELLED_CLOSING_MESSAGES = {
  zh: '这个后台任务已取消。',
  en: 'This background task was cancelled.',
} as const;

export const SESSION_TASK_COMMAND_FAILED_LEAD = {
  zh: '后台任务没能完成：命令 ',
  en: 'The background task could not finish: the command ',
} as const;

/** lead 传 SESSION_TASK_COMMAND_FAILED_LEAD 里同一语言的那句；拼出的整句与迁移前逐字相同。 */
export const SESSION_TASK_COMMAND_FAILED_SENTENCE = {
  zh: (lead: string, command: string, reason?: string) => `${lead}${command} 没有运行成功${reason ? `（${reason}）` : ''}，已停止。`,
  en: (lead: string, command: string, reason?: string) => `${lead}${command} did not run successfully${reason ? ` (${reason})` : ''}, so it stopped.`,
} as const;

export const SESSION_TASK_OUTCOME_NOT_DONE_MESSAGES = {
  zh: {
    failed: '这个后台任务没有做完：中间有一步没做成。补上缺少的内容后，可以让我再试一次。',
    partial: '这个后台任务只做完了一部分，还有几步没做成。补上缺少的内容后，可以让我接着做。',
  },
  en: {
    failed: 'This background task is not done: one of its steps did not work. Add what is missing and I can try again.',
    partial: 'This background task is only partly done: some steps did not work. Add what is missing and I can pick it up again.',
  },
} as const;

export const SESSION_TASK_OUTCOME_NOT_DONE_WITH_REASON = {
  zh: {
    failed: '这个后台任务没有做完：{reason}。补上缺少的内容后，可以让我再试一次。',
    partial: '这个后台任务只做完了一部分：{reason}。补上缺少的内容后，可以让我接着做。',
  },
  en: {
    failed: 'This background task is not done: {reason}. Add what is missing and I can try again.',
    partial: 'This background task is only partly done: {reason}. Add what is missing and I can pick it up again.',
  },
} as const;

export const DECLINED_COMMAND_RECEIPT = {
  zh: '你拒绝了这条命令。它未执行，也未创建文件。',
  en: 'You declined this command. It did not run, so no file was created by this step.',
} as const;

/** Short enough for the reason on a task card. */
export const DECLINED_FILE_REASON = {
  zh: (kind: 'write' | 'edit', files: readonly string[]) => (
    `你拒绝了${kind === 'edit' ? '修改' : '写入'}文件${files.map((file) => `「${file}」`).join('、')}`
  ),
  en: (kind: 'write' | 'edit', files: readonly string[]) => (
    `You declined the request to ${kind} ${files.map((file) => `“${file}”`).join(', ')}`
  ),
} as const;

/** Names the file step the user declined. One line, and only about that step: other steps may have run. */
export const DECLINED_FILE_RECEIPT = {
  zh: (kind: 'write' | 'edit', files: readonly string[]) => (
    `${DECLINED_FILE_REASON.zh(kind, files)}。这一步没有执行，因此没有${kind === 'edit' ? '修改' : '写入'}。`
  ),
  en: (kind: 'write' | 'edit', files: readonly string[]) => (
    `${DECLINED_FILE_REASON.en(kind, files)}. That step did not run, so it ${kind === 'edit' ? 'changed' : 'wrote'} nothing.`
  ),
} as const;

/** Other files the host skipped without asking the user, usually because one had just been declined. */
export const SKIPPED_FILE_RECEIPT = {
  zh: (files: readonly string[]) => `另外跳过了${files.map((file) => `「${file}」`).join('、')}。`,
  en: (files: readonly string[]) => `${files.map((file) => `“${file}”`).join(', ')} ${files.length > 1 ? 'were' : 'was'} skipped too.`,
} as const;

const READ_NAMES_SHOWN = 3;

/** Files the same task did read, so that a declined write never looks like a declined read. */
export const READ_FILE_RECEIPT = {
  zh: (files: readonly string[]) => `已读取${files.slice(0, READ_NAMES_SHOWN).map((file) => `「${file}」`).join('、')}${
    files.length > READ_NAMES_SHOWN ? `等 ${files.length} 个文件` : ''}。`,
  en: (files: readonly string[]) => `Files read: ${files.slice(0, READ_NAMES_SHOWN).map((file) => `“${file}”`).join(', ')}${
    files.length > READ_NAMES_SHOWN ? ` and ${files.length - READ_NAMES_SHOWN} more` : ''}.`,
} as const;

type OtherStepKind = 'write' | 'edit' | 'read' | 'action';

/** Other steps of the same task that failed or were declined: files by name, actions by their user-facing names. */
export const OTHER_STEP_RECEIPT = {
  zh: (outcome: 'failed' | 'declined', kind: OtherStepKind, names: readonly string[]) => {
    const quoted = names.map((name) => `「${name}」`).join('、');
    if (outcome === 'declined') return `你还拒绝了${kind === 'read' ? '读取' : ''}${quoted}。`;
    return `${quoted}${{ write: '保存', edit: '修改', read: '读取', action: '' }[kind]}失败。`;
  },
  en: (outcome: 'failed' | 'declined', kind: OtherStepKind, names: readonly string[]) => {
    const quoted = names.map((name) => `“${name}”`).join(', ');
    if (outcome === 'declined') return `You also declined ${kind === 'read' ? 'the request to read ' : ''}${quoted}.`;
    return `${quoted} ${{ write: 'could not be saved', edit: 'could not be edited', read: 'could not be read', action: 'did not work' }[kind]}.`;
  },
} as const;

/** The order in which the host line lists them. */
export const OTHER_STEP_ORDER = [
  ['failed', 'write'], ['failed', 'edit'], ['failed', 'read'], ['failed', 'action'], ['declined', 'read'], ['declined', 'action'],
] as const;

// The whole line has to be the host's: a helper can open its own wrap-up with the same words.
const DECLINED_FILE_LINES = (['zh', 'en'] as const).map((locale) => {
  const pattern = (sentence: string) => sentence.split('\n').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+?');
  const write = pattern(DECLINED_FILE_RECEIPT[locale]('write', ['\n']));
  const edit = pattern(DECLINED_FILE_RECEIPT[locale]('edit', ['\n']));
  // Without the closing quote: a count can follow the names.
  const read = pattern(READ_FILE_RECEIPT[locale](['\n']).replace(/[」”]/u, ''));
  const skipped = `${pattern(SKIPPED_FILE_RECEIPT[locale](['\n']))}|${pattern(SKIPPED_FILE_RECEIPT[locale](['\n', '\n']))}`;
  const others = OTHER_STEP_ORDER.map(([outcome, kind]) => `(?: ?${pattern(OTHER_STEP_RECEIPT[locale](outcome, kind, ['\n']))})?`).join('');
  return new RegExp(`^(?:${write}(?: ?${edit})?|${edit})(?: ?(?:${skipped}))?${others}(?: ?${read})?$`, 'u');
});

/** True for the host's own line about a declined file step, false for a helper's wrap-up. */
export function isDeclinedFileReceipt(line: string): boolean {
  return DECLINED_FILE_LINES.some((pattern) => pattern.test(line));
}

/** Files that were saved in the same task. */
export const SAVED_FILE_RECEIPT = {
  zh: (files: readonly string[]) => `已保存${files.map((file) => `「${file}」`).join('、')}。`,
  en: (files: readonly string[]) => `Saved ${files.map((file) => `“${file}”`).join(', ')}.`,
} as const;

/** Finished actions that leave no file, such as a calendar event, by their user-facing names. */
export const OTHER_ACTION_RECEIPT = {
  zh: (actions: readonly string[]) => `另外已完成${actions.map((action) => `「${action}」`).join('、')}。`,
  en: (actions: readonly string[]) => `Also finished ${actions.map((action) => `“${action}”`).join(', ')}.`,
} as const;

export const SCREENSHOT_DELIVERY = {
  en: {
    saved: 'Your screenshot is saved in this conversation. Open it in the sidebar.',
    declined: 'You declined the workspace copy.',
    unavailable: 'The original screenshot is unavailable.',
    analysis: 'I couldn’t analyze the screenshot.',
  },
  zh: {
    saved: '截图已保存在本次对话中，可在侧栏打开。',
    declined: '你拒绝了另存到工作目录。',
    unavailable: '原截图已无法打开。',
    analysis: '我没能分析截图内容。',
  },
} as const;
