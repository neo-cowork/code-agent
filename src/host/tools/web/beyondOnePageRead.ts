// The closed side of the single-page read: work one static read of the linked
// page cannot do. It covers page actions and sign-in, live rendering and
// repeated checks, other pages and sources, files and commands. List kinds of
// work here, never the things a user may ask about.
//
// Input comes from pageReadRequest.ts: lower case, the link is "@", words the
// user only mentions are "#". Chinese text also carries two markers: "»" where
// the user asks Neo to act (帮我 / 能不能) and "›" where a second step starts.

const END = '，。,!?！？；;：:\\n';
/** Any character inside one clause. */
const IN = `[^${END}.]`;
const any = (...sources: string[]) => new RegExp(sources.join('|'));

// A Chinese verb is an instruction at the start of a clause, right after the
// link, or behind 在…上 / 把… / 用…. After 的 / 怎么 / 能 it describes the page.
// Behind 帮我 every verb is an instruction. The word after the verb decides too,
// by kind of verb:
//   - 点击, 刷新, 核实 act on whatever follows (点击按钮), except in 点击量, 刷新率;
//   - 登录, 下载 also label parts of a page (登录按钮, 下载时间). A noun that can be
//     their object (下载报告) is a label only when the same clause asks about it;
//   - 修改, 分享 take nearly any noun as object, so all of those need the question.
// A service can also be the topic of a question (下载需要注册吗, 下单后多久发货).
const ZH_AT = `(?:^|[${END}、@#]|[@#](?:网站|网页|页面)?[上里中内]面?|(?:^|[${END}])(?:在|到|从|把|将|用|通过)${IN}{1,24}?|就)(?<!的|怎么|怎样|如何|何时|无法|不能|可以|能|会|被|已|没|未|不)`;
const ZH_ASKED = `(?=(?:(?!后|完|告诉|看看|一下|给|到)${IN})*?(?:什么|啥|哪|几|多少|谁|[吗呢？?]|怎么|如何|多[久长大]|是否|有没有))`;
const ZH_MEASURE = '的|了(?!解)|过(?!往|去|程)|率|量|数(?!据|字|量|码)|次数|频率|什么|哪';
const ZH_FORM_PART = '框|栏(?!目)|键|条(?!款|件)|法|按钮|说明|要求|格式|步骤|流程|方法|方式|指南|教程|规则|示例|限制';
const ZH_SUFFIX = `${ZH_MEASURE}|于|着|是(?!否)|吗|费|码|期|框|栏(?!目)|键|者|方(?!案|法|式)|人(?!员)|额|部(?!分|门|署)|宝|夹|法|区|板|多少|几|需(?!求)|要(?!闻|点)|有(?!关)|会(?!员|籍|议)|能(?!力)|可以|不|没`;
const ZH_DETAIL = '时间|日期|时长|截止|条件|要求|流程|步骤|方法|方式|说明|指南|教程|政策|规则|规定|标准|渠道|环境|情况';
const ZH_OBJECT = '页|按钮|入口|链接|地址|选项|功能|状态|格式|条款|协议|报告|结果|结论|记录|历史|摘要|建议|服务|价|权|平台|支持|收费|免费|成功|失败|错误';
const ZH_SERVICE_PART = '按钮|入口|链接|地址|选项|功能|状态|格式|时间|日期|时长|截止|条件|要求|流程|步骤|方法|方式|规则|标准|渠道|情况';
const ZH_TOPIC = `(?!后[多几]|(?:(?!后|完|看看|告诉|一下|会(?!员)|出现|看到|显示|弹)${IN}){1,10}(?:(?<!好|行)吗|要几|多少钱|多久|什么)(?:$|[${END}步天个]))`;
/** A verb that acts on what follows, unless that is one of `nouns`. */
const zhVerb = (verbs: string, nouns = '') => `${ZH_AT}(?:${verbs})(?![@#]?(?:${ZH_MEASURE}${nouns && `|${nouns}`}))|»(?:${verbs})`;
/** A verb that can also label part of the page. `parts` are labels even when nothing is asked. */
const zhService = (verbs: string, parts = '') => `${ZH_AT}(?:${verbs})(?![@#]?(?:${ZH_SUFFIX}${parts && `|${parts}`}|(?:${ZH_DETAIL}|${ZH_OBJECT})${ZH_ASKED}|(?<=发布|@..)(?:${ZH_DETAIL})))${ZH_TOPIC}|»(?:${verbs})`;
const ZH_FILE = '(?:ppt|幻灯片|演示|文档|文件|excel|word|pdf|csv|海报|视频|思维导图|脑图|网页|网站|小程序|程序|脚本|报告|周报|日报|邮件|推文)';
const ZH_MANY = '(?:各|每一?|所有|全部|多|这些|那些|这几|那几|其[他它余]|前[几\\d一二两三四五六七八九十]+|[\\d两三四五六七八九十]+)[篇条个则]?';
const ZH_OTHER_PAGE = `(?:${ZH_MANY}|关于我们?|联系我们?|定价|价格|招聘|帮助|登录|注册|详情|[上下]一个?|第[二两三四五六七八九十\\d]+个?|子|下级|二级|别的|另一个?|相关|列出的|链接[到的]|指向的)的?(?:子?页面|子?网页|子页|页|网站|站点)(?!脚|眉|码|数|边)`;
const ZH_OTHER_ITEM = `${ZH_MANY}(?:文章|帖子|新闻|博客|博文|链接)`;
/** 列出的前三个网页是哪些 only names the pages, which the listing page answers. */
const ZH_NAMED_ONLY = '(?!的?(?:名称|名字|标题|作者|网址|链接)|(?:分别)?(?:是|叫)(?:哪|什么|啥|谁))';

