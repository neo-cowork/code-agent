import type { CaptureSource } from '@shared/contract/capture';
import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface CaptureCopy {
  panel: {
    title: string;
    itemCount: PluralTemplates;
    addTooltip: string;
    addButton: string;
    importTooltip: string;
    importButton: string;
    importingButton: string;
    searchPlaceholder: string;
    filters: Record<CaptureSource | 'all', string>;
    emptyTitle: string;
    emptyHint: string;
    selectItemHint: string;
  };
  card: {
    sourceLabels: Record<CaptureSource, string>;
    openOriginalLink: string;
    relativeTime: {
      justNow: string;
      minutesAgo: PluralTemplates;
      hoursAgo: PluralTemplates;
      daysAgo: PluralTemplates;
      monthsAgo: PluralTemplates;
    };
  };
  addDialog: {
    title: string;
    submitButton: string;
    fieldTitle: string;
    titlePlaceholder: string;
    fieldContent: string;
    contentPlaceholder: string;
    fieldTags: string;
    tagsPlaceholder: string;
    fieldUrl: string;
  };
}

const CAPTURE_ZH: CaptureCopy = {
  panel: {
    title: '知识库',
    itemCount: { one: '{count} 项', other: '{count} 项' },
    addTooltip: '手动添加',
    addButton: '添加',
    importTooltip: '导入本地文件',
    importButton: '导入',
    importingButton: '导入中…',
    searchPlaceholder: '搜索采集内容…',
    filters: {
      all: '全部',
      browser_extension: '网页',
      local_file: '文件',
      wechat: '微信',
      manual: '手动',
    },
    emptyTitle: '暂无采集内容',
    emptyHint: '点击上方"添加"手动添加，或"导入"导入本地文件',
    selectItemHint: '选择一项查看详情',
  },
  card: {
    sourceLabels: {
      browser_extension: '网页',
      manual: '手动',
      wechat: '微信',
      local_file: '本地文件',
    },
    openOriginalLink: '打开原始链接',
    relativeTime: {
      justNow: '刚刚',
      minutesAgo: { one: '{count}分钟前', other: '{count}分钟前' },
      hoursAgo: { one: '{count}小时前', other: '{count}小时前' },
      daysAgo: { one: '{count}天前', other: '{count}天前' },
      monthsAgo: { one: '{count}月前', other: '{count}月前' },
    },
  },
  addDialog: {
    title: '添加知识条目',
    submitButton: '添加',
    fieldTitle: '标题 *',
    titlePlaceholder: '输入标题',
    fieldContent: '内容 *',
    contentPlaceholder: '输入内容…',
    fieldTags: '标签（逗号分隔）',
    tagsPlaceholder: '标签1, 标签2, …',
    fieldUrl: 'URL（可选）',
  },
};

const CAPTURE_EN: CaptureCopy = {
  panel: {
    title: 'Knowledge Library',
    itemCount: { one: '{count} item', other: '{count} items' },
    addTooltip: 'Add manually',
    addButton: 'Add',
    importTooltip: 'Import local files',
    importButton: 'Import',
    importingButton: 'Importing...',
    searchPlaceholder: 'Search saved items...',
    filters: {
      all: 'All',
      browser_extension: 'Web',
      local_file: 'Files',
      wechat: 'WeChat',
      manual: 'Manual',
    },
    emptyTitle: 'No saved items yet',
    emptyHint: 'Click "Add" above to create one manually, or "Import" to bring in local files.',
    selectItemHint: 'Select an item to view details',
  },
  card: {
    sourceLabels: {
      browser_extension: 'Web',
      manual: 'Manual',
      wechat: 'WeChat',
      local_file: 'Local file',
    },
    openOriginalLink: 'Open original link',
    relativeTime: {
      justNow: 'Just now',
      minutesAgo: { one: '{count} minute ago', other: '{count} minutes ago' },
      hoursAgo: { one: '{count} hour ago', other: '{count} hours ago' },
      daysAgo: { one: '{count} day ago', other: '{count} days ago' },
      monthsAgo: { one: '{count} month ago', other: '{count} months ago' },
    },
  },
  addDialog: {
    title: 'Add knowledge item',
    submitButton: 'Add',
    fieldTitle: 'Title *',
    titlePlaceholder: 'Enter a title',
    fieldContent: 'Content *',
    contentPlaceholder: 'Enter content...',
    fieldTags: 'Tags (comma-separated)',
    tagsPlaceholder: 'tag1, tag2, ...',
    fieldUrl: 'URL (optional)',
  },
};

export const captureCopy: Record<Language, CaptureCopy> = {
  zh: CAPTURE_ZH,
  en: CAPTURE_EN,
};
