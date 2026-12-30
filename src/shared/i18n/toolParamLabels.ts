// 通用工具审批卡的参数名本地化与展示层硬白名单：
// 内部参数名与开关（detail=low/high/auto、output_path、sheet_name、dry_run…）绝不直接上卡，
// 未知原始参数键也不再借「详情 / Details」兜底标签穿透到审批卡。

export type ToolParamLocale = 'zh' | 'en';

export interface CalendarPreviewLabels {
  calendar: string;
  title: string;
  uid: string;
  start: string;
  end: string;
  location: string;
  notes: string;
}

export const CALENDAR_PREVIEW_LABELS: Record<ToolParamLocale, CalendarPreviewLabels> = {
  zh: {
    calendar: '日历',
    title: '标题',
    uid: '日程编号',
    start: '开始',
    end: '结束',
    location: '地点',
    notes: '备注',
  },
  en: {
    calendar: 'Calendar',
    title: 'Title',
    uid: 'Event ID',
    start: 'Start',
    end: 'End',
    location: 'Location',
    notes: 'Notes',
  },
};

const LABELS: Record<string, { zh: string; en: string }> = {
  output_path: { zh: '保存到', en: 'Save to' },
  file_path: { zh: '文件', en: 'File' },
  filePath: { zh: '文件', en: 'File' },
  htmlPath: { zh: '网页文件', en: 'HTML file' },
  path: { zh: '路径', en: 'Path' },
  paths: { zh: '路径', en: 'Path' },
  sheet_name: { zh: '工作表', en: 'Sheet' },
  title: { zh: '标题', en: 'Title' },
  topic: { zh: '主题', en: 'Topic' },
  summary: { zh: '标题', en: 'Title' },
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
  value: { zh: '内容', en: 'Value' },
  prompt: { zh: '分析提示', en: 'Prompt' },
  filter: { zh: '筛选条件', en: 'Filter' },
  calendar: { zh: '日历', en: 'Calendar' },
  start: { zh: '开始', en: 'Start' },
  start_ms: { zh: '开始', en: 'Start' },
  start_time: { zh: '开始时间', en: 'Start time' },
  end: { zh: '结束', en: 'End' },
  end_ms: { zh: '结束', en: 'End' },
  end_time: { zh: '结束时间', en: 'End time' },
  location: { zh: '地点', en: 'Location' },
  notes: { zh: '备注', en: 'Notes' },
  note: { zh: '备注', en: 'Notes' },
  content: { zh: '内容', en: 'Content' },
  text: { zh: '内容', en: 'Content' },
  method: { zh: '请求方法', en: 'Method' },
  body: { zh: '请求内容', en: 'Body' },
  to: { zh: '收件人', en: 'To' },
  cc: { zh: '抄送', en: 'CC' },
  bcc: { zh: '密送', en: 'BCC' },
  attachments: { zh: '附件', en: 'Attachments' },
};

/** 明确屏蔽的内部开关 / 调试 / 精度参数键（含 image_analyze.detail = low/high/auto）。 */
const HIDDEN_INTERNAL_PARAM_KEYS: ReadonlySet<string> = new Set([
  'detail',
  'detail_level',
  'detaillevel',
  'image_detail',
  'imagedetail',
  'quality_mode',
  'qualitymode',
  'tabid',
  'tab_id',
  'dry_run',
  'dryrun',
  'max_tokens',
  'maxtokens',
  'temperature',
  'top_p',
  'topp',
  'timeout',
  'timeout_ms',
  'timeoutms',
  'verbose',
  'debug',
  'raw',
  'strict',
  'silent',
  'force',
  'recursive',
]);

/** Undefined when Neo has no user-facing word for this argument. */
export function findToolParamLabel(key: string, locale: ToolParamLocale): string | undefined {
  return Object.hasOwn(LABELS, key) ? LABELS[key][locale] : undefined;
}

