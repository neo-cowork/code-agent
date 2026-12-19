export const FOREGROUND_NETWORK_REPLIES = {
  en: {
    login: 'I couldn’t read this page because it requires you to sign in.\n\n[Open it in the background so you can sign in](!send)',
    started: 'The online check has started in the background. I’ll share the result here.',
    queued: 'The online check is queued. I’ll share the result here.',
    alreadyQueued: 'This online check is already queued. I didn’t add another copy.',
    declined: 'I did not create or queue the background check.',
    failed: 'I could not confirm that the background check started.',
  },
  zh: {
    login: '这个页面需要你登录，我还没读到内容。\n\n[在后台打开页面，由你登录](!send)',
  },
} as const;
