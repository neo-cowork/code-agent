import type { CronNotificationLocale } from './cronNotificationTitle';

export const cronLoginWallPauseNoticeCopy: Record<
  CronNotificationLocale,
  {
    shellTitle: string;
    summary: (siteOrigin: string) => string;
  }
> = {
  zh: {
    shellTitle: '任务已暂停',
    summary: (siteOrigin) => `已暂停：需要登录 ${siteOrigin}。请在 Neo 浏览器中登录后点击“恢复”。`,
  },
  en: {
    shellTitle: 'Task paused',
    summary: (siteOrigin) => `Paused: Sign in to ${siteOrigin}. Log in using the Neo browser, then click Resume.`,
  },
};
