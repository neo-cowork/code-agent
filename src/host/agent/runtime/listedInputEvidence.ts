// 请求里列出、只被读取的现有文件不算欠交的产物。要的是「只读」的正面证据加盘上事实，不看清单标题怎么写。
// 要求的说法列不完，所以不靠列举：引出清单的话认不出是取材，清单就仍欠交；其余说不准的也按欠交处理。
// 判断在原文上做：整份请求切成段，一段都不删；只有整段认得出是保护、读全或新报告版式的才不查，别的都照原样查。
// 漏查会把没做的活报成完成，误报只是多问一句。
import { basename } from 'node:path';

const FILE_NAME_RE = /[^\s，,。；;：:！？（）()「」『』“”"'`、【】[\]<>|*]{1,160}?\.(?:md|markdown|txt|csv|json|html?|pdf|docx|xlsx|pptx|png|jpe?g|svg|gif|webp|mp4|mov|webm|zip)(?![A-Za-z0-9])/giu;
/** 几百字没有一处停顿的多半是粘进来的数据：读不出要求，匹配也会很慢，直接按说不准处理。 */
const UNBROKEN_RUN_RE = /[^\s，,。；;：:、！？]{300}/u;
const SENTENCE_SPLIT_RE = /[。！？；!?;\n]+|\.\s/u;
/** 一句里换了一件事说：逗号，或「并」「然后」「……后」。 */
const CLAUSE_SPLIT_RE = /[，,]|(?<![合一])(?=并(?!列|排))|(?=同时|然后|顺便|\bthen\b)|(?<=[^最然以之今]后)(?![台续面端来期果])|(?=\band\s+(?:save|write|create|store|put|make|give|list|describe|record|explain|document|summar\w*|merge)\b)/iu;
// 「不要覆盖原页面」「不得新增数字」是保护说明，不是改动要求。同一句里转折出来的要求不归它管。
const NEGATOR = String.raw`(?:不要|不得|请勿|切勿|勿|无需|没有?必要|不用|用不着|不必|禁止|不允许|不准|不能|不可|不许|不做|不进行|绝不(?:能|可以?|会|得|许|允许)?|(?<![分类区特级性识告差辨鉴派]|(?<![\d一二两三四五六七八九十几])个)别(?![的人处名致具])|\bdon'?t\b|\b(?:do|must|should|may|can)\s*not\b|\bnever\b|\bwithout\b)`;
const PROTECTED = String.raw`(?:(?!但|而|不过|却|请|然后|并|\b(?:but|instead|then|please|just|only)\b|${NEGATOR})[^，,。；;！？!?\n（）()：:])*`;
/** 冒号后面是另一句话：「请勿直接交付：先把页面改成深色」。「禁止：……」「不要做以下事：……」后面列的才是不许做的。 */
const NEGATED_RE = new RegExp(String.raw`${NEGATOR}(\s*[：:]?${PROTECTED}(?:(?<=(?:以下|下列|下面|如下|这些|\bfollowing)[^，,。；;：:\n]{0,8})[：:]${PROTECTED})?)`, 'giu');
/** 「不要忘记改」「不能不改」「don't forget to」是要求；「不要漏掉……」「never skip」后面跟着改动才是。 */
const DEMAND_AFTER_NEGATION_RE = /^\s*(?:忘|不(?!小心|经意)|(?:forget|fail|neglect)\b)/iu;
const LEFT_OUT_RE = /^\s*(?:遗漏|漏|落下|少(?![于量数许])|(?:skip|miss|omit)\b)/iu;
const CHANGING_RE = /\b(?:updat|modify|chang|edit|rewrit|redo|restyl|redesign|add|remov|delet|replac|fix|convert|translat|insert|append)ing\b/iu;
// 「输出要求」「生成格式」是小节名。
const PRODUCE_RE = /(?:生成|制作|创建|新建|输出|导出|保存|另存|存[为成]|命名为|产出|交付|写(?=出|入|进|到|成|作|好|一|份|下|以|这|两|三|[：:])|文件名|目标文件|(?<!已)(?:下载|抓取)(?!的)|(?<=\s)-o(?=\s)|--output|\b(?:create|generate|produce|make|build|write|save|export|output|deliver|download|fetch)\b)(?!要求|结构|格式|说明|建议|规范)/iu;

const COUNT = String.raw`[一二两三四五六七八九十几\d]+\s*[个份]`;
const MANY = String.raw`(?:(?!一\s*[个份])${COUNT}|俩|仨)`;
const PAGE_NOUN = '(?:页面|网页|文件|html)';
/** 明指手上那几页的说法；单说「页面」多半指要做的成品。 */
const DEFINITE_PAGES = String.raw`(?:它们|逐页|各页|每页|[两二三四五六七八九十几\d]+\s*页(?=都|各|分别|全)|(?:这些|那些|上述|前述|以上|以下|下列|上面|下面|前面|上头|上边|刚才|方才|之前|先前|此前|(?:列表|清单|名单)[里中上]?的?|每个|每一个|各个|全部|所有|[这那]?${MANY})[^，,。；;必与从自]{0,8}?${PAGE_NOUN}|[这那]一?个${PAGE_NOUN}|两边|两者|二者|\bboth\s+(?:\w+\s+){0,2}(?:pages?|files)\b|\b(?:them|both|these|those|(?:the|each|every|all|these|those)\s+(?:\w+\s+){0,2}(?:pages?|files))\b)`;
const DEFINITE_PAGES_RE = new RegExp(DEFINITE_PAGES, 'iu');
/** 另一份产出不是网页时，「给页面配上……」「页面都……」说的只能是手上那几页。 */
const BARE_PAGES = String.raw`(?:页面|网页)(?<=(?:把|将|给|让|对|为|替|帮|使)\s*(?:页面|网页))|(?:页面|网页)(?=都|也|全|各|分别|要|需)`;
/** 「- a.html（首页）」给文件标的页名，后面说「首页」就是说它。 */
const PAGE_LABEL_RE = /[\u4e00-\u9fff]{1,6}页(?!面|脚|眉|码)/gu;
/** 「生成两个文件」数的是新成品，不是手上的页面。 */
const NEW_COUNT_RE = new RegExp(String.raw`(?<!重新)(?:生成|制作|创建|新建|输出|导出|交付|另存|写)(?:了|出|为|成|哪)*\s*(?:(?:以下|下列|下面)的?\s*(?:${COUNT})?|(?<=[只仅](?:生成|制作|创建|新建|输出|导出|交付|另存|写)\s*)这?${COUNT}|${COUNT})[^，,。；;]{0,8}?${PAGE_NOUN}`, 'giu');
/** 指着那几页说话时，只有读取、取材和保护算只读。 */
const READS_RE = /读|对比|比较|分析|出处|来源|提取|整理|汇总|合并|总结|归纳|整合|提炼|梳理|根据|基于|参考|(?:内容|內容|数据|信息|事实|原文|路径)(?!\s*(?:都|也|要|太|全|得|再))|为准|保留|保持(?=原|不|现)|维持(?=原|不|现)|原样|不动|分别是|分别为|(?<!还)有\s*[一二两三四五六七八九十\d]+\s*个|\b(?:read|summar\w*|merg\w*|combin\w*|from|source|keep|unchanged)\b/iu;
/** 请求在归纳材料；「汇总改了什么」归纳的是改动，不算。 */
const CONDENSE_RE = /(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理)(?![^，,。；;]{0,6}(?:改|变更|变化|调整))|\b(?:summar\w*|merg\w*|combin\w*|consolidat\w*|compil\w*)\b(?![^.;]{0,20}\bchang)/iu;
/** 归纳的是内容，不是「整理一份说明」这种另写一份东西。 */
const CONDENSES_CONTENT_RE = /内容|要点|数据|数字|信息|正文|原文|\b(?:contents?|data|numbers|points)\b/iu;
/** 从什么里取材：后面隔着指示词、数量词紧跟那几页，或者独自作清单的引言。 */
const TAKES_NAME_FROM = String.raw`(?:读取?|阅读|查看|浏览|看(?:完|过|看|一下|一遍)?|分析|对比|比较|研究|提取|引用|根据|基于|依据|参考|参照|按照?|照着?|结合|使用|利用|用|从|来自|取自|出自|源自|摘自|\b(?:read|review|look(?:ing)?\s+at|study|analy[sz]e|compare|using|use|based\s+on|from|refer\s+to)\b)`;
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
const CHANGE_RE = /(?:改(?![善进])|重做|重写|重新(?:生成|做|写|排|设计)|更新|换(?:成|为|掉|个|一)|替换|加(?:上|个|一|入|到)|添加|添上|增加|插入|追加|删|去掉|移除|(?<!如需)补(?:充|全|齐|上)|填|翻译|润色|美化|调整|优化|(?<!一\s*[份篇张个])统一|修复|修正|修订|订正|编辑|覆盖(?=掉|原|这|那|它们|上述|两|现有)|设(?:为|成|置)|变(?:成|为)|(?:整理|整合|梳理|合并|统一|归纳)(?:成|为)[^，,。；;]{0,8}?(?:色|风格|样式|主题|版式|布局|排版))(?!的|了|过|\s*\d)|\b(?:update|modify|change|edit|rewrite|redo|restyle|redesign|add|remove|delete|replace|fix|convert|translate|overwrite|regenerate|apply|insert|append)\b/iu;
const PAGES_RE = /页面|网页|\b(?:pages?|files)\b/iu;
/** 「请全部重做」「都改成深色」没带宾语，说的是整份清单。 */
const BULK_CHANGE_RE = new RegExp(String.raw`(?:全部|都|分别|逐个|逐一|统一|一起|直接)\s*(?:重新\s*)?(?:${CHANGE_RE.source})`, 'iu');
/** 「再生成一遍」「generate it again」不管宾语是谁，都当作手上的文件要重做。 */
const REDO_RE = /重新\s*(?:生成|做|写|排|设计|输出|导出|制作|创建|产出|出)|重生成|重做|再(?:生成|做|写|输出|导出|制作)一(?:遍|次)|\b(?:re-?generate|re-?create|re-?build|redo)\b|\b(?:generate|create|build|write|make|produce|export|save|output)\b[^.;!?。；\n]{0,30}?\bagain\b/iu;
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
const REQUEST_WORD_RE = /请|需|要|应|让|把|给|为|(?<!相)对|向|支持|\b(?:please|should|must|need)/iu;

/** 「每个页面一节」说的是成品怎么排。 */
const REPORT_SECTION_RE = /(?:每个|每一个|各个)[^，,。；;]{0,6}(?:页面|网页|文件)(?:各|分别|单独|对应|占|成|为|一|个|\s)*(?:小?节|段|章|板块|部分|卡片|栏)\s*$/u;
/** 「把那几页……」后面接这些才是取材：归纳、对比，或装进另一份新东西。 */
const READ_PREDICATE_RE = new RegExp(String.raw`读|提取|分析|对比|比较|(?:整理|梳理)(?!一遍|好|整齐|干净)|汇总|合并|总结|归纳|整合|提炼|概括|(?:进|入|到|成|为)\s*(?:一\s*[份篇张]|同一|这份)(?![^，,。；;]{0,10}(?:风格|样式|主题|版式|布局|色|(?<!汇总|合并|综合|整合|精简)版\s*$))|原样|不动|不变|\b(?:read|summar\w*|merg\w*|combin\w*|compil\w*)\b|\bin(?:to)?\s+(?:(?:an?|one|the)\s+(?:\w+\s+){0,3}(?:report|summary|document|file|page|deck|table|overview|list)\b|\S+\.\w+)`, 'iu');

/** 「三个文件都很小」「每个页面结构很简单」「每个文件只有一行正文」只是介绍手上的材料。 */
const PLAIN_DESCRIPTION_RE = /(?:页面|网页|文件)(?:的?(?:结构|内容|正文|篇幅))?\s*都?(?:(?:很|比较|非常)(?:小|短|简单|简短)|只有一[行句段](?:正文|文字|内容|话))(?:（[^（）]*）?)?\s*$/u;
/** 「基于这两个页面做英文版」要的是页面的另一版。 */
const NEW_VERSION_RE = /(?:做|出|弄|生成|制作)(?![^，,。；;]{0,8}一份)[^，,。；;]{0,8}?(?<!汇总|合并|综合|整合|精简)版本?\s*$/u;

const ENDS_WITH_COLON_RE = /[：:]\s*$/u;
/** 归纳、对比这些页面，页面就是材料。 */
const DIGEST = String.raw`(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理|对比|比较|分析|摘要|综述|要点|\b(?:summar\w*|merg\w*|combin\w*|compar\w*|overview|digest)\b)`;
const DIGEST_RE = new RegExp(DIGEST, 'iu');
const DIGEST_OF_PAGES_RE = new RegExp(String.raw`${PAGE_NOUN}(?:的|里|中|内容|数据)*[^，,。；;]{0,4}?${DIGEST}`, 'iu');
const MAKE = String.raw`(?:生成|制作|创建|新建|输出|导出|交付|下载|产出|提供|写|做|建|搭|设计|开发|实现|完成|画|补|(?<![列找指看提取得导])出)`;
/** 点明要做出一组东西：「生成以下两个页面」「做两个网页」「create two pages」。后面列的就是它们。 */
const ANNOUNCES_SET_RE = new RegExp(String.raw`(?<!重新)${MAKE}(?:了|出|好|一下)*\s*(?:以下|下列|下面|这(?=些|[两几]|${COUNT})|(?=${MANY}))[^，,。；;]{0,12}?${PAGE_NOUN}|[成为]\s*(?=${MANY})[^，,。；;]{0,12}?${PAGE_NOUN}|${MAKE}[^，,。；;]{0,4}新版[^，,。；;]{0,4}?${PAGE_NOUN}|${MAKE}[^，,。；;]{0,10}如下|\b(?:create|generate|produce|make|build|write|design|develop|implement|provide|export|output|deliver|download)\s+(?:(?:the|these|following|two|three|four|five|\d+)\s+)+(?:\w+\s+){0,2}(?:pages?|files)\b`, 'iu');
/** 「参考这两个页面，生成：」「……，然后生成。」：动词没带宾语，后面列的就是。没有冒号时只认单独的「生成」这类词，「放后台去做」「汇总后输出」不算。 */
const MAKES_WHAT_FOLLOWS_RE = new RegExp(String.raw`${MAKE}(?:了|出|为|成)*\s*[：:]\s*$|(?:^|[，,])\s*(?:请|再|并|然后|接着|最后|直接)*(?:生成|制作|创建|新建|设计|开发|实现|搭建)[.\s]*$`, 'iu');
/** 「已保存到工作区」「已生成以下页面」说的是做完的事，不是要求。 */
const ALREADY_DONE_RE = /已经?(?:保存|另存|存|写|生成|制作|创建|输出|导出|产出|交付|下载|抓取)/gu;
/** 句尾说了存到哪、还没写文件名：「保存到工作区根目录：」「save it to:」。「已保存到」说的是手上的文件。 */
const SAVES_BELOW_RE = /(?<!已|已经|保|另)(?:保存|另存|存|写|输出|导出|交付|放)(?:文件)?(?:到|为|至|在|成|入|进|于)(?!\s*一?[份篇张个])[^，,。；;]{0,30}$|(?:输出|目标|保存|交付)(?:的?(?:文件|路径|位置|地址|名称?))+[^，,。；;]{0,6}$|\b(?:save|write|export|output)\b[^.;]{0,40}\b(?:to|as|in|at|under)\b[^.;]{0,30}$/iu;
/** 「先逐个读取」没带宾语，读的是上面那份清单。 */
const READS_EACH_RE = /(?:逐个|逐一|依次|全部|都|先)\s*(?:读取?|阅读|看)(?:完|过|一遍|一下)*\s*$/u;

/** 材料的名目，写在短语末尾才算：「三个部门的源文件」「数据来源」。 */
const SOURCE_NOUN = String.raw`来源|出处|源(?:文件|页面|网页)|资料|素材|材料|原文|原始(?:页面|网页|文件|数据|内容)?|输入(?:页面|网页|文件|内容)?|参考|\b(?:sources?|inputs?|references)\b`;
const SOURCE_NOUN_RE = new RegExp(SOURCE_NOUN, 'giu');
const DIGEST_VERB = '汇总|合并|总结|归纳|整合|提炼|梳理|整理|对比|比较|分析';
/** 「先读取……」「read ……」打头的引言，后面读的是什么另看。 */
const READS_FIRST_RE = /^[\s*#]*(?:(?:[请先再需要]|直接|分别|逐个|逐一|帮我|任务)*(?:读取?|阅读)(?!完|过)|(?:please\s+)?read\b)/iu;
/** 读的说法：「读取的……」「待合并的……」「把三个部门的周报合并成一份：」。光说「整理的活动站」「把需求合并成一份活动站」看不出手上有那几页。 */
const READS_LIST_RE = new RegExp(String.raw`(?:读取?|阅读|参考|引用)的(?![^，,。；;]{0,20}(?:要(?!点)|需|待))|(?:需要?|要|待|供|用于|用来)\s*(?:${DIGEST_VERB}){1,2}的|(?:把|将)[^，,。；;]{0,30}${COUNT}[^，,。；;]{0,30}(?:${DIGEST_VERB})[成为]一\s*[份篇张][\s：:]*$|\bto\s+(?:read|merge|summari[sz]e|combine|review|compare)\b|^\s*(?:(?:the|these|here|are|two|three)\s+)*(?:(?:sources?|inputs?|references?)\s+(?:pages?|files?|materials?)|(?:sources?|inputs?|references)(?=\s+(?:is|are)\b|[\s：:]*$))`, 'iu');
/** 说东西手上已经有：「目录下有三个部门的页面」「三个页面都在工作区」「已生成」。「目录里要有」「还缺」不是。 */
const PLACE = '(?:工作目录|目录|工作区|工作空间|文件夹|手上|手头|这里)';
const EXISTING_RE = new RegExp(String.raw`(?:${PLACE}[下里中内]?|[下里中内])\s*(?:现在|目前|已经?)?\s*(?:有|放着|存着|包含)|(?:现有|已有|原有)|(?:[都均放存就]在|位于)[^，,。；;]{0,8}${PLACE}\s{0,3}[下里中内]?了?[\s：:]*$|在这里[\s：:]*$|已经?(?:保存|另存|存|写|生成|制作|创建|输出|导出|产出|交付|下载|抓取)|\b(?:folder|directory|workspace)\s+(?:has|have|contains?)\b|\bexisting\b`, 'iu');
/** 「有两个页面待开发」「完成后目录下有……」：东西还没有。 */
const NOT_YET_RE = /待|需|要(?!点)|缺|没|未|应|完成|做完|交付时|最终|最后|届时|到时|\b(?:to|needs?|should|must|will|after|once|missing)\b/iu;
/** 引言里不改变意思的词；材料的名目后面、「目录下」前面只能是它们。 */
const PLAIN_WORD = String.raw`${COUNT}|以下|下列|下面|上面|上述|如下|分别|需要?|所需|页面|网页|文件|单页|单行|单文件|本地|绝对|工作区|工作目录|工作空间|根目录|目录|文件夹|内容|正文|原文|数据|补充|路径|清单|列表|要点|完整|核心|实际|已经?确认|已经?读取|逐字|已知|存在|任务|[要待可供仅用这那该此些的了里中内下在是为有都均各及其和与到就]|\b(?:html|workspace|the|these|this|an?|following|below|two|three|four|five|\d+|pages?|files?|folder|directory|working|current|has|have|contains?|contents?|are|is|as|follows?|of|in|to|and|weekly|here)\b`;
const PLAIN_WORDS_RE = new RegExp(PLAIN_WORD, 'giu');
const isPlain = (text: string) => !/\p{L}/u.test(text.replace(PLAIN_WORDS_RE, ' '));
/** 指得到清单的说法：数量、「以下」、页面或文件、所在的目录。 */
const POINTS_AT_LIST_RE = new RegExp(String.raw`${COUNT}|以下|下列|下面|如下|这些|各|${PAGE_NOUN}|工作区|目录|文件夹|\b(?:following|below|these|two|three|four|five|pages?|files?)\b`, 'iu');
/** 「以下两个页面的需求」「这两个页面的风格」说的是关于页面的东西，页面自己未必已经有；「页面的内容」「页面的对比」才是页面里的。 */
const ABOUT_PAGES_RE = new RegExp(String.raw`(?:${COUNT}|以下|下列|下面|这些|各)[^，,。；;：:]{0,8}?${PAGE_NOUN}\s*的([^，,。；;：:]+)`, 'iu');
const readsAboutPages = (clause: string) => {
  const about = ABOUT_PAGES_RE.exec(clause)?.[1];
  return about !== undefined && !isPlain(about) && !CONDENSES_CONTENT_RE.test(about) && !DIGEST_RE.test(about);
};
/** 「读取工作目录里的三个部门周报」：先指到清单，剩下认不得的只够一个名目。「读需求搭活动站」「读取两份需求落地活动站」不是。 */
const readsTheList = (label: string) => {
  const verb = READS_FIRST_RE.exec(label);
  if (!verb || readsAboutPages(label)) return false;
  const [pointed, ...unknown] = label.slice(verb[0].length).replace(PLAIN_WORDS_RE, (word) => (POINTS_AT_LIST_RE.test(word) ? '#' : ' ')).split(/(?=\p{L})/u);
  const said = unknown.join('').match(/[\u4e00-\u9fff]|[\p{L}\d]+/gu) ?? [];
  return pointed.includes('#') && said.length <= (/[\u4e00-\u9fff]/u.test(said.join('')) ? 4 : 2);
};
/** 数量前面是认不得的词，多半是动词：「准备两份素材」「落地两屏」是要求，不是名目。 */
const ORDERS_COUNT_RE = /([\u4e00-\u9fff]{2})(?=[一二两三四五六七八九十几\d]{1,4}\s*[个份张页屏套版篇])/u;
/** 接在材料后面介绍清单的半句：「内容分别是销售、产品、客服三个板块」。 */
const DESCRIBES_LIST_RE = /^\s*(?:其?(?:内容|正文|原文|路径|要点|文件名|名称)|分别|如下|具体|都|均|各)/u;
const PAGE_COUNT_RE = new RegExp(String.raw`([两二三四五六七八九十]|\d{1,3})\s*个([^，,。；;：:]{0,8}?)${PAGE_NOUN}`, 'iu');
/** 「三个页面」「这三个 HTML 文件」里的数；「两个需求文件」「两个竞品页面」说的是别的东西，不算。 */
const countedPages = (text: string) => {
  const found = PAGE_COUNT_RE.exec(text);
  return found && isPlain(found[2]) ? found[1] : undefined;
};
const MERGES_INTO_ONE_RE = new RegExp(String.raw`(?:${DIGEST_VERB})[成为]一\s*[份篇]`, 'u');
/** 指着后面的话才管得到隔了一句的清单。 */
const POINTS_FORWARD_RE = /以下|下列|下面|如下|\b(?:following|below)\b/iu;
/** 「补充：」「文件路径：」是小节名，自己没说底下是什么。 */
const SECTION_LABEL_RE = /^[\s*#]*[\p{L} ]{1,8}[：:][\s*]*$/u;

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

const compiled = new Map<string, RegExp>();
/** 拼出来的写法按来源缓存，逐句重新编译在长请求上很慢；文件名每次不同，满了就清空。 */
function compile(source: string, flags: string): RegExp {
  const key = `${flags}/${source}`;
  const known = compiled.get(key);
  if (known) return known;
  if (compiled.size >= 64) compiled.clear();
  const made = new RegExp(source, flags);
  compiled.set(key, made);
  return made;
}

/** 找「引出词 + 填充词 + 那几页」，返回起止位置；填充词尽量往后吃。 */
function findPointing(text: string, cue: string, pages: string, from = 0): { start: number; end: number } | undefined {
  const cueRe = compile(cue, 'giu');
  const pagesRe = compile(pages, 'iuy');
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

const withoutNames = (text: string) => text.replace(FILE_NAME_RE, ' ').replace(/\s{2,}/gu, ' ');

const QUOTED_NAME = String.raw`(?:\*\*|(?:\*\*)?[「『“《"'\x60])[ \t]*(${FILE_NAME_RE.source})[ \t]*(?:\*\*|[」』”》"'\x60](?:\*\*)?)`;
const QUOTED_NAMES_RE = new RegExp(String.raw`${QUOTED_NAME}([ \t]*(?:(?:以及|[、，,/／和与及]|\band\b)[ \t]*)?(?=${QUOTED_NAME}))?`, 'giu');
/** 文件名外面的引号、加粗不改变意思：「a.html」「b.html」读作 a.html、b.html。 */
const unquoteNames = (text: string) => text.replace(QUOTED_NAMES_RE, (_all, name: string, joint?: string) => ` ${name}${joint === undefined ? ' ' : '、'}`);

const NAMES_JOINED_BY_COMMA_RE = new RegExp(String.raw`(${FILE_NAME_RE.source})\s*[，,]\s*(?=(?:and\s+|和)?${FILE_NAME_RE.source})`, 'giu');
/** 并列文件名之间、括号里头的逗号不是换了一件事说。 */
const splitClauses = (sentence: string) => sentence
  .replace(/（[^）]*）?|\([^)]*\)?/gu, (note) => note.replace(/[，,]/gu, ' '))
  .replace(NAMES_JOINED_BY_COMMA_RE, '$1、')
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

/** 「两个页面都要适配手机」：点名对那几页提要求。要的只是读到、写进报告的不算。 */
const DEMANDED = String.raw`\s*(?:都|也|全|均|各|分别)*\s*(?:需要|要(?![点闻素义求])|应该|应当|必须|务必)([^，,。；;]*)`;
const READ_OR_REPORTED_RE = new RegExp(String.raw`${READS_RE.source}|${READ_PREDICATE_RE.source}|覆盖|体现|包含|包括|写[进入到]|出现|用[到上]|提到|列|标注|注明|核对|确认|检查|打开`, 'iu');
/** 纯文字的产出没有样子可言，这时说「做成响应式布局」「字号放大」「修 bug」，指的只能是那几页。 */
const TEXT_ONLY_RE = /\.(?:md|markdown|txt|csv|json)$/iu;
const LOOK = '(?:字号|字体|颜色|配色|布局|排版|版式|样式|响应式|深色|浅色|页脚|页眉|导航|按钮|间距|圆角|动画|手机|移动端|小屏|标题)';
const LOOK_CHANGE_RE = new RegExp(String.raw`(?:[做改弄换调]成|适配|修好|修复|调整|美化)[^，,。；;]{0,8}?${LOOK}|${LOOK}[^，,。；;]{0,6}?(?:太[小大]|放大|缩小|[弄调][大小好])|标题[都全][^，,。；;]{0,2}(?:配|加|换|改|译)|按[^，,。；;]{0,8}(?:色|风格|主题)[^，,。；;]{0,4}出|修[^，,。；;]{0,4}bug`, 'iu');
const ABOUT_REPORT_RE = /周报|报告|说明|文档|markdown|表格|小?节|章|板块|概览|总览/iu;
/** 「页面顶部」「网页右上角」：页面上的位置。「页面底部的数据」说的是那里写着的东西，不算。 */
const PAGE_SPOT = String.raw`(?:页面|网页)的?最?(?:顶[部端]|底[部端]|末尾|结尾|尾部|开头|头部|首屏|中间|中央|四周|背景|[左右][上下]?[角边侧面方]?|[上下][方边])(?![的角边侧面方])`;
const PAGE_SPOT_RE = new RegExp(String.raw`${PAGE_SPOT}[^，,。；;]*\p{L}`, 'u');
/** 「页面里没写的」「页面上有的」「页面未提供」「页面标题作为小节标题」：拿页面当材料说。 */
const PAGE_AS_MATERIAL_RE = /(?:页面|网页)(?:本身)?(?:[里中上内]面?)?(?:都|也|所|已|并|另|实际|确实|本来|原本)*(?:没有?|未|有|提[到及供]|写|给出|列|说|记|原话|原句)|(?:页面|网页)[^，,。；;]{0,6}(?:作为|当作|当成)|(?:页面|网页)(?:都|均|也)?(?:是|编码)(?![^，,。；;]{0,8}(?:式|色|风格|主题|版式|布局))|忠实|沿用|照[搬抄]|只取|找[到出]|写上|(?:不是|不需要[^，,。；;]{0,4}|而非)(?:页面|网页)|[每一]个(?:页面|网页)[^，,。；;]{0,4}[一二两三\d]\s*[段行句条]/u;
/** 另一份产出是纯文字时，光说「页面」指的也只能是手上那几页；看不出是在取材，就是对它们提要求。 */
const asksOfBarePages = (clause: string) => /页面|网页/u.test(clause) && (PAGE_SPOT_RE.test(clause) || /重新(?![^，,。；;]{0,4}(?:读|打开|看|核|检查|确认))/u.test(clause) || !(isPlain(clause) || PAGE_AS_MATERIAL_RE.test(clause)
  || READ_OR_REPORTED_RE.test(clause.replace(/打开(?=要|得|速)/gu, ' ')) || ABOUT_REPORT_RE.test(clause) || PLAIN_DESCRIPTION_RE.test(clause.replace('本身', '')) || findPointing(clause, TAKES_FROM, '页面|网页')));
/** 汇总出来的也是网页时，要求条目里「页面末尾加一个小结」说的是新页面。 */
const PAGE_SPOT_FIRST_RE = new RegExp(String.raw`^\s*(?:(?:[-*•]|\d+[.)、）])\s*)?(?:可以?|再|在)*${PAGE_SPOT}`, 'u');

/** unclear：提到了那几页，又看不出是取材还是要求；按要求处理。 */
type ClauseUse = 'reads' | 'touches' | 'unclear' | 'elsewhere';

/** 「页面里的数字」「三个页面各自的核心要点」：说的是页面里写的东西。 */
const PAGE_CONTENT = String.raw`(?:[里中上内]面?|各自|分别|共同)*的[^，,。；;]{0,12}?(?:数字|数据|内容|信息|要点|结论|事实|原话|叫法|标题|正文|进展|情况|结果|计划)`;
/** 那些东西用到报告里，或者那几页只当材料：「……的数字照抄」「……只用来取数」「……已经核对过」「……各占一节」。 */
const USED_AS_MATERIAL = String.raw`(?:${PAGE_CONTENT}(?:都|均|也|全部|原样|直接|一律)*(?:照[抄搬录写]|作为|当作|用[作来于]|[放写][进入]|列[出入进]|归入|汇总|合并|摘录|引用|概[括述]|已经?(?:覆盖|体现|包含|写[进入]))|(?:都|均|只|仅)*(?:用(?:来|于|作)|已经?(?:核对|检查|确认|验证|读|看)|(?:各|分别|单独)(?:占|成|写)?一?\s*小?[节段章栏]))`;
/** 「概述三个页面各自的核心要点」「跨三个页面的关键结论」。 */
const TELLS_CONTENT = String.raw`(?:跨|概[括述]|介绍|说明|写清|列出|回报|讲|点出)[^，,。；;]{0,8}?`;
/** 只是把页面里的内容用到报告里，没说要改页面。 */
const usesContentOnly = (clause: string, pages: string) => !CHANGE_RE.test(withoutNames(clause))
  && compile(`(?:${pages})${USED_AS_MATERIAL}|${TELLS_CONTENT}(?:${pages})${PAGE_CONTENT}[\\s）)」』”"]*$`, 'iu').test(clause);

/** 半句话对手上那几页是只读，还是另有要求。「把 / 给 / 让 + 页面」看后面接什么，其余看有没有取材的话。 */
function clauseUse(clause: string, names: RegExp, isListingLine = false): ClauseUse {
  // 清单条目里单列的文件名只是在列东西；条目里说「这两个页面」「给 a.html……」「a.html 都要……」才是在提要求。
  const listsOnly = isListingLine && !findPointing(clause, '把|将|给|让|替|帮|使', names.source)
    && !compile(String.raw`(?:${names.source})[\s：:—-]*(?:都|也|全)?(?:需要|要(?![点闻素义求])|应该|应当|必须|务必|请)`, 'iu').test(clause);
  const pages = listsOnly ? DEFINITE_PAGES : String.raw`(?:(?:${names.source})(?:\s*(?:[、和与及]|\band\b)\s*)?)+|${DEFINITE_PAGES}`;
  const points = (text: string) => compile(pages, 'iu').test(text);
  if (!points(clause) || REPORT_SECTION_RE.test(clause)) return 'elsewhere';
  const label = onlyNamesMaterial(clause);
  // 单独一串文件名只是列出来，怎么算由引言决定。
  if (label || !/\p{L}/u.test(withoutNames(clause))) return label === 'source' ? 'reads' : 'elsewhere';
  const makesNamedOutput = PRODUCE_RE.test(clause) && (clause.match(FILE_NAME_RE) ?? []).some((name) => !names.test(name));
  const acted = findPointing(clause, HANDS_OVER, pages);
  // 「汇总来源为上述三个页面」的「为」是「是」，不是「给」。
  if (acted && !/(?:来源|出处)\s*$/u.test(clause.slice(0, acted.start))) return READ_PREDICATE_RE.test(clause.slice(acted.end)) || makesNamedOutput ? 'reads' : 'touches';
  let rest = '';
  let copied = 0;
  for (let hit = findPointing(clause, TAKES_FROM, pages); hit; hit = findPointing(clause, TAKES_FROM, pages, copied)) {
    rest += `${clause.slice(copied, hit.start)} ， `;
    copied = hit.end;
  }
  rest += clause.slice(copied);
  if (!points(rest)) return 'reads';
  const demanded = compile(`(?:${pages})${DEMANDED}`, 'iu').exec(rest)?.pop();
  if (demanded !== undefined && /\p{L}/u.test(demanded) && !READ_OR_REPORTED_RE.test(demanded)) return 'touches';
  // 「两个来源页面都套用」里的「来源」是那几页的叫法，不是在说取材。
  // 那几页后面自己带着一句话（「还有三个源文件也照办」），取材的说法要落在这句话里才算数，前面的「有三个」管不到它。
  // 后面没话了、后面只是「……的要点」这种接着说它们的什么、或者它们本来就是前面「读完」「对比」的宾语，才整句一起看。
  const refs = [...rest.matchAll(compile(String.raw`(?:${pages})(?:\s*(?:${PAGE_NOUN}|周报|来?源|文件))*`, 'giu'))];
  const last = refs[refs.length - 1];
  const after = rest.slice(last.index + last[0].length);
  const own = /\p{L}/u.test(withoutNames(after)) && !/^\s*(?![按照用以跟和同与像比对给把被让为])[^的]{0,8}的\s*[\p{L}\d]/u.test(after)
    && !compile(String.raw`(?:${READS_RE.source})(?:完|取|了|过|好|一下|一遍)*[\s这那该的]*$`, 'iu').test(rest.slice(0, last.index));
  const told = withoutNames(rest.replace(compile(pages, 'giu'), (called) => called.replace(SOURCE_NOUN_RE, ' ')));
  return (own ? TELLS_ABOUT_PAGES_RE.test(withoutNames(after)) : READS_RE.test(told)) || makesNamedOutput || PLAIN_DESCRIPTION_RE.test(rest) || usesContentOnly(rest, pages) ? 'elsewhere' : 'unclear';
}

/** 「（产品页面提到下周发布新版本）」是在交代出处，不是改动的对象；括号里自己带着改动说法的留下。 */
const withoutSourceNotes = (text: string) => text.replace(/（[^（）]*）|\([^()]*\)/gu, (note) => (/(?:页面|网页)[里中上]?(?:已|都|只|明确)*(?:提[到及供]|写[着明了])/u.test(note) && !CHANGE_RE.test(note) ? ' ' : note));

/** 数成新成品的「生成两个页面」、「输出文件」去掉以后的话。 */
const withoutNewFiles = (text: string) => text.replace(NEW_COUNT_RE, ' ').replace(/(?:输出|生成的|交付的)文件/gu, ' ');

/** 「待补充」「待填写」是写进报告里的占位字样。 */
const PLACEHOLDER_RE = /待(?:补[充全齐]|填写?)/gu;

/**
 * 这句话可能要改动或新建清单里的文件。先整句看有没有不带宾语的改动，再一段一段看指着那几页说了什么；一段里的取材说法管不到另一段。
 * 括号、引号里自己成句又点到那几页的话，已经整段判断过（demandsOnSources），这里不和外面的话混在一起再算一遍；只写了页名的括号还跟着外面那句走。
 */
function touchesListedFiles(sentence: string, line: { listing: boolean; introducesList: boolean }, names: RegExp): boolean {
  const wording = withoutNames(sentence);
  if (BULK_CHANGE_RE.test(wording) || REDO_RE.test(wording)) return true;
  const whole = withoutNewFiles(withoutSourceNotes(sentence));
  const segments = segmentsOf(whole);
  const judged = segments.filter((segment) => segment.aside && (names.test(segment.text) || SOURCE_PAGES_RE.test(segment.text) || DEFINITE_PAGES_RE.test(segment.text)) && !onlyNamesPages(segment.text, names));
  const rest = rewrite(whole, judged.map((segment) => ({ segment, said: '' })));
  const pointsAtThem = names.test(rest) || DEFINITE_PAGES_RE.test(rest);
  if (CHANGE_RE.test(withoutNames(withoutClosingNotes(rest, names)).replace(PLACEHOLDER_RE, ' ')) && (pointsAtThem || PAGES_RE.test(rest))) return true;
  return [...splitClauses(rest), ...segments.filter((segment) => !judged.includes(segment)).map((segment) => segment.text)].some((clause) => (!line.introducesList && ['touches', 'unclear'].includes(clauseUse(clause, names, line.listing)))
    || (pointsAtThem && NEW_VERSION_RE.test(clause)));
}

/** 新报告自己身上的东西：位置、版式、小节、里面的内容，或者在哪儿看它。 */
const ON_NEW_REPORT_RE = new RegExp(String.raw`${LOOK}|新|报告|周报|成品|[顶底](?:部|端)|[左右上下](?:部|侧|边|角|方|面)|中间|开头|末尾|结尾|首屏|电脑|平板|小屏|大屏|打印|小?节|小结|结论|部分|段落|行距|表格|表头|图[片表标例]|栏|板块|卡片|字|正文|链接|内容|日期|单位|语言|语气|文案|风格|主题|整体|篇幅|每|各|概览|总览|目录|部门|\b(?:report|section|table|chart|mobile|header|footer|title)s?\b`, 'iu');
/** 不带「页面」二字、说的是另一份现成的东西：「旧版」「原件」「上一版」「之前那两份」。 */
const OTHER_COPY = String.raw`(?:(?:[旧老原初底]|[上前先][一两几]|(?:[旧老]|先前|之前|以前|早先|原先|原来|最初|当初)的?[那这]?[一二两三四五六七八九十几\d]{0,3})(?:版本?|稿子?|件|份(?!额))|[旧老]的(?=也|都|要|同|照|一|用|加|换|改)|\b(?:old|older|previous|earlier|original|former)\s+(?:versions?|cop(?:y|ies)|drafts?|ones?)\b|\boriginals\b)`;
/** 点明是来源的那几页：「源页面」「原来的文件」「原来那两个」。光说「页面」要看另一份产出是什么，不在里面。 */
const SOURCE_PAGES = String.raw`(?:(?:来?源|原(?:始|有|[来先]的?)?|输入|素材|材料|资料|[现已]有|[旧老]|(?:提到|说到|列出?|给出?|上传|发来?|传来?|交来?|收到|拿到)的)的?\s*[那这]?(?:${COUNT}|[些批堆])?(?:页面|网页|文件|页(?![眉脚码面]))|(?:原[来先]|[旧老])的?[那这]?${MANY}|(?:[那这]|的)${MANY}(?!\s*(?:单页|主要|核心|关键|重点|[大小子分新])?\s*(?:${PAGE_NOUN}|${ON_NEW_REPORT_RE.source}|产物|产出|输出))|[那这]一?[批堆](?!\s*(?:${ON_NEW_REPORT_RE.source}))|(?:先前|之前|以前|早先|早前|原先|原来|刚才|前面|上面|上头)的?[那这][些批堆](?!\s*(?:${ON_NEW_REPORT_RE.source}|数字|数据|信息|要点|结论|事实|原话|进展|情况|结果|计划|要求|规则|说明|步骤))|[那这]些(?=\s*(?:$|[^\p{L}\d\s]|也|都|同样|一样|一并|一起|一律|要(?![点闻素义求])|照|得|全|均|分别|逐|需|必须|务必|别|还|再|仍|就|统|跟|按))|(?:那(?:${MANY}|几?份)|这[两二三四五六七八九十几\d]+份)(?:周报)?(?!报告|周报|文档|汇总)|${OTHER_COPY}|\b(?:source|original|input|existing|old)\s+(?:pages?|files?)\b|\b(?:all|both|the|these|those)\s+(?:\w+\s+){0,2}(?:inputs|sources|originals)\b)`;
const SOURCE_PAGES_RE = new RegExp(SOURCE_PAGES, 'iu');
/** 判断用的一段话：aside 是括号里、引号里的，before 是它前面紧挨着的话；layout 是条目开头说新报告版式的；其余是 rest。 */
interface Span { text: string; kind: 'aside' | 'layout' | 'rest'; before: string }

/** 不许的是动它们，不是「不要太大」这种分寸，也不是「不要动别的地方」。 */
const LEAVES_ALONE_RE = new RegExp(String.raw`^(?!.*(?:其他|其它|其余|别的|以外|之外|\bother\b))\s*(?:以|再|去|对|被|be|随意|随便|直接|擅自|一起|轻易|又|任何|有|做|跟着)*\s*(?:[动碰改管加换修删写增减]|处理|变|替换|编辑|覆盖|${CHANGE_RE.source}|\b(?:touch|alter|chang|modif|edit|overwrit|updat)\w*)`, 'iu');
/** 「不要只改一处」是还要多改，「不能不加」是要加。 */
const MORE_THAN_RE = /^\s*(?:只|仅|光)是?/u;
/** 去掉保护说明以后留在原处的记号。 */
const PROTECTION = '\uE000';
/** 「两个源页面不要漏」「别漏了源页面」：留下这个记号，后面跟着页名时一头一尾各一个。 */
const NOT_LEFT_OUT = '\uE001';
/** 不许的是别的事（「不要太花哨」「不要编造」），不是动那几页。 */
const OTHER_BAN = '\uE002';
const LEFT_OUT_PAGES_RE = new RegExp(String.raw`^\s*(?:遗漏|漏|落下|少(?![于量数许])|(?:skip|miss|omit)\b)[掉了下过]*\s*((?:${SOURCE_PAGES}|${DEFINITE_PAGES})(?:文件)?)\s*$`, 'iu');
/** 「不要遗漏每个页面的要点」：要读全的是页面里写的东西。 */
const LEFT_OUT_CONTENT_RE = new RegExp(String.raw`^\s*(?:遗漏|漏|落下|少(?![于量数许])|(?:skip|miss|omit)\b)[掉了下过]*\s*(?:${SOURCE_PAGES}|${DEFINITE_PAGES})${PAGE_CONTENT}\s*$`, 'iu');
/** 主语前面出现这些，就不只是在说「那几页别动」：取材、交代动作。「客户给的」「先前做好的」是在形容那几页。 */
const ACTS = String.raw`(?:(?!按(?:理|道理|说))${TAKES_NAME_FROM}|${DIGEST}|把|将|让|替|帮|到|往|向|(?:[加改换做弄用套配放写画设贴插填补给]|同步|照|同样|处理|调整|更新|统一|生成|保存|输出|${CHANGE_RE.source})(?!好?[的过完]))`;
/**
 * 一段话只在说那几页别动：「同时那三份也不要动」「反正 a.html、b.html 都别改」「源文件就不改了」。
 * 主语前面是什么话不要紧，只要没有动作；一串文件名整个算主语，原样留着。主语和「不要」之间多出认不得的话就不算，那里可能夹着要求。
 */
const PROTECTED_CLAUSE_RE = new RegExp(String.raw`(?<=^|[，,、。；;！？!?\n（）()：:「『“"—–]|\d\.|(?=同时|另外|而且|并且|但|不过))((?:(?!${ACTS})[^，,、。；;！？!?\n（）()：:${PROTECTION}]){0,24}?)`
  + String.raw`([^，,、。；;！？!?\n（）()：:${PROTECTION}]{1,200}?\.${FILE_EXT}(?![A-Za-z0-9])|(?:${SOURCE_PAGES}|${DEFINITE_PAGES}|[这那]${COUNT})(?:[旧老原]的|文件|页面|网页|周报|报告)?)`
  + String.raw`(?:[\s*」』”"\x60也都均就仍还全可先请绝]|一个?[字处点]儿?|本身|自己|千万|一律|绝对|完全|全部|统统|仍然|依然|暂时)*(?:${PROTECTION}|不(?:需要?|再)?(?:再|去|跟着)*(?:[改动碰管换加]|处理)动?了?(?=\s*(?:$|[，,。；;！!\n（）()」』”"])))`, 'giu');
/**
 * 一段话里的否定各是什么，换成记号，段外的话碰不到。双重否定去掉的只是否定词，后面的要求留下；「不要漏掉……」后面跟着的话也留下接着查。
 * 「不要遗漏或改动数字」里两样都不许做，不算要求。
 */
const markBans = (segment: string) => segment.replace(NEGATED_RE, (_all, rest: string) => {
  const [leftOut] = LEFT_OUT_RE.test(rest) ? rest.split(/或|、|\bor\b/iu) : [''];
  if (DEMAND_AFTER_NEGATION_RE.test(rest)) return rest.replace(/^\s*不/u, '');
  if (CHANGE_RE.test(leftOut) || CHANGING_RE.test(leftOut)) return rest;
  if (MORE_THAN_RE.test(rest) && CHANGE_RE.test(rest)) return rest.replace(MORE_THAN_RE, '');
  if (LEFT_OUT_RE.test(rest)) return NOT_LEFT_OUT + (LEFT_OUT_PAGES_RE.exec(rest)?.[1].concat(NOT_LEFT_OUT) ?? (LEFT_OUT_CONTENT_RE.test(leftOut) ? '' : leftOut.replace(LEFT_OUT_RE, '').replace(/^[掉了下过]+/u, '')));
  return LEAVES_ALONE_RE.test(rest) ? PROTECTION : OTHER_BAN;
});

/**
 * 原文里最小的一截话。逗号、冒号、破折号、句号、括号、引号和「并」「然后」都另起一段，整份请求切成段，一个字都不删。
 * 判断按段做：一段话要么整段认得出是保护说明、读全、取材或新报告的版式，要么照原样接受检查，不因为它写在引号里、破折号后面就不看。
 */
interface Segment {
  text: string;
  /** 每个字在这一行里的位置（括号、引号留下的空是 -1）：整段认出来的话按位置从这一行里空掉，别的字不动。 */
  at: number[];
  /** 括号里、引号里的话。 */
  aside: boolean;
  /** 括号、引号前面紧挨着的话；接在破折号后面时是破折号前面那一段。 */
  before: string;
  /** 它接着谁说：同一行里的前一段，或者括号、引号外面那一段。 */
  previous?: Segment;
  /** 这一行带着条目符号，它是第一段。 */
  opensItem: boolean;
  /** 它前面隔着什么：标点原样，括号和引号记作「(」，「并」「然后」记作「+」。 */
  joint: string;
}

/** 最里面一层的括号和引号；没写右括号的到行尾为止。 */
const ASIDE_RE = /（[^（）()「」『』“”"\n]*(?:）|$)|\([^（）()「」『』“”"\n]*(?:\)|$)|「[^（）()「」『』“”"\n]*」|『[^（）()「」『』“”"\n]*』|“[^（）()「」『』“”"\n]*”|"[^（）()「」『』“”"\n]*"/gu;
/** 「把「两个页面」改成深色」：引号里只是那几页的叫法，要求在外面。 */
const ONLY_NAMES_PAGES_RE = new RegExp(String.raw`^\s*(?:${SOURCE_PAGES}|${DEFINITE_PAGES})(?:文件)?\s*$`, 'iu');
const CLOSES: Record<string, string> = { '（': '）', '(': ')', '「': '」', '『': '』', '“': '”', '"': '"', '【': '】', '〔': '〕', '［': '］', '[': ']', '‘': '’', '〈': '〉' };
const CLOSERS = new Set(Object.values(CLOSES));
const ASIDE_DEPTH = 6;
/** 一句里换了一件事说、又没有标点的地方。 */
const TURN_RE = /(?<![合一])(?=并(?!列|排))|(?=同时|然后|顺便|\bthen\b)|(?<=[^最然以之今]后)(?![台续面端来期果])|(?=\band\s+(?:save|write|create|store|put|make|give|list|describe|record|explain|document|summar\w*|merge)\b)/iu;
const ITEM_MARK_RE = /^\s*(?:[-*•]|\d+[.)、）])\s*/u;
/** 「禁止：……」「不要做以下事：……」：冒号后面列的是不许做的，和前面是一段话。 */
const BANS_WHAT_FOLLOWS_RE = new RegExp(String.raw`${NEGATOR}(?:[^，,。；;：:\n]{0,12}(?:以下|下列|下面|如下|这些|\bfollowing)[^，,。；;：:\n]{0,8})?\s*$`, 'iu');

/** 一行切成段，原文不动。每个字只看一遍。 */
function segmentsOf(line: string): Segment[] {
  const mark = ITEM_MARK_RE.exec(line)?.[0].length ?? 0;
  // 并列文件名之间的逗号不是换了一件事说；引号里只是那几页的叫法时当作没加引号。
  const text = line.replace(/(?<![\w-])--(?![\w-])/gu, '——').replace(NAMES_JOINED_BY_COMMA_RE, (joined) => joined.replace(/[，,]/u, '、'))
    .replace(ASIDE_RE, (aside) => (ONLY_NAMES_PAGES_RE.test(aside.slice(1).replace(/[）)」』”"]$/u, '')) ? aside.replace(/^.|[）)」』”"]$/gu, ' ') : aside));
  const done: Segment[] = [];
  const open = (aside: boolean, previous: Segment | undefined, before: string, joint: string, opensItem = false): Segment => ({ text: '', at: [], aside, before, previous, opensItem, joint });
  const stack: { close: string; now: Segment }[] = [{ close: '', now: open(false, undefined, '', '', mark > 0) }];
  const finish = (frame: { now: Segment }, joint: string) => {
    const said = frame.now;
    const spoke = /\p{L}/u.test(said.text);
    if (spoke) done.push(said);
    frame.now = open(said.aside, spoke ? said : said.previous, !spoke ? said.before : /[—–]/u.test(joint) ? said.text : '', spoke ? joint : said.joint);
  };
  for (let index = mark; index < text.length; index += 1) {
    const char = text[index];
    const top = stack[stack.length - 1];
    const closes = CLOSERS.has(char) ? stack.findLastIndex((frame) => frame.close === char) : -1;
    if (closes > 0) {
      for (const frame of stack.splice(closes).reverse()) finish(frame, '');
    } else if (CLOSES[char] !== undefined && stack.length <= ASIDE_DEPTH) {
      stack.push({ close: CLOSES[char], now: open(true, top.now, top.now.text.slice(-LOOK_BACK_CHARS), '(') });
      top.now.text += ' ';
      top.now.at.push(-1);
      continue;
    } else if ((/[，,：:—–。！？；!?;]/u.test(char) && !(/[：:]/u.test(char) && BANS_WHAT_FOLLOWS_RE.test(top.now.text))) || (char === '.' && /^\s?$/u.test(text[index + 1] ?? ''))) {
      finish(top, char);
      continue;
    } else {
      top.now.text += char;
      top.now.at.push(index);
      continue;
    }
    // 括号、引号在外面那段里留一个空，位置不算它的。
    const outer = stack[stack.length - 1].now;
    outer.text += ' ';
    outer.at.push(-1);
  }
  for (const frame of stack.reverse()) finish(frame, '');
  return done.flatMap((said) => {
    const turns = said.text.split(TURN_RE);
    if (turns.length === 1) return [said];
    let from = 0;
    let previous = said.previous;
    return turns.filter((turn) => turn.length > 0).map((turn, order) => {
      const part: Segment = { text: turn, at: said.at.slice(from, from + turn.length), aside: said.aside, before: order === 0 ? said.before : '', previous, opensItem: order === 0 && said.opensItem, joint: order === 0 ? said.joint : '+' };
      from += turn.length;
      if (/\p{L}/u.test(turn)) previous = part;
      return part;
    }).filter((part) => /\p{L}/u.test(part.text));
  });
}

/** 把几段话从一行里换掉：字数不变的位置对位置写回去，多出来的位置留空。 */
function rewrite(line: string, changes: readonly { segment: Segment; said: string }[]): string {
  const chars = line.split('');
  for (const { segment, said } of changes) {
    if (said.length > segment.at.length) continue;
    segment.at.forEach((position, order) => { if (position >= 0) chars[position] = said[order] ?? ' '; });
  }
  return chars.join('');
}

/** 「结尾可加一条观察」说的是成品版式；这一段自己又点到那几页的，不算。 */
const CLOSING_NOTE_RE = /^\s*(?:可以?|再|在)*(?:结尾|开头|末尾|文末|文首|最后(?=加一[节段条句]))/u;
const withoutClosingNotes = (text: string, names: RegExp) => rewrite(text, segmentsOf(text)
  .filter((segment) => CLOSING_NOTE_RE.test(segment.text) && !names.test(segment.text) && !DEFINITE_PAGES_RE.test(segment.text) && !SOURCE_PAGES_RE.test(segment.text))
  .map((segment) => ({ segment, said: '' })));


/** 接在那几页后面、说的是它们现在怎样：「都是小文件」「未提供」「里有……就写」「里明确提到的计划」。 */
const AS_THEY_ARE = String.raw`(?:[里中上内]面?)?(?:都|均|也|所|已|只)*(?:没有?|未|缺|提[到及]|是(?![^，,。；;]{0,8}(?:式|色|风格|主题|版式|布局)))|[里中上内]面?(?:都|也|所|已|只|另|明确|实际|确实|本来|原本)*(?:有|(?:提|写|标|列|给)[^，,。；;]*的)|\s+(?:stay|remain)\b`;

/** 来源页面是照着写的底本：「照抄源文件」「忠于源文件」「只写源文件里……」「数字与源文件逐条对应」。 */
const COPIED_FROM = String.raw`(?:忠[于实]于?|照[抄搬录]|[只仅]写|[与和跟同](?=[^，,。；;]{0,40}对应))\s*`;
/** 「把源文件里提到的计划列成条目」：搬进报告的是里面写的东西，页面自己没人动。 */
const MOVED_INTO_REPORT = String.raw`[里中上内]面?[^，,。；;]{0,40}的[^，,。；;]{0,40}(?:列[成出入进为]|归入|写[进入到]|放[进入到]|收[进入])`;
/** 「待补充」是占位的字样，「不添加」是保护说明，都不是改动。 */
const NOT_A_CHANGE_RE = new RegExp(String.raw`待(?:补[充全齐]|填写?)|不(?:再|会|另)?(?:${CHANGE_RE.source})`, 'giu');

/**
 * 这段话点明了来源页面，又是在对它们提要求。要在清理之前看原文：清理把没点明的话算到新报告头上，已经点明的不归它管。
 * 看不出是取材、也不是在说页面现状的，按要求处理。
 */
function demandsOnSources(span: Span, names: RegExp): boolean {
  const isPages = (said: string) => names.test(said) || DEFINITE_PAGES_RE.test(said);
  const seenLater = span.kind === 'rest' && isPages(span.text);
  // 其余的话后面还会整句看一遍，这里补上那一遍不认得的「源页面」「旧版」。
  const text = withoutNewFiles(span.text);
  if (seenLater ? !isPages(text) : span.kind === 'rest' && !SOURCE_PAGES_RE.test(text)) return false;
  const sources = compile(`${names.source}|${SOURCE_PAGES}`, 'iu');
  const pages = `(?:${sources.source}|${DEFINITE_PAGES})`;
  const mention = compile(pages, 'iu').exec(text);
  if (!mention || isPlain(withoutNames(text))) return false;
  const [ahead, behind] = [text.slice(0, mention.index), text.slice(mention.index + mention[0].length)];
  // 「源文件」「源文件都在工作区里」「Source pages for the weekly report」只是名目；后面还有别的话就接着看。
  const beyondLabel = labelText(behind).replace(EXISTING_RE, ' ').replace(/^\s*for\s+(?:the|this|our|your)\s+(?:\w+\s+){0,2}(?:report|digest|summary)\b/iu, ' ');
  if (isPlain(beyondLabel) && labelsMaterial(text)) return false;
  // 「缺的导航加好」是要人做完；「做好的页面」只是在形容。
  const changes = CHANGE_RE.test(withoutNames(text).replace(NOT_A_CHANGE_RE, ' ')) || /[加补弄做改换修配排]好(?!的|了)/u.test(text);
  if (!changes && compile(`${COPIED_FROM}${pages}|${pages}${MOVED_INTO_REPORT}`, 'iu').test(text)) return false;
  const use = clauseUse(text, sources);
  if (seenLater) return (use === 'touches' || use === 'unclear') && (changes || span.before !== '');
  if (use !== 'unclear') return use === 'touches' || (use === 'elsewhere' && changes);
  // 「三个文件（销售、产品、客服三个部门的页面）」：紧跟着那几页、又以它们收尾，只是换个说法。
  if (!changes && span.kind === 'aside' && isPlain(behind) && compile(String.raw`${pages}(?:文件)?\s*$`, 'iu').test(span.before)) return false;
  // 「页面底部加上两个源页面的链接」：位置在新报告上，来源页面只是宾语里的定语。
  if (PAGE_SPOT_FIRST_RE.test(text) && CHANGE_RE.test(ahead) && /^\s*(?:的|$)/u.test(behind)) return false;
  return changes || !compile(String.raw`${pages}(?:${AS_THEY_ARE})|(?:这些|它们)都?是`, 'iu').test(text);
}

/** 「旧版也加」「a 和 b 同样处理」「两份都加」：除了刚说的，还要给另一样东西做。 */
const ALSO_RE = new RegExp(String.raw`^\s*(?:同时|另外|而且|并且?|还有)?\s*(.*?)(?:也|同样|照样|一并|同步|(?<=${MANY}\s*)都|(?<=俩|两者|两边|二者)都|\b(?:too|also|as\s+well|likewise)\b)(.*)$`, 'iu');

/** 一条要求占哪几行：一行，加上它下面缩进更深的行和引用行。 */
function itemsOf(lines: readonly string[]): number[][] {
  const items: number[][] = [];
  let indent = 0;
  for (const [index, line] of lines.entries()) {
    const own = line.length - line.trimStart().length;
    if (items.length > 0 && line.trim() && (own > indent || /^\s*>/u.test(line))) items[items.length - 1].push(index);
    else {
      items.push([index]);
      indent = own;
    }
  }
  return items;
}

/** 「也加」「同样处理」：没说加什么、怎么处理，只能接着上一条说。「也写两句」自己说全了，不算。 */
const ELLIPTIC_RE = /^(?:都|要|得|需要?|请|一样|同样)*(?:加|放|改|换|做|用|套用?|有|来|弄|调|照做|处理|更新|写)?(?:上|好|掉|一下|一[个份遍]|进去)*[\s*`）)」”"]*$/u;
/** 「前面传的都换掉」「上传的那些文件更新一遍」：要改的是一样现成的东西，没说是新报告里的什么。「产品的修复/发布」是名词，不算。 */
const CHANGES_THINGS_RE = new RegExp(String.raw`^[\s*>•-]*(?:同时|另外|而且|并且?|还有|把|将|给|请|再)*\s*([^，,。；;：:]{1,20}?的)(?:那[些边]|那?${COUNT}|文件|东西|稿子)*\s*(?:(?:[也都全均再请得]|要(?![点闻素义求])|全部|全都|统统|通通|一律|一概|统一|一起|一并|一同|分别|各自|重新|需要|[逐挨每各][个一份页条项张篇]|一[个份页张篇]一?[个份页张篇]地?|个个|全数|悉数|尽数|整个|同样|照样)+\s*([^\s，,。；;：:][^，,。；;：:]*)|(?:换|改|重[做写]|(?:${CHANGE_RE.source}))(?:[成为掉上]|一[下遍个份改])|重[做写])`, 'iu');
/** 「没有的都补上」「超标的换成红色」：说的是报告里的某几项数据。 */
const SOME_FIGURES_RE = /没|缺|不足|重复|空|未|无|超|增|涨|降|下滑|异常|重要|关键|逾期|达标|最[多少高低大小重要]|[多少高低大小差]的$/u;
/** 「a 和 b」「交上来的那些」「甲乙两份」「上次给你的」：指的是现成的东西。 */
const SEVERAL_THINGS_RE = /(?:[那这][些边]|[个份件的])\s*$|^[\s*`>-]*[a-z](?:\s*(?:[和与、,及]|and)\s*[a-z])*\s*$/iu;
/** 不带「页面」二字、指着前面说过的几样东西。 */
const THOSE_RE = /两边|两者|二者|俩/u;
/** 这段话点到了手上那几页：文件名、「这几个网页」「源文件」「旧版」，或者「两边」「它们」。 */
const speaksOfPages = (text: string, names: RegExp) => names.test(text) || SOURCE_PAGES_RE.test(text) || DEFINITE_PAGES_RE.test(text) || THOSE_RE.test(text);
/** 点到那几页以后，剩下的只有「也」「都」「本身」这些虚词。 */
const onlyNamesPages = (text: string, names: RegExp) => !/\p{L}/u.test(withoutNames(text).replace(compile(`${names.source}|${SOURCE_PAGES}|${DEFINITE_PAGES}|${THOSE_RE.source}`, 'giu'), ' ').replace(/[也都均就仍还全可先请的]|本身|自己|[一每][个份页]/gu, ' '));

/**
 * 读过的一段。said 是去掉保护说明以后还要查的话：整段都是保护说明、读全的就空了，别的话一个字不少。
 * layout 是后面会当成新报告版式的；aside 是括号里、引号里的；其余是 rest。
 */
interface Part extends Span { segment: Segment; leavesNoneOut: boolean; unfinished: boolean }

function readSegment(segment: Segment, names: RegExp): Part {
  const marked = markBans(segment.text).replace(PROTECTED_CLAUSE_RE, (_all, lead: string, subject: string) => `${lead.replace(/[^\s*>•-]/gu, '')}${subject.match(FILE_NAME_RE) ? subject : ''} `).replaceAll(PROTECTION, ' ');
  const text = marked.replace(NOT_LEFT_OUT_CLAUSE_RE, ' ').replaceAll(OTHER_BAN, ' ');
  return {
    segment, text, before: segment.before,
    kind: segment.aside ? 'aside' : segment.opensItem && PAGE_SPOT_FIRST_RE.test(text) ? 'layout' : 'rest',
    leavesNoneOut: PAGES_NOT_LEFT_OUT_RE.test(marked),
    // 「这几个网页不要太花哨」：不许的不是动它们，剩下的又只有它们的名字，说的就是它们该是什么样。
    unfinished: marked.includes(OTHER_BAN) && speaksOfPages(text, names) && onlyNamesPages(text, names),
  };
}

const saysWhere = (part: Span) => PAGE_SPOT_FIRST_RE.test(part.text);
const isLayout = (part: Span) => part.kind === 'layout' || saysWhere(part);
const PAGES_NOT_LEFT_OUT_RE = new RegExp(String.raw`(?:${SOURCE_PAGES}|${DEFINITE_PAGES})(?:文件)?(?:[一每][个份页])?[\s也都均全就]*(?:千万|一定)?\s*${NOT_LEFT_OUT}|${NOT_LEFT_OUT}[^${NOT_LEFT_OUT}\n]+${NOT_LEFT_OUT}`, 'iu');
/** 要把它们读全，整段去掉，主语也不留：「三个页面的内容都不要遗漏」。后面接着「也要加」时，那半句自己会去找前面说的是谁。 */
const NOT_LEFT_OUT_CLAUSE_RE = new RegExp(String.raw`(?:(?:${SOURCE_PAGES}|${DEFINITE_PAGES})(?:文件)?(?:[里中]?的[^，,。；;：:\n${NOT_LEFT_OUT}]{0,8}?)?(?:[一每][个份页])?[\s都均全就]*(?:千万|一定)?\s*(?=${NOT_LEFT_OUT}))?${NOT_LEFT_OUT}(?:[^${NOT_LEFT_OUT}\n]+${NOT_LEFT_OUT})?`, 'giu');

/** 以「都」「也」「要」「请」这类词打头的半句话没有自己的主语，说的是前面那样东西。 */
const NO_SUBJECT_RE = /^[\s*]*(?:都|全都?|全部|均|也|同样|一并|逐个|逐一|分别|统一|一起|一律|要(?![点闻素义求])|需要|请|应[该当]|必须|务必)/u;
/** 接在那几页后面、认得出只是在交代它们的话：在哪儿、是什么样的文件、怎么读、以它们为准。 */
const TELLS_ABOUT_PAGES_RE = new RegExp(String.raw`${READS_RE.source}|${READ_OR_REPORTED_RE.source}|${EXISTING_RE.source}|在[^，,。；;]{0,30}${PLACE}|存在|(?:是|为)[^，,。；;]{0,16}(?:html|页面|网页|文件|路径|编码)\s*$|(?:很|比较|非常)(?:小|短|简单|简短)`, 'iu');
/**
 * 「源文件（都要改成深色）：」「这三个页面：全部重排」：前面只点了那几页的名字，这半句又没有自己的主语，说的就是它们。
 * 认得出是在交代它们在哪儿、怎么读的不算；认不出的按对它们的要求处理。
 */
function saysOfPages(part: Part, parts: readonly Part[], names: RegExp): boolean {
  const { segment } = part;
  // 「那三份不要动，也不要删」读完保护说明只剩一个「也」，没有要做的事。
  if (!NO_SUBJECT_RE.test(part.text) || !/\p{L}/u.test(part.text.replace(/[也都均就仍还全先请]/gu, '')) || speaksOfPages(part.text, names) || TELLS_ABOUT_PAGES_RE.test(part.text)) return false;
  // 前半句整句是在说它们要读全、或者读完保护说明以后只剩它们的名字，也算：「那三份一个都不能少，都加」。括号、引号里的后半句一样。
  const earlier = parts.find((other) => other.segment === segment.previous);
  if (segment.previous !== undefined && speaksOfPages(segment.previous.text, names) && (earlier?.leavesNoneOut || onlyNamesPages(earlier?.text ?? segment.previous.text, names))) return true;
  return segment.aside && compile(String.raw`(?:${names.source}|${SOURCE_PAGES}|${DEFINITE_PAGES}|${THOSE_RE.source})(?:文件)?\s*$`, 'iu').test(segment.before);
}

/**
 * 版式说明算在新报告头上，前提是它只在说新报告。同一条里、紧接着的一条里还要给别的东西也做一份，又认不出那是新报告上的，
 * 就可能是来源页面的另一种叫法，叫法列不完，按说不准处理。没说给谁做的半句话，接着前半句说：前半句说的是那几页，就是给它们做。
 */
function reachesElsewhere(parts: readonly Part[], earlier: readonly Part[], names: RegExp): boolean {
  const sameItem = parts.some(isLayout);
  if (parts.some((part) => saysOfPages(part, parts, names))) return true;
  const changesThings = parts.some((part) => {
    // 顿号后面、两边带空格的斜杠和加号后面也可以另起一件事：「页面右上角放搜索框、之前交的全部返工」。版式那半句不算。
    return part.text.split(/、|\s[/+&|]\s/u).some((said) => {
      const [, who, what] = (PAGE_SPOT_FIRST_RE.test(said) ? null : CHANGES_THINGS_RE.exec(said)) ?? [];
      // 「部门交的」「目录里的」不是报告里的部门小节、目录。「页面里的都列出来」是取材。
      return who !== undefined && !ON_NEW_REPORT_RE.test(who.replace(/(?:部门|目录)(?!的$)/gu, ' ')) && !SOME_FIGURES_RE.test(who) && !(what && READ_OR_REPORTED_RE.test(what));
    });
  });
  if (changesThings) return true;
  const nextItem = !sameItem && earlier.some(isLayout);
  return parts.some((part) => {
    const also = saysWhere(part) ? null : ALSO_RE.exec(part.text);
    if (!also) return false;
    const [, subject, what] = also;
    // 「那两份也不要动」去掉保护说明后只剩「那两份也」加一个空格；「也要读一遍」是取材。
    if (/^\s+$/u.test(what) || READ_OR_REPORTED_RE.test(what)) return false;
    const before = part.segment.previous?.text ?? '';
    // 「输入的文件不能落下，也要加」「两边没有的话也加上」：没说给谁加，或者说的就是那几样东西。
    if (/[\p{L}\d]/u.test(subject) ? THOSE_RE.test(subject) : speaksOfPages(before, names)) return true;
    if (!/[\p{L}\d]/u.test(subject) || ON_NEW_REPORT_RE.test(subject)) return false;
    const several = SEVERAL_THINGS_RE.test(subject);
    // 「单价也标出来」「时间也写清楚」是报告里要写的内容。
    if (!several && /^(?:都|要|得)*[标写列注]/u.test(what)) return false;
    return sameItem || ((nextItem || several) && ELLIPTIC_RE.test(what));
  });
}

/**
 * 在原文上把整份请求过一遍，一段一段判断，一段都不跳过。有一段是对那几页的要求、或者看不出不是，就返回 undefined，那几页仍欠交。
 * 返回的是给后面认清单、认产出用的各行：只有整段认出来的保护说明和读全说明被空掉，其余原样。
 */
function coverRequest(lines: readonly string[], names: RegExp): string[] | undefined {
  const kept = [...lines];
  let earlier: Part[] = [];
  for (const item of itemsOf(lines)) {
    const parts = item.flatMap((index) => {
      const read = segmentsOf(lines[index]).map((segment) => readSegment(segment, names));
      kept[index] = rewrite(lines[index], read.filter((part) => part.text !== part.segment.text).map((part) => ({ segment: part.segment, said: part.text })));
      return read;
    });
    if (parts.some((part) => part.unfinished) || (parts.some((part) => part.leavesNoneOut) && parts.some(isLayout))
      || reachesElsewhere(parts, earlier, names) || parts.some((part) => demandsOnSources(part, names))) return undefined;
    earlier = parts;
  }
  return kept;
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

/** 去掉括号里的附注；括号里写着文件名的留下。 */
const withoutNotes = (text: string) => text.replace(/（[^（）]*）|\([^()]*\)/gu, (note) => (note.match(FILE_NAME_RE) ? note : ' '));

/** 名目里的路径、打头的「任务：」不影响判断。 */
const labelText = (clause: string) => clause.replace(/`[^`]*`|[~.]?(?:\/[^\s/，,。；;：:]+)+\/?/gu, ' ').replace(/^[^，,。；;：:]{1,6}[：:](?=\s*\p{L})/u, ' ');
const lastMatch = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].pop();
const PAGE_NOUNS_RE = new RegExp(PAGE_NOUN, 'giu');

/** 「源文件」「三个部门的源文件」「数据来源」前面没有认不得的词，或者它在数量后面、由「的」接着；「准备活动素材」里的「准备」多半是动词。 */
const COUNTED_OWNER_RE = new RegExp(String.raw`(?:${COUNT}|各)[^，,。；;]{1,12}的\s*$`, 'u');
const namesSources = (before: string) => isPlain(before.replace(SOURCE_NOUN_RE, ' ').replace(/[现已原]有/gu, ' ')) || COUNTED_OWNER_RE.test(before);
/** 引言的这半句是不是在交代材料：source 说底下是要读的，existing 说手上已经有；两样都看不出返回 undefined。 */
function labelsMaterial(clause: string): 'source' | 'existing' | undefined {
  const label = labelText(clause);
  if (PRODUCE_RE.test(label.replace(ALREADY_DONE_RE, ' '))) return undefined;
  if (READS_LIST_RE.test(label) || readsTheList(label)) return 'source';
  const head = lastMatch(label, SOURCE_NOUN_RE);
  const ordered = ORDERS_COUNT_RE.exec(label)?.[1];
  // 「源文件位于同一工作区目录」只多说了一句在哪儿。
  const after = head ? label.slice(head.index + head[0].length) : '';
  if (head && (isPlain(after) || (isPlain(after.replace(EXISTING_RE, ' ')) && !NOT_YET_RE.test(after))) && !/请|帮|麻烦|\bplease\b/iu.test(label) && (!ordered || isPlain(ordered)) && namesSources(label.slice(0, head.index))) return 'source';
  const existing = EXISTING_RE.exec(label);
  if (!existing || NOT_YET_RE.test(label) || !isPlain(label.slice(0, existing.index))) return undefined;
  // 「有两个页面待开发」：页面后面还有认不得的话，就不只是在交代手上有什么。没提页面时，「目录下有三个部门周报」算，「手头有个官网的活」不算。
  const rest = label.slice(existing.index + existing[0].length);
  const noun = lastMatch(rest, PAGE_NOUNS_RE);
  return (noun ? isPlain(rest.slice(noun.index)) : isPlain(rest) || /^(?:工作目录|目录|工作区|工作空间|文件夹|folder|directory|workspace)/iu.test(existing[0])) ? 'existing' : undefined;
}

/** 除了文件名只剩材料的名目和虚词：「源文件：a.html、b.html」「现有页面 a.html」「素材就是上面三个页面」。多一个认不得的词都不算。 */
function onlyNamesMaterial(clause: string): 'source' | 'existing' | undefined {
  const label = labelText(clause.replace(FILE_NAME_RE, ' '));
  const isSource = label.match(SOURCE_NOUN_RE) !== null;
  if (NOT_YET_RE.test(label) || !isPlain(label.replace(SOURCE_NOUN_RE, ' ').replace(EXISTING_RE, ' '))) return undefined;
  return isSource ? 'source' : EXISTING_RE.test(label) ? 'existing' : undefined;
}

/** 这半句指着那几页取材：「读取以下两个页面」「把它们合并」「以下页面的对比」。 */
const readsPages = (clause: string, names: RegExp) => clauseUse(clause, names) === 'reads'
  || findPointing(clause, `${TAKES_FROM}|${DIGEST}`, `${names.source}|${DEFINITE_PAGES}`) !== undefined || DIGEST_OF_PAGES_RE.test(clause.replace(FILE_NAME_RE, '文件'));

/** 「三个页面的已知内容」：数了页数，此外没说别的，返回页数。 */
const countsPagesOnly = (sentence: string) => (isPlain(sentence) ? countedPages(sentence) : undefined);
/** 「请读取这三个文件，把内容合并成一份周报」说的那几页，和后面「三个页面的内容」是同一批。 */
const speaksOfSamePages = (sentence: string, count: string) => MERGES_INTO_ONE_RE.test(sentence)
  && splitClauses(sentence).some((clause) => countedPages(clause) === count);

/** 「读取以下两个页面并落地」：只说读了，后面又接着认不得的事，就看不出这几页是不是要做的。提取、汇总、写成报告、放后台这些认得。 */
const isKnownStep = (clause: string) => isPlain(clause) || DESCRIBES_LIST_RE.test(clause) || CONDENSE_RE.test(clause) || READS_RE.test(clause) || PRODUCE_RE.test(clause) || /后台|告诉|回报|汇报/u.test(clause);

/** 这句话点明要做出一组东西，后面列的就是它们。 */
const announcesSet = (sentence: string) => MAKES_WHAT_FOLLOWS_RE.test(sentence)
  || splitClauses(sentence).some((clause) => ANNOUNCES_SET_RE.test(clause) && !DIGEST_OF_PAGES_RE.test(clause) && !clause.match(FILE_NAME_RE));

/** 「……合并成周报，保存到工作区根目录：」后面换行写的就是产出。 */
const savesBelow = (sentence: string) => SAVES_BELOW_RE.test(splitClauses(sentence).filter((clause) => /\p{L}/u.test(clause)).pop() ?? '') && !sentence.match(FILE_NAME_RE);

/** asked：明说要做；material：在交代材料；label：只有小节名；unclear：认不出，仍欠交。 */
type ListRole = 'asked' | 'material' | 'label' | 'unclear';

/** 引言怎么说后面那份清单，离得最近的话优先。一句引言都没有返回 undefined。 */
function listRole(leadIn: readonly string[], names: RegExp): ListRole | undefined {
  let role: ListRole | undefined;
  const count = countsPagesOnly(leadIn[leadIn.length - 1] ?? '');
  for (const [back, sentence] of [...leadIn].reverse().entries()) {
    if (announcesSet(sentence.replace(ALREADY_DONE_RE, ' '))) return 'asked';
    const clauses = splitClauses(sentence).filter((clause) => /\p{L}/u.test(clause)).reverse();
    if (savesBelow(sentence)) return 'asked';
    const nearest = clauses.findIndex((clause) => !DESCRIBES_LIST_RE.test(clause) || labelsMaterial(clause));
    const material = clauses.some((clause, index) => (index === nearest && labelsMaterial(clause)) || (readsPages(clause, names) && !readsAboutPages(clause)
      && (index === nearest || (DEFINITE_PAGES_RE.test(clause) && (DIGEST_RE.test(clause) || clauses.slice(0, index).every(isKnownStep))))));
    // 「完成后目录下有两个页面」说的是以后。
    if (material && (back === 0 || POINTS_FORWARD_RE.test(sentence) || (back === 1 && count !== undefined && speaksOfSamePages(sentence, count))) && !(labelsMaterial(clauses[nearest] ?? '') === 'existing' && NOT_YET_RE.test(sentence))) return 'material';
    role = SECTION_LABEL_RE.test(sentence) && role !== 'unclear' ? 'label' : 'unclear';
  }
  return role;
}

/** 请求里写在产出动词后面、或列在一份清单里又看不出是材料的文件名。 */
function namedOutputs(request: readonly string[], pages: RegExp): { names: string[]; asked: string[]; fromProduceList: boolean; bareList: boolean } {
  const lines = request.map(withoutNotes);
  const names: string[] = [];
  /** 其中话里明说要产出的；只因认不出引言才留着的不在里面。 */
  const asked: string[] = [];
  const materials = new Set<string>();
  let fromProduceList = false;
  /** 列了那几页，前面却一句引言都没有。 */
  let bareList = false;
  let underProduceHeading = false;
  let role: ListRole | undefined;
  let leadIn: string[] = [];
  let afterItem = false;
  let caption = false;
  // 每一行后面第一个非空行。
  const following: string[] = [];
  for (let at = lines.length - 1, next = ''; at >= 0; at -= 1) {
    following[at] = next;
    if (lines[at].trim()) next = lines[at];
  }
  for (const [index, line] of lines.entries()) {
    const isItem = LISTING_LINE_RE.test(line);
    const indent = line.length - line.trimStart().length;
    const next = following[index];
    // 条目底下缩进的话、「【标题】（文件：x）」紧接着的正文，都在说上一条；条目下面还缩进着清单、或条目以冒号收尾，它就是引言。
    const isNote: boolean = afterItem && (/^\s/u.test(line) || (caption && !isItem));
    const opensList = isItem && (ENDS_WITH_COLON_RE.test(line) ? next.match(FILE_NAME_RE) !== null : LISTING_LINE_RE.test(next) && next.length - next.trimStart().length > indent);
    // 「保存为：」下面单独一行的路径用掉了「保存」，再往下另起的清单还归前面的话管。
    const isPathLine = !BULLET_RE.test(line) && BULLET_RE.test(next) && !/\p{L}/u.test(withoutNames(line));
    for (const sentence of line.split(SENTENCE_SPLIT_RE)) {
      const found = [...sentence.matchAll(FILE_NAME_RE)];
      const announces = ANNOUNCES_SET_RE.test(sentence);
      if (found.length === 0) {
        if (/\p{L}/u.test(sentence) && (announces || opensList || !(isNote || BULLET_RE.test(line)))) leadIn.push(sentence);
        continue;
      }
      // 名字写在句子里时，名字前面那半句也是引言。
      const own = isItem ? '' : sentence.slice(0, found[0].index);
      role = listRole(/\p{L}/u.test(own) ? [...leadIn, own] : leadIn, pages) ?? role;
      if (isPathLine && leadIn.length > 0 && savesBelow(leadIn[leadIn.length - 1])) leadIn = leadIn.map((said) => splitClauses(said).filter((clause) => !SAVES_BELOW_RE.test(clause)).join('，'));
      else leadIn = isItem ? [] : [sentence];
      const takenFrom = new Set([...sentence.matchAll(TAKES_NAME_FROM_RE)].flatMap((cue) => fillerStops(sentence, cue.index + cue[0].length)));
      const governed = isItem ? clauseUse(sentence, pages, true) !== 'reads' : !splitClauses(sentence).some((clause) => readsPages(clause, pages));
      for (const match of found) {
        if (underProduceHeading) fromProduceList = true;
        const name = basename(match[0]);
        if (takenFrom.has(match.index)) { materials.add(name); continue; }
        const before = sentence.slice(Math.max(0, match.index - LOOK_BACK_CHARS), match.index);
        if (isItem && role === undefined && pages.test(name)) bareList = true;
        const saidSo = underProduceHeading || PRODUCE_RE.test(before + match[0]) || CONDENSED_INTO_RE.test(before) || (governed && role === 'asked');
        if (saidSo) asked.push(match[0]);
        if (saidSo || (governed && pages.test(match[0]) && (role === 'unclear' || (role === 'label' && !materials.has(name))))) names.push(match[0]);
        else materials.add(name);
      }
    }
    if (line.trim()) afterItem = isItem || isNote; else if (caption) afterItem = false;
    if (isItem) caption = /^\s*【/u.test(line);
    if (ENDS_WITH_COLON_RE.test(line)) underProduceHeading = announcesSet((line.split(SENTENCE_SPLIT_RE).filter((part) => part.trim()).pop() ?? '').replace(ALREADY_DONE_RE, ' '));
  }
  return { names, asked, fromProduceList, bareList };
}

/** 汇总出来的也是网页时，条目开头的「页面顶部加上导航」说的是新页面：这一段不用再查。它后面括号里、破折号后面的话各查各的，明说在改新报告哪一部分的才不查。 */
function withoutNewPageLayout(line: string): string {
  const segments = segmentsOf(line);
  const first = segments.find((segment) => segment.opensItem);
  if (!first || !PAGE_SPOT_FIRST_RE.test(first.text)) return line;
  const follows = (segment: Segment): boolean => segment.previous !== undefined && /[：:—–(]/u.test(segment.joint) && (segment.previous === first || follows(segment.previous));
  const onNewReport = (segment: Segment) => {
    const bulk = BULK_CHANGE_RE.exec(segment.text);
    return bulk !== null && ON_NEW_REPORT_RE.test(segment.text.slice(0, bulk.index));
  };
  return rewrite(line, segments.filter((segment) => segment === first || (follows(segment) && onNewReport(segment))).map((segment) => ({ segment, said: '' })));
}

/**
 * missing 里哪些只是读取输入。同时满足才算：
 * - 盘上：该文件早于本轮就在且非空；请求点了名、又不是点名产出的文件，本轮一个都没被写过（写过说明页面正在被改）；
 * - 产出：请求另外点名了产出，且每个都有着落（本轮写出，或自己仍记欠交）；
 * - 说法：请求从这几页取材或归纳它们（或把新产出另列一张清单），指着它们说的每一段话都只是读取、取材或保护。
 * 说法在原文上一段一段判断，不先删字：写在引号里、括号里、冒号和破折号后面的都算请求的一部分。
 * 已知漏查：另外的产出也是网页，改动要求没点明是哪几页，就按说新页面算（「……汇总成 说明.html。再做成响应式布局。」）。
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
  // 请求里点了名、本轮没写、解析器也没算欠交的文件：「把 a.html 的标题改成……」里的 a.html 就是这样，
  // 可这句话点到的还是清单里的页，名字得认得，不然整句读成在说新报告，另外两页跟着被放过。
  const wasWritten = (name: string) => input.produced.some((file) => `/${file.replace(/\\/g, '/')}`.normalize('NFC').endsWith(`/${name.normalize('NFC').replace(/^(?:~\/|\.\/|\/)+/u, '')}`));
  const alsoNamed = input.requestFiles.filter((name) => !input.missing.includes(name) && !wasWritten(name));
  const known = [...existing, ...alsoNamed].map((name) => escapeRegExp(basename(name)));
  const existingNames = new RegExp(known.join('|'), 'iu');
  const covered = coverRequest(unquoteNames(input.request.replace(/[\uE000-\uE002]/gu, ' ')).split('\n'), existingNames);
  if (!covered) return none;
  const lines = covered.map((line) => line.replace(/^(\s{0,8})\s*/u, '$1').replace(/(?<=\S)\s{2,}/gu, ' '));
  const filled = lines.filter((line) => line.trim());
  const endsWithName = (token: string, name: string) => token.normalize('NFC').endsWith(basename(name).normalize('NFC'));
  const isListed = (token: string) => [...existing, ...alsoNamed].some((name) => endsWithName(token, name));
  const labels = filled.filter((line) => LISTING_LINE_RE.test(line) && (line.match(FILE_NAME_RE) ?? []).some(isListed))
    .flatMap((line) => withoutNames(line).match(PAGE_LABEL_RE) ?? []);
  const pointers = [...known, ...labels];
  const { names: outputs, asked, fromProduceList, bareList } = namedOutputs(lines, new RegExp(pointers.join('|'), 'iu'));
  const separate = outputs.filter((output) => !isListed(output));
  if (!separate.some((output) => /\.html?$/iu.test(output))) pointers.push(BARE_PAGES);
  const names = new RegExp(pointers.join('|'), 'iu');
  const textOnly = separate.length > 0 && separate.every((output) => TEXT_ONLY_RE.test(output));
  const webReportAt = filled.findIndex((line) => separate.some((output) => /\.html?$/iu.test(output) && line.includes(output)));
  const introducesList = (index: number) => ENDS_WITH_COLON_RE.test(filled[index])
    && LISTING_LINE_RE.test(filled[index + 1] ?? '') && !REQUEST_WORD_RE.test(filled[index]);
  if (itemsAskForPages(filled, names) || filled.some((line, index) => {
    const kind = { listing: LISTING_LINE_RE.test(line), introducesList: introducesList(index) };
    const said = webReportAt >= 0 && index > webReportAt ? withoutNewPageLayout(line) : line;
    return said.split(SENTENCE_SPLIT_RE).some((sentence) => touchesListedFiles(sentence, kind, names)
      || (textOnly && !ABOUT_REPORT_RE.test(withoutNames(sentence)) && LOOK_CHANGE_RE.test(sentence))
      || (textOnly && !ENDS_WITH_COLON_RE.test(line) && !sentence.match(FILE_NAME_RE) && !DEFINITE_PAGES_RE.test(sentence) && splitClauses(sentence).some(asksOfBarePages)));
  })) return none;
  const isReadFrom = filled.some((line, index) => withoutNames(line).split(SENTENCE_SPLIT_RE).some((said) => CONDENSE_RE.test(said) && (!bareList || CONDENSES_CONTENT_RE.test(said) || DEFINITE_PAGES_RE.test(said)))
    || (ENDS_WITH_COLON_RE.test(line) && labelsMaterial(withoutNotes(line)) === 'source' && LISTING_LINE_RE.test(filled[index + 1] ?? '') && filled[index + 1].match(FILE_NAME_RE) !== null)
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
    && !asked.some((token) => namesExactly(token, file));
  if (input.produced.some(isEditedPage)) return none;
  const accounted = [...input.produced, ...input.missing.filter((name) => !inputs.has(name))];
  if (separate.length === 0 || !separate.every((output) => accounted.some((name) => namesExactly(output, name)))) return none;
  return inputs;
}