/** Reading other pages the linked page leads to, and nothing else. */
const ZH_LINKED_PAGES = any(
  `(?<!哪些|哪几个)${ZH_OTHER_PAGE}${ZH_NAMED_ONLY}|(?:多少|几)个?子?(?:页面|网页)|(?:列出|链接|指向)的#的?(?:内容|正文)|详情页`,
  `(?:总结|概括|归纳|阅读|读|看看|看完|翻译|打开|点开)${IN}{0,16}?${ZH_OTHER_ITEM}${ZH_NAMED_ONLY}|${ZH_OTHER_ITEM}${ZH_NAMED_ONLY}${IN}{0,6}(?:内容|讲|说|写|正文|摘要|全文)`,
);

const ZH_BEYOND = any(
  // Page actions, sign-in and transactions.
  zhVerb('点击|单击|双击|(?<![一二两三四五六七八九十几\\d要重优缺特观])点(?![击评名缀心出明题子滴状阵亮火燃餐菜单歌播数赞的])|按下|按(?=按钮|[一那这第]|确[定认]|提交|回车)|长按|摁|戳|轻触|敲(?=回车|一下)|勾选|选中|选(?=[第那这中一个])|拖动|翻到|切换|展开'),
  zhVerb('滑动|(?:往|向)[上下左右](?:滑|拉|翻|滚)|[滑滚拉](?:到|至)|(?:关[掉闭]|接受|同意|允许)(?=所有|全部|条款|协议|隐私|cookies?|弹窗|弹出|提示|广告|横幅)|登(?=上|一下|进)'),
  zhVerb('选择', `${ZH_FORM_PART}|标准|条件|题|权|理由|原因`),
  zhVerb('填写|填(?![空充补写报平满房料])|输入|滚动|下拉(?!菜单|列表|选项)|翻页|刷新', ZH_FORM_PART),
  '点击?一下|按一下|(?:点击?|点开)它|点进去|(?<![一两三几有差缺优重要观])点#|登进去|和点击(?!率|量|数|的)',
  zhService('登录|登陆|登入|注册|签到|打卡|提交|上传|下载|安装|购买|买|下单|付款|支付|结账|预订|预约|订(?=[一两三四\\d]?[个张份间桌]|票|餐|房|座|酒店|阅)|抢购?|关注|点赞|评论|留言|回复|投票|报名|申请', ZH_SERVICE_PART),
  zhService('收藏|转发|分享|发送|发布|发(?:给|到|邮件|[一个封条]|帖)|寄|打印|保存|存(?=到|成|为|进|入|下)|另存|导出|导入|写(?=入|进|到)|记(?=到|在|进|下)|加(?=到|入|进)|添加|放(?=到|进|入)|复制到|粘贴|同步|删除|删掉|修改|编辑|改成|运行|执行|启动|部署|编译|克隆|联系|打电话|配置|设置|搭建'),
  `[把将]${IN}{1,24}?(?:发给|发到|发送|存到|存进|保存|加到|加进|放到|记到|写进|写入)|»记到|发(?:我|到|给)?(?:邮箱|微信|群|手机|飞书|钉钉)|(?:提醒|通知|叫)我`,
  '我的(?:账号|帐号|账户|订单|购物车|余额|收件箱|消息|会员|积分|密码|个人)|(?:告诉我|查看?|看看)余额',
  // Live rendering, waiting, availability and repeated checks.
  zhVerb('渲染|截(?:个|张|一张)?[图屏]|监控|盯', '方法|方式|按钮|规则'),
  `截(?:个|张|一张)[图屏]|(?:等|待)${IN}{0,8}加载|等待?[\\d一二两三四五六七八九十几]+(?:秒|分钟)|加载(?:完|出|好|后(?!的))|长(?:什么|啥)样|实时(?=价|行情|汇率|股价|比分|数据|状态|画面|看|查|显示|监控)`,
  '(?:现在|还|正常)(?:能|可以)?(?:打开|访问)|(?:能|可以)(?:正常)?(?:打开|访问)[吗么]|@(?:是不是|是否)?(?:挂了|宕机|打不开|上不去)|变没变|有没有变化?|变了[吗没]',
  `(?:^|[${END}])(?:以后)?(?:每[天日周月晚早]|每个?(?:小时|工作日|星期)|每隔|每[\\d一二两三四五六七八九十]+个?(?:分钟|小时|天)|定期|定时|(?:明天|后天|今晚|下周|稍后|待会儿?)${IN}{0,6}(?:看|读|查|打开|总结))|(?:更新|变化?|降价|上新|补货)${IN}{0,4}(?:就|时|后)?(?:通知|提醒|告诉|叫)`,
  // Whole sites and other sources.
  `(?:第[一二三四五六七八九十\\d]+个?|每个?|里的|其中的)链接${IN}{0,3}(?:内容|讲|说|写|打开|点开)|整个网站|全站|整站|遍历|逐个|挨个`,
  zhVerb('抓取|爬取?|查证|核实|验证', '码|人|方法|方式|按钮|规则'),
  zhVerb('调研|研究|搜索|搜(?=一下|搜|出)', '者|人|所|框|栏(?!目)|按钮|功能|对象|方法|方式|条件|过程|目的|背景|结果|结论|报告|记录|历史|建议'),
  `(?:联网|上网|网上)(?=查|搜|核|验|确认|找|看|了解|怎么说)|全网|(?:百度|谷歌)一下|(?:其[他它]|别的)(?:网站|来源|渠道|媒体|资料|报道|地方)|(?:多|几)个来源|查${IN}{0,4}资料`,
  `(?:对比|比较)(?:一下)?@(?:和|与|跟|同)|@(?:和|与|跟|同)${IN}{1,20}(?:对比|比较|相比|区别|不同)`,
  `^@(?:这个?(?:网站|网页|链接))?(?:靠谱|可信|安全|正规|合法)[吗么]|说的${IN}{0,4}(?:对|准确|属实|是真的|可信|靠谱)[吗么]`,
  // Files, commands and an explicitly chosen route.
  `(?:做|写|制作?|转换?|整理|弄|生成|画|改写|输出|汇总|导出|总结)(?:成|为)(?:一?[个份篇张段])?${IN}{0,6}${ZH_FILE}`,
  `(?:${ZH_AT}|»)(?:做|写|制作|生成|画|创建|新建|出)(?:一?[个份篇张段]|一下)?${IN}{0,4}${ZH_FILE}`,
  `(?:^|[${END}»])用(?:浏览器|bash|终端|命令行|curl|wget|python|脚本|chrome|safari|playwright|puppeteer|selenium)|(?:在|派|放|转|交给)后台|浏览器(?:里|中)?打开|后台(?:打开|执行|跑|处理|运行|任务)`,
  // The address itself or the user's own code, not the page.
  `(?:@|网址|链接|地址)(?:这个?(?:链接|网址|地址))?(?:本身)?的?(?:顶级)?(?:域名|端口)|(?:网址|链接|地址)${IN}{0,6}(?:https?|有效|合法|格式)|我的(?:脚本|代码|程序|服务器|项目|网站|应用)`,
);