/** 指向文件位置的参数：排在最前，保证保存位置不被 3 行上限挤掉。 */
export function isPathLikeParamKey(key: string): boolean {
  return /(^|_)(paths?|files?|dir|directory|folder)$|[a-z](Paths?|Files?|Dir|Directory|Folder)$/.test(key);
}

/** 内部开关 / 不透明标识 / image_analyze.detail（low/high/auto）：不展示。 */
export function isHiddenParamEntry(key: string, value: string): boolean {
  const normalizedKey = key.trim().toLowerCase().replace(/\s+/gu, '_');
  if (normalizedKey === 'receive_id') return false;
  if (HIDDEN_INTERNAL_PARAM_KEYS.has(normalizedKey)) return true;
  if (/^(true|false)$/i.test(value.trim())) return true;
  return /(?:^|_)(?:id|uid)$/i.test(key) || /[a-z](?:Id|Uid)$/.test(key);
}

interface PreviewFieldSpec {
  canonicalKey: string;
  label: { zh: string; en: string };
  aliases: readonly string[];
  isPath?: boolean;
  isUid?: boolean;
}

// 硬白名单：故意不收录兜底词「详情 / Details」，杜绝未登记参数借兜底标签洗白穿透。
const PREVIEW_FIELD_SPECS: readonly PreviewFieldSpec[] = [
  { canonicalKey: 'output_path', label: { zh: '保存到', en: 'Save to' }, aliases: ['output_path', 'output path', '保存到', 'save to'], isPath: true },
  { canonicalKey: 'file_path', label: { zh: '文件', en: 'File' }, aliases: ['file_path', 'file path', 'filepath', '文件', 'file'], isPath: true },
  { canonicalKey: 'htmlPath', label: { zh: '网页文件', en: 'HTML file' }, aliases: ['htmlpath', 'html_path', 'html path', '网页文件', 'html file'], isPath: true },
  { canonicalKey: 'target_file', label: { zh: '验证文件', en: 'Target file' }, aliases: ['target_file', 'target file', '验证文件'], isPath: true },
  { canonicalKey: 'path', label: { zh: '路径', en: 'Path' }, aliases: ['path', 'paths', '路径'], isPath: true },
  { canonicalKey: 'calendar', label: { zh: '日历', en: 'Calendar' }, aliases: ['calendar', '日历'] },
  { canonicalKey: 'title', label: { zh: '标题', en: 'Title' }, aliases: ['title', 'summary', '标题'] },
  { canonicalKey: 'uid', label: { zh: '日程编号', en: 'Event ID' }, aliases: ['uid', 'event_uid', 'event uid', 'eventuid', '日程编号', 'event id'], isUid: true },
  { canonicalKey: 'start', label: { zh: '开始', en: 'Start' }, aliases: ['start', 'start_ms', 'start_time', 'start time', '开始', '开始时间'] },
  { canonicalKey: 'end', label: { zh: '结束', en: 'End' }, aliases: ['end', 'end_ms', 'end_time', 'end time', '结束', '结束时间'] },
  { canonicalKey: 'location', label: { zh: '地点', en: 'Location' }, aliases: ['location', '地点'] },
  { canonicalKey: 'notes', label: { zh: '备注', en: 'Notes' }, aliases: ['notes', 'note', '备注'] },
  { canonicalKey: 'list', label: { zh: '清单', en: 'List' }, aliases: ['list', '清单', '列表'] },
  { canonicalKey: 'remind_at', label: { zh: '提醒时间', en: 'Remind At' }, aliases: ['remind_at', 'remind at', 'remind_at_ms', '提醒时间'] },
  { canonicalKey: 'completed', label: { zh: '已完成', en: 'Completed' }, aliases: ['completed', '已完成'] },
  { canonicalKey: 'to', label: { zh: '收件人', en: 'To' }, aliases: ['to', '收件人'] },
  { canonicalKey: 'receive_id', label: { zh: '接收方', en: 'Recipient' }, aliases: ['receive_id', 'receive id', '接收方', 'recipient'] },
  { canonicalKey: 'cc', label: { zh: '抄送', en: 'CC' }, aliases: ['cc', '抄送'] },
  { canonicalKey: 'bcc', label: { zh: '密送', en: 'BCC' }, aliases: ['bcc', '密送'] },
  { canonicalKey: 'attachments', label: { zh: '附件', en: 'Attachments' }, aliases: ['attachments', '附件'] },
  { canonicalKey: 'sheet_name', label: { zh: '工作表', en: 'Sheet' }, aliases: ['sheet_name', 'sheet name', '工作表', 'sheet'] },
  { canonicalKey: 'subject', label: { zh: '主题', en: 'Subject' }, aliases: ['subject', '主题'] },
  { canonicalKey: 'topic', label: { zh: '主题', en: 'Topic' }, aliases: ['topic'] },
  { canonicalKey: 'theme', label: { zh: '主题', en: 'Theme' }, aliases: ['theme'] },
  { canonicalKey: 'url', label: { zh: '网址', en: 'Link' }, aliases: ['url', '网址', 'link'] },
  { canonicalKey: 'query', label: { zh: '搜索内容', en: 'Search for' }, aliases: ['query', '搜索内容', 'search for'] },
  { canonicalKey: 'description', label: { zh: '说明', en: 'Description' }, aliases: ['description', '说明'] },
  { canonicalKey: 'prompt', label: { zh: '分析提示', en: 'Prompt' }, aliases: ['prompt', '分析提示', '提示词'] },
  { canonicalKey: 'filter', label: { zh: '筛选条件', en: 'Filter' }, aliases: ['filter', '筛选条件'] },
  { canonicalKey: 'activeForm', label: { zh: '当前步骤', en: 'Active step' }, aliases: ['activeform', 'active_form', 'active form', '当前步骤', 'active step'] },
  { canonicalKey: 'status', label: { zh: '状态', en: 'Status' }, aliases: ['status', '状态', '更新状态'] },
  { canonicalKey: 'priority', label: { zh: '优先级', en: 'Priority' }, aliases: ['priority', '优先级'] },
  { canonicalKey: 'action', label: { zh: '操作', en: 'Action' }, aliases: ['action', '操作'] },
  { canonicalKey: 'key', label: { zh: '键名', en: 'Key' }, aliases: ['key', '键名'] },
  { canonicalKey: 'value', label: { zh: '内容', en: 'Value' }, aliases: ['value'] },
  { canonicalKey: 'method', label: { zh: '请求方法', en: 'Method' }, aliases: ['method', '请求方法'] },
  { canonicalKey: 'body', label: { zh: '请求内容', en: 'Body' }, aliases: ['body', '请求内容'] },
  { canonicalKey: 'task', label: { zh: '任务', en: 'Task' }, aliases: ['task', '任务', '任务事项'] },
  { canonicalKey: 'permission', label: { zh: '权限', en: 'Permission' }, aliases: ['permission', '权限'] },
  { canonicalKey: 'purpose', label: { zh: '验证操作', en: 'Purpose' }, aliases: ['purpose', '验证操作'] },
  { canonicalKey: 'steps', label: { zh: '检查步骤', en: 'Steps' }, aliases: ['steps', '检查步骤'] },
  { canonicalKey: 'content', label: { zh: '内容', en: 'Content' }, aliases: ['content', 'text', '内容'] },
  { canonicalKey: 'more', label: { zh: '更多', en: 'More' }, aliases: ['more', '更多'] },
];

