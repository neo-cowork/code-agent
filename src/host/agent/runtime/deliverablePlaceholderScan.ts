// ============================================================================
// Deliverable placeholder scan — 交付物正文占位符扫描（N-ARTIFACT-PLACEHOLDER-GATE）
//
// 收尾闸在「存在且非空」之外再核对一轮正文：声称的交付物里残留脚手架占位
// （TODO / lorem ipsum / 待补充 / [insert…] / XXX 连串 / 示例数据…）与「文件缺失」
// 同路进 missing，共用同一条有界补轮（TURN_OUTCOME.MAX_DELIVERABLE_REPAIR_ROUNDS），
// 不另起平行门。只扫文档/表格/演示/网页/数据类交付物——代码文件（.ts/.js/.py…）
// 结构性不进扫描集合，里面的 TODO 注释是正常工程实践不算占位；用户明确要
// 模板/占位交付物时由 deliverableDiskCheck 侧豁免（请求出现「模板/template/占位」）。
//
// 读取器复用仓内既有栈：docx → mammoth（read_docx 同款）、xlsx → exceljs
// （read_xlsx 同款）、pptx → JSZip + ppt/slides/slideN.xml 的 <a:t> 文本
// （pptEdit 同款），按需动态加载，不给 agent 启动链加依赖。解析失败 fail-open
// 跳过该文件并留痕——存在性核对已另行把关，读不回来不该拦交付。
//
// 防误报形态分层（ai-review PR#2079 Round 2 Important：宁可漏拦，不可误伤——
// 误拦的代价是补轮诱导模型改坏正确产物，漏拦的代价只是少一道兜底）：
//   · office/html：词表全量 substring（word 文档/网页可见文本里出现这些词基本就是残留）；
//   · md/txt：无歧义词族照常 substring；裸英文单词（todo/tbd/placeholder）只在
//     脚手架形态算——方括号/花括号包住（[TODO]、{{placeholder}}）、全大写标记
//     独行跟冒号且该行无其他正文；标题行（## TODO）与正文提及天然不算；
//   · csv：只认整格等于占位标记；一列里多数行是同一个值（状态列全是 TBD）是
//     数据不是残留，不拦；
//   · json：只扫字符串值不扫键名，且只认「整值即占位」——i18n 的 "placeholder"
//     键、值里偶然提到 TODO 都放行；
//   · 代码仓内代码目录（向上找到 package.json/.git 且文件位于 src/、locales/、
//     i18n/、tests/、docs/ 等）的 md/json/csv/txt 默认不扫（工程文件不是交付文档），
//     office/html 照扫。
// ============================================================================

import { readFile, stat } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { createLogger } from '../../services/infra/logger';
import { loadXlsxCellView } from '../../tools/modules/network/xlsxCellView';
import {
  PLACEHOLDER_BARE_WORD_SOURCE,
  PLACEHOLDER_TEXT_PATTERN_SOURCE,
  PLACEHOLDER_UNAMBIGUOUS_TEXT_SOURCE,
  PLACEHOLDER_WHOLE_VALUE_WORD_SOURCE,
} from './placeholderMarkers';

const logger = createLogger('DeliverablePlaceholderScan');

/** 裸英文单词的脚手架形态①：方括号/双花括号/中文括号包住（[TODO]、{{placeholder}}、【待补】）。 */
const BRACKETED_BARE_WORD_PATTERN = new RegExp(
  `(?:\\[\\s*(?:${PLACEHOLDER_BARE_WORD_SOURCE})\\s*\\]|\\{\\{\\s*(?:${PLACEHOLDER_BARE_WORD_SOURCE})\\s*\\}\\}|【\\s*(?:${PLACEHOLDER_BARE_WORD_SOURCE})\\s*】)`,
  'i',
);

/**
 * 裸英文单词的脚手架形态②：全大写标记独行跟冒号，该行没有其他正文（TODO:/TBD:）。
 * 刻意不加 i 标志——词表单一真源转大写派生，只有全大写形态算标记（PR#2079 Round 2）。
 */
const MARKER_ONLY_LINE_PATTERN = new RegExp(`^(?:${PLACEHOLDER_BARE_WORD_SOURCE.toUpperCase()})\\s*:\\s*$`);

/** 「整值/整格即占位」的等值判词（JSON 字符串值、CSV 单元格共用；锚定 + i）。 */
const WHOLE_VALUE_WORD_PATTERN = new RegExp(`^(?:${PLACEHOLDER_WHOLE_VALUE_WORD_SOURCE})$`, 'i');

/** 整值形态的括号变体：[TODO]、[insert …]、{{待补}}、【待补充】整值包住。 */
const BRACKETED_WHOLE_VALUE_PATTERN = new RegExp(
  `^(?:\\[\\s*(?:insert[^\\]]*|${PLACEHOLDER_BARE_WORD_SOURCE}|${PLACEHOLDER_WHOLE_VALUE_WORD_SOURCE})\\s*\\]`
  + `|\\{\\{\\s*(?:${PLACEHOLDER_BARE_WORD_SOURCE}|${PLACEHOLDER_WHOLE_VALUE_WORD_SOURCE})\\s*\\}\\}`
  + `|【\\s*(?:${PLACEHOLDER_WHOLE_VALUE_WORD_SOURCE})\\s*】)$`,
  'i',
);

/**
 * 进正文扫描的扩展名：文档/表格/演示/网页/数据类。代码文件不进（TODO 注释不算
 * 交付物占位）；pdf/图片/音视频无文本读取器，同样不进（存在性核对不受影响）。
 */
const SCANNABLE_EXTENSIONS = new Set(['md', 'txt', 'html', 'htm', 'csv', 'json', 'docx', 'xlsx', 'pptx']);