// An English verb is an instruction at the start of a clause or after "and".
// The kinds match the Chinese ones: "click links" acts on the links, while
// "login form" and "submit button" label parts of the page.
// One that doubles as a noun also needs an object: "the title and post date"
// names a field, "and post it" does not.
const EN_AT = '(?:^|[,;:!?\\n(]\\s*|\\.\\s+|\\b(?:and|then|also|please|you to|@ to) |^(?:open|visit|go to|read|look at|check) @ )(?:(?:then|also|please|just|go|now|help me|try to) )*';
const EN_DESCRIBES = '(?! (?:buttons?|links?|forms?|fees?|process|steps?|requirements?|required|needed|instructions?|deadlines?|dates?|rates?|counts?|options?|polic(?:y|ies)|labels?|fields?|text|title|hours|page|box|status|numbers?|size|speed|url|price|time|findings?|results?|papers?|team|questions?|methods?)\\b)';
const EN_OBJECT = '(?= ?(?:[@#]|(?:it|them|this|that|these|those|the|an?|my|me|us|him|her|all|any|every|each|some|one|two|three|\\d+|our|your|to|into)\\b))';
const EN_MEASURE = '(?! (?:rates?|counts?|speed|depth|size|times?|through|bars?|fees?|costs?|instructions?|requirements?)\\b)';
const EN_CONTROL = '(?! (?:buttons?|labels?|fields?|box|page|fees?|process|steps?|requirements?|required|needed|instructions?|deadlines?|dates?|rates?|counts?|options?|polic(?:y|ies)|hours|size|speed|time|price)\\b)';
const enVerb = (verbs: string, nouns = EN_DESCRIBES) => `${EN_AT}(?:${verbs})\\b${nouns}`;
const EN_FILE = '(?:slides?|slide ?show|slide deck|deck|presentation|power ?point|pptx?|docx?|document|word (?:doc|document|file)|files?|spreadsheet|excel(?: \\w+)?|xlsx|csv|pdf|video|podcast|poster|infographic|report|newsletter|e-?mail|web ?site|web ?page|app|script|program|blog post)';
const EN_MANY = '(?:each|every|all(?: of)?(?: the| its)?|other|another|both|multiple|several|many|various|linked|listed|child|related|next|previous|remaining|(?:first|last|top|next) (?:\\d+|two|three|four|five|six|seven|eight|nine|ten|few)|\\d+|two|three|four|five|six|seven|eight|nine|ten) (?:[\\w-]+ ){0,2}?';
const EN_ITEM = '(?:articles?|posts?|stories|links?|items?|entries)\\b';
const EN_PAGES = '(?:(?:web ?)?pages?|(?:web ?)?sites?)\\b';

