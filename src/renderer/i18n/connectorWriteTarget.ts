import type { PluralTemplates } from './interpolate';

/** Write cards for online documents: which file, which sheet, which cells, what goes in. */
interface ConnectorWriteTargetCopy {
  document: string;
  documentUnnamedLink: string;
  documentUnnamedId: string;
  documentMissing: string;
  sheet: string;
  sheetUnnamed: string;
  sheetMissing: string;
  changes: PluralTemplates;
  moreBelow: PluralTemplates;
  moreHidden: PluralTemplates;
  characters: PluralTemplates;
  empty: string;
  invisible: PluralTemplates;
  unstated: string;
  kinds: Record<'format' | 'merge' | 'picture' | 'other', string>;
  alwaysScope: string;
}

export const connectorWriteTargetCopy: Record<'zh' | 'en', ConnectorWriteTargetCopy> = {
  zh: {
    document: '文件',
    documentUnnamedLink: '未取到文件名，链接 {link}',
    documentUnnamedId: '未取到文件名，编号末尾是 {ending}',
    documentMissing: '未指定',
    sheet: '工作表',
    sheetUnnamed: '未取到名称，编号 {id}',
    sheetMissing: '未指定',
    changes: { one: '更改（共 {count} 处）', other: '更改（共 {count} 处）' },
    moreBelow: { one: '下方还列出 {count} 处', other: '下方还列出 {count} 处' },
    moreHidden: { one: '另有 {count} 处更改未显示', other: '另有 {count} 处更改未显示' },
    characters: { one: '…（另有 {count} 个字符未显示）', other: '…（另有 {count} 个字符未显示）' },
    empty: '清空内容',
    invisible: { one: '只有 {count} 个看不见的字符', other: '只有 {count} 个看不见的字符' },
    unstated: '写入内容未写明',
    kinds: { format: '调整格式', merge: '合并单元格', picture: '插入图片', other: '其他更改' },
    alwaysScope: '始终允许后，对{connector}里其他内容做同类更改也不再询问。',
  },
  en: {
    document: 'File',
    documentUnnamedLink: 'Name not found. Link: {link}',
    documentUnnamedId: 'Name not found. ID ends in {ending}',
    documentMissing: 'Not specified',
    sheet: 'Sheet',
    sheetUnnamed: 'Name not found. ID: {id}',
    sheetMissing: 'Not specified',
    changes: { one: '{count} change', other: '{count} changes' },
    moreBelow: { one: '{count} more listed below', other: '{count} more listed below' },
    moreHidden: { one: '{count} more change not shown', other: '{count} more changes not shown' },
    characters: { one: '… ({count} more character not shown)', other: '… ({count} more characters not shown)' },
    empty: 'Clear the content',
    invisible: { one: '{count} character, not visible', other: '{count} characters, none visible' },
    unstated: 'New content not stated',
    kinds: { format: 'Change formatting', merge: 'Merge cells', picture: 'Insert a picture', other: 'Other change' },
    alwaysScope: 'Always allow also covers the same kind of change to anything else in {connector}, without asking again.',
  },
};
