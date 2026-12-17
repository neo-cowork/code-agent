import type { Language } from './index';

interface CronConnectorPrecheckCopy {
  readyLine: string;
  uncheckedLine: string;
  checkNow: string;
  checking: string;
  skipHint: string;
}

export const cronConnectorPrecheck: Record<Language, CronConnectorPrecheckCopy> = {
  zh: {
    readyLine: '{name}已连接，可读取',
    uncheckedLine: '{name}已启用，尚未检查授权',
    checkNow: '立即检查',
    checking: '检查中…',
    skipHint: '现在就可以确认；连接好后下次运行即可读取。',
  },
  en: {
    readyLine: '{name} connected, can read',
    uncheckedLine: '{name} enabled, not checked yet',
    checkNow: 'Check now',
    checking: 'Checking…',
    skipHint: 'You can confirm now; once connected, it will read from the next run.',
  },
};
