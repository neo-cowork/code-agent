// 请求里列出、只被读取的现有文件不算欠交的产物。要的是「只读」的正面证据加盘上事实，不看清单标题怎么写。
// 改动要求的说法列不完，所以任何一项说不准都按欠交处理：漏查会把做了一半的活报成完成。
import { basename } from 'node:path';
import { analyzeRequestedOutputs } from './requestedOutputParser';

const FILE_NAME_RE = /[^\s，,。；;：:！？（）()「」『』“”"'`、【】[\]<>|*]{1,160}?\.(?:md|markdown|txt|csv|json|html?|pdf|docx|xlsx|pptx|png|jpe?g|svg|gif|webp|mp4|mov|webm|zip)(?![A-Za-z0-9])/giu;
/** 几百字没有一处停顿的多半是粘进来的数据：读不出要求，匹配也会很慢，直接按说不准处理。 */
const UNBROKEN_RUN_RE = /[^\s，,。；;：:、！？]{300}/u;
const SENTENCE_SPLIT_RE = /[。！？；!?;\n]+|\.\s/u;
/** 一句里换了一件事说：逗号，或「并」「然后」「……后」。 */
const CLAUSE_SPLIT_RE = /[，,]|(?<!合)(?=并(?!列|排))|(?=同时|然后|顺便|\bthen\b)|(?<=[^最然以之今]后)(?![台续面端来期果])|(?=\band\s+(?:save|write|create|store|put|make|give|list|describe|record|explain|document|summar\w*|merge)\b)/iu;
// 「不要覆盖原页面」「不得新增数字」是保护说明，不是改动要求。同一句里转折出来的要求不归它管。
const NEGATOR = String.raw`(?:不要|不得|请勿|切勿|勿|无需|不用|不必|禁止|不能|不可|不许|不做|不进行|绝不|\bdon'?t\b|\bdo\s+not\b|\bnever\b|\bwithout\b)`;
const NEGATED_RE = new RegExp(String.raw`${NEGATOR}((?:(?!但|而|不过|却|请|然后|并|\b(?:but|instead|then|please|just|only)\b|${NEGATOR})[^，,。；;！？!?\n（）()])*)`, 'giu');
/** 「不要忘记改」「不能不改」「don't forget to」是要求；「不要漏掉……」「never skip」后面跟着改动才是。 */
const DEMAND_AFTER_NEGATION_RE = /^\s*(?:忘|不(?!小心|经意)|(?:forget|fail|neglect)\b)/iu;
const LEFT_OUT_RE = /^\s*(?:遗漏|漏|落下|(?:skip|miss|omit)\b)/iu;
const CHANGING_RE = /\b(?:updat|modify|chang|edit|rewrit|redo|restyl|redesign|add|remov|delet|replac|fix|convert|translat|insert|append)ing\b/iu;
const QUOTED_RE = /「[^「」\n]*」|『[^『』\n]*』|“[^“”\n]*”/gu;
// 「输出要求」「生成格式」是小节名。
const PRODUCE_RE = /(?:生成|制作|创建|新建|输出|导出|保存|另存|存[为成]|命名为|产出|交付|写(?=出|入|进|到|成|作|好|一|份|下|以|这|两|三|[：:])|文件名|目标文件|(?<!已)(?:下载|抓取)(?!的)|(?<=\s)-o(?=\s)|--output|\b(?:create|generate|produce|make|build|write|save|export|output|deliver|download|fetch)\b)(?!要求|结构|格式|说明|建议|规范)/iu;

const COUNT = String.raw`[一二两三四五六七八九十几\d]+\s*[个份]`;
const MANY = String.raw`(?:(?!一\s*[个份])${COUNT}|俩)`;
const PAGE_NOUN = '(?:页面|网页|文件|html)';
/** 明指手上那几页的说法；单说「页面」多半指要做的成品。 */
const DEFINITE_PAGES = String.raw`(?:它们|逐页|各页|每页|[两二三四五六七八九十几\d]+\s*页(?=都|各|分别|全)|(?:这些|那些|上述|以上|以下|下列|上面|下面|每个|每一个|各个|全部|所有|[这那]?${MANY})[^，,。；;必与从自]{0,8}?${PAGE_NOUN}|[这那]一?个${PAGE_NOUN}|(?:两边|两者|二者)(?=都|也|各|分别|全|要)|\b(?:them|both|these|(?:the|each|every|all)\s+(?:\w+\s+){0,2}(?:pages?|files))\b)`;
const DEFINITE_PAGES_RE = new RegExp(DEFINITE_PAGES, 'iu');
/** 另一份产出不是网页时，「给页面配上……」「页面都……」说的只能是手上那几页。 */
const BARE_PAGES = String.raw`(?:页面|网页)(?<=(?:把|将|给|让|对|为|替|帮|使)\s*(?:页面|网页))|(?:页面|网页)(?=都|也|全|各|分别|要|需)`;
/** 「- a.html（首页）」给文件标的页名，后面说「首页」就是说它。 */
const PAGE_LABEL_RE = /[\u4e00-\u9fff]{1,6}页(?!面|脚|眉|码)/gu;
/** 「生成两个文件」数的是新成品，不是手上的页面。 */
const NEW_COUNT_RE = new RegExp(String.raw`(?<!重新)(?:生成|制作|创建|新建|输出|导出|交付|另存|写)(?:了|出|为|成|哪)*\s*(?:(?:以下|下列|下面)的?\s*(?:${COUNT})?|(?<=[只仅][写生成]+\s*)这?${COUNT}|${COUNT})[^，,。；;]{0,8}?${PAGE_NOUN}`, 'giu');
/** 指着那几页说话时，只有读取、取材和保护算只读。 */
const READS_RE = /读|对比|比较|分析|出处|来源|提取|整理|汇总|合并|总结|归纳|整合|提炼|梳理|根据|基于|参考|(?:内容|內容|数据|信息|事实|原文|路径)(?!\s*(?:都|也|要|太|全|得|再))|为准|保留|保持(?=原|不|现)|原样|不动|分别是|分别为|有\s*[一二两三四五六七八九十\d]+\s*个|\b(?:read|summar\w*|merg\w*|combin\w*|from|source|keep|unchanged)\b/iu;
/** 请求在归纳材料；「汇总改了什么」归纳的是改动，不算。 */
const CONDENSE_RE = /(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理)(?![^，,。；;]{0,6}(?:改|变更|变化|调整))|\b(?:summar\w*|merg\w*|combin\w*|consolidat\w*|compil\w*)\b(?![^.;]{0,20}\bchang)/iu;
/** 从什么里取材：后面隔着指示词、数量词紧跟那几页，或者独自作清单的引言。 */
const TAKES_NAME_FROM = String.raw`(?:读取?|阅读|查看|浏览|看(?:完|过|看|一下|一遍)?|分析|对比|比较|研究|提取|引用|根据|基于|依据|参考|参照|按照?|照着?|结合|使用|利用|用|从|来自|取自|出自|源自|摘自|来源|资料|素材|材料|源文件|\b(?:read|review|look(?:ing)?\s+at|study|analy[sz]e|compare|using|use|based\s+on|from|refer\s+to|sources?|inputs?)\b)`;
const TAKES_NAME_FROM_RE = new RegExp(TAKES_NAME_FROM, 'giu');
const TAKES_FROM = String.raw`(?:${TAKES_NAME_FROM}|[与和跟同](?=[^，,。；;]{0,400}(?:一致|相符|吻合))|以(?=[^，,。；;]{0,400}为(?:准|依据|基础)))`;
/** 把那几页交出去处理的说法。 */
const HANDS_OVER = String.raw`(?:把|将|给|让|对|为|替|帮|使|\b(?:make|give|turn|put|let|have)\b)`;
const FILE_EXT = '(?:html?|pdf|docx|pptx|xlsx|png|jpe?g|svg|mp4|mov|webm|zip|md|txt|csv|json)';
/** 引出词和那几页之间能夹的东西，一次吃一样：空白和开括号、虚词、一个文件名。 */
const FILLER_STEP_RE = new RegExp(String.raw`[\s：:（(「“"\x60]+|(?:\b\w+\s+pages?\b|以下|下列|下面|上面|上述|这|那|该|的|里|中|下|了|[就都]?是|工作区|工作目录|目录|页面|网页|文件|内容|数据|HTML|${COUNT}|\b(?:the|these|this|data|contents?|numbers|in|of|from|all|both|following)\b)(?!\.${FILE_EXT})|([^\s，,、。；;：:]{1,160}?\.${FILE_EXT})`, 'iuy');
const NAME_JOINT_RE = /(\s*)([、,，和与及]|\band\b)?\s*/iuy;
/** 够装下三十来个文件名；有上限才能保证每个引出词只看固定长的一段。 */
const MAX_FILLER_STEPS = 64;
/** 「合并成 X」「汇总出一份周报 X」「放到 X」：紧跟着的文件名是成品。 */
const CONDENSED_INTO_RE = /(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理)(?:出|成|为|到|进)(?!的|了|过)[^，,。；;、：:]{0,10}$|(?:放|存|并)(?:到|在|进|入)\s*$|(?:名为|叫做?)\s*$|\b(?:into|as|named|called)\s*$|\b(?:summar\w*|merg\w*|combin\w*|compil\w*)\b[^.;]{0,60}\bin\s*$/iu;
const CHANGE_RE = /(?:改(?![善进])|重做|重写|重新(?:生成|做|写|排|设计)|更新|换(?:成|为|掉|个|一)|替换|加(?:上|个|一|入|到)|添加|添上|增加|插入|追加|删|去掉|移除|补(?:充|全|齐|上)|填|翻译|润色|美化|调整|优化|统一|修复|修正|修订|订正|编辑|覆盖(?=掉|原|这|那|它们|上述|两|现有)|设(?:为|成|置)|变(?:成|为)|(?:整理|整合|梳理|合并|统一|归纳)(?:成|为)[^，,。；;]{0,8}?(?:色|风格|样式|主题|版式|布局|排版))(?!的|了|过|\s*\d)|\b(?:update|modify|change|edit|rewrite|redo|restyle|redesign|add|remove|delete|replace|fix|convert|translate|overwrite|regenerate|apply|insert|append)\b/iu;
const PAGES_RE = /页面|网页|\b(?:pages?|files)\b/iu;
/** 「请全部重做」「都改成深色」没带宾语，说的是整份清单。 */
const BULK_CHANGE_RE = new RegExp(String.raw`(?:全部|都|分别|逐个|逐一|统一|一起|直接)\s*(?:重新\s*)?(?:${CHANGE_RE.source})`, 'iu');
/** 「再生成一遍」「generate it again」不管宾语是谁，都当作手上的文件要重做。 */
const REDO_RE = /重新\s*(?:生成|做|写|排|设计|输出|导出|制作|创建|产出|出)|重生成|重做|再(?:生成|做|写|输出|导出|制作)一(?:遍|次)|\b(?:re-?generate|re-?create|re-?build|redo)\b|\b(?:generate|create|build|write|make|produce|export|save|output)\b[^.;!?。；\n]{0,30}?\bagain\b/iu;
/** 「结尾可加一条观察」说的是成品版式，不是改手上的页面。 */
const REPORT_LAYOUT_RE = /(^\s*(?:[-*•]\s*)?|[，,；;：:]\s*)(?:可以?|再|在)*(?:结尾|开头|末尾|文末|文首|最后(?=加一[节段条句]))[^，,。；;]*/gu;
/** 清单条目、出处行、单独一行文件名本身只是在列东西。 */
const BULLET_RE = /^\s*(?:[-*•]|\d+[.)、）]|（\d+）|【)/u;
const LISTING_LINE_RE = new RegExp(String.raw`${BULLET_RE.source}|^\s*\S+\.[A-Za-z]{2,4}\s*$`, 'u');
/** 「- a.html：做成响应式布局」「- a.html：生成首页」：条目在说要把这一页做成什么。「做成 12 单」「实现营收 300 万」「制作流程」只是内容。 */
const ITEM_DEMAND_RE = new RegExp(String.raw`(?:^|[：:—–-])\s*(?:请|需?要|再|先)?\s*(?:${CHANGE_RE.source}|必须|务必|应该|应当`
  + String.raw`|(?:生成|制作|创建|新建|编写|撰写|设计|开发|实现|搭建)(?!了|过|的|中|后|[^，,。；;\d]{0,3}\d|[^，,。；;]{0,4}(?:要求|结构|格式|说明|建议|规范|流程|进度|时间|日期|方案|稿|记录|情况|费用|成本|周期|团队|部门|小组|人员|文档|思路)|\s*$)`
  + String.raw`|(?:做|写|建|画)(?:(?:成|为|一[个张页份版](?!月|星期|季度))(?!的|了|过|\s*\d)|(?!了|过|的)[^，,。；;]{0,8}页面?\s*$)`
  + String.raw`|(?:it\s+)?(?:should|must|needs?\s+to)\b`
  + String.raw`|(?:please\s+)?(?:make|build|create|generate|produce|write|implement|design|develop|turn|convert)\s+(?:(?:it|this|them|the|an?)\b|(?:[a-z-]+\s+){0,3}(?:page|site|website)\b))`, 'iu');
