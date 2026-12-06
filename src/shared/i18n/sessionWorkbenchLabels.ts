const copy = {
  zh: {
    workspace: '工作区',
    connector: '连接器',
    connectors: '连接器',
    skill: '技能',
    skills: '技能',
    computerUse: '电脑操作',
    plainChat: '纯对话',
    managedBrowser: 'Browser(托管)',
    desktopBrowserNotReady: 'Browser(桌面待就绪)',
    desktopBrowser: 'Browser(桌面)',
    blockedBrowser: 'Browser(受阻)',
    systemBrowser: 'Browser(系统)',
  },
  en: {
    workspace: 'Workspace',
    connector: 'Connector',
    connectors: 'Connectors',
    skill: 'Skill',
    skills: 'Skills',
    computerUse: 'Computer use',
    plainChat: 'Chat only',
    managedBrowser: 'Browser (managed)',
    desktopBrowserNotReady: 'Browser (desktop, not ready)',
    desktopBrowser: 'Browser (desktop)',
    blockedBrowser: 'Browser (blocked)',
    systemBrowser: 'Browser (system)',
  },
};

export function getSessionWorkbenchLabels(locale: keyof typeof copy) {
  return copy[locale];
}

export function isPlainChatSummary(summary: string): boolean {
  return summary === copy.zh.plainChat || summary === copy.en.plainChat;
}