function normalizeAllowlistKey(rawKey: string): string {
  return rawKey.trim().toLowerCase().replace(/\s+/gu, ' ');
}

const PREVIEW_FIELD_ALLOWLIST: ReadonlyMap<string, PreviewFieldSpec> = (() => {
  const map = new Map<string, PreviewFieldSpec>();
  for (const spec of PREVIEW_FIELD_SPECS) {
    for (const alias of spec.aliases) {
      map.set(normalizeAllowlistKey(alias), spec);
    }
  }
  return map;
})();

export interface AllowlistedPreviewRow {
  canonicalKey: string;
  label: string;
  value: string;
  isPath: boolean;
  isUid: boolean;
}

export interface FilterAllowlistedGenericPreviewOptions {
  summary?: string;
  hasTitleContext?: boolean;
  tool?: string;
}

function splitPreviewKeyValue(entry: string): { key: string; value: string } | null {
  const match = /^([^:：\r\n]{1,40})[:：]([\s\S]*)$/u.exec(entry);
  if (!match) return null;
  const key = match[1].trim();
  const value = match[2].trim();
  // Avoid mistaking bare URLs (https://...) or timestamps (14:00) for key: value rows.
  if (!key || !value || /^https?$/iu.test(key) || /^\d+$/u.test(key)) return null;
  return { key, value };
}