/** 清单的引言只在交代手上有什么时不算要求；带这些词就还要看。 */
const REQUEST_WORD_RE = /请|需|要|应|让|把|给|为|对|向|支持|\b(?:please|should|must|need)/iu;

/** 「每个页面一节」说的是成品怎么排。 */
const REPORT_SECTION_RE = /(?:每个|每一个|各个)[^，,。；;]{0,6}(?:页面|网页|文件)(?:各|分别|单独|对应|占|成|为|一|个|\s)*(?:小?节|段|章|板块|部分|卡片|栏)\s*$/u;
/** 「把那几页……」后面接这些才是取材：归纳、对比，或装进另一份新东西。 */
const READ_PREDICATE_RE = new RegExp(String.raw`读|提取|分析|对比|比较|(?:整理|梳理)(?!一遍|好|整齐|干净)|汇总|合并|总结|归纳|整合|提炼|概括|(?:进|入|到|成|为)\s*(?:一\s*[份篇张]|同一|这份)(?![^，,。；;]{0,10}(?:风格|样式|主题|版式|布局|色|(?<!汇总|合并|综合|整合|精简)版\s*$))|原样|不动|不变|\b(?:read|summar\w*|merg\w*|combin\w*|compil\w*)\b|\bin(?:to)?\s+(?:(?:an?|one|the)\s+(?:\w+\s+){0,3}(?:report|summary|document|file|page|deck|table|overview|list)\b|\S+\.\w+)`, 'iu');

