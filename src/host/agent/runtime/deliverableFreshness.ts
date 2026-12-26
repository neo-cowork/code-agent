// ============================================================================
// Deliverable Freshness — 「旧文件冒充本轮新产出」要读的两处文字与逐文件角色归属（FB-3640）
//
// 文件本轮写没写过，由 deliverableDiskCheck 看盘和本轮写入账来定。这里回答两个读文字的问题：
//   1. 这条请求是不是在要产出（先按原偏移屏蔽文件名，文件名里的「更新/生成」不算动作）；
//   2. 回复里每个提及的文件扮演「产出（output）」「不确定提及（uncertain）」还是「显式输入（input）」：
//      存在性核对覆盖所有非输入提及（output + uncertain），避免前置或括注内缺失文件被放过；
//      新鲜度义务则仅对显式产出声称、或请求明确点名输出的提及生效，避免同句引用的旧输入被误杀。
//
// 三条规矩（此前几轮都栽在同一处：「后 / 别 / 会」这类单字出现在「节后 / 特别 / 例会」里，
// 一命中，核对就不声不响地关掉了）：
//   1. 默认核对。只有下面列出的写法能免核对，认不出的照常核对；多核对一次的代价是一轮补轮。
//   2. 免核对的词是多字整词，并且紧贴它管的那个动词，不在整段文字里找单字。
//      语法助词「已 / 的 / 别」只认紧贴动词的，并且要旁边另有整词作证（见各条注释）。
//   3. 单字只用在让核对更严的方向：「写 / 做」算产出动词，「已」开头算完成口吻。
// ============================================================================

import { existsSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import type { Message } from '../../../shared/contract';
import { SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { collectProducedPathsThisRun } from './deliverableProducedFiles';
import { currentMessages } from './documentEvidenceBoundary';

const PRODUCTION_VERB = /生成|新建|创建|制作|起草|写|保存|存[为成到]|导出|输出|产出|填充|更新|(?:整理|汇总|转换?|改)[成为]|出\s*一?[个份张套]|做|\b(?:create|make|produce|generate|write|fill|export|save|update)\b/gi;

/** 否定词紧贴动词，中间只容副词。「别」在词首才是否定，「特别 / 分别」里的不是；「要不要 / 用不用」是在问。 */
const NEGATED = /(?:(?<!要)不要|(?<!用)不用|无需|不需要|不必|禁止|请勿|(?:^|[^\u4e00-\u9fff]|请|先|你|您|就|也|可|都|千万|暂时)别|\b(?:don['’]?t|do not|never|no need to))\s*(?:(?:再|又|去|重新|另外|额外|帮我|给我|为我)\s*)*$/i;
/** 动词前紧贴「已 / 已经」是在说已有的文件，紧贴「如何 / 怎么」是在问做法（「无论如何」不是）。 */
const DONE_OR_HOW_BEFORE = /(?:(?<![而不])已经?|(?<!无论|不论|不管)(?:如何|怎么|怎样)|\bhow to)\s*$/i;
/** 动词后紧跟发问：生成什么、做了哪些、保存在哪。「生成什么都行」不是在问。 */
const ASKED_AFTER = /^\s*(?:了\s*)?(?:[在到]?\s*(?:什么(?![都也])|何处|哪里|哪儿|哪个|哪些)|[在到]\s*哪)/;
/** 「生成的周报」指已有的文件，要有一头作证：动词前是过去的时间或施事（「帮我 / 要你」里的不是），或「的」后面在问它在哪。 */
const MADE_BEFORE = /(?:上次|之前|此前|先前|以前|早先|刚才|刚刚|昨天|昨日|上周|(?<![帮给为替要让请叫])[你我他她它]们?)\s*$/;
const WHERE_AFTER = /^的[^，。？！,.?!\n]{0,8}?[在放到是]哪/;
/** 名词用法：代码的输出、文件的保存位置。「真的写」和「把整理好的导出」里的是动词。 */
const NOUN_BEFORE = /(?<!真)的\s*$/;
const DISPOSAL_BEFORE = /[把将][^，。；！？,.;!?\n]*$/;
const NOUN = /^(?:输出|导出|产出)\s*(?:$|[，。；！？,.;!?、）)]|是|有|结果|内容|格式)|^(?:输出|导出|产出|保存|生成)\s*(?:位置|路径|目录|方式|流程|格式|结果)/;

/** 声称产物的动词；词表与 postLaunchSignals.CLAIM_VERB_PATTERN 同源，另补「已交付/交付了」和「已经 / 已为你 / 已成功」这类写法。 */
const CLAIM_VERB_PATTERN = /已(?:经)?(?:为[你您]|帮[你您]|成功|重新)?(?:写入|创建|生成|保存|落盘|交付)|写到|保存到|生成了|交付了|created|wrote|written to|saved to|generated/i;

/**
 * 引号/反引号包住的路径（容忍空格与中文——「已保存为 `周报 最终版.md`」这种形状只有
 * 引号形态抓得到，裸 token 正则被空格截断）。
 */
const QUOTED_PATH_PATTERN = /[`"'「『]([^`"'」』\n]{1,200}\.[A-Za-z0-9]{1,8})[`"'」』]/g;
const OPEN_LINK_PATH_PATTERN = /\[([^\]\n]{1,200}\.[A-Za-z0-9]{1,8})\]\(!open\)/g;

/** 裸路径 token：字符集带 CJK（\w 不含汉字），仍要求有分隔符或 ~/./.. 开头才算路径。 */
const BARE_PATH_TOKEN_PATTERN = /(?:~|\.{1,2})?(?:[\w.\\/-]|[\u4e00-\u9fff])*[\w\u4e00-\u9fff-]\.[A-Za-z0-9]{1,8}/g;

/** Windows 盘符绝对路径前缀——裸 token 正则不含 ':'，先整段摘出来保住盘符（第六轮 Nit）。 */
const WINDOWS_DRIVE_PATH_PATTERN = /[A-Za-z]:[\\/][\w.\\/\u4e00-\u9fff -]*[\w\u4e00-\u9fff-]\.[A-Za-z0-9]{1,8}/g;

/**
 * 引号候选无路径形状时的兜底：扩展名须是真交付物类型（网页/文档/表格/演示/媒体/压缩包）。
 * 没有这条，`console.log`/`v2.1`/`Node.js`/`Vue.js` 这类引号标识符都会被抽成交付物声称。
 */
const DELIVERABLE_BARE_EXTENSIONS = new Set([
  'html', 'htm', 'md', 'txt', 'csv', 'pdf', 'json', 'zip', 'ts',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp',
  'mp4', 'mov', 'webm', 'mp3', 'wav', 'pptx', 'docx', 'xlsx',
]);

/** 删除/改写语境的子句不抽交付物——「已删除旧的 `x.ts`」里的路径不该被勒令复活。 */
const DELETION_CLAUSE_PATTERN = /删除|移除|删掉|重命名|deleted?|removed?|renamed?/i;

/** 子句边界：声称动词的管辖范围到句/逗号为止，不能按全文闸。 */
const CLAUSE_BOUNDARY = /[。！？；!?\n，,、；;]/;
/** 判断是不是本轮产出时，英文句号也是句界（缩写和反引号里的不算）：前一句的动词管不到后一句的文件。 */
const FRESHNESS_CLAUSE_BOUNDARY = /[。！？；!?\n，,、；;]|(?<!\b(?:e\.g|i\.e|etc|vs))\.\s+(?=(?:[^`]*`[^`]*`)*[^`]*$)/i;

/** 请求里不带引号、与前文黏连的文件 token，若盘上查不到，剥掉句首/介词/动词引导前缀再屏蔽文件名。 */
const GLUED_REQUEST_PREFIX = /^(?:(?:请|帮我|给我|替我|麻烦你?)(?:再|先|并|然后|并且)?(?:把|将|根据|基于|依据|按照|参照|参考|打开|查看|读取|取回|保存[为到成在]|另存为|存[为成到入]|导出[为到成]|输出[为到成]|写[入到进]?|生成|新建|创建|制作|起草|整理成|汇总成|转成|改成|更新)?|(?:把|将|根据|基于|依据|按照|参照|参考|打开|查看|读取|取回|保存[为到成在]|另存为|存[为成到入]|导出[为到成]|输出[为到成]|写[入到进]|命名为|取名为|文件名[为是用叫]?|已有的|现有的|上次的|之前的|旧的))/;

/** 一个文件：引号里的，或不带引号、以扩展名结尾的一段。 */
const FILE_TOKEN_RE = /([`"'「『][^`"'」』\n]*\.[A-Za-z0-9]{1,8}[`"'」』])|([^\s，。；,;`"'「『」』（）()[\]]+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9]))/g;

/**
 * 成文的东西和文件格式：要周报 / 报告 / 纪要 / 方案，或要一份 PDF / Excel，就是要一份文件或文档，没给文件名也算。
 * 「表格 / 文档 / 说明 / 总结」也指对话里的呈现，不收。
 */
const DOCUMENT = /周报|日报|月报|季报|年报|报告|报表|纪要|方案|简报|提案|手册|合同|简历|讲稿|演示稿|演示文稿|幻灯片|电子表格|\b(?:reports?|minutes|proposals?|memos?|handover notes?|decks?|xlsx|excel|docx|pptx|ppt|pdf|csv)\b/gi;
/** 「一份 / 一篇」后面是成文的东西（出一份销售总结）；动词后紧跟「一段 / 一句 / 几条」的不是（写一段说明）。 */
const DOCUMENT_COUNT = /[一这两三几]\s*[份篇]/;
const PROSE_COUNT = /^\s*[一几两]\s*[段句行点些条]/;
/** 宾语提前时，动词前要有「把 / 将」带着它，或请求词紧贴动词（周报帮我生成一下）。「帮我看看周报写完没有」不是。 */
const REQUEST_MARK = /(?:请|帮我|给我|替我|麻烦你?|\b(?:please|can you|could you|help me(?: to)?))\s*[^\s，。；,;]{0,2}$/i;

function normalizeNfc(value: string): string {
  return value.normalize('NFC');
}

function referencesInputMaterials(value: string): boolean {
  const segments = normalizeNfc(value).split(/[\\/]+/).filter(Boolean);
  return TURN_OUTCOME.INPUT_MATERIALS_DIR_NAMES.some((name) => segments.includes(normalizeNfc(name)));
}

function looksLikeBarePath(token: string): boolean {
  return token.includes('/') || token.includes('\\') || token.startsWith('.') || token.startsWith('~');
}

/**
 * 按原始偏移屏蔽请求文本中的文件 token（替换为等长空格），确保文件名内的「更新」「生成」等词
 * 不被误识别为产出动作，同时保留紧贴在文件名之前的中文动作引导词。
 */
function maskFileTokens(text: string, workingDirectory?: string): string {
  return text.replace(FILE_TOKEN_RE, (raw: string, quoted?: string) => {
    if (quoted) return ' '.repeat(raw.length);
    const pathStart = raw.search(/(?:~|\.{1,2})[\\/]|[/\\]/);
    if (pathStart > 0 && /[\u4e00-\u9fff]/.test(raw.slice(0, pathStart)) && !/[\\/]/.test(raw.slice(0, pathStart))) {
      const lead = raw.slice(0, pathStart).match(GLUED_REQUEST_PREFIX)?.[0] ?? '';
      if (lead) return lead + ' '.repeat(raw.length - lead.length);
    }
    if (!/[\\/]/.test(raw)) {
      if (workingDirectory) {
        if (existsSync(resolve(workingDirectory, normalizeNfc(raw)))) return ' '.repeat(raw.length);
        for (let from = 1; from < raw.length - 2; from += 1) {
          if (existsSync(resolve(workingDirectory, normalizeNfc(raw.slice(from))))) {
            return raw.slice(0, from) + ' '.repeat(raw.length - from);
          }
        }
      }
      const prefix = raw.match(GLUED_REQUEST_PREFIX)?.[0] ?? '';
      const dotIndex = raw.lastIndexOf('.');
      if (prefix && prefix.length < dotIndex) {
        return prefix + ' '.repeat(raw.length - prefix.length);
      }
    }
    return ' '.repeat(raw.length);
  });
}

/** 请求里的产出动词：既没被直接否定、也不是在指已有文件或发问的那些。传入的是已屏蔽文件 token 的等长文本。 */
function producingVerbs(masked: string): RegExpMatchArray[] {
  return [...masked.matchAll(PRODUCTION_VERB)].filter((verb) => {
    const before = masked.slice(0, verb.index);
    const after = masked.slice(verb.index + verb[0].length);
    return !NEGATED.test(before) && !DONE_OR_HOW_BEFORE.test(before) && !ASKED_AFTER.test(after)
      && !(after.startsWith('的') && (MADE_BEFORE.test(before) || WHERE_AFTER.test(after)))
      && !(NOUN_BEFORE.test(before) && !DISPOSAL_BEFORE.test(before) && NOUN.test(masked.slice(verb.index)));
  });
}

/**
 * 要的是一份文件或文档：某个产出动词在自己那一小句里带着文档名或「一份」（生成本周周报、出一份销售总结、把周报更新一下）。
 * 「这份周报写得怎么样」「周报是谁写的」是在问已有的东西，「写个脚本，把周报里的数字加起来」要的是脚本，都不算。
 */
function asksForDocument(masked: string): boolean {
  const named = (part: string) => new RegExp(DOCUMENT.source, 'i').test(part) || DOCUMENT_COUNT.test(part);
  return producingVerbs(masked).some((verb) => {
    const at = verb.index ?? 0;
    const clause = masked.slice(at).split(/[，,。！？!?；;\n]/, 1)[0];
    if (!PROSE_COUNT.test(clause.slice(verb[0].length)) && named(clause)) return true;
    const lead = masked.slice(0, at).split(/[，,。！？!?；;\n]/).pop() ?? '';
    const disposal = lead.search(/[把将]/);
    return disposal >= 0 ? named(lead.slice(disposal)) : named(lead) && REQUEST_MARK.test(lead);
  });
}

/**
 * 本轮起点和它是不是产出请求；起点之后才写的文件算新产出。
 * 后台唤醒消息是宿主注入的、晚于后台任务落盘，本轮从用户自己的最近一条请求算起。
 * document：要的是一份文件或文档；nouns：请求里出现的文档名（小写，英文去掉复数）。
 */
export function requestTurn(
  messages: readonly Message[],
  workingDirectory?: string,
): { since: number; production: boolean; text: string; document: boolean; nouns: string[] } | undefined {
  const user = messages.findLast((message) => message.role === 'user' && !isBackgroundWakeMessage(message));
  const text = typeof user?.content === 'string' ? user.content.normalize('NFC') : '';
  const masked = maskFileTokens(text, workingDirectory);
  const nouns = [...new Set([...masked.matchAll(DOCUMENT)].map((noun) => noun[0].toLowerCase().replace(/(?<=[a-z])s$/, '')))];
  return user && { since: user.timestamp, production: producingVerbs(masked).length > 0, text, document: asksForDocument(masked), nouns };
}

/**
 * 请求把这个文件名点成了产出去向：保存为 周报.md、文件名用 周报.md、生成一份 周报.md、save it as report.md、a new file at out/report.md。
 * 去向词紧贴文件名。这样的文件，回复只是指一下（新周报在 `周报.md`）也算在交付它。
 */
function namesOutputFile(request: string, claimed: string): boolean {
  const name = (claimed.normalize('NFC').split(/[\\/]/).pop() ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const coordItem = '(?:[`"\'「『《]?[^\\s，。；,;]+\\.[A-Za-z0-9]{1,8}[`"\'」』》]?\\s*(?:、|和|与|及|以及|\\band\\b)\\s*){0,2}';
  return name.length > 0 && new RegExp(
    `(?:保存[为到成在]|另存为|存[为成到入]|命名为|取名为|文件名[为是用叫]?|名为|叫做?|导出[为到成]|输出[为到成]|写[入到进]|放[到在入]`
    + `|(?:生成|新建|创建|制作|起草|写|更新|做|产出|填充)\\s*(?:一?[个份张套]|新的?)?`
    + `|\\b(?:(?:sav(?:e|ed|ing)|writ(?:e|ten|ing)|export(?:ed|ing)?|output|stor(?:e|ed|ing))\\b[^.\\n，。；;]{0,40}?\\b(?:as|to|into)(?: an?| the)?(?: new| separate)?(?: file| document)?(?: at| named| called)?`
    + `|(?:new|output|resulting|target|separate) (?:file|document)(?: at| named| called)?|named?|call(?:ed)? it))`
    + `\\s*[:：]?\\s*${coordItem}[\`"'「『《]?\\s*(?:[^\\s，。；,;]*[\\\\/])?${name}(?![A-Za-z0-9])`, 'i',
  ).test(request);
}

/**
 * 请求把这个文件点成输入或要沿用：来源词、「上次的 / 已有的」紧贴文件名（根据 数据.csv、沿用上次的 周报.md、the data in x），
 * 或文件名后面紧跟「的格式 / 里的数据」。被点成产出去向的不算；只是提到、认不出是输入的也不算。
 */
function namesInputFile(request: string, claimed: string): boolean {
  const name = (claimed.normalize('NFC').split(/[\\/]/).pop() ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!name || namesOutputFile(request, claimed)) return false;
  const file = `[\`"'「『《]?\\s*(?:[^\\s，。；,;]*[\\\\/])?${name}(?![A-Za-z0-9])`;
  return new RegExp(
    `(?:根据|基于|依据|按照|参照|参考|对照|沿用|复用|仿照|结合|利用|使用|来自|关于|针对|读取|阅读|查看|打开|分析|总结|翻译|润色|校对|检查`
    + `|上次的|之前的|此前的|原来的|原有的|已有的|现有的|旧的`
    + `|\\b(?:from|using|based on|according to|reuse|(?:read|open|analy[sz]e|summari[sz]e|review|translate|use)\\b[^.,;\\n，。；]{0,40}?|(?:data|contents?|figures|numbers|text|format|style|structure|template) (?:in|of|from)))`
    + `\\s*(?:[^\\s，。；,;\`"'「『]{1,6}的)?\\s*(?:the\\s+)?${file}`
    + `|${file}[\`"'」』》]?\\s*[里中]?\\s*的?(?:格式|模板|结构|样式|数据|内容|口径|写法)`, 'i',
  ).test(request);
}

/** 句子在动词之前只说了「什么时候」（前面可以带文件名）：上次已生成、我之前已保存到。 */
const EARLIER = /^\s*(?:我们?|I|we)?\s*(?:上次|之前|此前|先前|以前|早先|昨天|昨日|上周|上轮|previously|earlier|yesterday|last (?:time|week))\s*(?:我们?|就|曾经?|I|we)?\s*$/i;
/** 举例、假设和「可以」的整词紧贴动词，中间只容「你 / 也」这类虚词。「举例 / 示例」也当名词用，带冒号才算。 */
const EXAMPLE = /(?:例如|比如|譬如|如果|假如|假设|可以|\be\.g\.|\bfor example|(?:举例|示例)\s*[:：])[\s,:：]*(?:(?:你|您|我们?|可以|也|就|把它|将其|you|can|could)\s*)*$/i;
/** 转述将来会看到的输出：成功时会显示：已生成 x。「会 / 将」前面得是句首或列出的词，「例会显示」不算。 */
const QUOTED = /(?:^|时|后|它|脚本|程序|终端|命令|屏幕|控制台|系统)\s*(?:就|则|便)?(?:会|将)(?:显示|输出|提示|打印|看到|返回)\s*[:：]\s*["'“「『]?\s*$|\b(?:will|would|should)\s+(?:show|print|display|output|say|read)\s*[:：]?\s*["'“]?\s*$/i;
/** 「保存到 / 写到」本身不带完成口吻，前面有这些才算做完了。 */
const DONE_BEFORE = /已经|已将|已把|已为[你您]|已帮[你您]|\b(?:has|have|had|was|were|is|are)\s+(?:been\s+)?(?:successfully\s+)?$/i;
/**
 * 完成口吻的产出说法，不限于声称动词表里那几个。只会让核对变多：
 * 「已」后四个字内接产出动词（不含「将/把」与文件占位，避免把「已把制作任务交给后台」当成已制作）；
 * 「已将 / 已把」带至少 1 字宾语之后同句里的产出动词（不含冒号，避免跨冒号把「将用…生成」当已完成）；
 * 产出动词接「了 / 好 / 完」（写好、做完了）；已完成 / 已就绪 / 请查收；英文过去式和 is ready。
 */
const MADE = '生成|新建|创建|制作|起草|写|保存|存[为成到入放]|导出|输出|产出|填充|更新|整理|汇总|转换?[成为]|改[成为]|做|落盘|交付|放[到在入]';
const PRODUCED = new RegExp([
  `已经?[^，。；：:,.;\`"'「『将把\\uE003]{0,4}?(?:${MADE})`,
  `(?<=已经?[将把][^，。；：:,.;]{1,40})(?:${MADE})`,
  `(?:${MADE}|存|转换?|改)\\s*(?:好|完成?|完毕|出来?)?了`,
  `(?:${MADE}|转换?|改)(?:好|完)`,
  '已经?(?:完成|就绪|备好|准备好)|请(?:查收|查阅|过目|验收)',
  '\\b(?:created|wrote|written|generated|exported|saved|produced|updated|(?:is|are) (?:ready|done))\\b',
].join('|'), 'i');

/** 如实说没做成：还没写好、尚未生成、was not saved。整词紧贴动词，中间只容「把 / 能」这类虚词。 */
const NOT_DONE = /(?:没有|没能|没法|还没|尚未|还未|仍未|并未|未能|无法|不能|\b(?:not|never|didn['’]?t|couldn['’]?t|cannot|failed to|unable to))\s*(?:(?:把它|将其|能|再|被|yet|been|be)\s*)*$/i;
/** 没有动词、只是提到文件的一句里，紧贴文件占位（\uE003）说它是原来就有的：旧的 `周报.md`、`周报.md` 已存在。 */
const EXISTING = /(?:旧的|旧版|旧文件|原来的|原有的|原先的|现有的|已有的|已存在的|上周的|上次的|之前的|\b(?:existing|old|previous))\s*[^\s，。；,;]{0,4}\s*\uE003|\uE003\s*(?:已存在|已经存在|还在|仍在|already exists|still exists)/i;
/** 没有动词、只是提到文件的一句里，同一句有这些词就是在说没做成：尚未生成 `周报.md`、I failed to update it。 */
const NOT_DONE_MENTION = /没有|没能|没法|还没|尚未|还未|仍未|并未|未能|无法|不能|\b(?:not|never|didn['’]?t|couldn['’]?t|cannot|failed to|unable to)\b/i;
/** 没有动词的一句里举例怎么起名：例如可以导出为 `周报.md`。举例词、虚词、起名的词一路紧贴到文件名；「假设检验报告见 x」不算。 */
const EXAMPLE_NAME = /(?:例如|比如|譬如|如果|假如|假设|\be\.g\.|\bfor example)[\s,:：]*(?:(?:你|您|我们?|可以|也|就|把它|将其|you|can|could)\s*)*(?:保存|另存|存|导出|输出|命名|取名|叫|写|save|name|call|export)\s*(?:为|到|成|入|作|做|it|as|to|\s)*$/i;

/** 紧贴单个文件（或并列输入文件列表）前的来源/输入标注：根据、基于、来源：、输入：、from、input: 等。 */
const INPUT_LABEL_OR_PREP = new RegExp(
  '(?:'
  + '(?:输入(?:文件|数据|源|资料|表格|文档|材料)?|(?:数据)?来源|源文件|原文件|原始(?:数据|文件|材料)|参考(?:文件|资料|文档|模板)?|源数据|上游(?:文件|数据)?)'
  + '\\s*(?:(?:为|是)\\s*)?[:：]\\s*'
  + '|(?:数据来源|来源|输入文件|源文件|原文件|原始数据)\\s*(?:为|是)?\\s+'
  + '|(?:根据|基于|依据|按照|参照|来自|源自|取自|出自|关于|针对|(?:读取|阅读|查看|打开|分析|参考|读)了)\\s*(?:[^\\s，。；,;\\uE003]{1,6}的)?\\s*'
  + '|\\b(?:inputs?|sources?|source files?|input files?|refs?|references?)\\s*[:：]\\s*'
  + '|\\b(?:from|using|based on|per|via|read(?:ing)?)\\s+(?:the\\s+)?'
  + ')$',
  'i',
);

/** 括注内的显式输入开头：允许括注里写「（输入：a.csv）」「（输入 a.csv）」「（原文件 a.csv）」「(input: a.csv)」。 */
const PAREN_INPUT_INTRO = new RegExp(
  '^\\s*(?:'
  + '(?:输入(?:文件|数据|源|资料|表格|文档|材料)?|(?:数据)?来源|源文件|原文件|原始(?:数据|文件|材料)|参考(?:文件|资料|文档|模板)?|源数据|上游(?:文件|数据)?)'
  + '\\s*(?:(?:为|是)\\s*)?[:：]?\\s*'
  + '|(?:根据|基于|依据|按照|参照|参考|沿用|复用|使用|利用|来自|源自|取自|出自|关于|针对|(?:读取|阅读|查看|打开|分析|参考|读)了?)\\s*(?:[^\\s，。；,;\\uE003]{1,6}的)?\\s*'
  + '|\\b(?:inputs?|sources?|source files?|input files?|refs?|references?)\\s*[:：]?\\s*'
  + '|\\b(?:from|using|based on|per|via|read(?:ing)?)\\s+(?:the\\s+)?'
  + ')',
  'i',
);

/** 括注或同句内若显式切回输出（例如「（输入：数据.csv / 输出：摘要.md）」），后面的文件不继承输入角色。 */
const OUTPUT_LABEL_RE = /(?:输出|产出|结果|目标|保存[为到成在]|另存为|导出[为到成]|写[入到进]|\b(?:outputs?|saved (?:to|as)|exported to|written to))\s*[:：]?\s*$/i;

/** 并列连接词：仅由并列分隔符连着前一个同层级文件时，继承前一个同层级文件的角色。 */
const COORD_CONNECTOR = /^\s*(?:、|,|，|和|与|及|以及|还有|\/|&|\band\b)\s*$/i;

/** 仅用于 presented（整轮无新产出）读法的材料前后缀，作用在单文件偏移上。 */
const MATERIAL_BEFORE_AT = /(?:(?:参考|参照|对照|沿用|仿照|数据来源|来源|出自|取自|源文件|原文件|原始数据|\b(?:source|reference))\s*(?:是|为|于)?\s*[:：]?\s*(?:[^\s，。；,;\uE003]{1,6}的)?|(?:上次的|之前的|此前的|先前的|以前的|原来的|原有的|原先的|现有的|已有的|旧的|旧版|上周的|昨天的|\b(?:previous|existing|old|original))\s*[^\s，。；,;\uE003.]{0,4})\s*(?:the\s+)?$/i;
const MATERIAL_AFTER_AT = /^\s*[里中]?\s*(?:(?:是|为|还是|仍是)\s*(?:上次|之前|上周|此前|以前|原来|原有|已有|现有|旧)的|已存在|已经存在|还在|仍在|\b(?:already|still) exists)/i;

/** 产出动词一路贴到文件名：保存为 x、写进 x、覆盖 x。 */
const MAKES = '(?:保存|另存|存[为成到入]|导出|输出|命名|取名|写[入到进]?|生成|新建|创建|覆盖|更新|放[到在入]|\\b(?:save|write|export|create|generate|name|overwrite|update|put))\\s*(?:为|到|成|入|在|进|it|as|to|into|in|\\s)*$';
/** 打算或征求意见：整词之后跟着产出动词（可以把新周报保存为 x、要不要覆盖 x）。「你可以打开 x 查看」不是。 */
const PROPOSAL = new RegExp(`(?:建议|可以|打算|准备|计划|将会|我会|我将|需要我|要我|要不要|是否|能否|接下来|稍后|\\b(?:can|could|will|would|shall|should i|want me to|plan to|going to))[^，。；,;]{0,12}?${MAKES}`, 'i');
const MAKES_BEFORE = new RegExp(MAKES, 'i');
/**
 * 如实说没做成，否定词要管着这个文件：尚未生成 x、还没有 x、x 还没写完、x 没有改。
 * 同一句别处的「没有问题，文件在 x」「x 里没有遗漏」不算。
 */
const NOT_MADE = '还没有|没有|没能|没法|还没|尚未|还未|仍未|并未|未能|无法|不能';
const NOT_DONE_BEFORE = new RegExp(`(?:${NOT_MADE}|\\b(?:not|never|didn['’]?t|couldn['’]?t|cannot|failed to|unable to))\\s*(?:(?:把它|将其|能|再|被|去|重新|yet|been|be|able to)\\s*)*(?:${MAKES.slice(0, -1)})?$`, 'i');
const NOT_DONE_AFTER = new RegExp(`\\uE003+\\s*(?:${NOT_MADE})\\s*(?:被|能)?(?:生成|写|做|改|更新|修改|完成|开始|覆盖|保存|导出|动过)`, 'i');
/**
 * NEW 是说新东西的词（新的 / 最新 / 新周报 / 终稿）。同一句里有它，「上次的 / 参考」这类贴着文件的词不再让文件免查
 * （新周报请参考 x、新周报沿用了上次的 x），方向是更严。
 * POINTED 是把文件指给用户看（请打开 / 请查看、文件名后面的「了」）：只用来认出一句问话其实是在交付（请打开 x 看看可以吗？）。
 */
const NEW = /最新|全新|新版|新的|新生成|新建|成品|终稿|定稿|成稿|最终版|交付物|新(?=周报|日报|月报|季报|年报|报告|报表|纪要|方案|简报|提案|文档|文件|版本)|\b(?:new|latest|updated|final|finished|deliverable)\b/i;
const POINTED = /请(?:打开|查看|查收|查阅|过目|验收|参阅)|详见|\uE003+\s*了|\b(?:here is|here's|please (?:see|open|find|check))\b/i;

/** 处置式介词（把/将）引出被加工的对象；当动词后另出现外层产出文件时，前置文件角色不确定。 */
const PRE_VERB_DISPOSAL_BEFORE = /(?:^|[\s，,；;]|已(?:经)?|现已|顺便|先|再|并|然后)(?:把|将)\s*(?:[^\s，。；,;\uE003]{0,8}的)?\s*$/;
/**
 * 动词前置主语与其后产出动词之间只允许：空白、可选括注修饰、并列主语占位（连词后紧跟文件占位）、副词/助动词。
 * 一旦中间隔着别的动作或子句连词（如「汇总并」「转换后」「and」「then」），前置文件不是该产出动词的直接主语。
 */
const PRE_VERB_SUBJECT_BRIDGE = /^(?:[\s]|(?:（[^（）]*）|\([^()]*\))|(?:(?:、|,|，|\s*(?:和|与|及|以及|&|\band\b)\s*)\uE003+)|也|都|均|现|已|已经|被|顺利|成功|重新|最终|\b(?:is|are|was|were|has|have|had|been|already|now|successfully)\b)*$/i;

type FileMentionRole = 'output' | 'uncertain' | 'input';

interface LocatedFileMention {
  path: string;
  start: number;
  end: number;
  quoted: boolean;
}

interface ClassifiedFileMention extends LocatedFileMention {
  role: FileMentionRole;
}

interface ParenSpan {
  start: number;
  end: number;
}

/** 在原始子句上定位全部文件提及，保留精确的 [start, end) 偏移，不改动原串。 */
function locateFileMentions(clause: string, allowBareDeliverable: boolean): LocatedFileMention[] {
  const mentions: LocatedFileMention[] = [];
  const occupied: Array<{ start: number; end: number }> = [];
  const overlaps = (start: number, end: number) => occupied.some((span) => start < span.end && end > span.start);
  const record = (candidate: string, start: number, end: number, quoted: boolean) => {
    if (overlaps(start, end)) return;
    occupied.push({ start, end });
    mentions.push({ path: normalizeNfc(candidate), start, end, quoted });
  };

  for (const match of clause.matchAll(WINDOWS_DRIVE_PATH_PATTERN)) {
    const start = match.index ?? 0;
    record(match[0], start, start + match[0].length, false);
  }
  for (const match of clause.matchAll(QUOTED_PATH_PATTERN)) {
    const candidate = match[1].trim();
    if (!candidate || candidate.includes('\n')) continue;
    const extension = candidate.slice(candidate.lastIndexOf('.') + 1).toLowerCase();
    if (looksLikeBarePath(candidate) || DELIVERABLE_BARE_EXTENSIONS.has(extension)) {
      const start = match.index ?? 0;
      record(candidate, start, start + match[0].length, true);
    }
  }
  for (const match of clause.matchAll(BARE_PATH_TOKEN_PATTERN)) {
    if (match[0].startsWith('//')) continue;
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(start, end)) continue;
    if (looksLikeBarePath(match[0])) {
      record(match[0], start, end, false);
    } else if (
      allowBareDeliverable
      && DELIVERABLE_BARE_EXTENSIONS.has(match[0].slice(match[0].lastIndexOf('.') + 1).toLowerCase())
      && !mentions.some((existing) => existing.path.includes(match[0]))
    ) {
      record(match[0], start, end, false);
    }
  }
  mentions.sort((a, b) => a.start - b.start);
  return mentions;
}

/** 用等长占位符屏蔽子句里的文件偏移，使动词/豁免正则不误伤文件名且偏移完全一致。 */
function maskSpans(clause: string, mentions: readonly LocatedFileMention[], fill = '\uE003'): string {
  if (mentions.length === 0) return clause;
  let out = '';
  let cursor = 0;
  for (const mention of mentions) {
    out += clause.slice(cursor, mention.start) + fill.repeat(mention.end - mention.start);
    cursor = mention.end;
  }
  return out + clause.slice(cursor);
}

/** 扫描子句中的括号区间（跳过文件内部；若被逗号截断未闭合则延至子句尾）。 */
function findParenSpans(clause: string, mentions: readonly LocatedFileMention[]): ParenSpan[] {
  const spans: ParenSpan[] = [];
  const stack: number[] = [];
  for (let i = 0; i < clause.length; i += 1) {
    if (mentions.some((m) => i >= m.start && i < m.end)) continue;
    const ch = clause[i];
    if (ch === '(' || ch === '（') stack.push(i);
    else if ((ch === ')' || ch === '）') && stack.length > 0) {
      const open = stack.pop();
      if (open !== undefined) spans.push({ start: open, end: i + 1 });
    }
  }
  while (stack.length > 0) {
    const open = stack.pop();
    if (open !== undefined) spans.push({ start: open, end: clause.length });
  }
  return spans;
}

function innermostParen(mention: LocatedFileMention, parens: readonly ParenSpan[]): ParenSpan | undefined {
  let best: ParenSpan | undefined;
  for (const span of parens) {
    if (span.start < mention.start && mention.end <= span.end) {
      if (!best || (span.end - span.start) < (best.end - best.start)) best = span;
    }
  }
  return best;
}

function findPrevPeer(index: number, parenOf: readonly (ParenSpan | undefined)[]): number {
  const paren = parenOf[index];
  for (let j = index - 1; j >= 0; j -= 1) {
    if (parenOf[j] === paren) return j;
  }
  return -1;
}

/**
 * 逐文件判定三态角色（output / uncertain / input），全程在原始子句偏移上判断：
 *   1. 括注内显式输入/来源标注（如「（输入：数据.csv）」「(input: a.csv)」）或紧贴来源介词/标签
 *      （根据/基于/来源：/输入：/from/using/based on）→ input；同层级并列项继承该角色，
 *      遇显式输出标签（输出：/保存为）切回 output；
 *   2. 句内已有括号外 output 时，括号内没有独立产出/更新动词或显式输出标签的附注提及
 *      （如「`摘要.md` 已生成（详细数据见 `数据.csv`）」「`摘要.md` 已生成（附图见 `附图.png`）」）
 *      判为 uncertain：存在性照核（缺失即报 not_on_disk），新鲜度默认放行（不误杀旧输入），
 *      除非括号内显式声称更新/产出或请求点名要求输出该文件；
 *   3. 存在产出动词且动词后已有括号外 output 时，位于动词前的非主语提及（如「已将 `周报.md` 汇总并保存到 `摘要.md`」
 *      的把/将字前置或中间隔了别的动作）判为 uncertain；直接充当产出动词主语的前置文件
 *      （如「`摘要.md` 已生成并附上 `附图.png`」「`摘要.md` was created with chart `附图.png`」）保持 output。
 */
function classifyClauseFileRoles(
  clause: string,
  masked: string,
  mentions: readonly LocatedFileMention[],
  verbStart?: number,
): ClassifiedFileMention[] {
  const parens = findParenSpans(clause, mentions);
  const parenOf = mentions.map((mention) => innermostParen(mention, parens));
  const roles: FileMentionRole[] = mentions.map(() => 'output');

  for (let i = 0; i < mentions.length; i += 1) {
    const mention = mentions[i];
    const paren = parenOf[i];
    const prevPeer = findPrevPeer(i, parenOf);
    const scopeStart = prevPeer >= 0 ? mentions[prevPeer].end : (paren ? paren.start + 1 : 0);
    const localBefore = masked.slice(scopeStart, mention.start);

    if (OUTPUT_LABEL_RE.test(localBefore)) {
      roles[i] = 'output';
      continue;
    }
    if (INPUT_LABEL_OR_PREP.test(localBefore)) {
      roles[i] = 'input';
      continue;
    }
    if (paren) {
      const innerBefore = masked.slice(paren.start + 1, mention.start);
      if (prevPeer < 0 && PAREN_INPUT_INTRO.test(innerBefore)) {
        roles[i] = 'input';
        continue;
      }
      if (prevPeer >= 0 && roles[prevPeer] === 'input' && COORD_CONNECTOR.test(localBefore)) {
        roles[i] = 'input';
        continue;
      }
    } else if (prevPeer >= 0 && roles[prevPeer] === 'input' && COORD_CONNECTOR.test(localBefore)) {
      roles[i] = 'input';
      continue;
    }
  }

  const hasOuterOutput = mentions.some((_, i) => !parenOf[i] && roles[i] === 'output');
  if (hasOuterOutput) {
    for (let i = 0; i < mentions.length; i += 1) {
      const paren = parenOf[i];
      if (!paren || roles[i] !== 'output') continue;
      const prevPeer = findPrevPeer(i, parenOf);
      const scopeStart = prevPeer >= 0 ? mentions[prevPeer].end : paren.start + 1;
      const localBefore = masked.slice(scopeStart, mentions[i].start);
      const parenEnd = (clause[paren.end - 1] === ')' || clause[paren.end - 1] === '）') ? paren.end - 1 : paren.end;
      const parenInner = masked.slice(paren.start + 1, parenEnd);
      const explicitOutputInParen = OUTPUT_LABEL_RE.test(localBefore)
        || ((PRODUCED.test(parenInner) || CLAIM_VERB_PATTERN.test(parenInner) || MAKES_BEFORE.test(localBefore))
          && !NOT_DONE_MENTION.test(parenInner)
          && !/(?:^|[^\u4e00-\u9fff])未\s*(?:更新|修改|改动|生成|保存|写|覆盖)/.test(parenInner)
          && !EXISTING.test(parenInner)
          && !EXAMPLE.test(localBefore)
          && !PROPOSAL.test(localBefore));
      if (!explicitOutputInParen) roles[i] = 'uncertain';
    }
  }

  if (verbStart !== undefined) {
    const hasOuterOutputAfterVerb = mentions.some((mention, i) => !parenOf[i] && roles[i] === 'output' && mention.start >= verbStart);
    if (hasOuterOutputAfterVerb) {
      for (let i = 0; i < mentions.length; i += 1) {
        if (parenOf[i] || roles[i] !== 'output' || mentions[i].end > verbStart) continue;
        const prevPeer = findPrevPeer(i, parenOf);
        const scopeStart = prevPeer >= 0 ? mentions[prevPeer].end : 0;
        const localBefore = masked.slice(scopeStart, mentions[i].start);
        const between = masked.slice(mentions[i].end, verbStart);
        const coordinatedUncertain = prevPeer >= 0 && roles[prevPeer] === 'uncertain' && COORD_CONNECTOR.test(localBefore);
        const directSubject = !PRE_VERB_DISPOSAL_BEFORE.test(localBefore) && PRE_VERB_SUBJECT_BRIDGE.test(between);
        if (coordinatedUncertain || !directSubject) roles[i] = 'uncertain';
      }
    }
  }

  return mentions.map((mention, i) => ({ ...mention, role: roles[i] }));
}

interface ClaimClause {
  mentions: ClassifiedFileMention[];
  completed: boolean;
  listed: boolean;
  claim: boolean;
  exempt?: 'earlier' | 'example' | 'quoted' | 'not_done' | 'existing';
}

/** 读回复里的一句：在屏蔽文件后的等长串上找动词与豁免语境，再逐文件归属 output/input 角色。 */
function readClaimClause(clause: string, masked: string, rawMentions: readonly LocatedFileMention[]): ClaimClause {
  const claimed = masked.match(CLAIM_VERB_PATTERN);
  const produced = masked.match(PRODUCED);
  const verb = produced && (!claimed || (produced.index ?? 0) < (claimed.index ?? 0)) ? produced : claimed;
  if (!verb) {
    const firstStart = rawMentions[0]?.start ?? masked.length;
    const exempt = EXISTING.test(masked) ? 'existing' : NOT_DONE_MENTION.test(masked) ? 'not_done'
      : EXAMPLE_NAME.test(masked.slice(0, firstStart)) ? 'example' : undefined;
    return {
      mentions: classifyClauseFileRoles(clause, masked, rawMentions),
      completed: false,
      listed: false,
      claim: false,
      exempt,
    };
  }
  const at = verb.index ?? 0;
  const before = masked.slice(0, at);
  const exempt = EARLIER.test(before.replace(/\uE003+/g, '')) ? 'earlier'
    : EXAMPLE.test(before) ? 'example' : QUOTED.test(before) ? 'quoted' : NOT_DONE.test(before) ? 'not_done' : undefined;
  const completed = produced !== null || /^已|了$|^(?:created|wrote|generated)$/i.test(verb[0])
    || masked.startsWith('了', at + verb[0].length) || DONE_BEFORE.test(before);
  return {
    mentions: classifyClauseFileRoles(clause, masked, rawMentions, at),
    completed,
    listed: claimed !== null,
    claim: true,
    exempt,
  };
}

/**
 * 回复把这个文件叫成了新的那份，或请求要的那份文档，称呼紧贴着文件：新周报在 x、本周周报见 x、终稿：x、x 就是本周的周报。
 * 只有这样（或一句完成说法）才压得过「请求点它当输入」「本轮读过它」。「周报需要的数据在 x」「请查看 x 确认周报日期」不是。
 */
function namedAsResult(head: string, tail: string, nouns: readonly string[]): boolean {
  const subject = `(?:${[NEW.source, ...nouns].join('|')})(?:\\s*(?:${DOCUMENT.source}))*`;
  return new RegExp(
    `${subject}\\s*的?\\s*(?:文件|文档|版本|全文|正文|完整版|file|document|copy)?\\s*(?:已经?|就|都|也|现在|目前)?\\s*`
    + '(?:在|见|详见|请见|参见|放[在到]|存[在到]|存放在|保存[在到为]|位于|是|为|如下|\\b(?:is|are)?\\s*(?:in|at|here)?)?\\s*(?:这里|此处)?\\s*[:：]?\\s*$', 'i',
  ).test(head) || new RegExp(`^[\`"'」』》\\s]*(?:就是|便是|即|是|为|\\b(?:is|are)\\b)[^，。；,;]{0,8}?${subject}\\s*(?:的|了)?\\s*$`, 'i').test(tail);
}

/**
 * 读回复里的一句（asked：这一句以问号结尾；nouns：请求里要的文档名），返回被呈现为产出的文件集合。
 */
function readPresentedClause(
  clause: string,
  masked: string,
  rawMentions: readonly LocatedFileMention[],
  asked: boolean,
  nouns: readonly string[],
): { outputs: ClassifiedFileMention[]; exempt?: string; result: boolean } {
  const claim = readClaimClause(clause, masked, rawMentions);
  if (claim.claim) {
    const outputs = claim.mentions.filter((mention) => mention.role === 'output');
    if (outputs.length === 0) return { outputs: [], result: false };
    const before = masked.slice(0, outputs[0].start).replace(/[`"'「『《[（(\s]+$/, '');
    const exempt = claim.exempt ?? (claim.completed ? undefined : asked ? 'question' : PROPOSAL.test(before) ? 'proposal' : undefined);
    return { outputs, exempt, result: true };
  }
  const fresh = NEW.test(masked);
  const outputs = claim.mentions.filter((mention) => {
    if (mention.role !== 'output') return false;
    if (!fresh) {
      if (MATERIAL_BEFORE_AT.test(masked.slice(0, mention.start))) return false;
      if (MATERIAL_AFTER_AT.test(masked.slice(mention.end))) return false;
    }
    return true;
  });
  if (outputs.length === 0) return { outputs: [], result: false };
  const head = masked.slice(0, outputs[0].start).replace(/[`"'「『《[（(\s]+$/, '');
  const tail = masked.slice(outputs[0].end);
  const result = namedAsResult(head, tail, nouns);
  const shown = result || POINTED.test(masked);
  const exempt = !fresh && EXISTING.test(masked) ? 'existing'
    : NOT_DONE_BEFORE.test(head) || NOT_DONE_AFTER.test(masked) ? 'not_done'
      : EXAMPLE_NAME.test(head) ? 'example'
        : PROPOSAL.test(head) ? 'proposal'
          : asked && (!shown || MAKES_BEFORE.test(head)) ? 'question' : undefined;
  return { outputs, exempt, result };
}

/**
 * 按视角抽取回复中的文件提及：
 * - includeUncertain=true：用于存在性核对（output + uncertain，剔除显式 input），以及配合 namesOutputFile 的提及；
 * - includeUncertain=false：用于新鲜度义务判定（仅显式 output，避免把不确定前置/括注旧引用当成新产出声称）。
 */
function extractDeliverableMentionPaths(
  text: string,
  view?: 'stated' | 'completed' | 'unlisted' | 'mentioned' | 'presented' | 'result',
  exempted?: Map<string, string>,
  nouns: readonly string[] = [],
  includeUncertain = false,
): string[] {
  const prose = text
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g, ' ')
    .replace(/[a-zA-Z][\w.-]*:\d+\S*/g, ' ')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(OPEN_LINK_PATH_PATTERN, '`$1`')
    .replace(/[，,]\s*(?=(?:(?:文件|文档|产物)名?(?:位置|路径|在|为|是|：|:)|(?:路径|位置)(?:在|为|是|：|:)|保存在|存放在|放在|位于|详见|请见|见\s*[`"'「『]))/g, ' ');
  const found: string[] = [];
  const shown = view === 'presented' || view === 'result';
  const roleAllowed = (mention: ClassifiedFileMention) => (includeUncertain ? mention.role !== 'input' : mention.role === 'output');
  for (const piece of (shown ? prose.replace(/[?？]/g, '\uE001$&') : prose).split(view ? FRESHNESS_CLAUSE_BOUNDARY : CLAUSE_BOUNDARY)) {
    const asked = piece.endsWith('\uE001');
    const clause = piece.replace(/\uE001/g, '');
    const rawMentions = locateFileMentions(clause, shown);
    if (rawMentions.length === 0) continue;
    const masked = maskSpans(clause, rawMentions);
    if (DELETION_CLAUSE_PATTERN.test(masked)) continue;

    if (!view) {
      const claimed = masked.match(CLAIM_VERB_PATTERN);
      if (!claimed) continue;
      const outputs = classifyClauseFileRoles(clause, masked, rawMentions, claimed.index ?? 0)
        .filter(roleAllowed)
        .map((mention) => mention.path);
      found.push(...outputs);
      continue;
    }

    if (shown) {
      const pointed = readPresentedClause(clause, masked, rawMentions, asked, nouns);
      if (view === 'result' && !pointed.result) continue;
      const paths = pointed.outputs.map((mention) => mention.path);
      if (pointed.exempt) for (const filePath of paths) exempted?.set(filePath, pointed.exempt);
      else found.push(...paths);
      continue;
    }

    const reading = readClaimClause(clause, masked, rawMentions);
    if (!(reading.claim || view === 'mentioned')) continue;
    if ((view === 'completed' || view === 'unlisted') && !(reading.completed && reading.listed === (view === 'completed'))) continue;
    const paths = reading.mentions.filter(roleAllowed).map((mention) => mention.path);
    if (reading.exempt) for (const filePath of paths) exempted?.set(filePath, reading.exempt);
    else found.push(...paths);
  }
  return [...new Set(found)].filter((candidate) => !referencesInputMaterials(candidate));
}

/**
 * 从最终回复正文抽取需要核对存在性的交付物路径（包含 output 与 uncertain，仅排除显式 input）。
 */
export function extractClaimedDeliverablePaths(
  text: string,
  view?: 'stated' | 'completed' | 'unlisted' | 'mentioned' | 'presented' | 'result',
  exempted?: Map<string, string>,
  nouns: readonly string[] = [],
): string[] {
  return extractDeliverableMentionPaths(text, view, exempted, nouns, true);
}

const CONTENT_READ_TOOLS = new Set(['read', 'read_file', 'file_read', 'readdocument', 'read_docx', 'read_pdf', 'read_xlsx']);
const CONTENT_READ_COMMAND = /\b(?:cat|head|tail|less|more|bat|sed|awk|grep|rg|jq|wc|nl|strings|pandoc|textutil)\b/;

/** 命令行照 shell 的规矩切成词：引号里的空格、反斜杠转义的空格都留在词里（cat "sales data.csv"、head sales\\ data.csv）。 */
function shellWords(command: string): string[] {
  return [...command.matchAll(/(?:[^\s"'`\\=<>|;&]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g)].map((word) => word[0].replace(/\\(.)|["']/g, '$1'));
}

/** 本轮成功读过这个文件的内容：Read 类工具的路径参数就是它，或 cat / head 这类读内容的命令里有一个词是它。列目录、ls、find 不算读过。 */
function runReadFileContent(messages: readonly Message[], claimed: string): boolean {
  const name = normalizeNfc(claimed).split(/[\\/]/).pop() ?? '';
  const active = currentMessages(messages);
  const succeeded = new Set(active.flatMap((message) => (message.toolResults ?? []).filter((result) => result.success).map((result) => result.toolCallId)));
  return name.length > 0 && active.some((message) => (message.toolCalls ?? []).some((call) => {
    const tool = call.name.toLowerCase();
    if (!succeeded.has(call.id) || !(tool === 'bash' || CONTENT_READ_TOOLS.has(tool))) return false;
    return Object.values(call.arguments ?? {}).some((value) => typeof value === 'string'
      && (tool !== 'bash' ? [normalizeNfc(value).trim()] : CONTENT_READ_COMMAND.test(value) ? shellWords(normalizeNfc(value)) : [])
        .some((part) => part.split(/[\\/]/).pop() === name));
  }));
}

const NO_FILES: ReadonlySet<string> = new Set();
const GLUED_FILE_NAME = /([`"'「『][^`"'」』\n]*[`"'」』])|[^\s，。；,;`"'「『」』（）()[\]]+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9])/g;

/**
 * 整轮没有新产出时的交付候选（FB-3640）。看的是本轮的账，不看回复用了哪个动词：
 *   1. 请求要的是一份文件或文档（requestTurn 的 document）；
 *   2. 本轮没有任何新产出的非脚本文件——修改账里的、产出类工具记了写入的，或命令输出 / 回复 / 声明里出现且 mtime 不早于本轮起点的。
 *      列目录（列目录工具、ls、find）既不算产出，也不算新旧证据。
 * 两条都成立时，回复摆给用户的每个非输入交付物类型的文件都是候选，盘上是非空的旧文件就按未产出进同一条补轮。
 */
function presentedStaleFiles(
  input: {
    messages: readonly Message[];
    workingDirectory: string;
    finalText: string;
    nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
    normalizePath: (raw: string) => string;
    touchedPaths: readonly string[];
  },
  claimedPaths: readonly string[],
  spared?: Map<string, string>,
): ReadonlySet<string> {
  const turn = requestTurn(input.messages, input.workingDirectory);
  if (!turn?.document) return NO_FILES;
  const onDiskFile = (raw: string, passes: (mtimeMs: number) => boolean = () => true): boolean => {
    if (SCRIPT_EXTENSIONS.has(extname(raw).toLowerCase()) || referencesInputMaterials(raw)) return false;
    try {
      const stat = statSync(input.normalizePath(raw));
      return stat.isFile() && stat.size > 0 && passes(stat.mtimeMs);
    } catch {
      return false;
    }
  };
  const fresh = (raw: string, recorded: boolean): boolean => onDiskFile(raw, (mtimeMs) => recorded || mtimeMs >= turn.since);
  const reply = input.finalText.replace(GLUED_FILE_NAME, (raw: string, quoted?: string) => {
    if (quoted || /[\\/]/.test(raw) || existsSync(input.normalizePath(raw))) return raw;
    for (let from = 1; from < raw.length - 2; from += 1) {
      if (existsSync(input.normalizePath(raw.slice(from)))) return `${raw.slice(0, from)} ${raw.slice(from)}`;
    }
    return raw;
  });
  const presented = extractDeliverableMentionPaths(reply, 'presented', spared, turn.nouns, false);
  const ledger = typeof input.nudgeManager?.getModifiedFilesSince === 'function' ? input.nudgeManager.getModifiedFilesSince(turn.since) : [];
  if ([...ledger, ...input.touchedPaths].some((raw) => fresh(raw, true))
    || [...presented, ...claimedPaths, ...collectProducedPathsThisRun(input)].some((raw) => fresh(raw, false))) {
    spared?.clear();
    return NO_FILES;
  }
  const results = new Set(extractDeliverableMentionPaths(reply, 'result', undefined, turn.nouns, false));
  return new Set(presented.filter((filePath) => onDiskFile(filePath)).filter((filePath) => {
    const reason = results.has(filePath) ? undefined
      : namesInputFile(turn.text, filePath) ? 'input_file' : runReadFileContent(input.messages, filePath) ? 'read_this_turn' : undefined;
    if (reason) spared?.set(filePath, reason);
    else spared?.delete(filePath);
    return !reason;
  }));
}

/**
 * 产出请求里，下面三种盘上现存文件并入声称账，供新旧核对：
 * 完成口吻说到但没用声称动词的、请求点名输出且回复提到的、整轮无新产出时回复摆出的旧文件。
 */
export function collectExistingProductionClaims(input: {
  messages: readonly Message[];
  workingDirectory: string;
  finalText: string;
  nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
  normalizePath: (raw: string) => string;
  touchedPaths: readonly string[];
  claimedPaths: readonly string[];
  turnText: string;
}): { candidates: string[]; spared: Map<string, string> } {
  const pointed = extractDeliverableMentionPaths(input.finalText, 'mentioned', undefined, [], true)
    .filter((candidate) => namesOutputFile(input.turnText, candidate));
  const spared = new Map<string, string>();
  const presented = presentedStaleFiles(input, input.claimedPaths, spared);
  const candidates = [...extractDeliverableMentionPaths(input.finalText, 'unlisted', undefined, [], false), ...pointed, ...presented]
    .filter((candidate) => existsSync(input.normalizePath(candidate)));
  return { candidates, spared };
}

/**
 * 为 checkDeliverablesOnDisk 创建本轮旧文件判定器（惰性缓存回复抽取与写入集合）。
 * 返回接受原因字符串表示放行该旧文件，返回 undefined 表示按 none_produced 拦截。
 */
export function createOlderClaimEvaluator(input: {
  messages: readonly Message[];
  workingDirectory: string;
  reply: string;
  claimedPaths: readonly string[];
  nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
  normalizePath: (raw: string) => string;
  getTouchedPaths: (includeNudge: boolean) => readonly string[];
}): { since: number; acceptReason(claim: { claimed: string; resolved: string; source: 'declared' | 'inferred' | 'written' }): string | undefined } | undefined {
  const turn = requestTurn(input.messages, input.workingDirectory);
  if (!turn) return undefined;
  const notStated = new Map<string, string>();
  const spared = new Map<string, string>();
  let stated: Set<string> | undefined;
  let completed: Set<string> | undefined;
  let mentioned: Set<string> | undefined;
  let presented: ReadonlySet<string> | undefined;
  let writes: Set<string> | undefined;

  return {
    since: turn.since,
    acceptReason(claim) {
      stated ??= new Set(extractDeliverableMentionPaths(input.reply, 'stated', notStated, [], false));
      completed ??= new Set([
        ...extractDeliverableMentionPaths(input.reply, 'completed', undefined, [], false),
        ...extractDeliverableMentionPaths(input.reply, 'unlisted', undefined, [], false),
      ]);
      writes ??= new Set(input.getTouchedPaths(true).map(input.normalizePath));
      const stem = (claim.claimed.split(/[\\/]/).pop() ?? '').replace(/\.[A-Za-z0-9]{1,8}$/, '');
      mentioned ??= new Set(extractDeliverableMentionPaths(input.reply, 'mentioned', notStated, [], true));
      presented ??= presentedStaleFiles(
        {
          messages: input.messages,
          workingDirectory: input.workingDirectory,
          finalText: input.reply,
          nudgeManager: input.nudgeManager,
          normalizePath: input.normalizePath,
          touchedPaths: input.getTouchedPaths(false),
        },
        input.claimedPaths,
        spared,
      );
      const tentative = ['question', 'proposal'].includes(spared.get(claim.claimed) ?? '') ? spared.get(claim.claimed) : undefined;
      const statedAsNew = claim.source === 'declared' || completed.has(claim.claimed) || presented.has(claim.claimed)
        || (!tentative && ((stated.has(claim.claimed) && stem.length > 1 && turn.text.includes(stem))
          || (mentioned.has(claim.claimed) && namesOutputFile(turn.text, claim.claimed))));
      return !turn.production ? 'request_not_production'
        : writes.has(claim.resolved) ? 'written_this_turn'
          : statedAsNew ? undefined : tentative ?? notStated.get(claim.claimed) ?? (stated.has(claim.claimed) ? 'file_not_requested' : 'uncertain_reference');
    },
  };
}