/** 纯文本数据/文档类：位于代码仓代码目录时默认不扫（ai-review PR#2079 Round 2）。 */
const TEXT_DOC_EXTENSIONS = new Set(['md', 'txt', 'csv', 'json']);

/** 代码仓内的代码/本地化/测试/文档目录段（小写比对）。 */
const CODE_DIR_SEGMENTS = new Set([
  'src', 'lib', 'test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'scripts',
  'locales', 'locale', 'i18n', 'l10n', 'translations', 'docs', 'doc',
]);

/** 单文件最多报告的命中数：修复提示够定位即可，不刷屏。 */
const MAX_HITS_PER_FILE = 3;

/** 命中片段长度上限（任务书：片段 ≤60 字，含截断省略号）。 */
const MAX_FRAGMENT_CHARS = 60;

/**
 * 单个压缩型交付物（docx/xlsx/pptx）允许的解压后总字节上限——zip bomb 防线。
 * 字节预算按压缩后大小计，解压侧必须另设上限：压缩后 <10MB 的恶意文档可以
 * 解压成 GB 级把收尾闸挂死（ai-review PR#2079 Important）。
 */
const MAX_OFFICE_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

/** 单文件抽正文（读取+解析）的时间上限：收尾闸不许被病态文件无限挂住。 */
const EXTRACTION_TIMEOUT_MS = 15_000;

export interface DeliverablePlaceholderHit {
  /** 行号 / 工作表行 / 页码 / JSON 路径等定位描述 */
  location: string;
  /** English display label when the location is not a literal JSON path. */
  locationEn?: string;
  /** 命中片段（≤60 字） */
  fragment: string;
}

export interface DeliverablePlaceholderFinding {
  /** 模型写的原始路径 */
  claimed: string;
  /** 对 workingDirectory resolve 后的规范路径（进 missing/提示的口径） */
  resolved: string;
  invalidBackground?: boolean;
  hits: DeliverablePlaceholderHit[];
}

/** 扫描入参：checkDeliverablesOnDisk 已核过存在与非空的交付物。 */
export interface PlaceholderScanInput {
  claimed: string;
  resolved: string;
  /** 盘上真实命中的路径（macOS 可能是 NFD 形态，读文件要用它） */
  path: string;
  size: number;
}

/** 单段可扫文本：一段 = 一个可定位单元（行 / 工作表行 / 页）。 */
interface TextSegment extends Pick<DeliverablePlaceholderHit, 'location' | 'locationEn'> {
  invalidBackground?: boolean;
  headingLevel?: number;
  headingText?: string;
  text: string;
  /** 演示页里已经填了内容的待补充类小标题（整页并成一段，标题本身不留在 text 里） */
  filledSections?: string[];
}

/** 抽出的可扫内容：kind 决定命中判据（形态分层见模块头）。 */
type ScannableContent =
  | { kind: 'substring'; segments: TextSegment[] }
  | { kind: 'mdtxt'; segments: TextSegment[] }
  | { kind: 'csv'; rows: string[][] }
  | { kind: 'json'; values: TextSegment[] };

/**
 * 真实进度短语（待补 + 动作动词：待补测 / 待补录 / 待补发 / 待补交 / 待补签等）
 * 属于普通业务文本而非未填占位；仅跳过该次匹配并继续扫描同行/同页其余文本。
 */
const PROGRESS_PENDING_PHRASE_RE =
  /^待补(?:测|证|录|发|交|签|考|办|缴|报|寄|贴|偿|课|修|焊|漆|种|苗|货|仓|单|票|卡|领|打|印|拍|扫|传|核|审|查|验)/;

/**
 * 说清楚了要补什么的句子（真跑 zh/r25-research：「周报里待补的是「6 条流程」」）同样是业务文本。
 * 后面没有具体内容的「待补的是：」「待补的内容」仍按占位处理。
 */
const NAMED_PENDING_PHRASE_RE =
  /^待补的(?:是[ \t]*[：:]?[ \t]*[^\s，,。.；;、：:!！?？…）)\]】}—-]|[ \t]*\d+[ \t]*\p{Script=Han})/u;

/**
 * 一处「待补…」是不是占位，有时要看文件别处怎么写：
 *   · filledSections —— 已经填了内容的「待补充」类章节。正文里指路指到它（待补充里的会议时刻、
 *     已在“待补充”里标注、详见「待补充」）是在说那一节；没有这样的章节，或者那一节是空的，照旧拦。
 *   · text —— 全文。写着要「补齐六份样例」的文件里，「样例待补齐」说的是这件事还没做完。
 *   · below —— 下面的各段。「待补信息：」独占一行时，内容写在下面的列表里。
 */
interface DocumentContext {
  filledSections: ReadonlySet<string>;
  text: string;
  /** 这一段下面的各段：标签独占一行、内容写在下面时要往下看。 */
  below?: () => readonly TextSegment[];
}