/** 「三个文件都很小」「每个页面结构很简单」只是介绍手上的材料。 */
const PLAIN_DESCRIPTION_RE = /(?:页面|网页|文件)(?:的?(?:结构|内容|正文|篇幅))?\s*都?(?:很|比较|非常)(?:小|短|简单|简短)(?:（[^（）]*）?)?\s*$/u;
/** 「基于这两个页面做英文版」要的是页面的另一版。 */
const NEW_VERSION_RE = /(?:做|出|弄|生成|制作)(?![^，,。；;]{0,8}一份)[^，,。；;]{0,8}?(?<!汇总|合并|综合|整合|精简)版本?\s*$/u;

/** 清单的引言说底下是材料：「数据来源：」「需要读取的页面：」。 */
const MATERIAL_WORD_RE = /读|来源|源文件|资料|素材|材料|参考|原文|根据|基于|\b(?:sources?|inputs?|read|based\s+on)\b/iu;
const ENDS_WITH_COLON_RE = /[：:]\s*$/u;
/** 「目录下有两个页面」只在交代手上有什么。 */
const STATES_EXISTING_RE = /(?:目录|工作区|文件夹|手上|手头|现|已)[^，,。；;]{0,6}有|\b(?:folder|directory|workspace)\b[^.;]{0,20}\b(?:has|have|contains?)\b/iu;
/** 归纳、对比这些页面，页面就是材料。 */
const DIGEST = String.raw`(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理|对比|比较|分析|摘要|综述|要点|\b(?:summar\w*|merg\w*|combin\w*|compar\w*|overview|digest)\b)`;
const DIGEST_RE = new RegExp(DIGEST, 'iu');
const DIGEST_OF_PAGES_RE = new RegExp(String.raw`${PAGE_NOUN}(?:的|里|中|内容|数据)*[^，,。；;]{0,4}?${DIGEST}`, 'iu');
const MAKE = String.raw`(?:生成|制作|创建|新建|输出|导出|交付|下载|产出|提供|写|做|建|搭|设计|开发|实现|完成|画|补|(?<![列找指看提取得导])出)`;
/** 点明要做出一组东西：「生成以下两个页面」「做两个网页」「create two pages」。后面列的就是它们。 */
const ANNOUNCES_SET_RE = new RegExp(String.raw`(?<!重新)${MAKE}(?:了|出|好|一下)*\s*(?:以下|下列|下面|这(?=些|[两几]|${COUNT})|(?=${MANY}))[^，,。；;]{0,12}?${PAGE_NOUN}|[成为]\s*(?=${MANY})[^，,。；;]{0,12}?${PAGE_NOUN}|${MAKE}[^，,。；;]{0,4}新版[^，,。；;]{0,4}?${PAGE_NOUN}|${MAKE}[^，,。；;]{0,10}如下|\b(?:create|generate|produce|make|build|write|design|develop|implement|provide|export|output|deliver|download)\s+(?:(?:the|these|following|two|three|four|five|\d+)\s+)+(?:\w+\s+){0,2}(?:pages?|files)\b`, 'iu');
/** 「参考这两个页面，生成：」「……，然后生成。」：动词没带宾语，后面列的就是。没有冒号时只认单独的「生成」这类词，「放后台去做」「汇总后输出」不算。 */
const MAKES_WHAT_FOLLOWS_RE = new RegExp(String.raw`${MAKE}(?:了|出|为|成)*\s*[：:]\s*$|(?:^|[，,])\s*(?:请|再|并|然后|接着|最后|直接)*(?:生成|制作|创建|新建|设计|开发|实现|搭建)[.\s]*$`, 'iu');
/** 没报数也没说「以下」，但要的就是页面或成品：「做个小网站」「需要首页和关于页」「产物清单」。 */
const WANTS_PAGES_RE = new RegExp(String.raw`(?:${MAKE}|要有|需要|想要)[^，,。；;]{0,8}(?:网站|站点|页|${PAGE_NOUN})|产物|成果|成品|\b(?:deliverables?|outputs?)\b|\b(?:need|want|create|make|build|implement|design)\b[^.;]{0,40}\b(?:pages?|website|site)\b`, 'iu');
/** 「已保存到工作区」「已生成以下页面」说的是做完的事，不是要求。 */
const ALREADY_DONE_RE = /已经?(?:保存|另存|存|写|生成|制作|创建|输出|导出|产出|交付|下载|抓取)/gu;
/** 整行只有一个文件名，后面顶多带一句括号说明：「- 周报.md（Markdown）。」 */
const NAME_ONLY_LINE_RE = new RegExp(String.raw`^\s*(?:(?:${BULLET_RE.source})\s*)?(${FILE_NAME_RE.source})\s*(?:（[^（）]{0,80}）|\([^()]{0,80}\))?[。.：:\s]*$`, 'iu');
/** 句尾说了存到哪、还没写文件名：「保存到工作区根目录：」「save it to:」。「已保存到」说的是手上的文件。 */
const SAVES_BELOW_RE = /(?<!已|已经|保|另)(?:保存|另存|存|写|输出|导出|交付|放)(?:文件)?(?:到|为|至|在|成|入|进|于)[^，,。；;]{0,30}$|(?:输出|目标|保存|交付)(?:的?(?:文件|路径|位置|地址|名称?))+[^，,。；;]{0,6}$|\b(?:save|write|export|output)\b[^.;]{0,40}\b(?:to|as|in|at|under)\b[^.;]{0,30}$/iu;
/** 「先逐个读取」没带宾语，读的是上面那份清单。 */
const READS_EACH_RE = /(?:逐个|逐一|依次|全部|都|先)\s*(?:读取?|阅读|看)(?:完|过|一遍|一下)*\s*$/u;

