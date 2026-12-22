// ============================================================================
// Deliverable Freshness — 「旧文件冒充本轮新产出」要读的两处文字（FB-3640）
//
// 文件本轮写没写过，由 deliverableDiskCheck 看盘和本轮写入账来定。这里只回答两个读文字的问题：
// 这条请求是不是在要产出；回复里这一句是不是在说本轮产出了它。
//
// 三条规矩（此前几轮都栽在同一处：「后 / 别 / 会」这类单字出现在「节后 / 特别 / 例会」里，
// 一命中，核对就不声不响地关掉了）：
//   1. 默认核对。只有下面列出的写法能免核对，认不出的照常核对；多核对一次的代价是一轮补轮。
//   2. 免核对的词是多字整词，并且紧贴它管的那个动词，不在整段文字里找单字。
//      语法助词「已 / 的 / 别」只认紧贴动词的，并且要旁边另有整词作证（见各条注释）。
//   3. 单字只用在让核对更严的方向：「写 / 做」算产出动词，「已」开头算完成口吻。
// ============================================================================

import type { Message } from '../../../shared/contract';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';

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

/** 请求里的产出动词：既没被直接否定、也不是在指已有文件或发问的那些。有一个就是产出请求；别处的分析词、疑问词不参与。 */
function producingVerbs(text: string): RegExpMatchArray[] {
  return [...text.matchAll(PRODUCTION_VERB)].filter((verb) => {
    const before = text.slice(0, verb.index);
    const after = text.slice(verb.index + verb[0].length);
    return !NEGATED.test(before) && !DONE_OR_HOW_BEFORE.test(before) && !ASKED_AFTER.test(after)
      && !(after.startsWith('的') && (MADE_BEFORE.test(before) || WHERE_AFTER.test(after)))
      && !(NOUN_BEFORE.test(before) && !DISPOSAL_BEFORE.test(before) && NOUN.test(text.slice(verb.index)));
  });
}

/** 一个文件：引号里的，或不带引号、以扩展名结尾的一段。 */
const FILE = '(?:[`"\'「『][^`"\'」』\\n]*\\.[A-Za-z0-9]{1,8}[`"\'」』]|[^\\s，。；,;`"\'「『」』（）()\\[\\]]+\\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9]))';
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

/**
 * 要的是一份文件或文档：某个产出动词在自己那一小句里带着文档名或「一份」（生成本周周报、出一份销售总结、把周报更新一下）。
 * 「这份周报写得怎么样」「周报是谁写的」是在问已有的东西，「写个脚本，把周报里的数字加起来」要的是脚本，都不算。
 * blanked 是把文件名换成等长空白的请求：文件名里的「周报」不算点了文档名。
 */
function asksForDocument(text: string, blanked: string): boolean {
  const named = (part: string) => new RegExp(DOCUMENT.source, 'i').test(part) || DOCUMENT_COUNT.test(part);
  return producingVerbs(text).some((verb) => {
    const at = verb.index ?? 0;
    const clause = blanked.slice(at).split(/[，,。！？!?；;\n]/, 1)[0];
    if (!PROSE_COUNT.test(clause.slice(verb[0].length)) && named(clause)) return true;
    const lead = blanked.slice(0, at).split(/[，,。！？!?；;\n]/).pop() ?? '';
    const disposal = lead.search(/[把将]/);
    return disposal >= 0 ? named(lead.slice(disposal)) : named(lead) && REQUEST_MARK.test(lead);
  });
}

/**
 * 本轮起点和它是不是产出请求；起点之后才写的文件算新产出。
 * 后台唤醒消息是宿主注入的、晚于后台任务落盘，本轮从用户自己的最近一条请求算起。
 * document：要的是一份文件或文档；nouns：请求里出现的文档名（小写，英文去掉复数）。
 */
