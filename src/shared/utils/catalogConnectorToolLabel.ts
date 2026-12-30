// ============================================================================
// catalogConnectorToolLabel —— 目录连接器（飞书等 mcp__<id>__<tool>）的用户语义名
//
// 通知 / 停车收件箱 / 状态栏 / 审批卡预览共用这一处：只出现目录里的连接器名
// 与人话动作，不出现 mcp__ 前缀、连接器 id、英文参数名。
// 动作 = 工具名末段动词 + 名词小表；认不出来就退到「写入/读取 + 连接器名」，绝不回落原名。
// ============================================================================

import { connectorAccessZh, connectorActionZh, pastZh, progressZh } from '../i18n/toolProgress';
import { PARAM_PREVIEW_COPY, parseParamPreviewOmissionCount } from '../i18n/approvalPreview';
import { CALENDAR_PREVIEW_LABELS, findToolParamLabel, isHiddenParamEntry, isPathLikeParamKey } from '../i18n/toolParamLabels';
import { RECOMMENDED_MCP_SERVERS } from '../constants/mcpCatalog';

type Language = 'zh' | 'en';
export type CatalogToolTense = 'imperative' | 'progressive' | 'past';

interface Verb { access: 'read' | 'write'; zh: string; en: [string, string, string] }
const VERBS: Record<string, Verb> = {
  create: { access: 'write', zh: '创建', en: ['Create', 'Creating', 'Created'] },
  update: { access: 'write', zh: '修改', en: ['Update', 'Updating', 'Updated'] },
  patch: { access: 'write', zh: '修改', en: ['Update', 'Updating', 'Updated'] },
  delete: { access: 'write', zh: '删除', en: ['Delete', 'Deleting', 'Deleted'] },
  send: { access: 'write', zh: '发送', en: ['Send', 'Sending', 'Sent'] },
  reply: { access: 'write', zh: '回复', en: ['Reply to', 'Replying to', 'Replied to'] },
  list: { access: 'read', zh: '查看', en: ['View', 'Viewing', 'Viewed'] },
  get: { access: 'read', zh: '查看', en: ['View', 'Viewing', 'Viewed'] },
  search: { access: 'read', zh: '查找', en: ['Search', 'Searching', 'Searched'] },
};

// 只收实际见过的工具（飞书日历 / 消息 / 多维表格）；新连接器的新名词在这里补一行。
const NOUNS: Record<string, { zh: string; one: string; many: string }> = {
  calendarEvent: { zh: '日程', one: 'an event', many: 'events' },
  message: { zh: '消息', one: 'a message', many: 'messages' },
  appTableRecord: { zh: '表格记录', one: 'a table record', many: 'table records' },
};

// 已知写类工具的参数名 → 用户语言。不认识的参数只显示值，不露英文键（N-APPROVAL-CARD…-NAMES 取舍）。
const SHEET_OPERATIONS: Record<string, { zh: string; en: string }> = {
  formula: { zh: '写入内容', en: 'Write content' },
  format: { zh: '调整格式', en: 'Change formatting' },
  merge: { zh: '合并单元格', en: 'Merge cells' },
  picture: { zh: '插入图片', en: 'Insert a picture' },
};

const PARAM_LABELS: Record<string, { zh: string; en: string }> = {
  rangeData: SHEET_OPERATIONS.formula,
  range_data: SHEET_OPERATIONS.formula,
  start_time: { zh: '开始时间', en: 'Start time' },
  end_time: { zh: '结束时间', en: 'End time' },
  summary: { zh: '标题', en: 'Title' },
  title: { zh: '标题', en: 'Title' },
  description: { zh: '描述', en: 'Description' },
  attendees: { zh: '参与人', en: 'Attendees' },
  receive_id: { zh: '接收方', en: 'Recipient' },
  location: { zh: '地点', en: 'Location' },
  content: { zh: '内容', en: 'Content' },
  text: { zh: '内容', en: 'Content' },
  // Online sheets count rows and columns from 0; the card says so instead of showing a cell that looks off by one.
  formula: { zh: '写入', en: 'Write' },
  rowFrom: { zh: '起始行（从 0 数）', en: 'First row (from 0)' },
  row_from: { zh: '起始行（从 0 数）', en: 'First row (from 0)' },
  rowTo: { zh: '结束行', en: 'Last row' },
  row_to: { zh: '结束行', en: 'Last row' },
  colFrom: { zh: '起始列（从 0 数）', en: 'First column (from 0)' },
  col_from: { zh: '起始列（从 0 数）', en: 'First column (from 0)' },
  colTo: { zh: '结束列', en: 'Last column' },
  col_to: { zh: '结束列', en: 'Last column' },
};