const EN_LINKED_PAGES = any(
  "\\b(?!(?:web|home|landing|front|main|this|that|the|whole|entire|full|same|single|current|start|title|one|a) )(?:[a-z'-]+|#) page (?:of|on|from)\\b|\\band (?:the|its) (?!web|home|landing|main|whole|entire)(?:[a-z'-]+|#) page\\b",
  `\\b(?:pages?|sites?|articles?|links?|that|which) (?:it|@|this page|this site|the page) links? to\\b|\\b(?:articles?|posts?|stories|pages?|sites?) linked (?:from|on|to|in|by)\\b|\\bsub-?pages?\\b|\\bhow many (?:web ?)?pages\\b|\\bbehind (?:the |each )?(?:\\w+ )?links?\\b`,
  `\\b(?:summari[sz]e|read|open|explain|translate|review)\\b${IN}{0,30}?\\b${EN_MANY}${EN_ITEM}|\\b(?:contents?|summary|text) of (?:the )?${EN_MANY}${EN_ITEM}|\\bdo (?:the )?${EN_MANY}${EN_ITEM}${IN}*\\b(?:say|cover|discuss)\\b`,
  '\\b(?:summari[sz]e|read|visit|translate) (?:each|all|both|every one)(?: one| of them)?(?=$|[,.;!?\\n])|\\b(?:whole|entire) (?:web ?)?site\\b|\\bsite-?wide\\b|\\b(?:on|across|throughout) the site\\b(?! ?@)',
);

