interface CronLoginWallPauseCopy {
  loginWallPausedBadge: string;
  loginWallPausedHint: string;
  loginWallResume: string;
  loginWallResuming: string;
  loginWallPausedNotificationTitle: string;
  loginWallPausedNotificationBody: string;
}

export const cronLoginWallPauseZh: CronLoginWallPauseCopy = {
  loginWallPausedBadge: '已暂停：需要登录 {site}',
  loginWallPausedHint: '连续 3 次遇到登录验证，任务已暂停。请先在 Neo 浏览器中登录 {site}，完成后点击“恢复”。',
  loginWallResume: '恢复',
  loginWallResuming: '恢复中…',
  loginWallPausedNotificationTitle: '已暂停：需要登录 {site}',
  loginWallPausedNotificationBody: '连续 3 次遇到登录验证，任务已暂停。请在 Neo 浏览器中登录 {site}，然后回到任务点击“恢复”。',
};

export const cronLoginWallPauseEn: CronLoginWallPauseCopy = {
  loginWallPausedBadge: 'Paused: Sign in to {site}',
  loginWallPausedHint: 'Paused after 3 consecutive login walls. Log in to {site} in the Neo browser, then click Resume.',
  loginWallResume: 'Resume',
  loginWallResuming: 'Resuming…',
  loginWallPausedNotificationTitle: 'Paused: Sign in to {site}',
  loginWallPausedNotificationBody: 'Paused after 3 consecutive login walls. Log in to {site} in the Neo browser, then click Resume on the task.',
};
