import { NEW_CONVERSATION_PLACEHOLDER } from './storedLabels';

export const fileCount = { zh: (n: number) => `${n} 个文件`, en: (n: number) => `${n} files` };

export const STORED_NEW_SESSION_TITLE = NEW_CONVERSATION_PLACEHOLDER;

export const EXACT_PLACEHOLDER_TITLES = new Set([
  'New Chat',
  'New Session',
  'New conversation',
  NEW_CONVERSATION_PLACEHOLDER,
  '新会话',
  'CLI Session',
]);