const PENDING_WORD_RE = /待补(?:充|齐|全)?/u;
const CLOSING_MARKS = `["'”’」』》）)*_\`]{0,3}`;
/** 章节名后面接的是方位（里、中的、这一节的），才是在说那一节。「待补充里程碑」「待补充内容」不是。 */
const SECTION_LOCATION_RE = new RegExp(
  `^(?:事项|清单)?${CLOSING_MARKS}\\s*(?:里(?!程)|[中内](?=[的列提所写记标])|[这那该]?一?(?:章节|小节|部分|节|栏)(?=[里中内的所，,。；;、]|$)|(?:section|list)\\b)`, 'iu',
);
/** 前面是「详见」「列在」这类指路的话，后面章节名就要收住，不能再接别的字。 */
const POINTER_BEFORE_RE = /(?:[详参另请]见|(?:^|[\s，,。；;：:（(])见|[列写放记归标]在|归入|移到|\b(?:see|under|in)(?:\s+the)?)\s*["'“‘「『《（(#*_`]{0,4}\s*$/iu;
const POINTER_END_RE = new RegExp(`^(?:事项|清单)?${CLOSING_MARKS}\\s*(?:[这那该]?一?(?:章节|小节|部分|节|栏))?(?=[\\s，,。；;、：:）)]|$)`, 'u');

function pointsAtFilledSection(before: string, rest: string, context: DocumentContext): boolean {
  const word = PENDING_WORD_RE.exec(rest)?.[0] ?? '';
  // 【待补充】、[待补]、{{待补}} 是脚手架写法，不当章节名的引号。
  if (!context.filledSections.has(word) || /[【[{]\s*$/u.test(before)) return false;
  const after = rest.slice(word.length);
  return SECTION_LOCATION_RE.test(after) || (POINTER_BEFORE_RE.test(before) && POINTER_END_RE.test(after));
}

/** 「剩 6 条待补」「样例待补齐」「尚待补齐与验证」：说的是哪件事还没做完，不是这里没填。 */
function namesUnfinishedWork(before: string, rest: string, context: DocumentContext): boolean {
  const ends = /^待补(?:齐)?(?=[\s，,。；;、（(）)]|$)/u.test(rest);
  if (ends && /(?:\d+|[一二两三四五六七八九十]+)\s*[条份个项张处家笔组批套次件]\s*$/u.test(before)) return true;
  if (!rest.startsWith('待补齐')) return false;
  if (/^待补齐(?:与|和|并|及|、)(?:验证|确认|核对|核实|复核|测试|验收)/u.test(rest)) return true;
  const thing = /(\p{Script=Han}{2})$/u.exec(before)?.[1];
  return ends && thing !== undefined && new RegExp(`(?<!待)补齐[^\\n，,。；;]{0,12}${thing}`, 'u').test(context.text);
}

/**
 * 「待补信息」「待补充的事项」是给还缺的东西起的名字，和「待补充」一节同一个意思：后面写了缺什么就是正文
 * （真跑 zh/r41-research-1：「**待补信息**：材料没写这 6 条补测由谁负责」）。它落在填值的位置（结论：待补充内容、
 * 【待补内容】）或者后面是空的、只有标记，照旧是占位。
 */
const PENDING_LABEL_SOURCE = '待补(?:充|齐|全)?的?(?:信息|内容|事项|项(?!目)|清单|材料|资料|数据|问题|缺口|要点|说明)';
const PENDING_LABEL_RE = new RegExp(`^${PENDING_LABEL_SOURCE}$`, 'u');
const LABEL_CELL_RE = new RegExp(`^${PENDING_LABEL_SOURCE}[*_]{0,3}\\s*(?:\\||$)`, 'u');
/** 单独的「待补充」要站在一句话的开头才像标签；「处理意见待补充」是没填的值。 */
const LABEL_START_RE = /(?:^|[\s。；;>•·|、/／&与和及]|\d[.、)）])[*_]{0,3}$/u;
const VALUE_POSITION_RE = /[：:【[{]\s*[*_]{0,3}$/u;
const LABEL_LINE_RE = new RegExp(`^(${PENDING_LABEL_SOURCE}|待补(?:充|齐|全)?)([*_]{0,3})(?:\\s*[（(][^（()）]{1,40}[)）])?[*_]{0,3}\\s*([:：—–]*)[*_]{0,3}\\s*(.*)$`, 'su');
/** 句子里提到这些缺口：「待补信息都列在方向三」「待补事项共 7 项」。 */
const LABEL_IN_PROSE_RE = new RegExp(`^${PENDING_LABEL_SOURCE}[*_"”」]{0,3}\\s*(?:如下|共|有|见|都|均|已|需|须|要|由|仍|还|和|与|及|里|中|列|是|包括|应|会)`, 'u');
/** 「待补充：结论」是在说这里要填什么；说出哪样没写、还没定，或者列出几样，才是正文。 */
const SAYS_WHAT_IS_MISSING_RE = /[没未无缺、]|不(?:明|详|清|全)|待(?:确认|定)|需[^，,。；;]{0,12}(?:确认|核实)|\b(?:not|no|unknown|missing|unclear|unspecified)\b/iu;
const LIST_ITEM_RE = /^(\s*)(?:[-*+•·]|\d+[.)、])\s+/;
const FIELD_LINE_RE = /^\s*[*_]{0,3}[^：:]{1,12}[*_]{0,3}[：:]/u;

const isWritten = (text: string): boolean => /^(?:无|没有)[。.]?$/u.test(text.trim()) || hasRealSectionContent(text, 'substring');

/**
 * 标签下面紧跟着的列表（或冒号后的下一段）里有没有写出内容；碰到下一个标题、下一个字段就停。
 * 标签自己是列表项时只看它的下一级，同一级的是别的条目。
 */
function writtenBelow(before: string, below: readonly TextSegment[], colon: boolean): boolean {
  const indent = LIST_ITEM_RE.exec(before)?.[1].length ?? -1;
  const lines = below.filter((segment) => segment.text.trim());
  const end = lines.findIndex((segment) => segment.headingLevel !== undefined || (LIST_ITEM_RE.exec(segment.text)?.[1].length ?? -1) <= indent);
  const items = end < 0 ? lines : lines.slice(0, end);
  if (items.length > 0) return items.some((item) => isWritten(item.text.replace(LIST_ITEM_RE, '')));
  const next = lines[0];
  return colon && indent < 0 && next !== undefined && next.headingLevel === undefined && !FIELD_LINE_RE.test(next.text) && isWritten(next.text);
}

/** 表格里的标签：表头那一格看下面同一列写没写，两格一行的看右边那格。 */
function labelsWrittenCells(before: string, rest: string, below: readonly TextSegment[]): boolean {
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const row = cells(before + rest);
  const column = cells(`${before}#`).length - 1;
  if (/^\s*\|?[\s:|-]*-[\s:|-]*$/.test(below[0]?.text ?? '')) {
    const end = below.findIndex((segment) => !segment.text.includes('|'));
    return below.slice(1, end < 0 ? undefined : end).some((segment) => isWritten(cells(segment.text)[column] ?? ''));
  }
  return row.length === 2 && column === 0 && isWritten(row[1]);
}

function labelsWrittenGap(before: string, rest: string, below: () => readonly TextSegment[]): boolean {
  if ((before + rest).includes('|') && LABEL_CELL_RE.test(rest) && labelsWrittenCells(before, rest, below())) return true;
  if (LABEL_IN_PROSE_RE.test(rest)) return !/[：:]\s*$/.test(rest) || writtenBelow(before, below(), true);
  const [, label, closing, colon, content] = LABEL_LINE_RE.exec(rest) ?? [];
  if (!label || VALUE_POSITION_RE.test(before)) return false;
  const named = PENDING_LABEL_RE.test(label);
  if (!named && !LABEL_START_RE.test(before)) return false;
  if (!content) return (colon || closing) !== '' && writtenBelow(before, below(), colon !== '');
  const clause = content.split(/[；;。|]/u)[0];
  return colon !== '' && isWritten(clause) && (named || SAYS_WHAT_IS_MISSING_RE.test(clause));
}

/** 状态栏里前面已经写了进展，后面的「待补充范围与判据」说的是还差哪一步（真跑 en/r4-research）。 */
const STATUS_AFTER_PROGRESS_RE = /(?:状态|进展|进度|status)[*_\s]*[:：]\s*[*_]{0,3}[^：:|]*\p{Script=Han}[^：:|]*[，,；;、]\s*$/iu;
const NAMES_NEXT_STEP_RE = /^待补[充齐全]\p{Script=Han}{2}/u;

/** 「材料缺口与待补信息」「风险与待补充」：标题以它收尾，下面写了内容就是一节。 */
const HEADING_ENDS_WITH_LABEL_RE = new RegExp(`(?:${PENDING_LABEL_SOURCE}|[与和及、/／&]\\s*待补(?:充|齐|全))[*_]{0,3}$`, 'u');

const PENDING_SECTION_HEADING_RE =
  /^(?:(?:待办|待补齐|待补充|待确认|待定|后续待办|未决事项|开放事项|TODO|TBD|Open\s+Items|Next\s+Steps)(?:事项|清单)?(?:\s*[/／·|、&与和]\s*(?:待办|待补齐|待补充|待确认|待定|后续待办|未决事项|开放事项|事项|清单|TODO|TBD|Open\s+Items))?)$/i;

const MARKDOWN_ATX_HEADING_RE = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/;

function normalizePendingHeadingCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:\*\*|__)(.+)(?:\*\*|__)$/, '$1')
    .replace(/^(?:(?:\d+(?:\.\d+)*|[一二三四五六七八九十]+)\s*[.、:：)）]\s*)/, '')
    .trim();
}