/** 判断一个文件名归哪个动词管时往回看多远；整句回看在长清单上是平方级。 */
const LOOK_BACK_CHARS = 400;

/** 从 start 起一样一样吃掉填充词，返回每个停顿处。每个位置只有一种吃法，不回头重试。 */
function fillerStops(text: string, start: number): number[] {
  const stops = [start];
  let at = start;
  for (let step = 0; step < MAX_FILLER_STEPS; step += 1) {
    FILLER_STEP_RE.lastIndex = at;
    const eaten = FILLER_STEP_RE.exec(text);
    if (!eaten) break;
    at = FILLER_STEP_RE.lastIndex;
    stops.push(at);
    if (!eaten[1]) continue;
    // 文件名后面的空白和「、」「和」跟着文件名算一步。
    NAME_JOINT_RE.lastIndex = at;
    const joint = NAME_JOINT_RE.exec(text);
    if (!joint?.[0]) continue;
    stops.push(at + joint[1].length);
    at = NAME_JOINT_RE.lastIndex;
    stops.push(at);
  }
  return stops;
}

/** 找「引出词 + 填充词 + 那几页」，返回起止位置；填充词尽量往后吃。 */
function findPointing(text: string, cue: string, pages: string, from = 0): { start: number; end: number } | undefined {
  const cueRe = new RegExp(cue, 'giu');
  const pagesRe = new RegExp(pages, 'iuy');
  cueRe.lastIndex = from;
  for (let found = cueRe.exec(text); found; found = cueRe.exec(text)) {
    for (const stop of fillerStops(text, cueRe.lastIndex).reverse()) {
      pagesRe.lastIndex = stop;
      if (pagesRe.test(text)) return { start: found.index, end: pagesRe.lastIndex };
    }
    cueRe.lastIndex = found.index + 1;
  }
  return undefined;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 去掉保护说明；双重否定去掉的只是否定词，后面的要求留下。「不要遗漏或改动数字」里两样都不许做，不算要求。 */
const withoutProtections = (text: string) => text.replace(NEGATED_RE, (_all, rest: string) => {
  const [leftOut] = LEFT_OUT_RE.test(rest) ? rest.split(/或|、|\bor\b/iu) : [''];
  return DEMAND_AFTER_NEGATION_RE.test(rest) || CHANGE_RE.test(leftOut) || CHANGING_RE.test(leftOut) ? rest : ' ';
});

const withoutNames = (text: string) => text.replace(FILE_NAME_RE, ' ').replace(/\s{2,}/gu, ' ');

const QUOTED_NAME = String.raw`(?:\*\*|(?:\*\*)?[「『“《"'\x60])[ \t]*(${FILE_NAME_RE.source})[ \t]*(?:\*\*|[」』”》"'\x60](?:\*\*)?)`;
const QUOTED_NAMES_RE = new RegExp(String.raw`${QUOTED_NAME}([ \t]*(?:(?:以及|[、，,/／和与及]|\band\b)[ \t]*)?(?=${QUOTED_NAME}))?`, 'giu');
/** 文件名外面的引号、加粗不改变意思：「a.html」「b.html」读作 a.html、b.html。 */
const unquoteNames = (text: string) => text.replace(QUOTED_NAMES_RE, (_all, name: string, joint?: string) => ` ${name}${joint === undefined ? ' ' : '、'}`);

/** 并列文件名之间、括号里头的逗号不是换了一件事说。 */
const splitClauses = (sentence: string) => sentence
  .replace(/（[^）]*）?|\([^)]*\)?/gu, (note) => note.replace(/[，,]/gu, ' '))
  .replace(new RegExp(String.raw`(${FILE_NAME_RE.source})\s*[，,]\s*(?=(?:and\s+|和)?${FILE_NAME_RE.source})`, 'giu'), '$1、')
  .split(CLAUSE_SPLIT_RE);

