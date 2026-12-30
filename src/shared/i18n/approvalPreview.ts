import { CONNECTOR_WRITE_TARGET } from '../constants/connectorWriteTarget';
import type { ConnectorWriteChange, ConnectorWriteTarget } from '../contract/connectorWriteTarget';

type Locale = 'zh' | 'en';

/** Notices inside the generic argument preview that the host builds for approval cards. */
export const PARAM_PREVIEW_COPY = {
  zh: {
    moreLabel: '更多',
    moreItems: (count: number) => `另有 ${count} 项未显示`,
    moreChars: (count: number) => `…（另有 ${count} 个字符未显示）`,
    labelled: (label: string, value: string) => `${label}：${value}`,
    group: (value: string) => `（${value}）`,
    fieldSeparator: '，',
    itemSeparator: '；',
  },
  en: {
    moreLabel: 'More',
    moreItems: (count: number) => `${count} more not shown`,
    moreChars: (count: number) => `… (${count} more characters not shown)`,
    labelled: (label: string, value: string) => `${label}: ${value}`,
    group: (value: string) => `(${value})`,
    fieldSeparator: ', ',
    itemSeparator: '; ',
  },
} as const;

const SUMMARY_COPY = {
  zh: {
    file: (name: string) => `文件「${name}」`,
    noName: (identifier: string) => `文件（未取到名称，${identifier}）`,
    link: (link: string) => `链接 ${link}`,
    idEnding: (ending: string) => `编号末尾 ${ending}`,
    noFile: '未指定文件',
    sheet: (name: string) => `工作表「${name}」`,
    sheetId: (id: string) => `工作表（未取到名称，编号 ${id}）`,
    noSheet: '未指定工作表',
    total: (count: number) => `共 ${count} 处更改：`,
    more: (count: number) => `另有 ${count} 处未显示`,
    kinds: { format: '调整格式', merge: '合并单元格', picture: '插入图片', other: '其他更改' },
    empty: '清空',
    invisible: (count: number) => `只有 ${count} 个看不见的字符`,
    unstated: '未写明内容',
    colon: '：',
    separator: '；',
  },
  en: {
    file: (name: string) => `File "${name}"`,
    noName: (identifier: string) => `File (name not found, ${identifier})`,
    link: (link: string) => `link ${link}`,
    idEnding: (ending: string) => `ID ending in ${ending}`,
    noFile: 'File not specified',
    sheet: (name: string) => `Sheet "${name}"`,
    sheetId: (id: string) => `Sheet (name not found, ID ${id})`,
    noSheet: 'Sheet not specified',
    total: (count: number) => `${count} changes: `,
    more: (count: number) => `${count} more not shown`,
    kinds: { format: 'change formatting', merge: 'merge cells', picture: 'insert a picture', other: 'other change' },
    empty: 'clear',
    invisible: (count: number) => `${count} invisible ${count === 1 ? 'character' : 'characters'}`,
    unstated: 'content not stated',
    colon: ': ',
    separator: '; ',
  },
} as const;

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

function changeSummary(change: ConnectorWriteChange, locale: Locale): string {
  const copy = SUMMARY_COPY[locale];
  if (change.value) {
    const cut = change.valueOmittedChars ? `${change.value}…` : change.value;
    return `${change.range} → ${clip(cut, CONNECTOR_WRITE_TARGET.SUMMARY_VALUE_CHARS)}`;
  }
  const what = change.value === ''
    ? (change.valueOmittedChars ? copy.invisible(change.valueOmittedChars) : copy.empty)
    : change.kind === 'value' ? copy.unstated : copy.kinds[change.kind];
  return `${change.range}${copy.colon}${what}`;
}

/** One line for approvals parked in the ledger: file · sheet · changes. Segments follow the ledger's ` · ` join. */
export function connectorWriteTargetSummary(target: ConnectorWriteTarget, locale: Locale): string {
  const copy = SUMMARY_COPY[locale];
  const name = (text: string) => clip(text, CONNECTOR_WRITE_TARGET.SUMMARY_NAME_CHARS);
  const { document, sheet } = target;
  const identifier = document.link ? copy.link(name(document.link)) : document.idEnding ? copy.idEnding(document.idEnding) : undefined;
  const shown = target.changes.slice(0, CONNECTOR_WRITE_TARGET.FACE_CHANGES);
  const total = target.changes.length + target.changesNotIncluded;
  const changes = [
    ...shown.map((change) => changeSummary(change, locale)),
    ...(total > shown.length ? [copy.more(total - shown.length)] : []),
  ].join(copy.separator);
  return [
    document.name ? copy.file(name(document.name)) : identifier ? copy.noName(identifier) : copy.noFile,
    sheet.name ? copy.sheet(name(sheet.name)) : sheet.id ? copy.sheetId(name(sheet.id)) : copy.noSheet,
    total > 1 ? copy.total(total) + changes : changes,
  ].join(' · ');
}

/**
 * Parse a host-generated omission notice row ("更多: 另有 N 项未显示" / "More: N more not shown").
 * Strictly validates both key and count pattern so untrusted parameters cannot smuggle arbitrary text.
 */
export function parseParamPreviewOmissionCount(rawKey: string, rawValue: string): number | null {
  const key = rawKey.trim();
  if (key !== PARAM_PREVIEW_COPY.zh.moreLabel && key.toLowerCase() !== PARAM_PREVIEW_COPY.en.moreLabel.toLowerCase()) {
    return null;
  }
  const value = rawValue.trim();
  const zhMatch = /^另有\s*(\d+)\s*项未显示$/u.exec(value);
  if (zhMatch?.[1]) {
    const count = Number(zhMatch[1]);
    return Number.isInteger(count) && count > 0 ? count : null;
  }
  const enMatch = /^(\d+)\s+more\s+not\s+shown$/iu.exec(value);
  if (enMatch?.[1]) {
    const count = Number(enMatch[1]);
    return Number.isInteger(count) && count > 0 ? count : null;
  }
  return null;
}