/** 标题后面的括注（待补充（To be confirmed）、待补充（会后确认））不算标题正文；括注自己带占位标记的不剥。 */
function withoutHeadingGloss(heading: string): string {
  const gloss = /^(.+?)\s*[（(]([^（()）]{1,60})[)）]$/u.exec(heading.trim());
  return gloss && !new RegExp(PLACEHOLDER_UNAMBIGUOUS_TEXT_SOURCE, 'i').test(gloss[2]) ? gloss[1] : heading;
}

function isPendingSectionHeadingText(raw: string): boolean {
  const candidate = normalizePendingHeadingCandidate(raw);
  return PENDING_SECTION_HEADING_RE.test(candidate) || PENDING_LABEL_RE.test(candidate);
}

/**
 * 扫描文本中首个真正的占位命中：遇到「待补」后紧跟真实进度动词（待补测等）、写明了补什么，
 * 或者结合全文（context）看是在指路、在说没做完的事，仅跳过这一处匹配，继续扫描同行/同页的后续文本。
 */
function findPlaceholderMatchIndex(text: string, patternSource: string, context?: DocumentContext): number {
  const globalPattern = new RegExp(patternSource, 'gi');
  for (const match of text.matchAll(globalPattern)) {
    const index = match.index ?? -1;
    if (index < 0) continue;
    if (match[0].startsWith('待补')) {
      const rest = text.slice(index);
      if (PROGRESS_PENDING_PHRASE_RE.test(rest) || NAMED_PENDING_PHRASE_RE.test(rest)) continue;
      const before = text.slice(0, index);
      if (STATUS_AFTER_PROGRESS_RE.test(before) && NAMES_NEXT_STEP_RE.test(rest)) continue;
      if (labelsWrittenGap(before, rest, context?.below ?? (() => []))) continue;
      if (context && (pointsAtFilledSection(before, rest, context) || namesUnfinishedWork(before, rest, context))) continue;
    }
    return index;
  }
  return -1;
}