/** 名字前面紧挨着这些字才算从这里开始：「保存为周报.md」点的是 周报.md，「销售周报.md」「new-a.html」点的不是。 */
const NAME_STARTS_AFTER_RE = /(?:^|[\\/]|[成为到入进出在是叫名取读看遍下从由把将和与及对按以给开据于考照用写做份个件])$/u;
/** 写了目录的名字要连目录逐级对上：new/site/a.html 不是 old/site/a.html。请求里最前一级可能粘着「保存为」；只有文件名的一方不比目录。 */
const sameFolder = (prefix: string, file: string) => {
  const asked = prefix.replace(/\\/g, '/').split('/').slice(0, -1).filter((part, index) => index === 0 || part !== '.');
  const actual = file.normalize('NFC').replace(/\\/g, '/').split('/').slice(0, -1);
  if (actual.length === 0) return true;
  return asked.reverse().every((part, index) => {
    const folder = actual.at(-1 - index);
    if (index < asked.length - 1) return part === folder;
    return /^$|(?:^|[^\w.])[.~]+$/u.test(part) || (folder !== undefined && part.endsWith(folder) && NAME_STARTS_AFTER_RE.test(part.slice(0, part.length - folder.length)));
  });
};
const namesExactly = (token: string, file: string) => {
  const [whole, name] = [token.normalize('NFC'), basename(file).normalize('NFC')];
  const prefix = whole.slice(0, whole.length - name.length);
  return whole.endsWith(name) && NAME_STARTS_AFTER_RE.test(prefix) && sameFolder(prefix, file);
};