const EN_BEYOND = any(
  // Page actions, sign-in and transactions.
  enVerb('click|tap|double-click|right-click|hover|scroll|swipe|drag|dismiss|fill|tick|uncheck|curl', EN_MEASURE),
  enVerb('hit (?:submit|enter|return|search|play|next|ok|save|send|go)|(?:accept|reject|allow|close) (?:all )?(?:cookies?|pop-?ups?|banners?)|check (?:the |that |this )?(?:\\w+ )?(?:check)?box(?:es)?|pick (?:the |an? )?(?:\\w+ )?(?:option|button|tab|item|date|size|colou?r)|proceed'),
  enVerb('submit|buy|purchase|send|delete|deploy', EN_CONTROL),
  enVerb('log ?(?:(?:me|us|back) )?(?:in|on|out|into)|login(?= (?:to|at|on|with)\\b)|sign (?:(?:me|us|back) )?(?:in|into|up|on|out)|register|authenticate|enrol+|subscribe|unsubscribe|install'),
  enVerb(`(?:press|hit|push|select|choose|enter|type|run|execute|e-?mail|text|message|watch|track|pay|save|download|upload|book|order|reserve|rent|post|publish|tweet|reply|share|forward|print|call|move|add|update|edit|change|store|schedule|export|import|contact|like|follow|play|attach|insert|put(?!.* (?:in|into) an? (?:table|list))|paste|rename|remove|accept|agree|close|cancel|toggle|expand|switch|join|donate|claim|redeem|leave)${EN_OBJECT}`),
  enVerb('(?:press|select|choose|enter|type|toggle|expand|switch) (?:buttons?|links?|options?|items?|tabs?|menus?|text|numbers?|dates?|values?)'),
  enVerb('(?:save|download|upload|print|post|publish|e-?mail|share|forward|export|import|store|edit|remove) (?:results|findings|files|images|links|pages|numbers|text|content|data|answers|everything)|(?:save|print) page'),
  enVerb('(?:apply|pay|vote|reply|respond|watch|search) (?:for|to|on)|type \\w+ into|order \\w+ from|get me (?:a |some |\\w+ )?tickets?|(?:message|text|ping|slack|dm) [a-z]+ (?:the|that|about|an?|it)|do (?:what|it|this|that|the same)'),
  '(?:^|[.,;!\\n] ?|and )(?:comment|reply|share|post|e-?mail)(?:$|[.!])',
  "\\b(?:open|visit|follow|go to|expand)(?! (?:the |this |that )?(?:web ?)?page\\b)(?: [\\w'-]+| #){0,4} (?:links?|buttons?|tabs?|menus?|pages?|articles?)\\b(?! ?:? ?@)",
  '(?<!\\bsays? (?:that )?)\\b(?:happens?|appears?|shows? up|opens?|changes?|comes? up|pops? up) (?:when|if|after|once) (?:i|you|we)\\b',
  '\\bmy (?:accounts?|orders?|profile|inbox|messages|balance|cart|dashboard|subscription|password|credentials)\\b',
  // Live rendering, waiting, availability and repeated checks.
  enVerb('render|refresh|reload|monitor', EN_MEASURE),
  enVerb('load @|wait|notify me|alert me|remind me|ping me|(?:take|grab|capture|get|send me|show me) (?:an? )?(?:\\S+ )?screen ?shot|screenshot'),
  '\\b(?:after|once|when|until|till) (?:it|@|the page|everything)(?: has| is| have)?(?: fully| finished| finishes)? load|\\bfully loads?\\b|\\bwhat (?:does|do) @ look like|\\bhow (?:does|do) @ look\\b|\\bhow (?:it|@) looks?\\b|\\blooks? like on\\b|\\bwith (?:javascript|js) (?:enabled|on)\\b',
  '\\b(?:real[- ]?time|live) (?:prices?|scores?|data|feed|stream|status|counts?|values?|updates?|version|view)\\b',
  '\\b(?:is|are) (?:@|(?:the|this) site|if @) (?:currently |still )?(?:down|up|online|offline|working|reachable|accessible|loading|blocked)\\b|\\b(?:if|whether) (?:@|the site) is (?:down|up|online|offline|working|reachable)\\b',
  '\\bhow (?:fast|quickly|slowly?) (?:does|is) @|\\b(?:status|headers?|response code) (?:code )?(?:does|did) @ (?:return|send|give|respond)',
  `\\bknow (?:when|once|whenever|if) ${IN}*\\b(?:changes|updates|is updated|drops|is back|is available)\\b|\\b(?:tell me|let me know) (?:if|when|once|whenever) (?:@|it|the \\w+(?: (?:of|on) @)?) (?:ever )?(?:changes|updates|is updated|drops|is back)\\b`,
  '\\b(?:check|read|look at|open|visit|fetch) @ (?:again|tomorrow|later|tonight|in an? )',
  // Whole sites and other sources.
  enVerb('crawl|scrape|spider|traverse|navigate|verify|validate|fact-?check|cross-?check|double-?check', EN_MEASURE),
  enVerb('(?:scan|test|probe|audit) @ for (?:security|vulnerabilit\\w*|malware|virus\\w*|exploits?)|research|investigate|google|search the (?:web|internet)|search @ for(?! (?:the |any |an? )?(?:mentions?|words?|phrases?|#))'),
  '\\b(?:other|another|additional|more|multiple|independent|external) (?:sources?|references)\\b|\\bcompare (?:@|it|this) (?:with|to|against|and)\\b|@ (?:vs\\.?|versus)\\b',
  '\\bis @ (?:an? )?(?:safe|legit\\w*|trustworthy|reliable|credible|secure|scam|fake)\\b|\\b(?:what @|it) says is (?:true|accurate|correct|right)\\b',
  // The address itself, a raw HTTP request or the user's own code, not the page.
  '\\b(?:domain|tld|scheme|protocol|host ?name|port)(?: name)? (?:of|in) (?:the (?:url|link|address) )?@|\\bis @ (?:an? )?(?:valid|well-formed|https?)\\b|\\b(?:url|link|address) (?:itself )?(?:is|uses) (?:an? )?(?:valid|https?|secure)\\b',
  `\\b(?:send|make|issue|perform) (?:an? )?(?:get|post|put|patch|delete|http) request\\b|(?:^|[.,;\\n] ?|\\band )(?:post|put|patch|delete) ${IN}*to @`,
  '\\bmy (?:script|code|app|server|program|repo|project|web ?site|site|api)\\b|\\bhow (?:do|can|should|would|to) (?:(?:i|we|you) )?(?:parse|scrape|crawl|fetch|curl|call|embed|deploy|host|block|redirect|ping|proxy|mirror) @',
);

