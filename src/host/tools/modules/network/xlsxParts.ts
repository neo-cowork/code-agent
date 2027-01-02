// ============================================================================
// xlsx 压缩包里的部件定位：工作表名字 → 部件路径，以及某个部件的关系文件指向哪些部件。
// 只读关系文件和 workbook.xml，不经过表格读取库，openpyxl 写的绘图部件也读得到。
// ============================================================================

import * as path from 'node:path';
import type JSZip from 'jszip';

const XML_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXmlText(raw: string): string {
  return raw.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex: string, dec: string, named: string) => (
    named ? XML_ENTITIES[named.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))
  ));
}

export function xmlAttribute(tag: string, name: string): string {
  return decodeXmlText(new RegExp(`(?:^|\\s)${name}=(["'])(.*?)\\1`).exec(tag)?.[2] ?? '');
}

/** 列号（从 1 数）→ 列名：27 → AA。 */
export function columnName(column: number): string {
  let name = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}

export async function partXml(zip: JSZip, part: string): Promise<string> {
  return (await zip.file(part)?.async('string')) ?? '';
}

/** 部件的关系：关系 id → 类型和目标部件路径。没有关系文件时是空表。 */
export async function relatedParts(zip: JSZip, part: string): Promise<Map<string, { type: string; part: string }>> {
  const folder = path.posix.dirname(part);
  const rels = await partXml(zip, `${folder}/_rels/${path.posix.basename(part)}.rels`);
  return new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [xmlAttribute(tag, 'Id'), {
    type: path.posix.basename(xmlAttribute(tag, 'Type')),
    part: path.posix.resolve(`/${folder}`, xmlAttribute(tag, 'Target')).slice(1),
  }]));
}

/** 工作表名字 → 部件路径，按 workbook.xml 里的顺序。 */
export async function worksheetParts(zip: JSZip): Promise<Map<string, string>> {
  const targets = await relatedParts(zip, 'xl/workbook.xml');
  return new Map([...(await partXml(zip, 'xl/workbook.xml')).matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g)]
    .map(([tag]) => [xmlAttribute(tag, 'name'), targets.get(xmlAttribute(tag, 'r:id'))?.part ?? '']));
}