type ClauseUse = 'reads' | 'touches' | 'elsewhere';

/** 半句话对手上那几页是只读，还是另有要求。「把 / 给 / 让 + 页面」看后面接什么，其余看有没有取材的话。 */
function clauseUse(clause: string, names: RegExp, isListingLine = false): ClauseUse {
  // 清单条目里单列的文件名只是在列东西；条目里说「这两个页面」「给 a.html……」「a.html 都要……」才是在提要求。
  const listsOnly = isListingLine && !findPointing(clause, '把|将|给|让|替|帮|使', names.source)
    && !new RegExp(String.raw`(?:${names.source})[\s：:—-]*(?:都|也|全)?(?:需要|要(?![点闻素义求])|应该|应当|必须|务必|请)`, 'iu').test(clause);
  const pages = listsOnly ? DEFINITE_PAGES : String.raw`(?:(?:${names.source})(?:\s*(?:[、和与及]|\band\b)\s*)?)+|${DEFINITE_PAGES}`;
  const points = (text: string) => new RegExp(pages, 'iu').test(text);
  if (!points(clause) || REPORT_SECTION_RE.test(clause)) return 'elsewhere';
  const makesNamedOutput = PRODUCE_RE.test(clause) && (clause.match(FILE_NAME_RE) ?? []).some((name) => !names.test(name));
  const acted = findPointing(clause, HANDS_OVER, pages);
  if (acted) return READ_PREDICATE_RE.test(clause.slice(acted.end)) || makesNamedOutput ? 'reads' : 'touches';
  let rest = '';
  let copied = 0;
  for (let hit = findPointing(clause, TAKES_FROM, pages); hit; hit = findPointing(clause, TAKES_FROM, pages, copied)) {
    rest += `${clause.slice(copied, hit.start)} ， `;
    copied = hit.end;
  }
  rest += clause.slice(copied);
  if (!points(rest)) return 'reads';
  return READS_RE.test(withoutNames(rest)) || makesNamedOutput || PLAIN_DESCRIPTION_RE.test(rest) ? 'elsewhere' : 'touches';
}

/** 这句话可能要改动或新建清单里的文件。 */
function touchesListedFiles(sentence: string, line: { listing: boolean; introducesList: boolean }, names: RegExp): boolean {
  const wording = withoutNames(sentence);
  if (BULK_CHANGE_RE.test(wording) || REDO_RE.test(wording)) return true;
  const rest = sentence.replace(NEW_COUNT_RE, ' ').replace(/(?:输出|生成的|交付的)文件/gu, ' ');
  const pointsAtThem = names.test(rest) || DEFINITE_PAGES_RE.test(rest);
  if (CHANGE_RE.test(withoutNames(rest.replace(REPORT_LAYOUT_RE, '$1'))) && (pointsAtThem || PAGES_RE.test(rest))) return true;
  return splitClauses(rest).some((clause) => (!line.introducesList && clauseUse(clause, names, line.listing) === 'touches')
    || (pointsAtThem && NEW_VERSION_RE.test(clause)));
}

/** 条目点了页名，冒号后面或缩进的下一行说要把它做成什么。「1. 读取 a.html，写成周报」是步骤，不算。 */
function itemsAskForPages(lines: readonly string[], names: RegExp): boolean {
  const head = new RegExp(String.raw`^([^：:，,。；;]{0,20}?)(?:${names.source})(?:\s*（[^）]{0,40}）)?\s*(?:[：:]|[—–-]+|$)`, 'iu');
  let itemIndent = -1;
  return lines.some((line) => {
    const indent = line.length - line.trimStart().length;
    const text = line.replace(BULLET_RE, '').trim();
    const found = LISTING_LINE_RE.test(line) ? head.exec(text) : null;
    if (found && !READS_RE.test(found[1])) itemIndent = indent;
    else if (indent <= itemIndent) itemIndent = -1;
    return itemIndent >= 0 && text.slice(found?.[0].length ?? 0).split(SENTENCE_SPLIT_RE).flatMap(splitClauses)
      .some((clause) => ITEM_DEMAND_RE.test(clause) && !clause.match(FILE_NAME_RE));
  });
}