// Inside a question these describe the page ("is it available as a PDF"), so
// they refuse only sentences that give an instruction.
const EN_INSTRUCTION_BEYOND = any(
  enVerb(`(?:write|create|make|build|generate|design|produce|draft|compose|prepare|compile)(?: (?:me|us|up))?(?: (?:an?|the|some))?(?: (?!of|from|on|about|in|for|with|that|summar)[\\w-]+){0,3} ${EN_FILE}`),
  `\\b(?:into|as|to) (?:an? |my )?(?:\\w+ )?${EN_FILE}\\b(?! ?@)|\\bin an? (?:google (?:docs?|sheets?|slides)|word doc(?:ument)?|pdf|spreadsheet)\\b|\\b(?:to|into|in|as) \\S+\\.(?:md|txt|docx?|xlsx?|pptx?|pdf|csv|json|html)\\b`,
  '\\b(?:to|into|in|on) my (?:notes?|list|calendar|reminders?|to-?do|docs?|documents?|drive|desktop|folder|files?|clipboard|inbox|phone|blog)\\b',
  '\\b(?:in|with|via|using|use) (?:the |an? |my |your )?(?:web ?)?(?:browser|chrome|safari|firefox|playwright|puppeteer|selenium|bash|terminal|shell|command line|curl|wget|http_request|python)\\b|\\bin the background\\b(?! image)',
  '\\b(?:every|each) (?:\\d+ )?(?:other )?(?:day|morning|evening|night|week|weekday|month|hour|minute|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\\b|@ (?:daily|hourly|weekly|monthly)\\b',
  `\\b(?:online|elsewhere|on the web(?! ?page)|on the internet|on (?:google|bing|reddit))\\b|\\b(?:and|also|plus) ${IN}*\\b(?:weather|forecast|stock price|exchange rate)\\b${IN}*\\b(?:today|now|tonight|tomorrow)\\b`,
);