export function requestTurn(messages: readonly Message[]): { since: number; production: boolean; text: string; document: boolean; nouns: string[] } | undefined {
  const user = messages.findLast((message) => message.role === 'user' && !isBackgroundWakeMessage(message));
  const text = typeof user?.content === 'string' ? user.content.normalize('NFC') : '';
  const blanked = text.replace(new RegExp(FILE, 'g'), (name) => ' '.repeat(name.length));
  const nouns = [...new Set([...blanked.matchAll(DOCUMENT)].map((noun) => noun[0].toLowerCase().replace(/(?<=[a-z])s$/, '')))];
  return user && { since: user.timestamp, production: producingVerbs(text).length > 0, text, document: asksForDocument(text, blanked), nouns };
}

/**
 * 请求把这个文件名点成了产出去向：保存为 周报.md、文件名用 周报.md、生成一份 周报.md、save it as report.md、a new file at out/report.md。
 * 去向词紧贴文件名。这样的文件，回复只是指一下（新周报在 `周报.md`）也算在交付它。
 */
export function namesOutputFile(request: string, claimed: string): boolean {
  const name = (claimed.normalize('NFC').split(/[\\/]/).pop() ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return name.length > 0 && new RegExp(
    `(?:保存[为到成在]|另存为|存[为成到入]|命名为|取名为|文件名[为是用叫]?|名为|叫做?|导出[为到成]|输出[为到成]|写[入到进]|放[到在入]`
    + `|(?:生成|新建|创建|制作|起草|写|更新|做|产出|填充)\\s*(?:一?[个份张套]|新的?)?`
    + `|\\b(?:(?:sav(?:e|ed|ing)|writ(?:e|ten|ing)|export(?:ed|ing)?|output|stor(?:e|ed|ing))\\b[^.\\n，。；;]{0,40}?\\b(?:as|to|into)(?: an?| the)?(?: new| separate)?(?: file| document)?(?: at| named| called)?`
    + `|(?:new|output|resulting|target|separate) (?:file|document)(?: at| named| called)?|named?|call(?:ed)? it))`
    + `\\s*[:：]?\\s*[\`"'「『《]?\\s*(?:[^\\s，。；,;]*[\\\\/])?${name}(?![A-Za-z0-9])`, 'i',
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
 * 「已」后四个字内接产出动词（已导出为、已为你重新整理成）；「已将 / 已把」之后同一句里的产出动词（已将结果汇总成）；
 * 产出动词接「了 / 好 / 完」（写好、做完了）；已完成 / 已就绪 / 请查收；英文过去式和 is ready。
 */
const MADE = '生成|新建|创建|制作|起草|写|保存|存[为成到入放]|导出|输出|产出|填充|更新|整理|汇总|转换?[成为]|改[成为]|做|落盘|交付|放[到在入]';
const PRODUCED = new RegExp([
  `已经?[^，。；：:,.;\`"'「『]{0,4}?(?:${MADE})`,
  `(?<=已经?[将把][^，。；,;]{0,40})(?:${MADE})`,
  `(?:${MADE}|存|转换?|改)\\s*(?:好|完成?|完毕|出来?)?了`,
  `(?:${MADE}|转换?|改)(?:好|完)`,
  '已经?(?:完成|就绪|备好|准备好)|请(?:查收|查阅|过目|验收)',
  '\\b(?:created|wrote|written|generated|exported|saved|produced|updated|(?:is|are) (?:ready|done))\\b',
].join('|'), 'i');
/**
 * 紧贴文件名的来源词：根据 `数据.csv`、基于上周的 `周报.md`、from `data.csv`。这样的文件是输入，不是产出。
 * 只收介词和带「了」的动词；「分析 / 参考」也当名词用（已生成销售分析 `销售分析.md`），不收。
 */
const SOURCE_FILE = /(?:根据|基于|依据|按照|参照|来自|关于|针对|(?:读取|阅读|查看|打开|分析|参考|读)了|\b(?:from|using|based on))\s*(?:[^\s，。；,;`"'「『]{1,6}的)?\s*(?:the\s+)?(?:[`"'「『][^`"'」』\n]*[`"'」』]|\S+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9]))/gi;
/** 如实说没做成：还没写好、尚未生成、was not saved。整词紧贴动词，中间只容「把 / 能」这类虚词。 */
const NOT_DONE = /(?:没有|没能|没法|还没|尚未|还未|仍未|并未|未能|无法|不能|\b(?:not|never|didn['’]?t|couldn['’]?t|cannot|failed to|unable to))\s*(?:(?:把它|将其|能|再|被|yet|been|be)\s*)*$/i;
/** 没有动词、只是提到文件的一句里，紧贴文件名说它是原来就有的：旧的 `周报.md`、`周报.md` 已存在。 */
const EXISTING = /(?:旧的|旧版|旧文件|原来的|原有的|原先的|现有的|已有的|已存在的|上周的|上次的|之前的|\b(?:existing|old|previous))\s*[^\s，。；,;`"'「『]{0,4}\s*[`"'「『]|[`"'」』]\s*(?:已存在|已经存在|还在|仍在|already exists|still exists)/i;
/** 没有动词、只是提到文件的一句里，同一句有这些词就是在说没做成：尚未生成 `周报.md`、I failed to update it。 */
const NOT_DONE_MENTION = /没有|没能|没法|还没|尚未|还未|仍未|并未|未能|无法|不能|\b(?:not|never|didn['’]?t|couldn['’]?t|cannot|failed to|unable to)\b/i;
/** 没有动词的一句里举例怎么起名：例如可以导出为 `周报.md`。举例词、虚词、起名的词一路紧贴到文件名；「假设检验报告见 x」不算。 */
const EXAMPLE_NAME = /(?:例如|比如|譬如|如果|假如|假设|\be\.g\.|\bfor example)[\s,:：]*(?:(?:你|您|我们?|可以|也|就|把它|将其|you|can|could)\s*)*(?:保存|另存|存|导出|输出|命名|取名|叫|写|save|name|call|export)\s*(?:为|到|成|入|作|做|it|as|to|\s)*$/i;

interface ClaimClause {
  /** 这一句里算作产出的那一段：动词之后有文件时只取动词之后，来源文件不算。 */
  output: string;
  /** 完成口吻：已生成 / 生成了 / 已将…保存到 / 已导出为 / 写好 / created。 */
  completed: boolean;
  /** 这一句里有声称动词表里的动词；false 是只靠上面更宽的完成说法认出来的。 */
  listed: boolean;
  /** 这一句里有声称动词或完成口吻的产出说法；false 是只提到了文件。 */
  claim: boolean;
  /** 不是在说本轮产出：earlier 说的是以前，example 是举例或假设，quoted 是转述将来的输出，not_done 是如实说没做成，existing 是说原来就有。 */
  exempt?: 'earlier' | 'example' | 'quoted' | 'not_done' | 'existing';
}

/** 读回复里的一句（claimVerb 是声称动词表）。来源文件先去掉；没有声称动词、也没有完成口吻的产出说法时 claim 为 false。 */
export function readClaimClause(sentence: string, claimVerb: RegExp): ClaimClause {
  const clause = sentence.replace(SOURCE_FILE, ' ');
  const claimed = clause.match(claimVerb);
  const produced = clause.match(PRODUCED);
  const verb = produced && (!claimed || (produced.index ?? 0) < (claimed.index ?? 0)) ? produced : claimed;
  if (!verb) {
    const exempt = EXISTING.test(clause) ? 'existing' : NOT_DONE_MENTION.test(clause) ? 'not_done'
      : EXAMPLE_NAME.test(clause.split(/[`"'「『]/, 1)[0]) ? 'example' : undefined;
    return { output: clause, completed: false, listed: false, claim: false, exempt };
  }
  const at = verb.index ?? 0;
  const before = clause.slice(0, at);
  const exempt = EARLIER.test(before.replace(/[`"'「『][^`"'」』]*[`"'」』]/g, '')) ? 'earlier'
    : EXAMPLE.test(before) ? 'example' : QUOTED.test(before) ? 'quoted' : NOT_DONE.test(before) ? 'not_done' : undefined;
  const completed = produced !== null || /^已|了$|^(?:created|wrote|generated)$/i.test(verb[0])
    || clause.startsWith('了', at + verb[0].length) || DONE_BEFORE.test(before);
  // 有明确宾语时只核对动词后的输出；「周报.md 已生成」则保留主语。
  const after = clause.slice(at).split(/\s+(?:from|using|based on)\s+|[（(\s](?:(?:数据)?来源\s*[:：]|来自|基于)/i, 1)[0];
  return { output: /\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9])/.test(after) ? after : before + after, completed, listed: claimed !== null, claim: true, exempt };
}

/**
 * 请求把这个文件点成输入或要沿用：来源词、「上次的 / 已有的」紧贴文件名（根据 数据.csv、沿用上次的 周报.md、the data in x），
 * 或文件名后面紧跟「的格式 / 里的数据」。被点成产出去向的不算；只是提到、认不出是输入的也不算。
 */
export function namesInputFile(request: string, claimed: string): boolean {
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

/**
 * 以下三条只用在「要文件或文档、整轮却没有任何新产出」的读法里（见 deliverableDiskCheck 的 presentedStaleFiles）。
 * 那时回复摆出来的每个文件默认都算在交付，只有紧贴文件名说它是以前的 / 是材料，或这一句是打算、是问话、说没做成，才不算。
 * 来源词要贴着文件：「根据销售数据，新周报在 x」「基于销售数据的新周报在 x」里的 x 照样算。
 */
const MATERIAL_BEFORE = new RegExp(
  `(?:(?:参考|参照|对照|沿用|仿照|数据来源|来源|出自|取自|源文件|原文件|原始数据|\\b(?:source|reference))\\s*(?:是|为|于)?\\s*[:：]?\\s*(?:[^\\s，。；,;\`"'「『]{1,6}的)?`
  + `|(?:上次的|之前的|此前的|先前的|以前的|原来的|原有的|原先的|现有的|已有的|旧的|旧版|上周的|昨天的|\\b(?:previous|existing|old|original))\\s*[^\\s，。；,;\`"'「『.]{0,4})\\s*(?:the\\s+)?${FILE}`, 'gi',
);
const MATERIAL_AFTER = new RegExp(`${FILE}\\s*[里中]?\\s*(?:(?:是|为|还是|仍是)\\s*(?:上次|之前|上周|此前|以前|原来|原有|已有|现有|旧)的|已存在|已经存在|还在|仍在|\\b(?:already|still) exists)`, 'gi');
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
const NOT_DONE_AFTER = new RegExp(`${FILE}\\s*(?:${NOT_MADE})\\s*(?:被|能)?(?:生成|写|做|改|更新|修改|完成|开始|覆盖|保存|导出|动过)`, 'i');
/**
 * NEW 是说新东西的词（新的 / 最新 / 新周报 / 终稿）。同一句里有它，「上次的 / 参考」这类贴着文件的词不再让文件免查
 * （新周报请参考 x、新周报沿用了上次的 x），方向是更严。
 * POINTED 是把文件指给用户看（请打开 / 请查看、文件名后面的「了」）：只用来认出一句问话其实是在交付（请打开 x 看看可以吗？）。
 * 它不算把文件说成成品——「请查看 sales.csv，确认日期后我再生成」是在请用户核对输入。
 */
const NEW = /最新|全新|新版|新的|新生成|新建|成品|终稿|定稿|成稿|最终版|交付物|新(?=周报|日报|月报|季报|年报|报告|报表|纪要|方案|简报|提案|文档|文件|版本)|\b(?:new|latest|updated|final|finished|deliverable)\b/i;
const POINTED = /请(?:打开|查看|查收|查阅|过目|验收|参阅)|详见|\uE002\s*了|\b(?:here is|here's|please (?:see|open|find|check))\b/i;

/**
 * 回复把这个文件叫成了新的那份，或请求要的那份文档，称呼紧贴着文件：新周报在 x、本周周报见 x、终稿：x、x 就是本周的周报。
 * 只有这样（或一句完成说法）才压得过「请求点它当输入」「本轮读过它」。「周报需要的数据在 x」「请查看 x 确认周报日期」不是。
 * head / tail 是这一句里第一个文件之前、之后的文字；nouns 只来自 DOCUMENT 的匹配，可以直接拼进正则。
 */
function namedAsResult(head: string, tail: string, nouns: readonly string[]): boolean {
  const subject = `(?:${[NEW.source, ...nouns].join('|')})(?:\\s*(?:${DOCUMENT.source}))*`;
  return new RegExp(
    `${subject}\\s*的?\\s*(?:文件|文档|版本|全文|正文|完整版|file|document|copy)?\\s*(?:已经?|就|都|也|现在|目前)?\\s*`
    + '(?:在|见|详见|请见|参见|放[在到]|存[在到]|存放在|保存[在到为]|位于|是|为|如下|\\b(?:is|are)?\\s*(?:in|at|here)?)?\\s*(?:这里|此处)?\\s*[:：]?\\s*$', 'i',
  ).test(head) || new RegExp(`^[\`"'」』》\\s]*(?:就是|便是|即|是|为|\\b(?:is|are)\\b)[^，。；,;]{0,8}?${subject}\\s*(?:的|了)?\\s*$`, 'i').test(tail);
}

/**
 * 读回复里的一句（asked：这一句以问号结尾；nouns：请求里要的文档名）。
 * 有声称动词或完成说法的句子照 readClaimClause 读；其中没有完成口吻的，问话和打算不算在交付。只是提到文件的句子先去掉材料文件，
 * 再看是不是说原来就有、没做成、举例起名、打算或问话；问话里把文件叫成成品或指给用户看、又不是在问要不要写的（新周报在 x 可以吗？）不算问话。
 * result：这一句是完成说法，或把剩下的文件叫成了新的 / 请求要的那份（namedAsResult）。
 */
export function readPresentedClause(sentence: string, claimVerb: RegExp, asked: boolean, nouns: readonly string[]): { output: string; exempt?: string; result: boolean } {
  const claim = readClaimClause(sentence, claimVerb);
  const files = new RegExp(FILE, 'g');
  if (claim.claim) {
    // 没有完成口吻的「保存到 x」不一定是在交付：问话（要保存到 x 吗？）和打算（我会把周报写到 x）不是。
    const before = sentence.split(files, 1)[0].replace(/[`"'「『《[（(\s]+$/, '');
    const exempt = claim.exempt ?? (claim.completed ? undefined : asked ? 'question' : PROPOSAL.test(before) ? 'proposal' : undefined);
    return { output: claim.output, exempt, result: true };
  }
  const fresh = NEW.test(claim.output.replace(files, ' '));
  const output = fresh ? claim.output : claim.output.replace(MATERIAL_BEFORE, ' ').replace(MATERIAL_AFTER, ' ');
  const [first = '', after = ''] = output.split(files);
  const head = first.replace(/[`"'「『《[（(\s]+$/, '');
  const result = namedAsResult(head, after, nouns);
  const shown = result || POINTED.test(output.replace(files, '\uE002'));
  const exempt = !fresh && EXISTING.test(output) ? 'existing'
    : NOT_DONE_BEFORE.test(head) || NOT_DONE_AFTER.test(output) ? 'not_done'
      : EXAMPLE_NAME.test(head) ? 'example'
        : PROPOSAL.test(head) ? 'proposal'
          : asked && (!shown || MAKES_BEFORE.test(head)) ? 'question' : undefined;
  return { output, exempt, result };
}