/** 只有扫描集合内的扩展名才抽正文（代码文件结构性不进——TODO 注释不算交付物占位）。 */
export function isPlaceholderScannablePath(path: string): boolean {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return path.includes('.') && SCANNABLE_EXTENSIONS.has(extension);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 交付物是否位于代码仓的代码目录（src/、locales/、i18n/、tests/、docs/ 等）：
 * 从文件目录向上找最近的 package.json/.git 作为仓根，再看相对路径的目录段。
 * 命中则 md/json/csv/txt 默认不扫（PR#2079 Round 2：编码任务里这些是工程文件，
 * 里面的 placeholder 键/TODO 章节是合法内容，扫了只会诱导补轮改坏它们）。
 * repoMarkerCache 让一次扫描内的多个文件共享「该目录是否有仓标记」的 stat 结果。
 */
async function insideCodeRepoCodeDir(filePath: string, repoMarkerCache: Map<string, boolean>): Promise<boolean> {
  let directory = dirname(filePath);
  for (;;) {
    let marker = repoMarkerCache.get(directory);
    if (marker === undefined) {
      marker = (await pathExists(`${directory}/package.json`)) || (await pathExists(`${directory}/.git`));
      repoMarkerCache.set(directory, marker);
    }
    if (marker) {
      const segments = relative(directory, filePath).split(/[\\/]+/);
      return segments.slice(0, -1).some((segment) => CODE_DIR_SEGMENTS.has(segment.toLowerCase()));
    }
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function lineSegments(text: string, options?: { markdownHeadings?: boolean }): TextSegment[] {
  // markdown 围栏代码块是「正文里引用的代码」，里面的 TODO 是代码注释不是文档占位；
  // 整块替换成空行保住行号对齐，后续行定位不失真。
  const blanked: string[] = [];
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      blanked.push('');
      continue;
    }
    blanked.push(inFence ? '' : line);
  }
  return blanked.map((line, index) => {
    const headingMatch = options?.markdownHeadings ? MARKDOWN_ATX_HEADING_RE.exec(line) : null;
    return {
      location: `第 ${index + 1} 行`,
      locationEn: `line ${index + 1}`,
      text: line,
      ...(headingMatch ? { headingLevel: headingMatch[1].length, headingText: headingMatch[2].trim() } : {}),
    };
  });
}

/** HTML 取「可见文本」：先按原行数等量挖掉注释/script/style 块（里面的 TODO 是代码），再剥标签。 */
function htmlVisibleLineSegments(html: string): TextSegment[] {
  const blankAsLines = (block: string) => '\n'.repeat((block.match(/\n/g) ?? []).length);
  const visible = html
    .replace(/<!--[\s\S]*?-->/g, blankAsLines)
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, blankAsLines)
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, blankAsLines)
    .replace(/<[^>]+>/g, ' ');
  return visible.split(/\r?\n/).map((line, index) => ({ location: `第 ${index + 1} 行`, locationEn: `line ${index + 1}`, text: line }));
}

/** 命中片段：以首个命中位置为锚，向前带一点上下文，压掉空白后截到上限（省略号计入）。 */
function fragmentAround(text: string, matchIndex: number): string {
  const start = Math.max(0, matchIndex - 16);
  const fragment = text.slice(start, start + MAX_FRAGMENT_CHARS).replace(/\s+/g, ' ').trim();
  return start + MAX_FRAGMENT_CHARS < text.length ? `${fragment.slice(0, MAX_FRAGMENT_CHARS - 1)}…` : fragment;
}

