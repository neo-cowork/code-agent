const messages = {
  zh: {
    stopped: '已停止，没有交付定稿。',
    lead: '复核已通过，但主理人未确认定稿。可以查看草稿或稍后单独收尾。',
    file: '无法打开或核对最终文件，暂未交付。可以查看草稿或重新保存。',
    rounds: '修订后仍未通过，已暂停。',
    budget: '已达到费用上限，已暂停。',
    confirmation: '所有来源已复核，仍待主理人确认定稿。',
    partial: '部分工作未完成，已暂停。',
    outstanding: '待复核',
    choices: '可以保留草稿、调整要求后再核对，或停止。',
    drafts: '已有草稿（未交付）',
  },
  en: {
    stopped: 'Stopped without delivering a final brief.',
    lead: 'Checks passed, but the lead did not confirm the brief. Review the drafts or finish separately later.',
    file: 'The final file could not be opened or verified. Review the drafts or save again.',
    rounds: 'Paused because the revision still needs changes.',
    budget: 'Paused at the cost limit.',
    confirmation: 'All sources passed. Lead confirmation is still pending.',
    partial: 'Paused with unfinished work.',
    outstanding: 'Pending checks',
    choices: 'Keep the drafts, revise the requirements and check again, or stop.',
    drafts: 'Drafts (not delivered)',
  },
};

/** Library title for text that never reached the conversation, so nobody takes it for a finished delivery. */
export function teamUndeliveredTitle(locale: 'zh' | 'en', title: string) {
  return (locale === 'zh' ? '未交付 · ' : 'Not delivered · ') + title;
}

export function teamCheckGap(locale: 'zh' | 'en', reason: string | undefined, pending: string[], drafts: string[]) {
  const copy = messages[locale];
  const notice = reason === 'stopped' || reason === 'lead' || reason === 'file' || reason === 'rounds' || reason === 'budget'
    ? copy[reason] : copy.partial;
  return [notice, pending.length && copy.outstanding + ' · ' + pending.join(', '),
    reason === 'budget' && !pending.length && copy.confirmation,
    reason !== 'stopped' && (pending.length || reason === 'budget') && copy.choices,
    drafts.length && copy.drafts, ...drafts].filter(Boolean).join('\n\n');
}