const SHEET_OPERATION_PREFIX = 'cell_operation_type_';

/** `cell_operation_type_merge` and `merge` are the same online-sheet operation. */
export function sheetOperationCode(value: string): string {
  return value.startsWith(SHEET_OPERATION_PREFIX) ? value.slice(SHEET_OPERATION_PREFIX.length) : value;
}

/** Online-sheet operation codes in plain words; undefined for any other argument or value. */
export function sheetOperationLabel(key: string, value: string, language: Language): string | undefined {
  if (key !== 'opType' && key !== 'op_type') return undefined;
  const code = sheetOperationCode(value);
  if (Object.hasOwn(SHEET_OPERATIONS, code)) return SHEET_OPERATIONS[code][language];
  return code === value ? undefined : { zh: '其他更改', en: 'Other change' }[language];
}

/** Undefined when the argument has no user-facing word. */
export function catalogConnectorParamLabel(key: string, language: Language): string | undefined {
  return Object.hasOwn(PARAM_LABELS, key) ? PARAM_LABELS[key][language] : undefined;
}

// 与 host classifyConnectorTool 同源：只认目录里声明了 readOnlyTools 的连接器。
const CONNECTORS = new Map(RECOMMENDED_MCP_SERVERS
  .filter((entry) => entry.readOnlyTools !== undefined)
  .map((entry) => [entry.id, entry]));

interface CatalogConnectorTool {
  connectorId: string;
  name: string;
  nameEn: string;
  access: 'read' | 'write';
  verb?: Verb;
  noun?: { zh: string; one: string; many: string };
}

function resolveCatalogConnectorTool(toolName: string | undefined): CatalogConnectorTool | undefined {
  const parsed = /^mcp__(.+?)__(.+)$/.exec(toolName ?? '');
  const entry = parsed ? CONNECTORS.get(parsed[1]) : undefined;
  if (!parsed || !entry) return undefined;
  const bare = parsed[2].replace(/\./g, '_');
  const canonical = (entry.readOnlyTools ?? []).some((tool) => tool.replace(/\./g, '_') === bare);
  const tokens = bare.split('_');
  const verb = VERBS[tokens[tokens.length - 1].toLowerCase()];
  const noun = tokens.length > 1 ? NOUNS[tokens[tokens.length - 2]] : undefined;
  return {
    connectorId: entry.id,
    name: entry.name,
    nameEn: entry.displayNameEn ?? entry.name,
    access: canonical ? 'read' : 'write',
    ...(verb ? { verb } : {}),
    ...(noun ? { noun } : {}),
  };
}

/** 「在飞书创建日程」/「Create an event in Feishu」；认不出动作时「写入飞书」/「Write to Feishu」。 */
export function catalogConnectorToolPhrase(
  toolName: string | undefined,
  language: Language = 'zh',
  tense: CatalogToolTense = 'imperative',
): string | undefined {
  const tool = resolveCatalogConnectorTool(toolName);
  if (!tool) return undefined;
  const en = language === 'en';
  const name = en ? tool.nameEn : tool.name;
  const write = (tool.verb?.access ?? tool.access) === 'write';
  if (!tool.verb || !tool.noun) {
    if (en) {
      const forms = write ? ['Write to', 'Writing to', 'Wrote to'] : ['Read from', 'Reading from', 'Read from'];
      return `${forms[tense === 'imperative' ? 0 : tense === 'progressive' ? 1 : 2]} ${name}`;
    }
    const base = connectorAccessZh(name, write);
    return tense === 'progressive' ? progressZh(base) : tense === 'past' ? pastZh(base) : base;
  }
  if (en) {
    const verb = tool.verb.en[tense === 'imperative' ? 0 : tense === 'progressive' ? 1 : 2];
    return `${verb} ${tool.verb.access === 'read' ? tool.noun.many : tool.noun.one} in ${name}`;
  }
  const base = connectorActionZh(name, tool.verb.zh + tool.noun.zh);
  return tense === 'progressive' ? progressZh(base.slice(1)) : tense === 'past' ? pastZh(base) : base;
}

