import type { DeletePrivacyFolder } from '../contract/backgroundTask';

const deleteIncompleteText = {
  zh: { title: '任务未完成', reason: '删除没有成功，文件还在' },
  en: { title: 'Task incomplete', reason: 'The files are still there because the deletion did not succeed' },
} as const;

const folderNames: Record<DeletePrivacyFolder, string> = {
  Desktop: '桌面',
  Documents: '文稿',
  Downloads: '下载',
};

export function getDeleteIncompleteText(locale: keyof typeof deleteIncompleteText, folder?: DeletePrivacyFolder) {
  const copy = deleteIncompleteText[locale];
  if (!folder) return copy;
  const reason = locale === 'zh'
    ? `删除没有成功。请在系统设置里允许 Neo 访问「${folderNames[folder]}」，然后点「重试」。如果仍然删不掉，请退出并重新打开 Neo 再试。`
    : `The deletion failed. Allow Neo to access ${folder} in System Settings, then select Retry. If it still fails, quit and reopen Neo before trying again.`;
  return { ...copy, reason };
}

export function extractDeletedTargetBasenames(paths: readonly string[]): string[] {
  return paths
    .map((target) => target.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.replace(/[\r\n]+/g, ' ').trim() ?? '')
    .filter(Boolean);
}

export function formatDeleteCompleteReply(
  locale: keyof typeof deleteIncompleteText,
  basenames: readonly string[],
): string {
  const names = basenames.map((name) => name.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean);
  if (names.length === 0) {
    return locale === 'zh' ? '已删除指定文件。' : 'Deleted the requested files.';
  }
  if (names.length === 1) {
    return locale === 'zh' ? `已删除 ${names[0]}。` : `Deleted ${names[0]}.`;
  }
  const unique = [...new Set(names)];
  if (unique.length === 1) {
    return locale === 'zh'
      ? `已删除 ${names.length} 个 ${unique[0]} 文件。`
      : `Deleted ${names.length} files named ${unique[0]}.`;
  }
  if (names.length === 2) {
    return locale === 'zh'
      ? `已删除 ${names[0]} 和 ${names[1]}。`
      : `Deleted ${names[0]} and ${names[1]}.`;
  }
  const maxListed = 5;
  if (names.length <= maxListed) {
    const head = names.slice(0, -1);
    const last = names[names.length - 1];
    return locale === 'zh'
      ? `已删除 ${head.join('、')} 和 ${last}。`
      : `Deleted ${head.join(', ')}, and ${last}.`;
  }
  const shown = names.slice(0, 3);
  const remaining = names.length - shown.length;
  return locale === 'zh'
    ? `已删除 ${shown.join('、')} 等 ${names.length} 个文件。`
    : `Deleted ${shown.join(', ')}, and ${remaining} more files.`;
}