/** 这句话只在交代材料：「素材如下」「目录下有两个页面」「把以下页面合并」「以下页面的对比」。 */
function introducesMaterial(sentence: string, names: RegExp): boolean {
  const clauses = splitClauses(sentence);
  const last = clauses.filter((clause) => clause.trim()).pop() ?? '';
  return STATES_EXISTING_RE.test(sentence) || findPointing(sentence, TAKES_FROM, DEFINITE_PAGES) !== undefined
    || (!PRODUCE_RE.test(last) && (MATERIAL_WORD_RE.test(last) || DIGEST_RE.test(last)))
    || clauses.some((clause) => clauseUse(clause, names) === 'reads' || (DIGEST_RE.test(clause) && DEFINITE_PAGES_RE.test(clause)));
}

/** 这句话要求产出、名字列在后面。产出动词和解析器用同一个判断，用什么标点收尾都不影响。 */
function opensProduceList(text: string, names: RegExp): boolean {
  const sentence = text.replace(ALREADY_DONE_RE, ' ');
  if (MAKES_WHAT_FOLLOWS_RE.test(sentence)) return true;
  if (splitClauses(sentence).some((clause) => ANNOUNCES_SET_RE.test(clause) && !DIGEST_OF_PAGES_RE.test(clause) && !clause.match(FILE_NAME_RE))) return true;
  return !sentence.match(FILE_NAME_RE) && !introducesMaterial(sentence, names)
    && (PRODUCE_RE.test(sentence) || WANTS_PAGES_RE.test(sentence) || analyzeRequestedOutputs(sentence).hasNewOutputObligation);
}

/** 「……合并成周报，保存到工作区根目录：」换行才写路径：紧跟着列的全是新文件时，列的就是产出；列了手上的页面就不按这条算。 */
function savedOnNextLines(lines: readonly string[], index: number, pages: RegExp): string[] {
  const last = lines[index].split(SENTENCE_SPLIT_RE).flatMap(splitClauses).filter((clause) => clause.trim()).pop() ?? '';
  if (!SAVES_BELOW_RE.test(last) || last.match(FILE_NAME_RE)) return [];
  const names: string[] = [];
  let bulleted: boolean | undefined;
  for (let next = index + 1; next < lines.length; next += 1) {
    const line = lines[next];
    if (!line.trim()) continue;
    // 路径单独一行、下面另起一份带符号的清单：清单是别的内容，不接着算。
    bulleted ??= BULLET_RE.test(line);
    const name = BULLET_RE.test(line) === bulleted ? NAME_ONLY_LINE_RE.exec(line)?.[1] : undefined;
    if (!name) break;
    if (pages.test(name)) return [];
    names.push(name);
  }
  return names;
}

/** 名字前面那几句话里，离得最近、说得准的一句决定这串名字是不是要产出的；都说不准返回 undefined。 */
function listedForOutput(leadIn: readonly string[], pages: RegExp): boolean | undefined {
  for (let back = leadIn.length - 1; back >= 0; back -= 1) {
    const adjacent = back === leadIn.length - 1;
    if (opensProduceList(leadIn[back], pages) && (adjacent || ANNOUNCES_SET_RE.test(leadIn[back]) || MAKES_WHAT_FOLLOWS_RE.test(leadIn[back]))) return true;
    if (introducesMaterial(leadIn[back], pages)) return false;
  }
  return undefined;
}

/** 请求里写在产出动词后面、或列在「生成这些」后面的文件名。 */
function namedOutputs(lines: readonly string[], pages: RegExp): { names: string[]; fromProduceList: boolean } {
  const names: string[] = [];
  let fromProduceList = false;
  let underProduceHeading = false;
  // 引言不以冒号收尾时，只管紧跟着列出来的名字；条目间的说明不打断清单，另起材料才算结束。
  let inProduceList = false;
  let leadIn: string[] = [];
  let afterItem = false;
  for (const [index, line] of lines.entries()) {
    names.push(...savedOnNextLines(lines, index, pages));
    const isItem = LISTING_LINE_RE.test(line);
    const isNote: boolean = afterItem && /^\s/u.test(line);
    for (const sentence of line.split(SENTENCE_SPLIT_RE)) {
      const found = [...sentence.matchAll(FILE_NAME_RE)];
      const announces = ANNOUNCES_SET_RE.test(sentence);
      if (found.length === 0) {
        if (/\p{L}/u.test(sentence) && (announces || !(isNote || BULLET_RE.test(line)))) leadIn.push(sentence);
        continue;
      }
      const wording = withoutNames(sentence);
      inProduceList = (isItem || !(READS_RE.test(wording) || MATERIAL_WORD_RE.test(wording))) && (listedForOutput(leadIn, pages) ?? inProduceList);
      leadIn = announces ? [sentence] : [];
      const takenFrom = new Set([...sentence.matchAll(TAKES_NAME_FROM_RE)].flatMap((cue) => fillerStops(sentence, cue.index + cue[0].length)));
      for (const match of found) {
        if (underProduceHeading) fromProduceList = true;
        if (takenFrom.has(match.index)) continue;
        const before = sentence.slice(Math.max(0, match.index - LOOK_BACK_CHARS), match.index);
        if (underProduceHeading || inProduceList || PRODUCE_RE.test(before + match[0]) || CONDENSED_INTO_RE.test(before)) names.push(match[0]);
      }
    }
    if (line.trim()) afterItem = isItem || isNote;
    if (ENDS_WITH_COLON_RE.test(line)) {
      const heading = line.split(SENTENCE_SPLIT_RE).filter((part) => part.trim()).pop() ?? '';
      underProduceHeading = opensProduceList(heading, pages);
    }
  }
  return { names, fromProduceList };
}

