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
