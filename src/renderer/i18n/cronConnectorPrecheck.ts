import type { Language } from './index';

interface CronConnectorPrecheckCopy {
  planTitle: string;
  planHint: string;
  email: string;
  calendar: string;
  readCalendar: string;
  draftReplies: string;
  files: string;
  readMessages: string;
  saveNote: string;
  readyLine: string;
  uncheckedLine: string;
  checkNow: string;
  checking: string;
  skipHint: string;
}

export const cronConnectorPrecheck: Record<Language, CronConnectorPrecheckCopy> = {
  zh: {
    planTitle: '计划执行的操作',
    planHint: '任务运行时，实际操作可能有所不同。仍需遵守现有权限设置。',
    email: '邮件',
    calendar: '日历',
    readCalendar: '读取日历',
    draftReplies: '起草回复',
    files: '文件',
    readMessages: '读取邮件',
    saveNote: '保存笔记',
    readyLine: '{name}已连接，可读取',
    uncheckedLine: '{name}已启用，尚未检查授权',
    checkNow: '立即检查',
    checking: '检查中…',
    skipHint: '现在就可以确认；连接好后下次运行即可读取。',
  },
  en: {
    planTitle: 'Planned actions',
    planHint: 'The actions may vary when this task runs. Existing permissions still apply.',
    email: 'Email',
    calendar: 'Calendar',
    readCalendar: 'Read calendar',
    draftReplies: 'Draft replies',
    files: 'Files',
    readMessages: 'Read messages',
    saveNote: 'Save a note',
    readyLine: '{name} connected, can read',
    uncheckedLine: '{name} enabled, not checked yet',
    checkNow: 'Check now',
    checking: 'Checking…',
    skipHint: 'You can confirm now; once connected, it will read from the next run.',
  },
};