function hasRealSectionContent(text: string, mode: 'mdtxt' | 'substring'): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^[-*_]{3,}$/.test(trimmed) || /^\|?[\s:|_-]+\|?$/.test(trimmed)) return false;
  const cleaned = trimmed
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+•·]\s+|\d+[.)]\s+|\|\s*)+/, '')
    .replace(/\s*\|\s*$/, '')
    .replace(/[*_`~]/g, '')
    .trim();
  if (!cleaned) return false;
  if (!/[\u4e00-\u9fff]{2}|[A-Za-z]{2,}\s+[A-Za-z]{2,}|[A-Za-z0-9]{3,}/.test(cleaned)) {
    return false;
  }
  if (isPendingSectionHeadingText(cleaned) || isWholeTextPlaceholder(cleaned)) {
    return false;
  }
  const hitIndex = mode === 'mdtxt'
    ? mdTxtLineHitIndex(cleaned)
    : findPlaceholderMatchIndex(cleaned, PLACEHOLDER_TEXT_PATTERN_SOURCE);
  return hitIndex < 0;
}

function isExemptPendingHeading(
  segments: readonly TextSegment[],
  index: number,
  mode: 'mdtxt' | 'substring',
): boolean {
  const segment = segments[index];
  if (!segment.headingLevel || !segment.headingText) return false;
  const heading = withoutHeadingGloss(segment.headingText);
  if (!isPendingSectionHeadingText(heading) && !HEADING_ENDS_WITH_LABEL_RE.test(heading)) return false;
  for (let next = index + 1; next < segments.length; next += 1) {
    const candidate = segments[next];
    if (candidate.headingLevel !== undefined && candidate.headingLevel <= segment.headingLevel) {
      break;
    }
    if (hasRealSectionContent(candidate.text, mode)) {
      return true;
    }
  }
  return false;
}

function documentContext(segments: readonly TextSegment[], mode: 'mdtxt' | 'substring'): DocumentContext {
  const headings = segments.flatMap((segment, index) => [
    ...(segment.filledSections ?? []),
    ...(isExemptPendingHeading(segments, index, mode) ? [segment.headingText ?? ''] : []),
  ]);
  return {
    filledSections: new Set(headings.flatMap((heading) => PENDING_WORD_RE.exec(heading)?.[0] ?? [])),
    text: segments.map((segment) => segment.text).join('\n'),
  };
}

function collectHits(segments: readonly TextSegment[]): DeliverablePlaceholderHit[] {
  const hits: DeliverablePlaceholderHit[] = [];
  const context = documentContext(segments, 'substring');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (isExemptPendingHeading(segments, i, 'substring')) continue;
    const index = findPlaceholderMatchIndex(segment.text, PLACEHOLDER_TEXT_PATTERN_SOURCE, { ...context, below: () => segments.slice(i + 1) });
    if (index < 0) continue;
    hits.push({ location: segment.location, locationEn: segment.locationEn, fragment: fragmentAround(segment.text, index) });
    if (hits.length >= MAX_HITS_PER_FILE) break;
  }
  return hits;
}

/** md/txt 行判据：无歧义词族 substring 命中，或裸英文单词的脚手架形态。返回命中锚点。 */
function mdTxtLineHitIndex(line: string, context?: DocumentContext): number {
  const unambiguous = findPlaceholderMatchIndex(line, PLACEHOLDER_UNAMBIGUOUS_TEXT_SOURCE, context);
  if (unambiguous >= 0) return unambiguous;
  const bracketed = line.search(BRACKETED_BARE_WORD_PATTERN);
  if (bracketed >= 0) return bracketed;
  return MARKER_ONLY_LINE_PATTERN.test(line) ? 0 : -1;
}

function collectMdtxtHits(segments: readonly TextSegment[]): DeliverablePlaceholderHit[] {
  const hits: DeliverablePlaceholderHit[] = [];
  const context = documentContext(segments, 'mdtxt');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (isExemptPendingHeading(segments, i, 'mdtxt')) continue;
    const index = mdTxtLineHitIndex(segment.text, { ...context, below: () => segments.slice(i + 1) });
    if (index < 0) continue;
    hits.push({ location: segment.location, locationEn: segment.locationEn, fragment: fragmentAround(segment.text, index) });
    if (hits.length >= MAX_HITS_PER_FILE) break;
  }
  return hits;
}

/** RFC4180 口径的小解析器：带引号的逗号/换行/转义引号都要还原成完整单元格。 */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else inQuotes = false;
      } else field += char;
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/** 整值/整格即占位：等值词族、XXX 连串、lorem ipsum 开头、括号包住的标记。 */
function isWholeTextPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return WHOLE_VALUE_WORD_PATTERN.test(trimmed)
    || /^x{3,}$/i.test(trimmed)
    || /^lorem ipsum/i.test(trimmed)
    || BRACKETED_WHOLE_VALUE_PATTERN.test(trimmed);
}

/** CSV 判据：整格等于占位标记才算；同列多数行同值（状态列全是 TBD）视为数据不拦。 */
function collectCsvHits(rows: readonly string[][]): DeliverablePlaceholderHit[] {
  const hits: DeliverablePlaceholderHit[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      const cell = row[columnIndex].trim();
      if (!isWholeTextPlaceholder(cell)) continue;
      const columnValues = rows.map((entry) => (entry[columnIndex] ?? '').trim()).filter(Boolean);
      const sameValueCount = columnValues.filter((value) => value === cell).length;
      if (sameValueCount >= 2 && sameValueCount * 2 >= columnValues.length) continue;
      hits.push({
        location: `第 ${rowIndex + 1} 行第 ${columnIndex + 1} 列`,
        locationEn: `row ${rowIndex + 1}, column ${columnIndex + 1}`,
        fragment: fragmentAround(cell, 0),
      });
      if (hits.length >= MAX_HITS_PER_FILE) return hits;
    }
  }
  return hits;
}

/** 递归收集 JSON 的全部字符串值（键名不进——i18n 的 "placeholder" 键是合法键名）。 */
function collectJsonStringValues(value: unknown, trail: string, out: TextSegment[]): void {
  if (typeof value === 'string') {
    out.push({ location: trail, text: value });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectJsonStringValues(item, `${trail}[${index}]`, out));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      collectJsonStringValues(item, trail === '$' ? `$.${key}` : `${trail}.${key}`, out);
    }
  }
}

/** JSON 判据：只认「整值即占位」的字符串值，定位是 JSON 路径（$.a.b[0]）。 */
function collectJsonHits(values: readonly TextSegment[]): DeliverablePlaceholderHit[] {
  const hits: DeliverablePlaceholderHit[] = [];
  for (const value of values) {
    if (!isWholeTextPlaceholder(value.text)) continue;
    hits.push({ location: value.location, fragment: fragmentAround(value.text, 0) });
    if (hits.length >= MAX_HITS_PER_FILE) break;
  }
  return hits;
}

const WORD_HEADING_STYLE_RE = /^(?:heading|标题)\s*([1-6])$/i;

function parseDocxHeadingStyleMap(stylesXml: string | null): Map<string, number> {
  const map = new Map<string, number>();
  if (!stylesXml) return map;
  for (const styleMatch of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const attrs = styleMatch[1];
    const body = styleMatch[2];
    const idMatch = /\bw:styleId="([^"]+)"/.exec(attrs);
    if (!idMatch) continue;
    const styleId = decodeXmlEntities(idMatch[1]);
    const idLevel = WORD_HEADING_STYLE_RE.exec(styleId);
    if (idLevel) {
      map.set(styleId, Number(idLevel[1]));
      continue;
    }
    const nameMatch = /<w:name\b[^>]*w:val="([^"]+)"/.exec(body);
    if (nameMatch) {
      const nameLevel = WORD_HEADING_STYLE_RE.exec(decodeXmlEntities(nameMatch[1]));
      if (nameLevel) {
        map.set(styleId, Number(nameLevel[1]));
        continue;
      }
    }
    const outlineMatch = /<w:outlineLvl\b[^>]*w:val="([0-5])"/.exec(body);
    if (outlineMatch) {
      map.set(styleId, Number(outlineMatch[1]) + 1);
    }
  }
  return map;
}

function docxParagraphHeadingLevel(paragraphXml: string, styleMap: ReadonlyMap<string, number>): number | undefined {
  const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(paragraphXml);
  if (!pPrMatch) return undefined;
  const pPr = pPrMatch[1];
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(pPr);
  if (styleMatch) {
    const styleId = decodeXmlEntities(styleMatch[1]);
    const direct = WORD_HEADING_STYLE_RE.exec(styleId);
    if (direct) return Number(direct[1]);
    const mapped = styleMap.get(styleId);
    if (mapped) return mapped;
  }
  const outlineMatch = /<w:outlineLvl\b[^>]*w:val="([0-5])"/.exec(pPr);
  if (outlineMatch) return Number(outlineMatch[1]) + 1;
  return undefined;
}

function docxParagraphText(paragraphXml: string): string {
  const normalized = paragraphXml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, ' ');
  return [...normalized.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
    .map((match) => decodeXmlEntities(match[1]))
    .join('');
}

async function extractDocxSegments(buffer: Buffer): Promise<TextSegment[]> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const documentEntry = zip.files['word/document.xml'];
  if (documentEntry) {
    const documentXml = await documentEntry.async('string');
    const stylesEntry = zip.files['word/styles.xml'];
    const styleMap = parseDocxHeadingStyleMap(stylesEntry ? await stylesEntry.async('string') : null);
    const segments: TextSegment[] = [];
    let index = 0;
    for (const paraMatch of documentXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
      index += 1;
      const paraXml = paraMatch[1];
      const text = docxParagraphText(paraXml);
      const headingLevel = docxParagraphHeadingLevel(paraXml, styleMap);
      segments.push({
        location: `第 ${index} 行`,
        locationEn: `line ${index}`,
        text,
        ...(headingLevel ? { headingLevel, headingText: text.trim() } : {}),
      });
    }
    if (segments.length > 0) return segments;
  }
  const { default: mammoth } = await import('mammoth');
  const { value } = await mammoth.extractRawText({ buffer });
  return lineSegments(value);
}

async function extractXlsxSegments(path: string): Promise<TextSegment[]> {
  // openpyxl 写的批注、图表内置读取器读不了：占位符只看单元格，读不开时去掉这些部件再读（xlsxCellView）。
  const { workbook, withoutVisualParts, firstError } = await loadXlsxCellView(path);
  if (withoutVisualParts) {
    logger.warn('deliverable placeholder scan read the workbook without its drawings, charts, pictures and cell notes', {
      path,
      reason: firstError,
    });
  }
  const segments: TextSegment[] = [];
  for (const sheet of workbook.worksheets) {
    // eachRow 的第二参就是 xlsx 真实行号（read_xlsx 同口径），跳空行的行号语义一致。
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell) => {
        const text = typeof cell.text === 'string' ? cell.text.trim() : '';
        if (text) cells.push(text);
      });
      if (cells.length > 0) segments.push({ location: `${sheet.name} 第 ${rowNumber} 行`, locationEn: `${sheet.name} row ${rowNumber}`, text: cells.join(' | ') });
    });
  }
  return segments;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** pptx 抽正文：ppt/slides/slideN.xml 的 <a:t> 文本游程（pptEdit 替换标题/内容同款口径）。 */
async function extractPptxSegments(buffer: Buffer): Promise<TextSegment[]> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);
  const slides: Array<{ page: number; text: string; invalidBackground: boolean; filledSections: string[] }> = [];
  for (const name of Object.keys(zip.files)) {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (!match) continue;
    const xml = await zip.files[name].async('string');
    const runs = [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((run) => decodeXmlEntities(run[1]));
    const invalidBackground = /<p:spTree\b[^>]*>(?:(?!<\/p:spTree>)[\s\S])*?<p:bg\b/.test(xml);
    // 「待补内容」这类名字只有当页标题才算一节；写在别的文本框里多半是没填的值。
    const filled = runs.map((run, i) => (isPendingSectionHeadingText(run) && (i === 0 || PENDING_SECTION_HEADING_RE.test(normalizePendingHeadingCandidate(run))))
      && runs.slice(i + 1).some((item) => hasRealSectionContent(item, 'substring')));
    if (invalidBackground || runs.length) slides.push({
      page: Number(match[1]), text: runs.map((run, i) => (filled[i] ? '待办' : run)).join(' '),
      invalidBackground, filledSections: runs.filter((_, i) => filled[i]),
    });
  }
  slides.sort((left, right) => left.page - right.page);
  return slides.map((slide) => ({ location: `第 ${slide.page} 页`, locationEn: `slide ${slide.page}`, text: slide.text, invalidBackground: slide.invalidBackground, filledSections: slide.filledSections }));
}

/**
 * docx/xlsx/pptx 解压防线：预检 zip 条目的解压后总尺寸，超限不交给重解析器
 * （mammoth/exceljs/JSZip 解压无内在上限）。预检本身只读中央目录元数据。
 *
 * 天花板说明（PR#2079 Round 2 Nit）：该上限依赖中央目录**自报**的 uncompressedSize
 * ——恶意 zip 可以少报（中央目录是攻击者可控字节），预检此时会放行；兜底是
 * withExtractionTimeout 的时间上限（放弃等待，但已提交的同步解压中止不了）。
 * 升级路径：解压时流式计数实际产出字节、超限即中断（JSZip 的 async('nodebuffer')
 * 无逐块回调，需换流式 inflate 或自管计数器），当前误报/成本权衡下未实现。
 */
async function officeUncompressedWithinBudget(path: string): Promise<boolean> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await readFile(path));
  let total = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    // JSZip 未公开解压尺寸；_data.uncompressedSize 是私有字段（loadAsync 后由中央目录
    // 填充）。取不到的条目不计入——预检失效时还有时间上限兜底，不因此关掉整类扫描。
    const size = (entry as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
    if (typeof size === 'number') total += size;
  }
  return total <= MAX_OFFICE_UNCOMPRESSED_BYTES;
}

/**
 * 收尾闸的抽正文有时限：超时按解析失败处理（fail-open 跳过并 warn 留痕）。
 * 注意超时只是放弃等待、让收尾继续，中止不了已提交的同步解析——真正的炸弹
 * 防线是解压尺寸预检，这里防的是病态文件把收尾挂死。
 */
function withExtractionTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`PLACEHOLDER_SCAN_EXTRACTION_TIMEOUT after ${EXTRACTION_TIMEOUT_MS}ms`)), EXTRACTION_TIMEOUT_MS);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

async function extractContent(path: string, extension: string): Promise<ScannableContent | null> {
  switch (extension) {
    case 'md':
      return { kind: 'mdtxt', segments: lineSegments(await readFile(path, 'utf8'), { markdownHeadings: true }) };
    case 'txt':
      return { kind: 'mdtxt', segments: lineSegments(await readFile(path, 'utf8')) };
    case 'csv':
      return { kind: 'csv', rows: parseCsvRows(await readFile(path, 'utf8')) };
    case 'json': {
      // JSON.parse 失败按解析失败 fail-open（warn 留痕）——存在性核对另有把关。
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
      const values: TextSegment[] = [];
      collectJsonStringValues(parsed, '$', values);
      return { kind: 'json', values };
    }
    case 'html':
    case 'htm':
      return { kind: 'substring', segments: htmlVisibleLineSegments(await readFile(path, 'utf8')) };
    case 'docx':
      if (!(await officeUncompressedWithinBudget(path))) throw new Error('OFFICE_UNCOMPRESSED_OVER_BUDGET');
      return { kind: 'substring', segments: await extractDocxSegments(await readFile(path)) };
    case 'xlsx':
      if (!(await officeUncompressedWithinBudget(path))) throw new Error('OFFICE_UNCOMPRESSED_OVER_BUDGET');
      return { kind: 'substring', segments: await extractXlsxSegments(path) };
    case 'pptx':
      if (!(await officeUncompressedWithinBudget(path))) throw new Error('OFFICE_UNCOMPRESSED_OVER_BUDGET');
      return { kind: 'substring', segments: await extractPptxSegments(await readFile(path)) };
    default:
      return null;
  }
}

/** 按段读出 md/txt/docx/pptx 的正文，读不出来就是空。收尾核对原材料时用，和占位扫描同一套读取器。 */
export async function readDeliverableText(path: string): Promise<Array<{ location: string; text: string }>> {
  try {
    const content = await withExtractionTimeout(extractContent(path, path.slice(path.lastIndexOf('.') + 1).toLowerCase()));
    if (!content || !('segments' in content)) return [];
    return content.segments.map(({ location, text }) => ({ location, text }));
  } catch (error) {
    logger.warn('deliverable text could not be read back', { path, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

function collectContentHits(content: ScannableContent): DeliverablePlaceholderHit[] {
  if (content.kind === 'substring') return collectHits(content.segments);
  if (content.kind === 'mdtxt') return collectMdtxtHits(content.segments);
  if (content.kind === 'csv') return collectCsvHits(content.rows);
  return collectJsonHits(content.values);
}

/**
 * 对已核过「存在且非空」的交付物抽正文扫描占位符。总字节预算
 * TURN_OUTCOME.MAX_DELIVERABLE_PLACEHOLDER_SCAN_BYTES，超出跳过剩余文件
 * （fail-open：占位扫描漏检不拦交付，存在性核对另有把关）。
 */
export async function scanDeliverablesForPlaceholders(
  inputs: readonly PlaceholderScanInput[],
): Promise<DeliverablePlaceholderFinding[]> {
  const findings: DeliverablePlaceholderFinding[] = [];
  const repoMarkerCache = new Map<string, boolean>();
  let budgetBytes = TURN_OUTCOME.MAX_DELIVERABLE_PLACEHOLDER_SCAN_BYTES;
  for (const input of inputs) {
    if (budgetBytes <= 0 || input.size > budgetBytes) continue;
    if (!isPlaceholderScannablePath(input.path)) continue;
    const extension = input.path.slice(input.path.lastIndexOf('.') + 1).toLowerCase();
    // 代码仓代码目录里的 md/json/csv/txt 是工程文件，默认不扫（office/html 照扫）。
    if (TEXT_DOC_EXTENSIONS.has(extension) && (await insideCodeRepoCodeDir(input.path, repoMarkerCache))) continue;
    try {
      budgetBytes -= input.size;
      const content = await withExtractionTimeout(extractContent(input.path, extension));
      if (!content) continue;
      const hits = collectContentHits(content);
      if (content.kind === 'substring' && content.segments.some((segment) => segment.invalidBackground)) {
        findings.push({ claimed: input.claimed, resolved: input.resolved, hits: [], invalidBackground: true });
      }
      if (hits.length > 0) findings.push({ claimed: input.claimed, resolved: input.resolved, hits });
    } catch (error) {
      // fail-open 但留痕（fail-open 说的是行为不变，不是失败无声）：读不出/解不开的
      // 交付物不因「扫不了」被拦——存在性核对的结论不受影响，但日志要能区分是哪个文件、什么错。
      logger.warn('deliverable placeholder scan skipped an unreadable deliverable', {
        path: input.path,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
  }
  return findings;
}