const EN_PAGE_SET = new RegExp(`\\b${EN_MANY}${EN_PAGES}`);
/** "What are the first three pages listed on @" only names the pages. */
const EN_NAMED_ONLY = any(
  `^(?:what are|which are|list|name|tell me|show me|give me|find)(?: (?!of\\b)[\\w-]+){0,5} ${EN_PAGES}(?!.*\\b(?:say|about|contents?|cover|summary)\\b)`,
  `^(?:which|what) (?:other )?(?:[\\w-]+ )?${EN_PAGES}`, '\\bdoes @ (?:link to|mention|list|name|reference|recommend)\\b',
);
const ANOTHER_SITE = /(?:\b(?:and|with|or|to|vs\.?|versus)|[和与跟同及、]) ?(?:www\.)?[a-z0-9-]+\.(?:com|org|net|edu|gov|io|ai|co|cn|dev|app|info)\b/;

/**
 * What the request needs besides one static read: only other pages it leads to,
 * or any other kind of work.
 *
 * @param text the request with English spacing
 * @param zh the same request without spaces around Chinese, with "»" and "›"
 * @param instructions the sentences of `text` that are not questions
 */
export function workBeyondOnePageRead(text: string, zh: string, instructions: string[]): 'linked-pages' | 'other' | undefined {
  const plainZh = zh.replace(/›/g, '');
  if (ZH_BEYOND.test(plainZh) || EN_BEYOND.test(text) || ANOTHER_SITE.test(text)
    || instructions.some(sentence => EN_INSTRUCTION_BEYOND.test(sentence))) return 'other';
  if (ZH_LINKED_PAGES.test(plainZh) || EN_LINKED_PAGES.test(text)
    || (EN_PAGE_SET.test(text) && !EN_NAMED_ONLY.test(text))) return 'linked-pages';
}
