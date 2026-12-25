// ============================================================================
// Can the chat reply alone settle this goal?
//
// Gate 0 asks this when a completion request claims no files or commands. The
// answer comes from what the goal asks to be done (save, create, edit, run), not
// from how a word is spelled: `Node.js` and `TCP/IP` are topics until something is
// saved, created or edited under that name. When in doubt the answer is no, and
// gate 0 bounces the empty claim, which costs at most a couple of turns.
//
// Some text is left out of the checks: quotes, material to translate, refusals, the
// subject of a question. Only the part known to be that is left out. What stands
// before and after it is checked like the rest of the goal.
// ============================================================================

import { analyzeRequestedOutputs, extractRawExternalPathTokens } from './requestedOutputParser';

const QUOTED_TEXT = /「[^」\n]+」|『[^』\n]+』|“[^”\n]+”|‘[^’\n]+’|"[^"\n]+"|`[^`\n]+`/gu;

// ---- Where the result goes -------------------------------------------------
const IN_CHAT = /(?:在|到|于)\s*(?:当前|本次?|这个?|此|我们的?)?\s*(?:对话|聊天|会话)(?:框|窗口)?(?:里面?|中|内|上)?|(?:当前|本次|这个|此)\s*(?:对话|聊天|会话)(?:里面?|中|内)?|\bin (?:(?:this|the|our|current|the current) )?(?:chat|conversation)\b(?! (?:app|page|window|component|ui|server|view|list)\b)|\bin (?:your|the|a|one|this) (?:chat )?(?:reply|answer|response|message)\b/iu;
// “写一段祝福，直接回复我” names no place, but the answer still comes back as a reply.
const DIRECT_REPLY = /在(?:这里|这儿)\s*(?:告诉|回复|回答|答复)|直接\s*(?:在这里\s*)?(?:回复|答复|回答|告诉我|回我|发我|发给我|说|讲|念|列|写出来|贴出来)|(?:回复|答复|回答|发)(?:给)?我(?:就行|就好|就可以|即可)?\s*$|(?:回复|告诉我)(?:就行|就好|就可以|即可)|[写发贴回说放]在?(?:这里|这儿)|\b(?:reply|respond|answer|tell me|write it|post it|say it|send it|put it) (?:right |directly )?here\b|\b(?:just|simply|only) (?:reply|respond|answer|tell me|say)\b|\b(?:reply|respond|answer) (?:directly|to me|with (?:it|just|only))\b/iu;
// Text given in the goal itself: reworking it is writing, and what follows its colon is material.
const GIVEN_TEXT = /(?:这|下面|以下|下列)[^，,：:]{0,4}(?:话|文字|文案|诗|内容|句子|段落|标题)|□|\b(?:this|the following) (?:sentence|paragraph|text|phrase|passage|title)\b/iu;
const REWORKS = /评估|分析|看看|想想|猜|拆解|理一理|梳理|判断|翻译|润色|改|扩|缩|精简|简化|续写|仿写|纠正|校对|总结|概括|归纳|解释|评价|点评|告诉|回复|回答|答复|通顺|\b(?:translate|rewrite|rephrase|paraphrase|polish|proofread|correct|shorten|simplify|expand|summari[sz]e|explain|reply|respond|answer|tell)\b/iu;
// “修改以下内容：把端口改成 80” lists changes to make, not a text to improve.
const LISTS_CHANGES = /改[^，：]*(?:以下|下面|下列|这)[^，：]{0,4}内容/u;
// “评估一下这个想法：给宠物做体检” gives the idea after the colon; “看一下这个任务：…” gives work to do.
const GIVEN_CASE = '(?:评估|分析|点评|评价|看看|想想|猜|拆解|理一理|梳理|判断)[^，,：:\\n]{0,6}[这那][个份些种](?![^：:\\n]*(?:任务|需求|命令|指令|待办|清单))';
const GIVEN_MATERIAL = new RegExp(`((?:${GIVEN_TEXT.source}|${GIVEN_CASE}|(?:翻译|润色|\\btranslate\\b)(?![^\\n]*(?:命令|指令|输出|结果|日志|文件|文档|网页|\\b(?:commands?|outputs?|results?|logs?|files?|documents?|pages?)\\b)))[^：:\\n]{0,60})(?<!要求|标准|步骤|注意|条件|后|requirements?|steps?|notes?)[：:]\\s*(□(?:\\s*(?:[、,，]|和|与|\\band\\b)?\\s*□)*)?([^。；;！!？?\\n]*)`, 'giu');
const EVERY_IN_CHAT = new RegExp(IN_CHAT.source, 'giu');
const EVERY_DIRECT_REPLY = new RegExp(DIRECT_REPLY.source, 'giu');
const REPLY_NOUN = /回复|回答|答复|\b(?:reply|answer|response)\b/iu;

// ---- Text that describes instead of asking ---------------------------------
const NUMBER = '[一二两三四五六七八九十几\\d]';
const PRODUCED = '创建|新建|生成|保存|写|运行|执行|修改|改动|调用|使用|访问|产生';
const REFUSAL = `(?:无需|无须|不需要?|不用|不必|不要(?!忘|只|仅|光)|不得(?!不)|不准|不许|(?<![分个特区识鉴告离辨差类级性国派各])别(?!忘|只|仅|光|的|人|名)|请勿|切勿|禁止|避免`
  + `|(?:没有|没|未|(?<!不[得能可])不)(?=${PRODUCED})`
  + `|\\b(?:without|no need|do not|don['’]t|never|must not|should not|shouldn['’]t|need not|avoid)\\b(?! (?:forget|just|only)\\b)`
  + `|(?<!\\bthere (?:is|are) )(?<!\\bif )\\bno (?:new |extra |other )?(?:files?|documents?|commands?|terminal|tools?|code)\\b(?! exists?\\b))`;
