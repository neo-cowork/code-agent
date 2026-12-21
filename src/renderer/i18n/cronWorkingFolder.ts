// ============================================================================
// 定时任务「工作文件夹」文案（N-FIX-CRON-NO-SOURCE-SESSION-NO-WORKDIR）
// 单独成文件：cronCenter.ts 已超行数线，不再往里加。
// ============================================================================

interface CronWorkingFolderCopy {
  label: string;
  notSelected: string;
  hint: string;
  inheritedHint: string;
  pick: string;
  change: string;
  clear: string;
  pickTitle: string;
  pathPlaceholder: string;
  detailLabel: string;
  detailSeparator: string;
  detailMissing: string;
  detailMissingHint: string;
  /** The managed mail-forward automation: no folder to pick, each mail gets its own. */
  perMail: string;
  perMailHint: string;
  perMailWriteScope: string;
  cloudNotCarried: string;
}

export const cronWorkingFolderZh: { cronWorkingFolder: CronWorkingFolderCopy } = {
  cronWorkingFolder: {
    label: '工作文件夹',
    notSelected: '未选择',
    hint: '任务运行时会在这个文件夹里读文件；保存文件仍需你另外授权。',
    inheritedHint: '沿用来源对话的工作文件夹。任务可读取其中的文件，保存文件仍需你另外授权。',
    pick: '选择文件夹',
    change: '更换',
    clear: '清除',
    pickTitle: '选择任务的工作文件夹',
    pathPlaceholder: '输入文件夹的完整路径',
    detailLabel: '工作文件夹',
    detailSeparator: '：',
    detailMissing: '未选择工作文件夹',
    detailMissingHint: '编辑任务，选一个文件夹，运行时才能读到里面的文件。',
    perMail: '每封邮件各用自己的文件夹',
    perMailHint: '每封转来的邮件会单独建一个文件夹，附件存在里面，不用另外选。',
    perMailWriteScope: '每封邮件在自己的文件夹里处理；要保存文件时会停下来等你确认。',
    cloudNotCarried: '文件夹“{name}”在这台电脑上，不会带到云端。想保留它，请把运行位置切回这台电脑。',
  },
};

export const cronWorkingFolderEn: { cronWorkingFolder: CronWorkingFolderCopy } = {
  cronWorkingFolder: {
    label: 'Working folder',
    notSelected: 'Not selected',
    hint: 'The task reads files in this folder when it runs. Saving files still needs your separate permission.',
    inheritedHint: 'From the original conversation. The task can read files here. Saving files still needs your separate permission.',
    pick: 'Choose folder',
    change: 'Change',
    clear: 'Clear',
    pickTitle: 'Choose the task\'s working folder',
    pathPlaceholder: 'Enter the full folder path',
    detailLabel: 'Working folder',
    detailSeparator: ': ',
    detailMissing: 'No working folder selected',
    detailMissingHint: 'Edit the task and pick a folder so it can read the files inside.',
    perMail: 'Each mail gets its own folder',
    perMailHint: 'Every forwarded mail gets a new folder with its attachments inside; nothing to pick.',
    perMailWriteScope: 'Each mail is handled in its own folder; saving a file still stops to ask you first.',
    cloudNotCarried: 'The folder “{name}” is on this computer and is not carried to the cloud. Switch back to this computer to keep it.',
  },
};