/**
 * missing 里哪些只是读取输入。同时满足才算：
 * - 盘上：该文件早于本轮就在且非空；请求点了名、又不是点名产出的文件，本轮一个都没被写过（写过说明页面正在被改）；
 * - 产出：请求另外点名了产出，且每个都有着落（本轮写出，或自己仍记欠交）；
 * - 说法：请求从这几页取材或归纳它们（或把新产出另列一张清单），指着它们说的每半句话都只是读取、取材或保护。
 * 已知漏查：一页都没写出，而改动要求又完全没提到页面（「……汇总成 说明.md。再做成响应式布局。」）。
 */
export function findReadOnlyListedInputs(input: {
  request: string;
  /** 解析器从请求里认出的完整文件名。 */
  requestFiles: readonly string[];
  missing: readonly string[];
  produced: readonly string[];
  isUntouchedExistingFile: (name: string) => boolean;
}): Set<string> {
  const none = new Set<string>();
  const existing = input.missing.filter(input.isUntouchedExistingFile);
  if (existing.length === 0 || input.produced.length === 0 || UNBROKEN_RUN_RE.test(input.request)) return none;
  const lines = unquoteNames(withoutProtections(input.request)).replace(QUOTED_RE, (quoted) => (quoted.match(FILE_NAME_RE) ? quoted : ' '))
    .split('\n').map((line) => line.replace(/^(\s{0,8})\s*/u, '$1').replace(/(?<=\S)\s{2,}/gu, ' '));
  const filled = lines.filter((line) => line.trim());
  const endsWithName = (token: string, name: string) => token.normalize('NFC').endsWith(basename(name).normalize('NFC'));
  const isListed = (token: string) => existing.some((name) => endsWithName(token, name));
  const labels = filled.filter((line) => LISTING_LINE_RE.test(line) && (line.match(FILE_NAME_RE) ?? []).some(isListed))
    .flatMap((line) => withoutNames(line).match(PAGE_LABEL_RE) ?? []);
  const pointers = [...existing.map((name) => escapeRegExp(basename(name))), ...labels];
  const { names: outputs, fromProduceList } = namedOutputs(lines, new RegExp(pointers.join('|'), 'iu'));
  const separate = outputs.filter((output) => !isListed(output));
  if (!separate.some((output) => /\.html?$/iu.test(output))) pointers.push(BARE_PAGES);
  const names = new RegExp(pointers.join('|'), 'iu');
  const introducesList = (index: number) => ENDS_WITH_COLON_RE.test(filled[index])
    && LISTING_LINE_RE.test(filled[index + 1] ?? '') && !REQUEST_WORD_RE.test(filled[index]);
  if (itemsAskForPages(filled, names) || filled.some((line, index) => {
    const kind = { listing: LISTING_LINE_RE.test(line), introducesList: introducesList(index) };
    return line.split(SENTENCE_SPLIT_RE).some((sentence) => touchesListedFiles(sentence, kind, names));
  })) return none;
  const isReadFrom = filled.some((line, index) => CONDENSE_RE.test(withoutNames(line))
    || (ENDS_WITH_COLON_RE.test(line) && MATERIAL_WORD_RE.test(line) && LISTING_LINE_RE.test(filled[index + 1] ?? '') && filled[index + 1].match(FILE_NAME_RE) !== null)
    || line.split(SENTENCE_SPLIT_RE).flatMap(splitClauses).some((clause) => clauseUse(clause, names) === 'reads' || READS_EACH_RE.test(clause)));
  if (!fromProduceList && !isReadFrom) return none;
  const inputs = new Set(existing.filter((name) => !outputs.some((output) => endsWithName(output, name))));
  // 请求点了名、又不是点名产出的文件本轮被写过，说明页面正在被改，剩下没动的那几页就不是输入。
  // 「销售周报.html」不算点到了新写的「周报.html」：解析器认得全名的只按全名比，认不得的（如 .md）才看词尾。
  const parsed = input.requestFiles.map((name) => name.normalize('NFC'));
  const namesFile = (token: string, file: string) => (parsed.some((name) => token.normalize('NFC').endsWith(name))
    ? parsed.some((name) => token.normalize('NFC').endsWith(name) && `/${file.replace(/\\/g, '/')}`.endsWith(`/${name}`))
    : endsWithName(token, file));
  const isEditedPage = (file: string) => (input.request.match(FILE_NAME_RE) ?? []).some((token) => namesFile(token, file))
    && !outputs.some((token) => namesExactly(token, file));
  if (input.produced.some(isEditedPage)) return none;
  const accounted = [...input.produced, ...input.missing.filter((name) => !inputs.has(name))];
  if (separate.length === 0 || !separate.every((output) => accounted.some((name) => namesExactly(output, name)))) return none;
  return inputs;
}