/**
 * 审批卡通用预览（details.preview.type === 'generic'）展示层硬白名单：
 * - 只保留 PREVIEW_FIELD_ALLOWLIST 中已登记的字段，并按当前 UI locale 输出本地化标签；
 * - 任何未登记字段、兜底「详情 / Details」或内部开关（含 image_analyze.detail = low/high/auto）一律丢弃；
 * - delegate_session 的多行正文（即便未缩进两格或含冒号）保留完整全部行，绝不静默裁掉隐藏指令；
 * - 存在 title（行内或上下文）时，严禁露出 UID / event_uid。
 */
export function filterAllowlistedGenericPreview(
  diff: string | undefined,
  locale: ToolParamLocale,
  options: FilterAllowlistedGenericPreviewOptions = {},
): AllowlistedPreviewRow[] {
  if (!diff) return [];

  // delegate_session 预览是单条「内容：... / Content: ...」多行正文，保留完整多行，严禁按换行丢弃第 2 行起指令。
  if (options.tool === 'delegate_session') {
    const normalized = diff.replace(/\r?\n {2}/gu, '\n').trim();
    const match = /^(?:内容|content)\s*[:：]\s*([\s\S]+)$/iu.exec(normalized);
    if (match?.[1]?.trim()) {
      return [{
        canonicalKey: 'content',
        label: locale === 'en' ? 'Content' : '内容',
        value: match[1].trim(),
        isPath: false,
        isUid: false,
      }];
    }
  }

  const rawEntries = diff.split(/\r?\n(?! {2})/u);
  const rows: AllowlistedPreviewRow[] = [];
  const summary = options.summary?.trim();

  for (const rawEntry of rawEntries) {
    const entry = rawEntry.replace(/\r?\n {2}/gu, '\n').trim();
    if (!entry) continue;
    if (summary && entry === summary) continue;
    const kv = splitPreviewKeyValue(entry);
    if (!kv) continue;

    const normalizedKey = normalizeAllowlistKey(kv.key);
    const underscoredKey = normalizedKey.replace(/\s+/gu, '_');
    const spec = PREVIEW_FIELD_ALLOWLIST.get(normalizedKey);
    if (!spec) continue;

    if (!spec.isUid && (HIDDEN_INTERNAL_PARAM_KEYS.has(underscoredKey) || isHiddenParamEntry(kv.key, kv.value))) {
      continue;
    }

    rows.push({
      canonicalKey: spec.canonicalKey,
      label: spec.label[locale],
      value: kv.value,
      isPath: spec.isPath === true,
      isUid: spec.isUid === true,
    });
  }

  const hasTitle = options.hasTitleContext === true || rows.some((row) => row.canonicalKey === 'title');
  return hasTitle ? rows.filter((row) => !row.isUid) : rows;
}

export const currentTaskFolderLabel = { zh: '当前任务文件夹', en: 'Current task folder' } as const;

export function readLimitInstruction(lines: string, lang: ToolParamLocale): string {
  if (lang === 'zh') return `只读取前 ${lines} 行`;
  return lines === '1' ? 'read only the first line' : `read only the first ${lines} lines`;
}