/**
 * 目录连接器审批卡预览硬白名单：
 * 只渲染已登记参数（PARAM_LABELS / toolParamLabels），未知或内部开关（含 detail=low/high/auto）一律屏蔽，
 * 绝不以 `label: null` 透传原始内部值；有 title/summary 时隐藏 UID。
 */
export function catalogConnectorParamRows(
  diff: string | undefined,
  language: Language = 'zh',
  options?: { hasTitleContext?: boolean; allowCalendarUidFallback?: boolean },
): Array<{ label: string; value: string; isPath: boolean }> {
  const rows: Array<{ canonicalKey: string; label: string; value: string; isPath: boolean; isUid: boolean }> = [];
  let keepContinuation = false;
  for (const line of (diff ?? '').split('\n')) {
    // host 把多行值的续行缩进两格；仅当上一行属于白名单字段时并回上一行的值，否则随未登记字段一起丢弃。
    if (/^\s/u.test(line)) {
      if (keepContinuation && rows.length > 0) {
        const text = line.trim();
        if (text) rows[rows.length - 1].value += `\n${text}`;
      }
      continue;
    }
    const at = line.indexOf(':');
    if (at < 0) {
      keepContinuation = false;
      continue;
    }
    const rawKey = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (!rawKey || !value) {
      keepContinuation = false;
      continue;
    }
    const omissionCount = parseParamPreviewOmissionCount(rawKey, value);
    if (omissionCount !== null) {
      const copy = PARAM_PREVIEW_COPY[language === 'en' ? 'en' : 'zh'];
      rows.push({
        canonicalKey: '__omitted__',
        label: copy.moreLabel,
        value: copy.moreItems(omissionCount),
        isPath: false,
        isUid: false,
      });
      keepContinuation = false;
      continue;
    }
    const lowerKey = rawKey.toLowerCase();
    const isUid = options?.allowCalendarUidFallback === true
      && (lowerKey === 'uid' || lowerKey === 'event_uid' || lowerKey === 'eventuid');
    if (!isUid && isHiddenParamEntry(rawKey, value)) {
      keepContinuation = false;
      continue;
    }
    const label = isUid
      ? CALENDAR_PREVIEW_LABELS[language].uid
      : (catalogConnectorParamLabel(rawKey, language) ?? findToolParamLabel(rawKey, language));
    if (!label) {
      keepContinuation = false;
      continue;
    }
    rows.push({
      canonicalKey: lowerKey === 'summary' ? 'title' : lowerKey,
      label,
      value,
      isPath: isPathLikeParamKey(rawKey),
      isUid,
    });
    keepContinuation = true;
  }
  const hasTitle = options?.hasTitleContext === true || rows.some((row) => row.canonicalKey === 'title');
  return rows
    .filter((row) => row.value && !(hasTitle && row.isUid))
    .map(({ label, value, isPath }) => ({ label, value, isPath }));
}

/** 目录连接器 id → 界面语言下的显示名；目录里没有则返回 fallback。 */
export function catalogConnectorDisplayName(connectorId: string, language: Language, fallback: string): string {
  // Display names also cover services without tool access metadata.
  const entry = RECOMMENDED_MCP_SERVERS.find(server => server.id === connectorId);
  return entry ? (language === 'en' ? entry.displayNameEn ?? entry.name : entry.name) : fallback;
}
