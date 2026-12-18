export const VOICE_APP_STOP = {
  zh: {
    stopped: '好的，我就停在这里。',
    opened: (app: string) => `${app}已经打开了。我就停在这里。`,
  },
  en: {
    stopped: 'I stopped there.',
    opened: (app: string) => `${app} is already open. I'll stop here.`,
  },
};
