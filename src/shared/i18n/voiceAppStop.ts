export const VOICE_APP_STOP = {
  zh: {
    failed: '无法打开应用。',
    denied: '打开应用未获批准。',
    stopped: '好的，我就停在这里。',
    opened: (app: string) => `${app}已经打开了。我就停在这里。`,
  },
  en: {
    failed: 'I couldn’t open the app.',
    denied: 'Opening the app wasn’t approved.',
    stopped: 'I stopped there.',
    opened: (app: string) => `${app} is already open. I'll stop here.`,
  },
};
