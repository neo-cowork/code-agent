export const FOREGROUND_NETWORK_REPLIES = {
  en: {
    login: 'I couldn’t read this page because it requires you to sign in.\n\n[Open it in the background so you can sign in](!send)',
    unread: {
      missing: 'There is no page at that address, so I couldn’t read it.',
      siteError: 'The site is having a temporary problem, so I couldn’t read this page.',
      unreadable: 'I couldn’t read this page.',
      offer: '[Open this page in the background](!send)',
    },
    started: 'The online check has started in the background. I’ll share the result here.',
    queued: 'The online check is queued. I’ll share the result here.',
    alreadyQueued: 'This online check is already queued. I didn’t add another copy.',
    declined: 'I did not create or queue the background check.',
    failed: 'I could not confirm that the background check started.',
    pages: {
      name: 'Linked pages',
      started: 'I’ve started reading those pages in the background. I’ll share the result here.',
      queued: 'Reading those pages is queued. I’ll share the result here.',
      alreadyQueued: 'Reading those pages is already queued. I didn’t add another copy.',
      declined: 'I did not start a background task, so those pages have not been read.',
      failed: 'I could not confirm that the background task started.',
    },
  },
  zh: {
    login: '这个页面需要你登录，我还没读到内容。\n\n[在后台打开页面，由你登录](!send)',
    unread: {
      missing: '这个地址上没有页面，我没读到内容。',
      siteError: '这个网站暂时出了问题，我没读到内容。',
      unreadable: '我没能读到这个网页的内容。',
      offer: '[在后台打开这个网页](!send)',
    },
    pages: {
      name: '网页内容',
      started: '已在后台开始读取这些网页，完成后在这里告诉你结果。',
      queued: '读取这些网页的任务已排队，完成后在这里告诉你结果。',
      alreadyQueued: '这个任务已经在排队，没有再开一份。',
      declined: '没有创建后台任务，这些网页还没有读取。',
      failed: '没能确认后台任务是否已经开始。',
    },
  },
} as const;
