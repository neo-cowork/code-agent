interface CronMailSyncCopy {
  /** Same sentence the host puts first in the run summary (CRON_MAIL_SYNC_FAILED_NOTICE). */
  notice: string;
  syncAgain: string;
  openDirectMailbox: string;
}

export const cronMailSyncZh: { cronMailSync: CronMailSyncCopy } = {
  cronMailSync: {
    notice: '邮箱这次没能同步，下面的邮件来自这台电脑上的旧副本，可能已经不在收件箱里了。',
    syncAgain: '重新同步',
    openDirectMailbox: '去设置直连邮箱',
  },
};

export const cronMailSyncEn: { cronMailSync: CronMailSyncCopy } = {
  cronMailSync: {
    notice: "Your mailbox couldn't sync this time, so the emails below come from an older copy on this Mac and may no longer be in your inbox.",
    syncAgain: 'Sync again',
    openDirectMailbox: 'Set up direct mailbox',
  },
};
