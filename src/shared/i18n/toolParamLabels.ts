// 通用工具审批卡的参数名本地化：内部参数名（output_path / sheet_name / dry_run…）不直接上卡。

export type ToolParamLocale = 'zh' | 'en';

const LABELS: Record<string, { zh: string; en: string }> = {
  output_path: { zh: '保存到', en: 'Save to' },
  file_path: { zh: '文件', en: 'File' },
  filePath: { zh: '文件', en: 'File' },
  htmlPath: { zh: '网页文件', en: 'HTML file' },
  path: { zh: '路径', en: 'Path' },
  sheet_name: { zh: '工作表', en: 'Sheet' },
  title: { zh: '标题', en: 'Title' },
  theme: { zh: '主题', en: 'Theme' },
  url: { zh: '网址', en: 'Link' },
  query: { zh: '搜索内容', en: 'Search for' },
  subject: { zh: '主题', en: 'Subject' },
  description: { zh: '说明', en: 'Description' },
  activeForm: { zh: '当前步骤', en: 'Active step' },
  status: { zh: '状态', en: 'Status' },
  priority: { zh: '优先级', en: 'Priority' },
  action: { zh: '操作', en: 'Action' },
  key: { zh: '键名', en: 'Key' },
};

const GENERIC_LABEL = { zh: '详情', en: 'Details' };

/** Undefined when Neo has no user-facing word for this argument. */
export function findToolParamLabel(key: string, locale: ToolParamLocale): string | undefined {
  return Object.hasOwn(LABELS, key) ? LABELS[key][locale] : undefined;
}

export function getToolParamLabel(key: string, locale: ToolParamLocale): string {
  return findToolParamLabel(key, locale) ?? GENERIC_LABEL[locale];
}

/** 指向文件位置的参数：排在最前，保证保存位置不被 3 行上限挤掉。 */
export function isPathLikeParamKey(key: string): boolean {
  return /(^|_)(path|file|dir|directory|folder)$|[a-z](Path|File|Dir|Directory|Folder)$/.test(key);
}

/** 内部开关 / 不透明标识：不展示。 */
export function isHiddenParamEntry(key: string, value: string): boolean {
  return /^(true|false)$/i.test(value) || /(?:^|_)id$/i.test(key) || /[a-z]Id$/.test(key);
}

export const currentTaskFolderLabel = { zh: '当前任务文件夹', en: 'Current task folder' } as const;

export function readLimitInstruction(lines: string, lang: ToolParamLocale): string {
  if (lang === 'zh') return `只读取前 ${lines} 行`;
  return lines === '1' ? 'read only the first line' : `read only the first ${lines} lines`;
}
