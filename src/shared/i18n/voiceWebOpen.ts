export const VOICE_WEB_OPEN = {
  zh: {
    title: (host: string) => `打开 ${host}`,
    shortName: '打开网页',
    unverified: '我无法确认网页是否仍然打开。',
    denied: '打开网页未获批准。',
  },
  en: {
    title: (host: string) => `Open ${host}`,
    shortName: 'Open',
    unverified: 'I cannot verify the page is still open.',
    denied: 'Opening the page was not approved.',
  },
};
