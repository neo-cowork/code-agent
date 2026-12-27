import type { CronNotificationLocale } from './cronNotificationTitle';

export const cronLoginWallPauseNoticeCopy: Record<
  CronNotificationLocale,
  {
    shellTitle: string;
    summary: (siteOrigin: string) => string;
    feishuMessage: (taskName: string, siteOrigin: string) => string;
  }
> = {
  zh: {
    shellTitle: '任务已暂停',
    summary: (siteOrigin) => `已暂停：需要登录 ${siteOrigin}。请在 Neo 浏览器中登录后点击“恢复”。`,
    feishuMessage: (taskName, siteOrigin) => `任务「${taskName}」已暂停：需要登录 ${siteOrigin}。请在电脑上的 Neo 中完成登录，然后点击「恢复」。`,
  },
  en: {
    shellTitle: 'Task paused',
    summary: (siteOrigin) => `Paused: Sign in to ${siteOrigin}. Log in using the Neo browser, then click Resume.`,
    feishuMessage: (taskName, siteOrigin) => `Task "${taskName}" is paused: sign in to ${siteOrigin}. Sign in in Agent Neo on your computer, then click Resume.`,
  },
};
