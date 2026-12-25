export const fileCount = { zh: (n: number) => `${n} 个文件`, en: (n: number) => `${n} files` };

export const STORED_NEW_SESSION_TITLE = '新对话';

export const EXACT_PLACEHOLDER_TITLES = new Set([
  'New Chat',
  'New Session',
  'New conversation',
  STORED_NEW_SESSION_TITLE,
  '新会话',
  'CLI Session',
]);
