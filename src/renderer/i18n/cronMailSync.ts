interface CronMailSyncCopy {
  /** Same sentence the host puts first in the run summary (CRON_MAIL_SYNC_FAILED_NOTICE). */
  notice: string;
  /** When Mail took the refresh but the inbox had nothing recent (CRON_MAIL_SYNC_STALE_NOTICE). */
  staleNotice: string;
  /** When Mail took the refresh but did not confirm it fetched the inbox from the server (CRON_MAIL_SYNC_UNCONFIRMED_NOTICE). */
  unconfirmedNotice: string;
  syncAgain: string;
  openDirectMailbox: string;
}

export const cronMailSyncZh: { cronMailSync: CronMailSyncCopy } = {
  cronMailSync: {
    notice: '邮箱这次没能同步，下面的邮件来自这台电脑上的旧副本，可能已经不在收件箱里了。',
    staleNotice: '邮箱可能没有同步：这台电脑上的收件箱已经一天多没进新邮件，下面的邮件来自本机的旧副本，可能已经不在收件箱里了。',
    unconfirmedNotice: '邮箱可能没有同步：这次没能确认这台电脑上的“邮件”连上了邮件服务器，下面的邮件来自本机的副本，可能已经不在收件箱里了。',
    syncAgain: '重新同步',
    openDirectMailbox: '去设置直连邮箱',
  },
};

export const cronMailSyncEn: { cronMailSync: CronMailSyncCopy } = {
  cronMailSync: {
    notice: "Your mailbox couldn't sync this time, so the emails below come from an older copy on this Mac and may no longer be in your inbox.",
    staleNotice: "Your mailbox may not have synced: the inbox on this Mac hasn't received anything new in over a day, so the emails below come from an older copy and may no longer be in your inbox.",
    unconfirmedNotice: "Your mailbox may not have synced: this run couldn't confirm that Mail on this Mac reached your mail server, so the emails below come from the copy on this Mac and may no longer be in your inbox.",
    syncAgain: 'Sync again',
    openDirectMailbox: 'Set up direct mailbox',
  },
};