const REFUSAL_ENDS = '而是|但是?|不过|然后|并|\\b(?:but|instead|then|rather|and)\\b|\\.(?:\\s|$)';
const NEGATED_SPAN = new RegExp(
  // “不用问我直接保存” turns down the question, not the saving; in “不要直接保存” the same word is part of the refusal.
  `${REFUSAL}(?:\\s|直接|帮我|替我|给我|请|再|你|我|\\b(?:just|please|simply|to|me)\\b)*`
  + `(?:(?!${REFUSAL_ENDS}|也(?!许)|顺便|顺手|另外|直接|帮我|替我|请你|(?<=避免[^，]{1,12})[把将]|\\b(?:also|plus|just|please|simply)\\b)[^，,。；;！!？?\\n])*`,
  'giu',
);
// “不要在对话里直接回复「不通过」” forbids the quote, however the reply is worded in between.
const FORBIDDEN_SPAN = new RegExp(`${REFUSAL}(?:(?!${REFUSAL_ENDS})[^，,。；;！!？?\\n])*`, 'giu');
// “没保存到桌面不要回复” and “do not finish without running the tests” ask for exactly what they seem to refuse.
const DOUBLE_NEGATIVE = new RegExp(
  `(?:没有?|未|不)(?:${PRODUCED})[^，,。；;！!？?\\n]*(?:不要|别|不许|不准|不得|不能)(?:急着)?(?:回复|回答|答复|告诉|结束|停|完成|收尾)`
  + `|\\b(?:do not|don['’]t|never)\\b[^,.;!?\\n]*\\b(?:reply|respond|answer|finish|stop|complete|end|tell)\\b[^,.;!?\\n]*\\b(?:without|until|unless|before)\\b`,
  'iu',
);
const CLAUSE_BREAK = /(?:[，,。；;！!：\n]|:(?!\d))+|(?<=[?？])|(?<=[\p{L}\p{N}]{2}|□)\.(?=\s|$)|然后|接着|随后|(?<!合)并且?|同时|而是|但是?|(?:完成?|好)?(?:之后|以后|后)(?=\s*(?:再|直接|在|把|将|告诉|回复|请|用))|\b(?:and|then|but|instead)\b|(?<=(?:^|[,.;!?\n])\s*(?:(?:please|just|only) )*(?:reply|respond|answer)\b[^,.;!?\n]{0,30})\b(?:after|once) you(?:['’]ve| have)?\b/iu;
// What follows is the subject being explained, not something to carry out.
const HOW_TO = /如何|怎么|怎样/u;
const HOW = /(?<!无论|不管|不论)(?:如何|怎么|怎样)|为什么|为何|\bhow\b(?! (?:many|much|big|large|full|long|old)\b)|\bwhy\b|\bways? to\b/iu;
// “起一个名字” finds a name; “起一个项目” starts one.
const PROJECT_ZH = '(?:项目|工程|分支|环境|工作区|数据库|账号|账户|服务|容器)';
const NAMES_ZH = `起(?![^，]*${PROJECT_ZH}\\s*$)`;
const TALK_ZH = '回复|答复|回答|作答|告诉|解释|讲解|讲讲|讲(?=一|个|清|明白)|说(?=说|出|一|清)|说明(?!书|文档|页|文件)|介绍(?!页|文档|稿|信|视频|图)|描述|列出|列举|总结|概括|翻译|推荐|比较|对比|复述|重复|引用|评价|解读|计算|判断|陪我(?:玩|聊|练)|(?:想|' + NAMES_ZH + '|取)(?=个(?!办法)|出|名|' + NUMBER + ')';
const TALK_EN = '\\b(?:reply|respond|answer|tell|explain|describe|list|name|say|summari[sz]e|translate|compare|recommend|suggest|come up with|make up|brainstorm|think of|define|outline|discuss|quote|repeat|what|who|when|where|which|whether|use (?:an? |some |simple |plain )*(?:metaphor|analogy|example|story|comparison|words|language|terms|emoji)s? to (?:show|illustrate))\\b';
const QUESTION = '(?<!(?:无论|不管|不论|随便)[^，]{0,3})(?:什么|哪)|是否|是不是|多少|吗|谁|[?？]$';
const ADVICE = '文案|大纲|简介|口号|名称|写法|建议|方法|步骤|技巧|思路|理由|原因|想法|点子|例子|示例|区别|好处|优点|缺点|要点|标题|名字|含义|意思|方案|流程|注意事项';
const TOPIC_START = new RegExp(`${TALK_ZH}|${TALK_EN}|${QUESTION}|(?:给我|给出|提供|列|想|写)(?=[^，]*的?(?:${ADVICE})$)`, 'iu');
// In “把 X …” the verb comes last, so a noun such as 总结 inside X is not the request.
const TALK_AFTER_BA = /告诉|回复|回答|答复|发给我|翻译|列出|(?:总结|概括|解释|介绍|说明)(?=成|为|一下|给)/u;
const WORDING_AFTER_BA = /排(?!版|查|除)|分类|归类|打个?分|[编串拼连]成|(?:放|控制|限制)在|当作|当成|看作|作为|分成|说/u;
const IS_BA = /^\s*(?:请|帮我|再|最后|先|\s)*[把将]/u;

// ---- What the goal asks to be done -----------------------------------------
const LEAD_WORDS = '\\s|(?:如果|要是)(?:方便|可以|可能|行|没问题|有空)(?:的话)?|请|麻烦|帮我|帮忙|替我|给我|你|先|再|就|只|仅|也|还|去|来|要|需要|必须|直接|重新|尝试|试着|开始|继续|手动|自动|顺便|顺手|顺带|另外|此外|或者?|以及|所以|最后|最终|后|之后|、';
const LEAD_ZH = `(?:${LEAD_WORDS})*`;
const LEAD_EN = '(?:\\s|or|plus|if (?:possible|you can|convenient)|please|kindly|just|only|also|now|first|next|finally|go ahead|(?:can|could|would|will) you|help me|let[\'’]s|i (?:want|need|would like) you to|(?:you )?(?:must|should|need to|have to))*';
const PREPOSITION = '(?:(?:在|用|使用|通过|从|到|把|将|对|给|为|按|根据|基于)(?:(?!给我|给出|列)[^，]){0,60}?|\\b(?:in|on|from|using|use|with|open) [^,]{1,60}?[ ]?)?';
const requestStart = (zh: string, en: string) =>
  new RegExp(`^${LEAD_ZH}${PREPOSITION}${LEAD_ZH}(?:${zh})|^${LEAD_EN}(?:${en})\\b`, 'iu');
const ACT_ZH = '保存|另存|建(?=一?[个份])|存(?=为|到|成|入|进|在|下|好|一|个|起|[档盘](?!点|位|率|记录))|导出|导入|下载|上传|运行(?!时|原理|机制)|执行(?!官|摘要|力|者)|跑(?!步|车|鞋|道|题|偏|腿)|启动|重启|停止|关闭|打开|进入|登录|安装|卸载|编译|构建(?!工具|者)|打包|部署|测试(?!报告|用例|题)|修复|修(?=一下|好|掉)|重构|删除|删掉|移除|移动|移到|清理|清空|重命名|替换|添加|新增|加(?=一|个|上|入)|提交|推送|发布|发送|发(?=到|往|一|邮件|消息|条|给(?!我))|点击|截图|复制|开发|搭建|实现|配置|设置|安排(?![^，]*(?:顺序|计划|行程|菜单))|预约|预订|备份|同步|归档|合并|读取|打印|填写|迁移|升级|扫描|抓取';
const ACT_EN = 'save|store(?= (?:it|them|this|that|the|a|an|my)\\b)|archive|keep (?:a|one) copy|export|import|download|upload|run|re-?run|execute|launch|(?:re)?start (?:the|my|a|up)|install|compile|deploy|test|fix|debug|edit|update|modify|refactor|delete|remove|rename|move|copy|replace|commit|push|publish|send|email|open|click|log ?in|configure|set up|implement|develop|clean|back up|merge|read|print|fetch|schedule|book';
const ACT = requestStart(ACT_ZH, ACT_EN);
const WRITE_ZH = '写(?!作|法|手|过|字|真)|拟(?=个|份|' + NUMBER + ')|撰写|起草|改写|润色|编(?=一|个|写)|生成(?!式)|输出|做(?=个|份|张|出|' + NUMBER + ')';
const WRITE_EN = 'write|draft|compose|rewrite|put|(?:create|make|generate|produce|prepare)(?= (?:me )?(?:a|an|one|two|three|four|five|some|\\d+)\\b)';
const WRITE = requestStart(WRITE_ZH, WRITE_EN);
const SHAPE_ZH = '做(?!什么|到)|制作|创建|新建|设计|画|绘制|整理|改(?=成|为|一下|得|掉)|修改|更新|编辑|优化|转(?=成|为|换)';
const SHAPE_EN = 'create|make|generate|produce|prepare|improve|design|draw|build|organi[sz]e|convert|turn';
const SHAPE = requestStart(SHAPE_ZH, SHAPE_EN);
// “under 50 words” is a length; Word the program follows “in” or “as”, or stands next to 版 or “document”.
const WORD = '(?<=(?:\\b(?:in|as|to|into|using)|[\\p{Script=Han}，、])\\s*)Word(?![a-z])|\\bWord(?=\\s*\\p{Script=Han}|\\s+(?:docs?|documents?|files?|version|format)\\b)';
// “a Word” and “Microsoft Word” are the program, “the word hello” is not, so here the capital counts.
const WORD_PRODUCT = /\b(?:Microsoft|MS)\s*Word\b(?:\s+(?:docs?|documents?|files?)\b)?|(?<=\b(?:an?|one|my|this|that|another|new)\s+)Word\b(?!\s+(?:docs?|documents?|files?|version|format)\b)|(?<=\b(?:[Mm]ake|[Cc]reate|[Pp]roduce|[Pp]repare|[Gg]enerate)\b[^,.\n]*\ba\s+)word(?=\s+(?:of|from|out of)\s+(?:these|this|my|our|the)\b)/gu;
const ARTIFACT = `(?:(?:文件(?!系统)|附件|文档|网页|网站|页面|桌面|PPT|PowerPoint|Keynote|Google Sheets?|${WORD}|Excel|PDF|幻灯片|演示文稿|电子表格|图片|照片|头像|壁纸|图标|插画|海报|视频|音频|动画|应用|小程序|软件|(?<!(?:玩|来)[^，]{0,6})游戏|看板|仓库|目录|文件夹)(?!\\s*(?:名|标题|设计|开发|大纲|文案))|\\b(?:files?|attachments?|documents?|docs?|web ?(?:page|site)s?|(?<!-)pages?|sites?|slides?|slide deck|presentations?|spreadsheets?|images?|pictures?|photos?|posters?|videos?|apps?|applications?|games?|dashboards?|repos?|repository|folders?|directory|desktop)\\b)`;
const CODE = '(?:脚本|程序|代码|函数|接口|组件|模块|功能|插件|服务|测试|\\b(?:script|program|code|function|component|module|feature|plugin|service|tests?)\\b)';
const ABOUT = /关于|有关|介绍|说明|解释|描述|\b(?:about|of|for|on|explaining|describing|that)\b|(?<=\b(?:reminder|slogan|message|tip|wish)s?) to\b(?! (?:an?|the|my|our|disk|save|store|put|print|export|be)\b)/iu;

// ---- Requests that count wherever they appear in a clause ------------------
const ELSEWHERE = [
  /(?:保存|另存|导出)(?:到|为|成|进|入|在)|(?:写|存|输出|记录?)(?:入|进|至|到)(?!\s*(?:\d|(?:当前|本|这个?|此)?\s*(?:对话|聊天|会话|回复|正文)))/u,
  /\bsav(?:e|ing) (?:it|them|this|that|the|my|a|an)\b[^,]*\b(?:to|as|in|into|on)\b/iu,
  new RegExp(`(?:写|做|制|整理|生成|转换?|放|存|汇总|归纳|总结|记录?)(?:作|成|为|到|进|入|在)[^，]{0,12}?${ARTIFACT}`, 'iu'),
  /(?:用|使用|在|打开|通过|进入)[^，]{0,6}(?:终端|命令行|控制台|shell|bash)/iu,
  /\b(?:use|using|in|via|from|open) (?:the |a |your |my )?(?:terminal|shell|command line)\b/iu,
  /(?:当前|现在)的?\s*(?:git\s*)?(?:工作)?(?:目录|文件夹|工作区|分支)[^，]{0,4}是(?:什么|啥|哪)(?!意思)/u,
  // “a poem about spring as a PDF”: the format stands after the subject.
  new RegExp(`(?<!\\b(?:what|means?|meaning)\\b[^,]*)\\b(?:as|into) (?:an? |the )?(?:[\\w-]+ )?${ARTIFACT}|\\bin (?:Word|(?:an? )?(?:PDF|PPT|PowerPoint|Excel|Word document|spreadsheet|slides))(?: format)?\\s*$`, 'iu'),
  // “reply with a PDF of the summary”: the reply itself is to be a file.
  /\b(?:reply|respond|answer)\b[^,]*\bwith (?:an? |the |my )(?:[\w-]+ )?(?:PDF|PPT|PowerPoint|Excel|Word document|spreadsheet|slide deck|documents?|files?|images?|pictures?|posters?|videos?|attachments?)\b(?! (?:name|title|idea|description|caption|prompt|format)s?\b)/iu,
  new RegExp(`(?:回复|答复|发|传)(?:给)?我\\s*一?[份个张段]\\s*(?:[^，的]{0,6}\\s)?${ARTIFACT}(?!\\s*(?:的|名|推荐|建议|点子))`, 'iu'),
  new RegExp(`(?:关于|有关|介绍|说明|解释|描述)[^，]*的\\s*[^，的]{0,6}${ARTIFACT}\\s*(?:版|稿)?\\s*$`, 'iu'),
  /^\s*(?:也|还|最好|必须|需?要|得)+能够?(?:直接|随时)*(?:保存|下载|上传|打印|安装|导出|存)/u,
  // A result can only be reported once the command has run.
  /(?:运行|执行|跑)(?!过)[^，、]{0,40}(?:结果|输出|日志|报错)|的(?:运行|执行)(?:结果|输出)|(?:测试|构建|编译)[^，]{0,4}通过(?!什么)|退出码/u,
  /(?<![\w./-])[a-z][\w-]*(?: [\w.:/-]+){1,4}\s*(?:的(?:输出|结果)|通?过(?:了|没)|报错)/u,
  /(?<![\w./-])[a-z][\w-]*(?:\/[a-z][\w-]*)+\s*(?:里面?|下面?|中|目录)有/u,
  /\boutput of\b|\bresults? (?:of|from) (?:running|executing|the (?:command|tests?|build|script))\b|\b(?:tests?|build) pass(?:es)?\b|\bexit code\b/iu,
];
// What a command would print, or what is on this machine, cannot be known without looking.
const COMMAND = /(?<![\w./-])(?:git|npm|npx|pnpm|yarn|node|python3?|pip3?|pytest|cargo|docker|kubectl|brew|curl|tsc|eslint|vitest|jest|make (?=test|build|install)|go (?=run|test|build))\s*[a-z-][\w.:/-]*/u;
const LOCAL_STATE = /(?:这个|本|咱们?的?)\s*(?:项目|仓库|代码库|工程)|(?:最近|上)(?:一|几|两|三|\d)?次?(?:提交|构建|部署)|\bthis (?:project|repo|repository|codebase)\b|\b(?:the|this|my|our) (?:build|test|server|deploy(?:ment)?) (?:logs?|output|status|report)\b|当前\s*(?:git\s*)?(?:目录|文件夹|仓库|分支|工作区)|(?:磁盘|硬盘|内存|CPU|端口|进程)[^，]{0,6}(?:还剩|剩余|占用|使用率)|覆盖率[^，]{0,4}(?:多少|几)|(?:用例|构建|编译)[^，]{0,6}(?:失败|通过|报错|成功)|(?:桌面|仓库|项目|目录|文件夹|代码库|这台(?:电脑|机器|\s*Mac))[^，]{0,8}(?:有(?:多少|几|哪些|没有)|多大|大小)|(?:这台|本)(?:电脑|机器|机|\s*Mac)[^，]{0,6}(?:主机名|用户名|版本|IP|型号)|\bgit\s*(?:状态|分支)|(?:测试|构建|编译)的?(?:结果|日志)|装了[^，]{0,4}(?:什么|哪|多少|几)|(?<!告诉|给|回复)我的?\s*(?:日历|日程|邮箱|邮件|待办|备忘录|相册)[^，]{0,8}(?:什么|几|多少|哪|有没有)|\b(?:what|which|whether|how many|any(?:thing)?)\b(?! to\b)[^,]*\bmy (?:calendar|inbox|schedule|reminders)\b|(?:(?:(?<!告诉|给|回复)我的?|咱们?的?|[这那]台|本)\s*(?:电脑|机器|笔记本|Mac)|(?:现在|当前)\s*(?:电脑|机器|系统))(?![^，]*(?:好|适|推荐|该|原因|意思))[^，]{0,10}(?:什么|几|多少|哪|多久|多大|有没有)|\b(?:is|are) installed\b|\b(?:what|which|how (?:much|many|long|full))\b(?! to\b)(?![^,]*\b(?:best|better|good|should|can|could|causes?|makes?)\b)[^,]*\b(?:my|this) (?:machine|computer|mac(?:book)?|laptop|pc|system)\b|\bcurrent (?:git )?(?:branch|directory|folder|repo|repository)\b|\bhow (?:many|much|big|large)\b[^,]*\b(?:this|the|my|current) (?:repo|repository|folder|directory|project|desktop|disk)\b/iu;
// ... unless the goal asks what the command is or how it is used.
const ABOUT_COMMAND = /是什么(?!情况|状态|结果|样)|做什么|干什么|干嘛|意思|用法|用途|作用|区别|含义|原理|参数|选项|命令$|示例|例子|写法|建议|解释|讲解|介绍|比较|对比|翻译|\b(?:means?|does|do|when|why|difference|explain|describe|compare|translate|options?|flags?|examples?|used)\b/iu;
// “当前目录是什么意思” is a definition; “当前目录有哪些文件，各有什么作用” has to be looked up first.
const ASKS_A_FACT = /(?:有|是|用|装|改|写|叫)了?(?:哪|几|多少|什么(?!意思|含义|区别|不同|差别|作用|用|关系|好处|东西))|\b(?:which|how many|what (?:files?|dependenc(?:y|ies)|packages?|branch(?:es)?|version))\b/iu;

// ---- A second request in the same clause -----------------------------------
// The checks skip a subject being explained and what follows “how”. In “解释 X 是什么、帮我建一个” or “explain X or
// write one for me” that would skip the next request too, so it has to start a clause of its own.
const HELP_ZH = '(?:帮我|替我|帮忙|麻烦你)';
const DOES_ZH = `${LEAD_ZH}(?:[把将][^，]{1,20}?)?(?:${ACT_ZH}|${WRITE_ZH}|${SHAPE_ZH})`;
const DOES_EN = `${LEAD_EN}(?:${ACT_EN}|${WRITE_EN}|${SHAPE_EN}) \\S`;
// “导入、导出的区别” lists subjects; “、导出一份” and “或者存到桌面” have something to work on.
const OBJECT_ZH = '[^，、]{0,2}?(?:一?[个份下张条段篇首封]|[到成进好掉它给这那我旧新]|起来|下来|出来|所有|全部|[a-z]|(?<=[掉到好]))';
const ONE_OBJECT_ZH = '[^，、]{0,2}?(?:一[个份下张条段篇首封](?:\\s*$|[^，、]{0,4}(?:文件|文档|目录|PPT|PDF|Word|Excel))|[到成]|起来|下来|(?<=掉))';
const NEXT_REQUEST = new RegExp(
  `(?:、|也|再|还|或者?|以及|\\s)*(?=${HELP_ZH}|给我\\s*${DOES_ZH})`
  + '|顺便|顺手|顺带|另外|此外|所以|因此'
  + `|(?:、|或者?|以及|也|还|就|直接|(?<![一不])再)\\s*(?=${DOES_ZH}${OBJECT_ZH})`
  + `|(?<![一不])再\\s*(?=${DOES_ZH})(?![^，]*(?:什么|哪|吗|[?？]|区别|意思|作用|关系|过程|原理))`
  + '|[、也再]\\s*(?=(?:解释|讲解|说明|介绍|比较|翻译)(?!的|是))'
  // “to fix or replace”, “which can also run” go on with the same verb.
  + `|(?<!\\b(?:to|should|can|could|would|will|may|must|might|I|we|you|they) (?!are\\b|have\\b|do\\b|can\\b)\\w+ )\\b(?:or|plus)\\s+(?=${DOES_EN})`
  + `|(?<!\\b(?:to|should|can|could|would|will|may|must|might|that|which|who) )\\balso\\s+(?=${DOES_EN})`
  // “for my project set up ESLint” opens with a setting that no comma closes.
  + `|(?<=^\\s*(?:if|since|because|in|for|as|about|regarding)\\b[^,]* (?!(?:to|in|on|of|for|with|by|and|or|an?|the|my|our|your|this|that|these|which|who|I|we|you|they|he|she|it|can|could|will|would|should|must|may|not|be|is|are)\\s)\\w+ )(?=(?:${ACT_EN}|${SHAPE_EN}) \\S)`
  + `|\\bplease\\s+(?=${DOES_EN})|\\b(?:or|plus|also)\\s+(?=[^,]* for me\\s*$)`,
  'giu',
);
const ASKS_FOR_ONE = new RegExp(`^${HELP_ZH}|^${DOES_ZH}${ONE_OBJECT_ZH}`, 'iu');
const ONLY_LEAD = new RegExp(`^(?:${LEAD_WORDS}|我|们|想|希望|能|不能|否|可以?|不可以|是|会|方便|有空|今天|现在|赶紧|快)*$`, 'u');
// In “感谢同事帮我搬家” somebody else did the helping.
const HELPED_BY_OTHERS = /(?:(?<!其)[他她]们?|同事们?|朋友们?|同学们?|老师|邻居|家人|妈妈?|爸爸?|师傅|[哥姐弟妹]|老板|客户|有人)(?:\s|曾经?|经常|总是|一直|昨天|今天|主动)*$/u;

function eachRequest(clause: string): string[] {
  for (const { 0: join, index } of clause.matchAll(NEXT_REQUEST)) {
    const lead = clause.slice(0, index);
    const rest = clause.slice(index + join.length);
    if (ONLY_LEAD.test(lead.replace(IN_CHAT, ' ').replace(/在(?:这里|这儿|此处)/u, ' '))) continue;
    if (HELPED_BY_OTHERS.test(lead) && rest.search(HELP_ZH) === 0) continue;
    // “怎么下载、安装 Node.js” and “怎么先导出再导入数据” are one how-to.
    if (/^(?:、|或者?|以及|直接|再)\s*$/u.test(join) && HOW_TO.test(lead) && !ASKS_FOR_ONE.test(rest)) continue;
    return [lead, ...eachRequest(rest)];
  }
  return [clause];
}

// ---- Names -----------------------------------------------------------------
// Extensions that only files have. `.js`, `.net` and `.io` also end product names.
const FILE_NAME = /[\p{L}\p{N}_-]\.(?:md|markdown|txt|csv|tsv|jsonl?|ya?ml|toml|xml|log|ini|env|docx?|xlsx?|pptx?|pdf|rtf|zip|html?|css|png|jpe?g|gif|svg|webp|mp[34]|mov|wav|tsx?|jsx|mjs|cjs|py|java|go|rs|cpp|sh|sql|vue)(?![A-Za-z0-9_])/iu;
const DOTFILE = /(?:^|[\s`"'「『“‘])\.[a-z_][\w-]*/u;
const EXPLICIT_LOCAL_PATH = /(?:^|[\s`"'「『“‘])(?:\.\.?[/\\]|\\\\)[\p{L}\p{N}_.-]|(?<![\w./-])(?:src|lib|tests?|docs?|packages|scripts|dist|public|assets|components)\/[\w-]/iu;
const NAME = '[`"\'「『“‘]?[\\w-]+(?:[./\\\\][\\w-]+)+[`"\'」』”’]?';
const EDITS_NAME = new RegExp(
  `(?:修改|编辑|更新|改|删除|打开|读取|创建|新建|生成|写|\\b(?:edit|update|modify|open|read|delete|create|write|generate))\\s*(?:一下|一个)?\\s*${NAME}(?=\\s*(?:$|[\\p{P}]|的|文件|里|中|\\b(?:in|to|with)\\b))`,
  'iu',
);

// “package.json 是什么” asks about a kind of file. Nothing has to exist or be opened for the answer, so the
// name is a topic like `Node.js`. That holds only for names that mean the same everywhere: `before.json`,
// `report.pdf` and `main.py`, like “package.json 里写了什么” and “我的 package.json”, are particular files.
const SETTINGS = '(?:package(?:-lock)?|npm-shrinkwrap|[tj]sconfig(?:\\.[\\w-]+)*|composer|manifest|angular|vercel|turbo|nx|lerna|deno|biome|firebase|nodemon|launch|settings|devcontainer|appsettings(?:\\.\\w+)?|renovate|tauri\\.conf)\\.jsonc?'
  + '|(?:docker-compose|compose|pnpm-(?:lock|workspace)|mkdocs|_config|kustomization|values|Chart|pubspec|codecov|application|serverless|dependabot)(?:\\.[\\w-]+)?\\.ya?ml'
  + '|(?:Cargo|pyproject|netlify|fly|wrangler|Pipfile|rustfmt|clippy|rust-toolchain|bunfig|uv|poetry|foundry|gradle)\\.toml|(?:yarn|Cargo|Gemfile|poetry|composer|Pipfile|uv|bun|flake|deno|Podfile|pubspec|mix)\\.lock'
  + '|(?:~/)?\\.(?:[a-z_][\\w-]*)(?:\\.(?:local|example|sample|production|development|test|json|ya?ml|toml|[cm]?js))*';
const KNOWN_FILES = '(?:README|CHANGELOG|LICENSE|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT|CLAUDE|AGENTS|SKILL)(?:\\.(?:md|txt|rst))?|(?:robots|requirements|humans|llms|ads|security|CMakeLists)\\.txt|index\\.html?|favicon\\.ico|sitemap\\.xml|(?:pom|web|AndroidManifest)\\.xml|Info\\.plist|php\\.ini|my\\.cnf|nginx\\.conf|go\\.(?:mod|sum)|__init__\\.py|setup\\.(?:py|cfg)|manage\\.py|conftest\\.py|build\\.gradle(?:\\.kts)?|build\\.rs|[\\w-]+\\.config\\.[cm]?[jt]s|\\w+\\.d\\.ts|/etc/[\\w.-]+|~/\\.[\\w-]+(?:/config)?';
const nameFrom = (names: string) => `[\`"'「『“‘]?(?<![\\w./\\\\~-])(?:${names})(?!\\.?[\\w/\\\\-])[\`"'」』”’]?`;
const TOPIC_NAME = nameFrom(`${SETTINGS}|${KNOWN_FILES}`);
const TOPIC_NAMES = `${TOPIC_NAME}(?:\\s*(?:和|与|跟|及|或|、|vs\\.?|and|or)\\s*${TOPIC_NAME}){0,5}`;
const SETTINGS_NAME = nameFrom(SETTINGS);
// “Node 项目里的 package.json” is any such project, “项目里的 package.json” is this one.
const ONE_OF_OURS = '(?:(?<=(?:[A-Za-z][\\w.+#]*|前端|后端|一个|每个|普通)\\s*(?:项目|工程|仓库|应用)(?:里面?|中)?的?\\s*)|(?<!(?:[这那本该的里中上改]|[这那][个份]|(?<!告诉|回复|给)我|[我咱]们|咱|修改|编辑|更新|删除|打开|读取?|创建|新建|生成|写|[写建看读改]一?[个份下])\\s*))';
const ASKED_ABOUT = [
  `${ONE_OF_OURS}(${TOPIC_NAMES})\\s*(?:这[个种类])?\\s*(?:配置)?(?:文件)?(?:到底|究竟|主要|分别|各自|都|\\s)*`
  + '(?:是(?:用来|拿来)?(?:什么(?!内容|版本|情况|状态|时候|样)|啥|干|做什么|做啥)|(?:有|起)(?:什么|啥)(?:作用|用|区别|不同|差别|好处)|的?(?:作用|用途|用处|区别|差别|含义|意思|好处)|(?:一般|通常)|应该(?:写|放|有|包含)|为什么(?:要|叫|是|重要|存在|需要|会有)|(?:应该|该)?怎么(?:[写读用念]|组织|命名)|各?(?:管|负责)(?:什么|啥)|(?:很|比较)?(?:像|类似)(?:吗|不))',
  `${ONE_OF_OURS}(${TOPIC_NAMES})\\s*(?:文件)?(?:里面?|中)的?[^，,。；;？?\\n]{1,40}?(?:是(?:用来)?(?:什么意思|干什么|干嘛|做什么)|(?:有|起)什么(?:作用|用|区别|不同)|的?(?:作用|用途|区别|含义|意思)|怎么[写配])`,
  `(?:什么是|为什么[^，,。；;？?\\n]{0,12}?(?:要|会|需要|得|该|都|有|用|写|提交)(?:有|用|写|提交|放|加)?)\\s*(${TOPIC_NAMES})`,
  `\\bwhat(?:['’]s| is| are)\\s+(?:an? |the )?(${TOPIC_NAMES})(?: files?)?(?: (?:used )?for)?(?=\\s*(?:$|[,.;?!]|(?:in (?:this |the |our )?)?chat\\b|here\\b|in (?:an? )?[A-Z]))`,
  `\\bwhat (?:an? |the )?(${TOPIC_NAMES})(?: files?)?(?: in an? [\\w.]+ (?:project|app|repo))? (?:is|are|does|do|means?)\\b(?! (?:on|set)\\b| in (?!an? |(?:(?:this|the|our) )?chat\\b))`,
  `\\bwhat [^,.;?!\\n]{1,40}? (?:and|or) (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:is|are|does|do|means?)\\b`,
  `\\bwhat (?:does|do) (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:do|mean|stand for)\\b`,
  `\\bwhat [^,.;?!\\n]{1,40}? in (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:means?|does|do|(?:is|are) (?:used )?for)\\b`,
  `\\b(?:differences? between|purpose of|role of|point of|meaning of) (?:[^,.;?!\\n]{1,60}? in )?(?:an? |the )?(${TOPIC_NAMES})`,
  // Settings files are known by name; “解释 main.py” wants its content explained.
  `(?:解释|介绍|讲讲|说说|说明)(?:一?下)?\\s*(${SETTINGS_NAME})\\s*(?:文件)?(?=\\s*(?:$|[，,。；;！!？?\\n]))`,
  `\\b(?:explain|describe) (?:an? |the )?(${SETTINGS_NAME})(?: files?)?(?=\\s*(?:$|[,.;?!]|(?:here|in (?:this |the |our )?chat)\\b))`,
  `\\bexplain (${TOPIC_NAMES})(?= (?:to an? |in (?:simple|plain) ))`,
  `\\bwhy (?:(?:do|does|should|would|we|you|i|projects?|people|need|needs|use|have|has|commit|write|keep|include|an?|the) )+(${TOPIC_NAMES})`,
  `\\bhow (?:an? |the )?(${TOPIC_NAMES}) (?:differs?|is different|are different)\\b`,
  `(?<= Topic\\s+(?:differs?|is different) from )(?:an? |the )?(${TOPIC_NAMES})`,
].map((pattern) => new RegExp(pattern, 'giu'));

const THIS_PROJECT = /(?:[这那]个?|本|我们?的?|咱们?的?|当前)\s*(?:项目|仓库|代码库|工程|目录|文件夹|工作区)|\b(?:this|that|our|my|the|current) (?:\w+ )?(?:project|repo|repository|codebase|folder|directory|workspace)\b/iu;
const withoutAskedAboutFiles = (text: string) => (THIS_PROJECT.test(text) ? text : ASKED_ABOUT.reduce(
  (rest, pattern) => rest.replace(pattern, (match: string, names: string) => match.replace(names, ' Topic ').replace(/( Topic )\s*(?:files?\b|文件)/iu, '$1')), text,
));

function namesFile(text: string): boolean {
  return analyzeRequestedOutputs(text).allFiles.length > 0 || extractRawExternalPathTokens(text).length > 0
    || FILE_NAME.test(text) || DOTFILE.test(text) || EXPLICIT_LOCAL_PATH.test(text) || EDITS_NAME.test(text);
}

// Longer than any clear request, and long unpunctuated runs make these patterns slow.
const LONGEST_CLAUSE = 300;

const COURTESY = /^\s*(?:请|麻烦你?|你好|您好|嗨|谢谢你?|多谢|please|hi|hello|hey|thanks|thank you)[\s~～]*$/iu;

const before = (text: string, stop: RegExp) => text.slice(0, stop.exec(text)?.index ?? text.length);

// Past “然后”, “再” or “then” nobody can tell more material from the next request, so all of it is checked. Past a
// comma it is mostly more material: only what reads like a request, or says where the answer goes, is kept.
const AFTER_MATERIAL = /(?<=\S.*)(?:然后|接着|随后|最后|(?<![一不])再(?!见|次|三|说)|(?<!合)并(?!不|非|没)|\b(?:and )?then\b)/isu;
const MATERIAL_PIECE = new RegExp(`[，,]|\\.\\s|(?<=\\p{Script=Han})\\s+(?=\\p{Script=Han})|\\band\\s+(?=${LEAD_EN}(?:${ACT_EN}|${WRITE_EN}|${SHAPE_EN}|\\w+ (?:it|them|one))\\b)`, 'iu');
const IS_FORMAT = new RegExp(`^\\s*(?:[要用做]|给我)?\\s*${ARTIFACT}\\s*(?:版本?|格式|形式|稿)?\\s*$`, 'iu');

function withoutMaterial(text: string): string {
  return text.replace(GIVEN_MATERIAL, (whole: string, intro: string, quoted: string | undefined, rest: string, at: number) => {
    const label = `${text.slice(0, at)}${intro}`.split(/[，,。；;！!？?\n]/u).at(-1) ?? '';
    if (!REWORKS.test(label) || LISTS_CHANGES.test(label)) return whole;
    // The text to work on is right here, so the reworked text fits in the chat.
    const request = `在对话里${intro}`;
    if (quoted) return `${request}，${rest.replace(/^[\s.]+/u, '')}`;
    const end = AFTER_MATERIAL.exec(rest)?.index ?? rest.length;
    const [, ...pieces] = rest.slice(0, end).split(MATERIAL_PIECE).flatMap(eachRequest);
    const kept = pieces.filter((piece) => DIRECT_REPLY.test(piece) || IN_CHAT.test(piece) || IS_FORMAT.test(piece)
      || asksForUnknownWork(piece, true) || asksForWork(piece, true) || asksWhatACommandPrints(piece));
    return [request, ...kept, rest.slice(end)].join('，');
  });
}

const NOTHING_ASKED = new RegExp(`^(?:${LEAD_WORDS})*$`, 'u');
const LONE_STOP = new RegExp(`(?<=^|[\\s，,])\\.(?=\\s)|(?<=\\S\\s+[^\\s.]{1,2})\\.(?=\\s+${LEAD_EN}(?:${ACT_EN}|${WRITE_EN}|${SHAPE_EN})\\b)`, 'giu');
const OPENS_IN_CHAT = new RegExp(`((?:^|[，,。；;！!？?\\n]|\\.\\s)(?:${LEAD_ZH}|${LEAD_EN})(?:${IN_CHAT.source}))\\s*[，,]`, 'giu');

function requestClauses(text: string): string[] {
  return withoutMaterial(text.replace(QUOTED_TEXT, '□').replace(NEGATED_SPAN, ' ').replace(WORD_PRODUCT, 'Word document'))
    // “no files. Run the tests”: the full stop outlives the refusal. “17 times 3. Save it” ends a sentence as well.
    .replace(LONE_STOP, '。')
    .replace(/\b(between [^,.;?!\n]{1,60}?) and /giu, '$1 & ')
    // “在当前对话里，写一首诗” is one request; “explain it in chat, set one up” is two.
    .replace(OPENS_IN_CHAT, '$1 ')
    .split(CLAUSE_BREAK).filter((clause) => /[\p{L}\p{N}□]/u.test(clause ?? '') && !COURTESY.test(clause) && !NOTHING_ASKED.test(clause))
    .flatMap((clause) => (clause.length > LONGEST_CLAUSE ? clause : eachRequest(withoutDescription(clause))));
}

/** The part of a clause that asks for something to be done, before any subject being explained. */
function actionOf(clause: string): { action: string; body: string; isBa: boolean } {
  const body = before(clause, HOW).replace(IN_CHAT, ' ');
  const isBa = IS_BA.test(body);
  return { action: before(body, isBa ? TALK_AFTER_BA : TOPIC_START), body, isBa };
}

// ---- What a command prints -------------------------------------------------
// Told by the shape of the request, so any program counts: a bare lower-case Latin word, with or
// without arguments or the word 命令, followed by “的输出”, “返回什么” or “prints”.
const ARGUMENT = '(?:□|[\\w.:/~$%*@=+|-]+)';
const PROGRAM_ZH = `(?<![\\w./-])[a-z][\\w-]+(?:\\s+${ARGUMENT}){0,6}\\s*(?:[这那该]?[个条]?\\s*(?:命令|指令)\\s*)?`;
const PRINTS_ZH = new RegExp(
  `${PROGRAM_ZH}(?:(?:现在|目前|当前)?的\\s*(?:(?:运行|执行|实际|完整|全部|最新|当前)的?)*(?:输出|结果|返回|打印)`
  + '|(?:现在|目前|当前|实际|到底|究竟|会|能|都|给)*(?:输出|返回|打印|显示|列出)(?:了|的|出)*\\s*(?:什么|啥|哪|多少|几|内容|结果))'
  + '(?!\\s*(?:格式|范围|类型|结构|形式|单位|码))',
  'u',
);
// “告诉我 pwd” wants the result too; “告诉我 vim 怎么退出” does not.
const BARE_COMMAND_ZH = new RegExp(`告诉我\\s*${PROGRAM_ZH}$`, 'u');
const USES_ZH = new RegExp(`(?:用|使用|通过)\\s*${PROGRAM_ZH}(?:来|去)?(?:看|查|检查|统计|确认|列出|获取|数)`, 'u');
// English command names look like any other word, so function words and abstract nouns are left out.
const PROGRAM_EN = '(?!(?:the|an?|this|that|these|those|it|its|he|she|they|we|you|my|your|our|his|her|their|each|every|any|all|some|no|one)\\b'
  + '|[a-z]{2,}(?:tion|sion|ment|ness|ity|ing|ism|sis|ed)\\b)[a-z][\\w-]+';
const FLAGS_EN = '(?: (?=[^ ]*[\\d./~=+-])[\\w.:/~=+-]+)*';
const ENDS_EN = '(?=\\s*(?:$|[?.!)]|(?:here|now|right now|today|currently|for me|on (?:this|my|the)|in (?:this|my|the|our|your|chat))\\b))';
const ASKS_EN = '\\b[Ww]hat (?:(?:does|do|did|will|would) )?';
const PRINTS_EN = new RegExp([
  `${ASKS_EN}${PROGRAM_EN}(?: [\\w.:/~=+-]+){0,4}? (?:prints?|outputs?|printed)\\b(?! (?:when|if)\\b)`,
  '\\b[Ww]hat (?:does )?[A-Z]{2,8} (?:prints?|outputs?)\\b',
  '\\b[Ww]hat (?:does |did )?which [a-z][\\w-]* (?:returns?|shows?|returned)\\b',
  `${ASKS_EN}${PROGRAM_EN}${FLAGS_EN} (?:returns?|shows?|displays?|lists?|reports?|returned)${ENDS_EN}`,
  `\\bresults? (?:of|from) ${PROGRAM_EN}${FLAGS_EN}${ENDS_EN}`,
  `\\bthe ${PROGRAM_EN}${FLAGS_EN} output${ENDS_EN}`,
  '\\bcommand(?:[\'’]s)? (?:prints?|outputs?|returns?|shows?|displays?|lists?|reports?|results?)\\b',
  '\\boutput from\\b',
  `\\b[Uu]s(?:e|ing) ${PROGRAM_EN}${FLAGS_EN} to (?:see|check|count|inspect|look)\\b`,
].join('|'), 'u');
// ... unless the goal wants it explained, compared or converted, or asks about a language's own functions.
const EXPLAINS_OUTPUT = /解释|讲解|讲讲|介绍|比较|对比|评价|区别|差别|意思|含义|代表|为什么|怎么[看读]|一般|通常|默认|换算|换成|转成|折合|等于|公式|(?:什么|哪些?)参数|\b(?:explain|describe|compare|means?|difference|why|(?:which|what) (?:flags?|options?)|usually|typically|normally|by default|in general)\b/iu;
const LANGUAGES = '(?:JavaScript|TypeScript|JS|TS|Node(?:\\.js)?|Python|Java|Go(?:lang)?|Rust|Ruby|PHP|Swift|Kotlin|Scala|Perl|Lua|Haskell|Julia|Dart|Elixir|Clojure|Lisp|MATLAB|Fortran|Objective-C|C(?:\\+\\+|#)?|R|SQL|MySQL|PostgreSQL|SQLite|Redis|Excel|React|Vue|jQuery|Lodash|NumPy|Pandas)';
const IN_LANGUAGE = new RegExp(`(?<![A-Za-z])${LANGUAGES}\\s*(?:语言)?(?:里面?|中)[^，]*(?:返回|结果)|\\bin ${LANGUAGES}(?![\\w+#:/\\\\]| (?:folder|directory|project|repo))`, 'iu');
// “pwd 的结果和意思” wants the result as well as the explanation.
const RESULT_TOO = /^(?![^，]*(?:比较|对比))[^，]*(?:输出|结果|返回值?)\s*(?:和|与|及|以及|跟)(?![^，]*(?:区别|差别|不同|关系))/u;
// `ls` and “git status” in quotes are still commands.
const QUOTED_COMMAND = new RegExp(`\\s*[\`"'「『“‘]([a-z][\\w-]+(?:\\s+${ARGUMENT})*)[\`"'」』”’]\\s*`, 'gu');

function asksWhatACommandPrints(text: string): boolean {
  const unquoted = text.replace(QUOTED_COMMAND, ' $1 ').replace(/\b(In [A-Z]\w+),/gu, '$1');
  return requestClauses(unquoted).some((clause) => {
    if ((EXPLAINS_OUTPUT.test(clause) && !RESULT_TOO.test(clause)) || IN_LANGUAGE.test(clause)) return false;
    const request = before(clause, HOW);
    return BARE_COMMAND_ZH.test(clause) || PRINTS_ZH.test(request) || USES_ZH.test(request) || PRINTS_EN.test(request);
  });
}

// ---- Something to be stored ------------------------------------------------
const WRITES_ZH = '(?:写|撰|拟|编(?!辑)|做|画|记|整理|生成|总结|概括|归纳|汇总|列)';
const STORES = [
  // “存起来的好处” describes, “写一份报告存起来” asks.
  new RegExp(`(?<![生幸库内])存(?:起来|下来|好|着|一份|一下|成|为|进)(?!有|是|会|能|吗|[^，]*的[^，]{0,6}(?:话|诗|故事|说明|${ADVICE}))`, 'u'),
  new RegExp(`${WRITES_ZH}[^，]*(?:保存|留存|储存|存储|存档|存盘|归档|备份|留档|落盘)\\s*$`, 'u'),
  /\b(?:write|draft|make|create|prepare|put)\b[^,]*\b(?:to (?:be )?(?:saved?|stored?|archived?)(?: (?:away|for later))?\s*$|(?:to|on) disk\b)/iu,
  // Only something stored has a path to report.
  /(?:回复|答复|告诉|发给?|给)我?\s*(?:(?:文件|报告|文档|保存|存放|存储)的?)*\s*(?:路径|文件名|下载链接|下载地址|(?:保存|存放)(?:位置|地址)|存在?哪里?了?)\s*$|[把将]\s*(?:(?:文件|报告|文档|保存|存放)的?)*(?:路径|文件名|下载链接|下载地址|(?:保存|存放)位置)/u,
  /\b(?:with|me) (?:only |just )?(?:the|its) (?:(?:file|full|absolute|saved) ?)*(?:path|file ?name|download link)\b(?! (?:to|for|through|of (?!the (?:file|report|document)))\b)|\bwhere (?:you|it is|it['’]s|you['’]ve) (?:saved|stored|put|kept)\b/iu,
];

// ---- Something to be put somewhere -----------------------------------------
// “放我电脑上” and “leave it on my desktop” need a file as much as “保存到桌面” does. The verb and a
// place outside the chat decide it, whatever is being placed.
const OURS_ZH = '(?:我们?的?|咱们?的?|你的?|自己的?|公司的?|家里的?|团队的?|共享的?|[这那][台个]?|新|旧|\\s)*';
const PLACE_ZH = '(?:电脑|机器|硬盘|磁盘|桌面|本地|云端|云上|服务器|文件夹|目录|工作区|项目|仓库|邮箱|备忘录|笔记本|相册|收藏夹|剪贴板|日历|知识库|(?:[网云Uu]|共享|移动)\\s*盘|[A-Za-z]\\s*盘|群|(?:手机|平板|笔记|下载|文稿|文档)[里上中])';
const MOVE_ZH = '(?:放|搁|摆|丢|扔|塞|拷贝?|传|贴|挂|留|收|寄|投递?|加|添|归|搬|移|弄|同步|(?<![库生])存|发|(?:写|记|录|导|整理|转)(?=到|进|入|在|存))(?:上|下)?(?:一?份|个|一下)?(?:到|在|进|入|去|至|给|往)?';
const TEXT_SPOT = '这里|这儿|此处|对话|聊天|会话|回复|答复|回答|正文|文[中末章]|[开句段]头|结尾|末尾|最[前后]|[前后上下]面|中间|句|段|行|标题|括号|引号|诗|列表|清单|表格|代码块|一[起边旁]|心[上里]|眼里|嘴[上里]';
const PLACES_ZH = [
  `${MOVE_ZH}${OURS_ZH}${PLACE_ZH}`,
  `(?:放|搁|丢|扔|塞|拷|(?:收|归|存|转|搬|贴|挂|传)(?=到|进|入))(?:一?份|个)?(?:到|在|进|去)?(?![^，]{0,10}(?:${TEXT_SPOT}))[^，]{1,12}(?:上|里|中|内|盘|地方)\\s*$`,
  `${PLACE_ZH}(?:上|里|中|内)?面?(?:也|再|都|给我|帮我|要|得|能|可以|\\s)*(?:放|搁|存|留|找到|找得到|看到|打开|来(?=一?份)|有(?:一?份|\\s*$))`,
  '(?:留|备)(?:个|一个|一)?(?:底|档|份)|(?:收|放|搁|保管|归置)(?:好|起来|妥当)(?!处|友|感|玩|看|听|吃|评|事)|(?:留|收|存|放)着\\s*$|留存|备查|备用\\s*$|用\\s*(?:电脑|手机|平板)(?:看|打开|查看)|(?:能|可以|方便)(?:我|以后|再|随时)*(?:找到|找得到|打开)\\s*$|[弄做转存]成附件',
  '(?<!适合)(?:可以?|能够?|可供|方便|需?要|用来|想)(?:直接|我|随时)*(?:下载|打印|保存|导出)(?:下来|出来)?(?:的(?!方法|办法|网站|地方)|版)|打印[稿版件]|下载版',
];
// In a request to write, a place counts anywhere; otherwise the clause itself has to ask for the move.
const WRITES_TO_PLACE = new RegExp(`${PLACES_ZH.join('|')}`
  + '|(?:发|寄|传|交|转发?)(?:给|到|往)(?!你|对话|这|我(?!的|们))(?![^，]{0,10}(?<![我你他她们]|自己)的)'
  + '|(?:发|寄|传|交|递)出(?:去|\\s*$)|(?:打印|提交|发布|推送|上传|导出|发送|群发|投递)(?:出来|上去|出去|一下|一?份|好|了)?\\s*$', 'u');
const ASKS_TO_PLACE = new RegExp(`^${LEAD_ZH}(?:(?:[把将][^，]{1,20}?|[^，把将]{0,6}?)(?:${PLACES_ZH.join('|')})|(?:放|搁|收|存)\\s*$)`, 'u');
const PLACE_EN = '(?:computers?|laptop|desktop|mac(?:book)?|pc|machine|(?:hard |flash |usb |google |one)?drive|disk|phone|tablet|folder|directory|downloads?|documents|notebook|notes|cloud|dropbox|icloud|server|repo(?:sitory)?|project|workspace|clipboard|calendar|inbox|wiki|channel)';
const MOVE_EN = '(?:put|leave|drop|place|keep|stick|park|stash|stow|tuck|file|store|save|add|copy|move|upload|pin|throw|get)';
const WHERE_EN = `(?:on ?to|on|into|in|to|at|inside|under) (?:(?:my|the|our|your|this|that|a) )?(?:[\\w-]+ ){0,2}?${PLACE_EN}\\b`;
const PLACES_EN = `${MOVE_EN}\\b(?: [^, ]+){0,4}? ${WHERE_EN}|(?:put|keep|leave|store|stash|tuck|stow|file) (?:it|them|this|that|one|a copy|the [\\w-]+) (?:somewhere|there|away|aside|safe|safely|for later|on file)\\b|(?:keep|file|store|stash|save) (?:it|them|this)\\s*$|(?:i (?:want|need|would like)|have) (?:it|them|this|one|a copy) ${WHERE_EN}|(?:keep|hang on to|hold on to|leave|save|store|make) (?:me )?(?:a|one|another) (?:copy|backup)\\b`;
const WRITES_TO_PLACE_EN = new RegExp(`\\b(?:${PLACES_EN})|\\b(?:(?:it|them|one|a copy) (?:on|in)|on ?to|into|to|\\b(?:i|we) (?:can|could|will|want to) (?:open|find|see|read|view|edit|print|access|use) (?:it |them )?(?:on|in|from)) (?:my|our|the) (?:[\\w-]+ )?${PLACE_EN}\\b`
  + '|\\bas an attachment\\b|\\bto file\\s*$|\\b(?:downloadable|printable)\\b|\\b(?:version|copy) (?:that |which )?(?:i|we) can\\b|\\b(?:i|we) (?:can|could) (?:print|download|open)\\s*$|^(?:(?!\\b(?:about|for|describing|explaining|that)\\b)[^,])*\\bon (?:my|our) (?:computer|laptop|desktop|mac(?:book)?|pc|drive|disk)\\b', 'iu');
const ASKS_TO_PLACE_EN = new RegExp(`^${LEAD_EN}(?:${PLACES_EN})`, 'iu');

// “写一句提醒大家收好文件的话” writes a sentence; what stands before 的 only says what it is about.
const TEXT_NOUN = `话|诗|歌|信|邮件|贺卡|故事|说明(?!书|文档|文件)|段子|笑话|谜语|顺口溜|标语|祝福|祝词|对联|春联|短文|句子|通知|公告|提醒|消息|短信|留言|便条|寄语|感言|科普|介绍|广告语|文字|办法|${ADVICE}`;
const MODAL_ZH = '(?:\\s|需?要|必须|应该?|得|会|想|能够?|可以?|可供|用来|用于|方便|供|给|我|准备|打算|直接|随时)*';
const DESCRIPTION = new RegExp(
  `((?:(?:给我\\s*)?${WRITES_ZH}|给我(?!\\s*${WRITES_ZH})|想|起|推荐)(?=((?:${NUMBER}|[个段句条首篇份封则些]|\\s)*))\\2)`
  // “一份放桌面用的说明” or “适合保存到桌面的通知” is itself to be put or saved somewhere.
  + `(?!${MODAL_ZH}(?:放|搁|存|留|发|传|贴)[^，]*${PLACE_ZH}[上里中]?面?(?:用|后|过|好|之后)?的|(?:适合|准备|打算)(?![发放贴][到在给]?[^，]{0,4}群)[^，]*${PLACE_ZH}|(?:适合|${MODAL_ZH})(?:保存|留存|存|导出|下载|上传)(?:到|在|成|为|进|下来|好)[^，]*的)`
  + `[^，]*(?<![我你他她们]|自己)的(?=[^，的]{0,6}(?:${TEXT_NOUN}))`,
  'u',
);
// “写一份 npm test 运行结果的说明” still needs the run, and “一份可以下载的说明” the download.
const NEEDS_A_LOOK = /[a-z][\w-]+|运行|执行|测试|构建|编译/u;
const MODALS_ZH = new RegExp(`^${MODAL_ZH}`, 'u');
// “桌面上那份报告的简介” has to be read from that report first.
const DOCUMENT_ZH = '(?:文件|文档|报告|合同|协议|表格|报表|邮件|笔记|纪要|简历|论文|方案|计划书|发票|截图|照片|图片|PPT|PDF|Excel)';
const MACHINE_ZH = '(?:电脑|桌面|硬盘|磁盘|本地|文件夹|目录|邮箱|备忘录|相册|手机|(?:[网云Uu]|移动)\\s*盘)';
const SOURCE_ZH = new RegExp(`${MACHINE_ZH}(?:上|里|中|内)面?的?\\s*(?:(?:[这那]|最新的?|第)?(?:${NUMBER})*[份个篇张封些本]?)(?!常见|一般|各种)[^，的]{0,6}${DOCUMENT_ZH}(?!类型|格式|管理)|(?:我|咱)们?(?:刚才?|昨天|之前)?(?:下载|保存|存)的?[这那][份个篇张封些本][^，的]{0,6}${DOCUMENT_ZH}`, 'iu');
const SOURCE_EN = /\b(?:files?|documents?|reports?|contracts?|spreadsheets?|emails?|notes?|resumes?|invoices?|screenshots?|photos?|slides?|pdfs?|papers?)\b(?: (?:that(?:['’]s| is| are)|saved|stored|sitting))? (?:on|in) (?:my|our|this) (?:[\w-]+ )?(?:computer|laptop|desktop|mac(?:book)?|pc|drive|disk|downloads?|documents|folder|directory|inbox)\b/iu;
const SOURCE_ADVICE = /建议|技巧|方法|办法|应该|适合|提醒|劝|清理|\b(?:tips?|ideas?|advice|ways?|jokes?|poems?|stor(?:y|ies)|reminders?|slogans?|should)\b/iu;
const STARTS_AT_SOURCE = new RegExp(`^(?:(?:我|咱)们?的?|这台|\\s)*${MACHINE_ZH}(?:上|里|中|内)`, 'iu');
// “那份报告的建议” are in the report, whatever is asked about it.
const ONE_SOURCE = new RegExp(`${MACHINE_ZH}(?:上|里|中|内)面?的?\\s*[这那](?:${NUMBER})*[份个篇张封些本][^，的]{0,6}${DOCUMENT_ZH}`, 'iu');
const readsASource = (request: string) => ONE_SOURCE.test(request) || !SOURCE_ADVICE.test(request) && (SOURCE_ZH.test(request) || SOURCE_EN.test(request));
// “写一份报告存到桌面再给我详细的说明” goes on to a second request before it reaches 的.
const GOES_ON = /再(?!见|次)|顺便|顺手|给我|告诉我|回复我/u;
const withoutDescription = (clause: string) => clause.replace(DESCRIPTION, (described: string, request: string) => (
  NEEDS_A_LOOK.test(described) || GOES_ON.test(described.slice(request.length)) || readsASource(described) || STARTS_AT_SOURCE.test(described.slice(request.length)) || LOCAL_STATE.test(described) || [ACT, SHAPE].some((work) => work.test(described.slice(request.length).replace(MODALS_ZH, ''))) ? described : request
));

// “列一份清单”, “给我三个点子” and “translate this” produce something that can be put somewhere as well.
const PRODUCES = requestStart(`${WRITES_ZH}|给出|想|${NAMES_ZH}(?=个|${NUMBER})|推荐|翻译|(?:一|两|三|\\d)[个份条句段]`, 'give|list|suggest|translate|summari[sz]e|come up with|think of|make');

function asksToPlace(clause: string): boolean {
  const { action, body } = actionOf(clause);
  if (WRITE.test(action) || SHAPE.test(action) || PRODUCES.test(body)) {
    const request = before(clause.replace(HOW_MODIFIER, '').replace(IN_CHAT, ' '), HOW);
    return WRITES_TO_PLACE.test(request) || WRITES_TO_PLACE_EN.test(request);
  }
  return ASKS_TO_PLACE.test(action) || ASKS_TO_PLACE_EN.test(action);
}

const HOW_MODIFIER = /(?:如何|怎么|怎样|为什么|为何)[^，]*?的/gu;
// “介绍一下公司存一份” explains and stores.
const STORES_NOW = /(?<!是否|要不要|该不该|不|能|要|该)存(?:一份|一下|起来|下来|好)\s*$/u;
const ABOUT_STORING = /解释|讲解|介绍|区别|意思|含义|是否|要不要|该不该|\b(?:explain|describe|means?|difference)\b/iu;

function asksToStore(clause: string): boolean {
  const { action } = actionOf(clause);
  // “写一份如何学英语的报告存起来” stores the report; “告诉我怎么把照片存起来” only asks how.
  const writes = WRITE.test(action) || SHAPE.test(action);
  if (!writes && ABOUT_STORING.test(clause) && !STORES_NOW.test(clause)) return false;
  const request = before(writes ? clause.replace(HOW_MODIFIER, '') : clause, HOW);
  return STORES.some((pattern) => pattern.test(request));
}

// “create a project” makes one, “写一个项目介绍” is about one.
const MAKES_PROJECT = new RegExp(`(?<!的[^，]{0,4}|感谢[^，]*)${PROJECT_ZH}\\s*$|\\b(?:projects?|workspaces?|branch(?:es)?|environments?|databases?|accounts?)\\b(?=\\s*(?:$|(?:with|using|called|named|in|from)\\b))`, 'iu');
const isWriting = (action: string) => WRITE.test(action) || (GIVEN_TEXT.test(action) && SHAPE.test(action));

function asksForWork(clause: string, wantsReply: boolean): boolean {
  if (asksToStore(clause) || asksToPlace(clause)) return true;
  const request = before(clause, HOW);
  if (request === clause ? readsASource(clause) : ONE_SOURCE.test(request)) return true;
  if (ELSEWHERE.some((pattern) => pattern.test(request))) return true;
  if (COMMAND.test(request) && !ABOUT_COMMAND.test(clause)) return true;
  if (LOCAL_STATE.test(request) && (!ABOUT_COMMAND.test(clause) || ASKS_A_FACT.test(request))) return true;
  const { action, body, isBa } = actionOf(clause);
  if (ACT.test(action)) return true;
  const inChat = IN_CHAT.test(clause) || REPLY_NOUN.test(clause);
  const writes = isWriting(action);
  if (writes || SHAPE.test(action)) {
    if (!(inChat || (writes && wantsReply))) return true;
    const made = before(request, ABOUT);
    return new RegExp(inChat ? ARTIFACT : `${ARTIFACT}|${CODE}`, 'iu').test(made) || MAKES_PROJECT.test(made);
  }
  // “把 X …” acts on X; unless it only shapes the wording, a reply cannot stand in for it.
  if (isBa && ![TALK_AFTER_BA, WORDING_AFTER_BA, GIVEN_TEXT].some((pattern) => pattern.test(body))) return true;
  return analyzeRequestedOutputs(action).hasNewOutputObligation;
}

const TALK_REQUEST = new RegExp(
  `^${LEAD_ZH}(?:(?:用|以|从|在|就|按|根据|基于|针对)[^，]{0,40}?)?${LEAD_ZH}(?:${TALK_ZH}|给我|给出|提供|列|选|挑|猜|算)`
  + `|^${LEAD_EN}(?:${TALK_EN}|(?:give|show|pick|choose|select|think|calculate|name)\\b)|${QUESTION}|^\\s*(?:is|are|does|do|did|was|were)\\b`,
  'iu',
);

// ---- Is it work on the computer? -------------------------------------------
// “在对话里” says where to talk, not that a reply will do: “在对话里帮我创建一个项目” still creates one. Yet in a chat almost
// any verb can be answered (“规划一下周末”, “教我三句日语”), so an unknown one is no reason to bounce. What decides is whether
// the work is on something on the computer. Some verbs say so by themselves (初始化, scaffold), else the object does (分支, the code).
const WORKS_ZH = '初始化|搭(?!配|讪|话|档|车|乘|伙)|归置|切换?到(?![^，]*(?:语|文|话题|模式|角色|频道|视角|口吻))|注册(?!表|会计)|重装|装(?=一?[下个套]|好|上|\\s*[a-z])|克隆|回滚|订(?=一?[张个间桌份]|机票|酒店|餐|票|位)|约(?=一?[下个])|请(?=[^，]{0,2}假)|(?:创建|新建)(?=\\s*(?:一个)?\\s*□\\s*$)';
const WORKS_EN = 'initiali[sz]e|init|scaffold|bootstrap|spin up|wire up|hook up|lint|rebase|squash|bump|provision|unzip|clone|roll back|create(?= □\\s*$)';
const WORKS = requestStart(WORKS_ZH, WORKS_EN);
// These are done by thinking and talking, whatever they are about: “规划一个项目”, “teach me to set up a server”.
const THINKS_ZH = '分析|剖析|规划|策划|构思|教|排(?!版|查|除|队|空)|分类|归类|预测|猜|头脑风暴|区分|辨析|评估|估算|估计|对照|梳理|理(?=一|清|顺)|盘点|拆解|推导|推理|推测|证明|辩论|模拟|扮演|安慰|鼓励|夸|祝|陪|考(?!勤)|出(?=[^，]{0,8}题)|造(?=[^，]{0,4}句)|对(?=个[^，]{0,2}联)|点评|批改|挑错|校对|算|换算|命名|权衡|支招|解(?=答|题|开|读|方程)|续写|仿写|回忆|背|朗诵|讨论|聊|谈|说|讲|科普|阐述|论述|列|选|挑|吐槽|劝|哄|逗|想';
const THINKS_EN = 'analy[sz]e|assess|evaluate|plan|teach|rank|rate|sort|classify|categori[sz]e|predict|forecast|guess|estimate|quiz|cheer|comfort|encourage|motivate|congratulate|pretend|role-?play|solve|prove|derive|debate|argue|weigh|prioriti[sz]e|decide|choose|pick|critique|interpret|reflect|imagine|calculate|convert|give|show|walk me through|work out|figure out|break (?:this|it|down)|talk|chat|practi[cs]e|help me (?:decide|choose|think|understand)';
const THINKS = requestStart(THINKS_ZH, THINKS_EN);
const TALKS_FIRST = requestStart(`${TALK_ZH}|${THINKS_ZH}`, `${TALK_EN}|${THINKS_EN}`);
const THING_ZH = `(?<!(?:这|那|以下|下面|下列)[^，]{0,6}|运动|娱乐|健身|体育|比赛|活动|旅游|公益|科研|研究|创业|投资|学习|睡眠|工作|生活|家居|自然|生态|居住|保护|的[^，]{0,4})(?:项目|工程|仓库|分支|代码|依赖|环境|日志|缓存|数据库|账号|账户|容器|服务器|磁盘|硬盘|目录|文件夹?|首页|网站|音量|亮度|字体|照片|[a-z][\\w.]*\\s*版本)`;
const THING_EN = '(?<!\\b(?:this|these|the following|morse|dress|secret|zip)(?: \\w+)? )\\b(?:projects?|branch(?:es)?|code|codebase|dependenc(?:y|ies)|logs?|repos?|repository|containers?|servers?|databases?|workspaces?|commits?|downloads|folders?|cache|version|environments?)';
const WORKS_ON_THING = new RegExp(`${THING_ZH}(?:出来|起来|下来|一下|好|掉|完|吧|\\s)*$|^${LEAD_ZH}[把将][^，]{0,10}?${THING_ZH}|${THING_EN}\\b(?=\\s*(?:$|(?:for me|from|into|with|using|called|named|up|down|back)\\b))`, 'iu');
const ASKS = new RegExp(QUESTION, 'iu');

// After the opening request, “帮我弄一个” and “set one up for me” want something else done, whether or not the verb is
// on a list. “举一个例子” and “rank them” still shape the answer.
const ASKS_ME = new RegExp(`^(?:${LEAD_WORDS})*${HELP_ZH}|(?<!^${LEAD_EN})\\bfor me\\s*$`, 'iu');
const GETS_ONE = new RegExp(`^${LEAD_ZH}(?![它他她我每有第主])(?!\\p{Script=Han}{1,2}了)\\p{Script=Han}{2,3}(?:一个|一份)(?![^，]*(?:${TEXT_NOUN}|比方|比喻|表格|[开句段]头|结尾|问题))|^${LEAD_EN}[a-z]+ one\\b`, 'iu');
// “整一个仓库出来”, “清一下缓存” and “tidy my downloads” are requests by their shape. “他在写代码” is not.
const NO_VERB_EN = '(?:is|are|was|were|be|been|has|have|had|with|without|for|of|in|on|at|to|by|from|into|as|like|about|between|than|that|which|who|when|where|while|if|or|not|only|such|both|half|what|how|why)';
const DOES_TO_ONE = new RegExp(`^${LEAD_ZH}(?:[把将]|\\p{Script=Han}{1,3}?(?:一下|一?个|掉|好|空))|^${LEAD_EN}(?!${NO_VERB_EN}\\b)[a-z]+ (?:(?:up|out|down|off) )?(?:an?|the|my|our) [a-z]+\\b`, 'iu');

function worksOnComputer(clause: string, opens: boolean): boolean {
  const request = clause.replace(POLITE, '$1$2').replace(EVERY_IN_CHAT, ' ').replace(EVERY_DIRECT_REPLY, ' ');
  // In “把说明存档” the verb comes last.
  if ((IS_BA.test(request) ? TALK_AFTER_BA : TALKS_FIRST).test(request)) return false;
  if (WORKS.test(request)) return true;
  return !WRITE.test(request) && !ASKS.test(request) && WORKS_ON_THING.test(before(request, HOW))
    && (opens || ASKS_ME.test(request) || DOES_TO_ONE.test(request));
}

function asksForUnknownWork(clause: string, wantsReply: boolean): boolean {
  if (worksOnComputer(clause, false)) return true;
  const request = clause.replace(EVERY_DIRECT_REPLY, ' ');
  return !IN_CHAT.test(clause) && (ASKS_ME.test(request) || GETS_ONE.test(request)) && !TALKS_FIRST.test(request)
    && !asksForReply(request, wantsReply) && !PRODUCES.test(request) && !isAboutTheAnswer(request);
}

// “我在学 Node.js，给我三条建议” opens with background or a manner, not with the request.
const BACKGROUND = /^\s*(?:[把将][^，]{1,20}放在?(?:[开句段]头|结尾|末尾|最[前后]|[前后]面|中间)|我们?(?!要|想|需要|希望|得)|(?:今天|现在)(?=[^，]{0,4}(?:是|很|有|没|太|真|在|不|冷|热|忙|累|开始)|[^，]*了\s*$)|如果|因为|由于|关于|对于|用|以|I(?:['’]m| am| have)\b|we(?:['’]re| are| have)\b|(?:my|if|since|because|in|for|as|about|regarding)\b)/iu;

// “能帮我初始化一个吗” and “can you set one up?” ask for it to be done, not whether it can be.
const POLITE = new RegExp(`^\\s*(?:请问)?你?(?:能不能|能否|可不可以|可否|是否可以|可以|能)((?:\\s*(?:${IN_CHAT.source}))?\\s*(?:帮|替|给)我?[^，]*?)(?:吗|么|嘛|吧|呢)?\\s*[?？]*\\s*$|^(\\s*(?:can|could|would|will) you [^,]*?)\\s*[?？]+\\s*$`, 'iu');

/** Is this the kind of request a reply answers? An unknown verb is not. */
function asksForReply(clause: string, wantsReply: boolean): boolean {
  if ((IS_BA.test(clause) ? TALK_AFTER_BA : TALK_REQUEST).test(clause)) return true;
  if (IN_CHAT.test(clause) || DIRECT_REPLY.test(clause)) return true;
  const { body, isBa } = actionOf(clause);
  return wantsReply && (isWriting(body) || GIVEN_TEXT.test(body) || (!isBa && THINKS.test(body)));
}

// ---- After a question about a kind of file ---------------------------------
// The file name is out of the way by now, so “顺手初始化一个” or “add a lint script” would look harmless. Every
// other request has to be one that is known to be about the answer; anything else is taken to be about a file.
const ALSO = /顺手|顺便|顺带|另外|此外|(?<!归)还(?=要|得|想|请|有|能|可)|再(?!见|次)|以及|\b(?:also|plus|as well as|along with)\b/iu;
const ANSWER_ZH = '(?:你的|整个|整体|全部|总共|一共|内容|语言|语气|篇幅|字数|长度|答案|回答|回复|答复|解释|说明|描述|介绍|每[个条段点句]?|(?:说|讲|写|解释|回答|回复|答)得|说|讲)';
const STYLE_ZH = '(?:简短|简单|简洁|简明|精简|精炼|扼要|通俗|易懂|好懂|口语化?|生动|形象|有趣|幽默|轻松|活泼|详细|仔细|具体|清楚|清晰|明白|直白|直接|完整|全面|专业|正式|准确|自然|温和|友好|短|细|浅|长|慢)';
const LENGTH_ZH = `(?:不?超过|不多于|不少于|最多|至多|至少|少于|多于|大约|大概|左右|约|在|到|用|分|成|为|\\s)*(?:${NUMBER}|百|千|半)+\\s*(?:来|多)?\\s*(?:个)?(?:句话?|字|行|段话?|条|点|部分|分钟|小点|要点|例子|步)(?:话|以内|之内|以下|以上|左右|内|之间|说完|讲完|说清楚?|讲清楚?|概括|总结|说明|解释|回答|就行|就好|就够了?|即可|吧|\\s)*`;
const READER = '(?:新手|小白|初学者|入门者?|外行|门外汉|孩子|小孩子?|小朋友|小学生|老人|爸妈|奶奶|爷爷|(?:完全)?(?:非|不懂|不会)[^，]{1,6}?的?人?|零基础|没[^，]{1,8}的?人|\\d+\\s*岁[^，]{0,4}|我)';
const LANGUAGE_ZH = '(?:中文|英文|英语|日语|日文|韩语|法语|德语|粤语|大白话|白话|口语|人话|普通话|术语|行话|比喻|类比|打比方|故事|例子|生活[^，]{0,8}|emoji|表情|表格|列表|清单|要点|问答|对话)';
const ONLY_WORDING = new RegExp([
  `^(?:(?:尽量|尽可能|越|要|请|也|都|更|稍微|最好|务必|一定|${ANSWER_ZH})\\s*)*(?:(?:控制|限制|保持|压缩)(?:在|到)?)?\\s*(?:${LENGTH_ZH}|(?:${STYLE_ZH}(?:一?[点些]|即可|就行|就好|为主|明了|的?话?|越?好|[、和又且]|\\s)*)+)$`,
  `^(?:(?:尽量|最好|请|要|都|全程|多|少|只|可以|${ANSWER_ZH})\\s*)*(?:用|以|拿|使用|按|配|带|打)(?:上|个|一?[个些点]|${NUMBER}|简单|通俗|最|普通|的|\\s)*${LANGUAGE_ZH}(?:的?(?:形式|方式|语气|格式|话|口吻))?(?:来|去|\\s)*(?:说明?|讲解?|解释|回答|回复|答复|写|表达|描述|介绍|列出来?|说清楚?|讲清楚?|告诉我|讲给我听?|就行|就好|即可|为主|吧|\\s)*$`,
  `^(?:尽量|最好|请|要|多|再|可以|\\s)*(?:举|打|给|列举?)(?:出|我|上|个|一?[个些两]|${NUMBER}|简单|实际|具体|生活[^，]{0,3}?|常见|小|的|\\s)*(?:例子?|示例|比方|比喻)(?:来|说明|解释|子|吧|就行|就好|\\s)*$`,
  `^(?:${ANSWER_ZH}|要|请|面向|针对|适合|写给|讲给|说给|给|对|让|确保|保证|假设|当|当作|当成|\\s)*${READER}(?:也|都|能|可以|会|要|的|来|\\s)*(?:看得?|听得?|读|说|讲|解释|理解|明白|是)?(?:的|懂|明白|清楚|理解|水平|程度|角度|${READER}|\\s)*$`,
  `^(?:分(?:点|条|段|步|行)|逐条|一[句条]一[句条]|谢谢你?|多谢|辛苦了?|拜托了?|好吗|可以吗|行吗|(?:类比|比喻|比作)(?:成|为)?[^，]{1,10}|列(?:出|举)?${NUMBER}+\\s*[条点个](?:要点|例子|理由|好处|用途|场景)?|就这样|就行|就好|即可|不着急|直接说|说重点|讲重点|只说重点|只讲重点|重点突出|突出重点|语气[^，]{1,6}|口吻[^，]{1,6})(?:说明?|讲|列出来?|写|回答|就行|就好|即可|[?？吧啦]|\\s)*$`,
].join('|'), 'iu');
const WORDING_EN = '(?:(?:the|a|an|your|my|its?|this|that|answer|reply|response|explanation|description|everything|please|very|really|as|so|too|fairly|quite|and|or|but|to|of|in|with|within|under|over|below|using|use|at|most|least|no|not|more|less|fewer|than|up|about|around|roughly|max(?:imum)?|keep|make|be|stay|write|say|only|just|exactly|one|two|three|four|five|six|ten|\\d+|couple|few|some|each|per|limit(?:ed)?|possible|enough|is|are|fine|ok(?:ay)?|like|i[\'’]?m|for|short|brief(?:ly)?|concise(?:ly)?|clear(?:ly)?|simple|simply|plain|everyday|easy|friendly|casual|formal|detailed|quick|small|single|real|concrete|practical|good|non-?technical|jargon|thanks?|you|sentences?|words?|lines?|paragraphs?|bullets?|bullet[- ]points?|points?|characters?|terms?|language|tone|style|english|chinese|french|spanish|german|japanese|examples?|analog(?:y|ies)|metaphors?|emojis?|beginners?|newbies?|kids?|child(?:ren)?|novices?|newcomers?|layperson|non-?(?:programmer|developer|coder|engineer)s?|(?:five|\\d+)[- ]year[- ]olds?|someone|anyone|people|who|has|have|had|never|coded|programmed|nothing|knows?|new|understand|total|long|length|give|include|add|me|here|chat|directly)(?:[\\s,.!?&-]+|$))+';
const NAMES_WORDING_EN = /\b(?:short|brief|concise|clear|simple|simply|plain|everyday|easy|friendly|casual|formal|detailed|sentences?|words?|lines?|paragraphs?|bullets?|bullet[- ]points?|points?|characters?|language|tone|style|english|chinese|french|spanish|german|japanese|examples?|analog(?:y|ies)|metaphors?|emojis?|jargon|beginners?|newbies?|kids?|child(?:ren)?|novices?|newcomers?|layperson|non-?(?:technical|programmer|developer|coder|engineer)s?|year[- ]olds?|thanks?|thank you|like i['’]?m|for (?:someone|anyone|people) (?:who|new)|please|briefly|concisely|clearly|directly|here)\b/iu;
const IS_WORDING_EN = new RegExp(`^${WORDING_EN}$`, 'iu');
// “告诉我缺什么” and “tell me what is missing” are about the state of an actual file.
const FILE_STATE = /本地|[这那]份|缺|漏|少了|报错|出错|错在|有错|写错|不对|(?<!常见|一般|典型|解决什么|解决了?什么|的)问题|(?:我|咱)们?的|\b(?:local|missing|wrong|broken|outdated|invalid|up to date|done|ready|finished|mine|ours|my|our)\b/iu;
// So are its contents, unless the question is what such files usually hold.
const FILE_CONTENTS = /里面?(?:[^，]{0,4}了|的|(?:都|现在)?(?:有|写|放|包含|是)(?:着|的是)?(?:什么|啥|哪些))|(?:现在|目前|当前)的|翻译(?!成|为)|(?:它|这个文件|文件)的?(?:内容|正文|全文|原文|版本)|^(?:翻译|总结|概括|列出|复述|引用)[^，]{0,4}(?:内容|正文|全文|原文|它)|\b(?:contains?|contents?|holds|says|lists|currently|current|now|inside|translate (?:it|them|this))\b/iu;
const IN_GENERAL = /一般|通常|平时|常见|典型|应该|往往|\b(?:usually|typically|normally|generally|commonly|should|often|can|might)\b/iu;
const TALKS_ZH = new RegExp(`^(?![起取](?!个?名|[^，]*(?:名字|标题|口号)))(?:${TALK_ZH})|^(?:说|讲|聊|谈)(?=[说讲聊谈]|一?下|一?[说讲聊谈])`, 'iu');
const ASKS_ZH = new RegExp(`^(?:它们?|他们|两者|二者|这(?:个|些|两个|种)?(?:文件|东西)?|各自|分别|里面|其中|一般|通常|平时|到底|究竟|主要|都|和|跟|与|□|\\s| Topic )*(?:(?:是|有|会|在|放|装|写|管|存|包含|应该|需要)*(?:什么|哪|啥|多少|谁)|为什么|为何|怎么|如何|何时|会不会(?!帮|给|把|再)|是否|是不是|要不要|该不该|需不需要|有没有必要|(?:(?:作用|用途|用处|区别|差别|好处|坏处|优点|缺点|意思|含义|写法|格式|结构|场景|由来|历史)(?:和|与|、|是|有|分别|哪些|什么|呢|吧|就行|即可|\\s)*)+$)`, 'iu');
const TALKS_EN = new RegExp(`^(?:${TALK_EN})|^(?:give|show) (?:me )?(?:an?|one|two|three|some|a few|\\d+) (?:\\w+ ){0,2}(?:examples?|reasons?|tips?|analog(?:y|ies)|metaphors?|sentences?|words?|facts?|use cases?|overview|summary|explanation|definition|description)\\b|^(?:how|why)\\b|^(?:is|are|does|was|were|should|do (?=i|we|people|you|they)) ?(?:it|they|this|that|these|those|both|i|we|people|you|there)\\b`, 'iu');
const BACKGROUND_ONLY = /^(?:我们?(?:是|在|刚|正在?|不(?!用|要)|没|对|完全|从没|从来|听说|看到|看不懂|只会|只是)|今天(?!帮|把|请)|因为|由于|如果|(?:i|we)(?:['’](?:m|re|ve)| am| are| have (?!you\b)| do not| don['’]t| never| keep seeing| saw| just)\b|(?:since|because|if|as (?:an?|i)|in (?:an? )?[A-Z]\w*)\b)/iu;
// A few sentences are an answer in the chat; “写个同样的” or “写一个” is another file.
const WRITES_A_FEW_WORDS = new RegExp(`^(?:写|用)\\s*(?:${NUMBER}|\\s)*(?:句|段|小段)(?:话|简短|简单|文字|介绍|说明|解释|总结|的|\\s)*[^，]{0,20}$|^write (?:an?|one|two|three|\\d+) (?:short |simple |brief )*(?:sentences?|paragraphs?|lines?|explanation|summary|description)\\b`, 'iu');

function isAboutTheAnswer(clause: string): boolean {
  const request = clause.replace(EVERY_IN_CHAT, ' ').replace(EVERY_DIRECT_REPLY, ' ')
    .replace(new RegExp(`^(?:${LEAD_ZH}|${LEAD_EN})`, 'iu'), '').trim();
  const bare = request.replace(new RegExp(`^(?:${LEAD_EN})`, 'iu'), '').replace(/[\s，,。.!！~～]+$/u, '');
  if (!/[\p{L}\p{N}□]/u.test(bare) || /^[写说讲放发贴答回]$/u.test(bare)) return true;
  if (FILE_STATE.test(bare.replace(HOW_MODIFIER, '')) || (FILE_CONTENTS.test(bare) && !IN_GENERAL.test(bare))) return false;
  return [TALKS_ZH, ASKS_ZH, TALKS_EN, ONLY_WORDING, BACKGROUND_ONLY, WRITES_A_FEW_WORDS].some((pattern) => pattern.test(bare))
    || (IS_WORDING_EN.test(bare) && NAMES_WORDING_EN.test(bare));
}

const BEFORE_NAME = /(?:^|\s)(?:an?|the)\s*$|(?<=[\w端个通]\s*)(?:项目|工程|仓库|应用)(?:里面?|中)?的?\s*$|^\s*(?:它们?|这个?)?(?:和|跟|与)\s*$|^[^，]{0,12}(?:知道|了解|明白|理解|[搞弄]懂|[搞弄]清楚?|好奇|请教|想问)(?:一?下|清楚)?\s*$/iu;
// The rest of the question behind the name: “是什么”, “的作用和格式”, “里 strict 是什么意思”, “is used for”.
const ASKED_ZH = '(?:(?:用来|拿来|用|干|做)*(?:什么|啥|哪[些个里儿]?|谁|干嘛|干吗)(?:用|作用|用处|用途|区别|不同|差别|差异|好处|坏处|意思|含义|东西|文件|字段|内容|信息|格式|关系|特点|历史|影响|人|时候)?的?'
  + '|作用|用途|用处|区别|差别|差异|不同|含义|意思|意义|好处|坏处|优点|缺点|写法|格式|结构|关系|特点|历史|由来|场景|重要|像|类似|一样'
  + '|(?:怎么|如何)(?:[写读用念配管]|组织|命名|工作|来|起)?的?|为什么|为何)';
const LINKS_ZH = '(?:\\s|[?？、的是有会在放装写管存叫起了呢啊吗吧和与跟及或]|包含|这个?|文件|配置|到底|究竟|主要|分别|各自?|都|一般|通常|应该?|需要|要|可以|能|它们?|以及|提交)';
const ASKED_EN = '\\b(?:files?|is|are|was|does|do|did|means?|stands?|used|useful|usually|typically|for|differs?|different|from|in (?:an? )?[A-Z][\\w.]*(?: (?:projects?|apps?|repos?))?)\\b|&';
const REST_OF_QUESTION = new RegExp(
  `^(?:\\s*里面?的?[^，]{0,40}?(?=\\s*(?:是|有|怎么|的?(?:${ASKED_ZH}))))?(?:${ASKED_ZH}|${LINKS_ZH}|${ASKED_EN}|[.!])*`, 'u',
);
const endsQuestion = (rest: string) => isAboutTheAnswer(rest.replace(REST_OF_QUESTION, '').replace(/^(?:or|and)\s/iu, ''));
const staysOnTopic = (goal: string) => requestClauses(goal).flatMap((clause) => clause.split(ALSO)).every((clause) => {
  const [lead, ...asked] = (clause ?? '').split(' Topic ');
  // Before the name stands how the question is put: “告诉我”, “what is a”, “它和”, “新手应该知道”.
  return isAboutTheAnswer(lead.replace(asked.length > 0 ? BEFORE_NAME : /$^/u, ''))
    && asked.flatMap((rest) => rest.split('、')).every((rest, index) => (index > 0 && isAboutTheAnswer(rest))
      || endsQuestion(rest));
});

// In “完成「新建一个文件」” the quote is the task itself, not a text to repeat.
const QUOTED_TASK = new RegExp(`(?:完成|照做|照办|搞定|落实|办好|\\b(?:do|complete|perform|carry out|follow))\\s*(${QUOTED_TEXT.source})`, 'giu');
const quotesATask = (text: string) => [...text.matchAll(QUOTED_TASK)].some(([, quote]) => requestClauses(quote.slice(1, -1)).some((clause) => asksForWork(clause, true) || asksForUnknownWork(clause, true)));
const CONTRACT_LIMIT = /^\s*只修改与目标直接相关/u;

export function isReplyOnlyGoal(fullGoal: string, fullCondition: string): boolean {
  if ([fullGoal, fullCondition].some((text) => requestClauses(text).some((clause) => clause.length > LONGEST_CLAUSE))) return false;
  if ([fullGoal, fullCondition].some((text) => DOUBLE_NEGATIVE.test(text.replace(QUOTED_TEXT, '□')))) return false;
  if (quotesATask(fullGoal) || quotesATask(fullCondition)) return false;
  const [goal, reviewCondition] = [fullGoal, fullCondition].map(withoutAskedAboutFiles);
  const clauses = requestClauses(goal);
  // The goal contract closes with “只修改与目标直接相关的文件”, which asks for nothing.
  const conditions = requestClauses(reviewCondition).filter((clause) => !CONTRACT_LIMIT.test(clause));
  if (namesFile(goal) || namesFile(reviewCondition)) return false;
  if (goal !== fullGoal && !staysOnTopic(goal)) return false;
  // The contract repeats the goal; what it adds is held to the same rules.
  const asked = clauses.map((clause) => clause.trim());
  const added = conditions.filter((clause) => !asked.includes(clause.trim()));
  if (added.some((clause) => asksForUnknownWork(clause, true) || !clause.split(' Topic ').slice(1).every(endsQuestion))) return false;
  if (asksWhatACommandPrints(goal) || asksWhatACommandPrints(reviewCondition)) return false;
  const wantsReply = clauses.some((clause) => IN_CHAT.test(clause) || DIRECT_REPLY.test(clause));
  // “Do X and tell me” must not pass on “tell me”, so the opening request has to be one a reply answers.
  const opening = clauses.find((clause) => !BACKGROUND.test(clause) || asksForReply(clause, wantsReply)) ?? '';
  if (!asksForReply(opening, wantsReply) || worksOnComputer(opening, true)) return false;
  // A format or an object such as “PDF 版” or “这些图片” outside the subject is something to deliver or work on.
  if (clauses.some((clause) => new RegExp(ARTIFACT, 'iu').test(before(actionOf(clause).action, ABOUT)))) return false;
  if (clauses.slice(clauses.indexOf(opening) + 1).some((clause) => asksForUnknownWork(clause, wantsReply))) return false;
  return ![...clauses, ...conditions].some((clause) => asksForWork(clause, wantsReply));
}

const LITERAL_REPLY_INTRO = /(?:回复|答复|回答)(?:中|里|正文)?\s*(?:(?:应当?|必须)?(?:出现|包含)|为)?\s*(?:短语|原文|内容)?\s*[:：]?\s*$|\b(?:reply|respond|answer)(?: in (?:this |the )?chat)?(?: (?:with|must contain|should contain))?(?: (?:the )?(?:exact )?(?:phrase|text))?\s*:?\s*$/iu;
// A question or a pick-one request turns a quote such as “yes/no” into options.
const ASKS_OR_OFFERS_CHOICE = /[?？]|吗|是不是|是否|判断|[选挑]|回答|□\s*(?:或|还是|、|\/|or\b)\s*□|\b(?:answer|choose|pick|select|whether|which|either|one of)\b/iu;
// “如果……回复「A」，否则回复「B」” and “回复「A」或者回复「B」” want one of the quotes, not all of them.
const DEPENDS = /如果|假如|要是|否则|\b(?:if|unless|otherwise|depending)\b|□[^□。；;\n]*(?:或|\bor\b)[^□。；;\n]*□/iu;
// “不要只回复「好」” does not ask for the quote either.
const NOT_JUST = /(?:不要|别|不能|不得)(?:只|仅|光)[^，,。；;！!？?\n]*$|\b(?:do not|don['’]t|never) (?:just|only)\b[^,.;!?\n]*$/iu;

/** Texts the goal asks to have repeated as they are; empty when it asks a question or sets a condition. */
export function quotedRepliesRequested(goal: string): string[] {
  const outline = goal.replace(QUOTED_TEXT, '□');
  if (ASKS_OR_OFFERS_CHOICE.test(outline) || DEPENDS.test(outline)) return [];
  // Same length as the goal, so that words inside a quote cannot negate what follows it.
  const masked = goal.replace(QUOTED_TEXT, (quote) => `${quote[0]}${'□'.repeat(quote.length - 2)}${quote.at(-1)}`);
  const forbidden = [...masked.matchAll(FORBIDDEN_SPAN)].map((span) => [span.index, span.index + span[0].length]);
  return [...goal.matchAll(QUOTED_TEXT)]
    .filter(({ index }) => LITERAL_REPLY_INTRO.test(goal.slice(0, index)) && !NOT_JUST.test(masked.slice(0, index))
      && !forbidden.some(([from, to]) => index >= from && index < to))
    .map(([quoted]) => quoted.slice(1, -1));
}
