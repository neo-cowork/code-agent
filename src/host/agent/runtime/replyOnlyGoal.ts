// ============================================================================
// Can the chat reply alone settle this goal?
//
// Gate 0 asks this when a completion request claims no files or commands. The
// answer comes from what the goal asks to be done (save, create, edit, run), not
// from how a word is spelled: `Node.js` and `TCP/IP` are topics until something is
// saved, created or edited under that name. When in doubt the answer is no, and
// gate 0 bounces the empty claim, which costs at most a couple of turns.
// ============================================================================

import { analyzeRequestedOutputs, extractRawExternalPathTokens } from './requestedOutputParser';

const QUOTED_TEXT = /「[^」\n]+」|『[^』\n]+』|“[^”\n]+”|‘[^’\n]+’|"[^"\n]+"|`[^`\n]+`/gu;

// ---- Where the result goes -------------------------------------------------
const IN_CHAT = /(?:在|到|于)\s*(?:当前|本次?|这个?|此|我们的?)?\s*(?:对话|聊天|会话)(?:框|窗口)?(?:里面?|中|内|上)?|(?:当前|本次|这个|此)\s*(?:对话|聊天|会话)(?:里面?|中|内)?|\bin (?:(?:this|the|our|current|the current) )?(?:chat|conversation)\b(?! (?:app|page|window|component|ui|server|view|list)\b)|\bin (?:your|the|a|one|this) (?:chat )?(?:reply|answer|response|message)\b/iu;
// “写一段祝福，直接回复我” names no place, but the answer still comes back as a reply.
const DIRECT_REPLY = /直接\s*(?:在这里\s*)?(?:回复|答复|回答|告诉我|回我|发我|发给我|说|讲|念|列|写出来|贴出来)|(?:回复|答复|回答|发)(?:给)?我(?:就行|就好|就可以|即可)?\s*$|(?:回复|告诉我)(?:就行|就好|就可以|即可)|[写发贴回说放]在?(?:这里|这儿)|\b(?:reply|respond|answer|tell me|write it|post it|say it|send it|put it) (?:right |directly )?here\b|\b(?:just|simply|only) (?:reply|respond|answer|tell me|say)\b|\b(?:reply|respond|answer) (?:directly|to me|with (?:it|just|only))\b/iu;
// Text given in the goal itself: reworking it is writing, and what follows its colon is material.
const GIVEN_TEXT = /(?:这|下面|以下|下列)[^，,：:]{0,4}(?:话|文字|文案|诗|内容|句子|段落|标题)|□|\b(?:this|the following) (?:sentence|paragraph|text|phrase|passage|title)\b/iu;
const GIVEN_MATERIAL = new RegExp(`((?:${GIVEN_TEXT.source}|(?:翻译|润色|\\btranslate\\b)(?![^\\n]*(?:命令|指令|输出|结果|日志|文件|文档|网页|\\b(?:commands?|outputs?|results?|logs?|files?|documents?|pages?)\\b)))[^：:\\n]{0,60})(?<!要求|标准|步骤|注意|条件|requirements?|steps?|notes?)[：:][^。；;！!？?\\n]*`, 'giu');
const REPLY_NOUN = /回复|回答|答复|\b(?:reply|answer|response)\b/iu;

// ---- Text that describes instead of asking ---------------------------------
const NUMBER = '[一二两三四五六七八九十几\\d]';
const PRODUCED = '创建|新建|生成|保存|写|运行|执行|修改|改动|调用|使用|访问|产生';
const NEGATED_SPAN = new RegExp(
  `(?:无需|无须|不需要?|不用|不必|不要(?!忘|只|仅|光)|不得|不准|不许|(?<![分个特区识鉴告离辨差类级性国派各])别(?!忘|只|仅|光|的|人|名)|请勿|切勿|禁止|避免`
  + `|(?:没有|没|未|不)(?=${PRODUCED})`
  + `|\\b(?:without|no need|do not|don['’]t|never|must not|should not|shouldn['’]t|need not|avoid)\\b(?! (?:forget|just|only)\\b)`
  + `|(?<!\\bthere (?:is|are) )(?<!\\bif )\\bno (?:new |extra |other )?(?:files?|documents?|commands?|terminal|tools?|code)\\b(?! exists?\\b))`
  + `(?:(?!而是|但是?|不过|然后|并|\\b(?:but|instead|then|rather|and)\\b|\\.(?:\\s|$))[^，,。；;！!？?\\n])*`,
  'giu',
);
const CLAUSE_BREAK = /(?:[，,。；;！!：\n]|:(?!\d))+|(?<=[?？])|(?<=[\p{L}\p{N}]{2}|□)\.(?=\s|$)|然后|接着|随后|(?<!合)并且?|同时|而是|但是?|(?:完成?|好)?(?:之后|以后|后)(?=\s*(?:再|直接|在|把|将|告诉|回复|请|用))|\b(?:and|then|but|instead)\b/iu;
// What follows is the subject being explained, not something to carry out.
const HOW = /如何|怎么|怎样|为什么|为何|\bhow\b(?! (?:many|much|big|large|full|long|old)\b)|\bwhy\b|\bways? to\b/iu;
const TALK_ZH = '回复|答复|回答|作答|告诉|解释|讲解|讲讲|讲(?=一|个)|说(?=说|出|一|清)|说明(?!书|文档|页|文件)|介绍(?!页|文档|稿|信|视频|图)|描述|列出|列举|总结|概括|翻译|推荐|比较|对比|复述|重复|引用|评价|解读|计算|判断|陪我(?:玩|聊|练)|(?:想|起|取)(?=个(?!办法)|出|名|' + NUMBER + ')';
const TALK_EN = '\\b(?:reply|respond|answer|tell|explain|describe|list|name|say|summari[sz]e|translate|compare|recommend|suggest|come up with|make up|brainstorm|think of|define|outline|discuss|quote|repeat|what|who|when|where|which|whether|use (?:an? |some |simple |plain )*(?:metaphor|analogy|example|story|comparison|words|language|terms|emoji)s? to (?:show|illustrate))\\b';
const QUESTION = '什么|哪|是否|是不是|多少|吗|谁|[?？]$';
const ADVICE = '文案|大纲|简介|口号|名称|写法|建议|方法|步骤|技巧|思路|理由|原因|想法|点子|例子|示例|区别|好处|优点|缺点|要点|标题|名字|含义|意思|方案|流程|注意事项';
const TOPIC_START = new RegExp(`${TALK_ZH}|${TALK_EN}|${QUESTION}|(?:给我|给出|提供|列|想|写)(?=[^，]*的?(?:${ADVICE})$)`, 'iu');
// In “把 X …” the verb comes last, so a noun such as 总结 inside X is not the request.
const TALK_AFTER_BA = /告诉|回复|回答|答复|发给我|翻译|列出|(?:总结|概括|解释|介绍|说明)(?=成|为|一下|给)/u;
const WORDING_AFTER_BA = /(?:放|控制|限制)在|当作|当成|看作|作为|分成|说/u;
const IS_BA = /^\s*(?:请|帮我|再|最后|先|\s)*[把将]/u;

// ---- What the goal asks to be done -----------------------------------------
const LEAD_ZH = '(?:\\s|请你?|麻烦你?|帮我|帮忙|替我|给我|你|先|再|就|只|仅|也|还|去|来|要|需要|必须|直接|重新|尝试|试着|开始|继续|手动|自动|顺便|最后|最终|后|之后|、)*';
const LEAD_EN = '(?:\\s|please|kindly|just|only|also|now|first|next|finally|go ahead|(?:can|could|would|will) you|help me|let[\'’]s|i (?:want|need|would like) you to|(?:you )?(?:must|should|need to|have to))*';
const PREPOSITION = '(?:(?:在|用|使用|通过|从|到|把|将|对|给|为|按|根据|基于)(?:(?!给我|给出|列)[^，]){0,60}?|\\b(?:in|on|from|using|use|with|open) [^,]{1,60}?[ ]?)?';
const requestStart = (zh: string, en: string) =>
  new RegExp(`^${LEAD_ZH}${PREPOSITION}${LEAD_ZH}(?:${zh})|^${LEAD_EN}(?:${en})\\b`, 'iu');
const ACT = requestStart(
  '保存|另存|建(?=一?[个份])|存(?=为|到|成|入|进|在|下|好|一|个|起|[档盘]\\s*$)|导出|导入|下载|上传|运行(?!时|原理|机制)|执行(?!官|摘要|力|者)|跑(?!步|车|鞋|道|题|偏|腿)|启动|重启|停止|关闭|打开|进入|登录|安装|卸载|编译|构建(?!工具|者)|打包|部署|测试(?!报告|用例|题)|修复|修(?=一下|好|掉)|重构|删除|删掉|移除|移动|移到|清理|清空|重命名|替换|添加|新增|加(?=一|个|上|入)|提交|推送|发布|发送|发(?=到|往|一|邮件|消息|条|给(?!我))|点击|截图|复制|开发|搭建|实现|配置|设置|安排|预约|预订|备份|同步|归档|合并|读取|打印|填写|迁移|升级|扫描|抓取',
  'save|store(?= (?:it|them|this|that|the|a|an|my)\\b)|archive|keep (?:a|one) copy|export|import|download|upload|run|re-?run|execute|launch|(?:re)?start (?:the|my|a|up)|install|compile|deploy|test|fix|debug|edit|update|modify|refactor|delete|remove|rename|move|copy|replace|commit|push|publish|send|email|open|click|log ?in|configure|set up|implement|develop|clean|back up|merge|read|print|fetch|schedule|book',
);
const WRITE = requestStart(
  '写(?!作|法|手|过|字|真)|拟(?=个|份|' + NUMBER + ')|撰写|起草|改写|润色|编(?=一|个|写)|生成(?!式)|输出|做(?=个|份|张|出|' + NUMBER + ')',
  'write|draft|compose|rewrite|put|(?:create|make|generate|produce|prepare)(?= (?:me )?(?:a|an|one|two|three|four|five|some|\\d+)\\b)',
);
const SHAPE = requestStart(
  '做(?!什么|到)|制作|创建|新建|设计|画|绘制|整理|改(?=成|为|一下|得|掉)|修改|更新|编辑|优化|转(?=成|为|换)',
  'create|make|generate|produce|prepare|improve|design|draw|build|organi[sz]e|convert|turn',
);
const ARTIFACT = '(?:(?:文件(?!系统)|附件|文档|网页|网站|页面|桌面|PPT|Word|Excel|PDF|幻灯片|演示文稿|电子表格|图片|照片|头像|壁纸|图标|插画|海报|视频|音频|动画|应用|小程序|软件|游戏|看板|仓库|目录|文件夹)(?!\\s*(?:名|标题|设计|开发|大纲|文案))|\\b(?:files?|attachments?|documents?|docs?|web ?(?:page|site)s?|(?<!-)pages?|sites?|slides?|slide deck|presentations?|spreadsheets?|images?|pictures?|photos?|posters?|videos?|apps?|applications?|games?|dashboards?|repos?|repository|folders?|directory|desktop)\\b)';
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
// name is a topic like `Node.js`. “package.json 里写了什么”, “我的 package.json”, and names without a fixed
// meaning such as `report.pdf` or `main.py` are about one particular file and stay names.
const KNOWN_NAME = '(?:(?:README|CHANGELOG|LICENSE|CONTRIBUTING|SECURITY|CLAUDE|AGENTS|SKILL)\\.(?:md|txt)|(?:robots|requirements|humans|llms|CMakeLists)\\.txt|index\\.html|[\\w-]+\\.config\\.[cm]?[jt]s)(?!\\w)';
const TOPIC_NAME = '[`"\'「『“‘]?(?<![\\w./\\\\~-])'
  + `(?!(?!${KNOWN_NAME})[\\w.-]+\\.(?:docx?|xlsx?|pptx?|pdf|rtf|csv|tsv|zip|log|png|jpe?g|gif|svg|webp|mp[34]|mov|wav|md|markdown|txt|html?|css|tsx?|jsx|mjs|cjs|py|java|go|rs|cpp|sh|sql|vue)(?!\\w))`
  + '(?:(?:~|/etc)/[\\w.-]+|\\.?[\\w-]+(?:\\.[\\w-]+)+|\\.[a-z_][\\w-]*)(?![\\w/\\\\])[`"\'」』”’]?';
const TOPIC_NAMES = `${TOPIC_NAME}(?:\\s*(?:和|与|跟|及|或|、|vs\\.?|and|or)\\s*${TOPIC_NAME}){0,5}`;
const SETTINGS_NAME = '[`"\'「『“‘]?(?<![\\w./\\\\~-])(?:[\\w-]+(?:\\.[\\w-]+)*\\.(?:json|ya?ml|toml|lock)|\\.[a-z_][\\w-]*)(?![\\w/\\\\])[`"\'」』”’]?';
// “Node 项目里的 package.json” is any such project, “项目里的 package.json” is this one.
const ONE_OF_OURS = '(?:(?<=(?:[A-Za-z][\\w.+#]*|前端|后端|一个|每个|普通)\\s*(?:项目|工程|仓库|应用)(?:里面?|中)?的?\\s*)|(?<!(?:[这那本该的里中上改]|[这那][个份]|(?<!告诉|回复|给)我|[我咱]们|咱|修改|编辑|更新|删除|打开|读取?|创建|新建|生成|写|[写建看读改]一?[个份下])\\s*))';
const ASKED_ABOUT = [
  `${ONE_OF_OURS}(${TOPIC_NAMES})\\s*(?:这[个种类])?\\s*(?:配置)?(?:文件)?(?:到底|究竟|主要|分别|各自|都|\\s)*`
  + '(?:是(?:用来|拿来)?(?:什么(?!内容|版本|情况|状态|时候|样)|啥|干|做什么|做啥)|(?:有|起)(?:什么|啥)(?:作用|用|区别|不同|差别|好处)|的?(?:作用|用途|用处|区别|差别|含义|意思|好处)|(?:一般|通常)|应该(?:写|放|有|包含)|为什么(?:要|叫|是|重要|存在|需要|会有)|(?:应该|该)?怎么(?:[写读用念]|组织|命名)|各?(?:管|负责)(?:什么|啥))',
  `${ONE_OF_OURS}(${TOPIC_NAMES})\\s*(?:文件)?(?:里面?|中)的?[^，,。；;？?\\n]{1,40}?(?:是(?:用来)?(?:什么意思|干什么|干嘛|做什么)|(?:有|起)什么(?:作用|用|区别|不同)|的?(?:作用|用途|区别|含义|意思)|怎么[写配])`,
  `(?:什么是|为什么[^，,。；;？?\\n]{0,12}?(?:要|会|需要|得|该|都|有|用|写|提交)(?:有|用|写|提交|放|加)?)\\s*(${TOPIC_NAMES})`,
  `\\bwhat(?:['’]s| is| are)\\s+(?:an? |the )?(${TOPIC_NAMES})(?: files?)?(?: (?:used )?for)?(?=\\s*(?:$|[,.;?!]|(?:in (?:this |the |our )?)?chat\\b|here\\b|in (?:an? )?[A-Z]))`,
  `\\bwhat (?:an? |the )?(${TOPIC_NAMES})(?: files?)?(?: in an? [\\w.]+ (?:project|app|repo))? (?:is|are|does|do|means?)\\b(?! (?:on|set)\\b| in (?!an? ))`,
  `\\bwhat [^,.;?!\\n]{1,40}? (?:and|or) (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:is|are|does|do|means?)\\b`,
  `\\bwhat (?:does|do) (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:do|mean|stand for)\\b`,
  `\\bwhat [^,.;?!\\n]{1,40}? in (?:an? |the )?(${TOPIC_NAMES})(?: files?)? (?:means?|does|do|(?:is|are) (?:used )?for)\\b`,
  `\\b(?:differences? between|purpose of|role of|point of|meaning of) (?:[^,.;?!\\n]{1,60}? in )?(?:an? |the )?(${TOPIC_NAMES})`,
  // Settings files are known by name; “解释 main.py” wants its content explained.
  `(?:解释|介绍|讲讲|说说|说明)(?:一?下)?\\s*(${SETTINGS_NAME})\\s*(?:文件)?(?=\\s*(?:$|[，,。；;！!？?\\n]))`,
  `\\b(?:explain|describe) (?:an? |the )?(${SETTINGS_NAME})(?: files?)?(?=\\s*(?:$|[,.;?!]|(?:here|in (?:this |the |our )?chat)\\b))`,
  `\\bexplain (${TOPIC_NAMES})(?= (?:to an? |in (?:simple|plain) ))`,
  `\\bwhy (?:(?:do|does|should|would|we|you|i|projects?|people|need|needs|use|have|has|commit|an?|the) )+(${TOPIC_NAMES})`,
].map((pattern) => new RegExp(pattern, 'giu'));

// After such a question, “再写一个”, “create one” and “看看我的” are about an actual file.
const ACTUAL_FILE = /(?:看|检查|改|修)[^，]{0,4}(?:我|咱)们?的|\b(?:check|review|look at|fix|open|read) (?:mine|ours)\b|(?:写|建|做|加|弄|放|生成|创建|来|给我)\s*一?[个份]\s*$|\b(?:create|write|make|add|generate|give me|set up) (?:me )?(?:one|it|them)\b/iu;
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

const before = (text: string, stop: RegExp) => text.slice(0, stop.exec(text)?.index ?? text.length);

function requestClauses(text: string): string[] {
  return text.replace(QUOTED_TEXT, '□').replace(NEGATED_SPAN, ' ')
    .replace(GIVEN_MATERIAL, '$1')
    .replace(/\b(between [^,.;?!\n]{1,60}?) and /giu, '$1 & ')
    // “在当前对话里，写一首诗” is one request.
    .replace(new RegExp(`(${IN_CHAT.source})\\s*[，,]`, 'giu'), '$1 ')
    .split(CLAUSE_BREAK).filter((clause) => /[\p{L}\p{N}□]/u.test(clause ?? ''))
    .map((clause) => (clause.length > LONGEST_CLAUSE ? clause : withoutDescription(clause)));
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
const IN_LANGUAGE = /(?<![A-Za-z])(?!(?:Docker|Linux|Ubuntu|Debian|CentOS|macOS|Mac|Windows|WSL)(?![A-Za-z]))[A-Za-z][\w+#.]*\s*(?:语言)?(?:里面?|中)[^，]*(?:返回|结果)|\b[Ii]n (?![A-Z][a-z]+(?:ese|ish|nch|[aei]an|man)\b)[A-Z]\w+/u;
// `ls` and “git status” in quotes are still commands.
const QUOTED_COMMAND = new RegExp(`\\s*[\`"'「『“‘]([a-z][\\w-]+(?:\\s+${ARGUMENT})*)[\`"'」』”’]\\s*`, 'gu');

function asksWhatACommandPrints(text: string): boolean {
  const unquoted = text.replace(QUOTED_COMMAND, ' $1 ').replace(/\b(In [A-Z]\w+),/gu, '$1');
  return requestClauses(unquoted).some((clause) => {
    if (EXPLAINS_OUTPUT.test(clause) || IN_LANGUAGE.test(clause)) return false;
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
  `(?:放|搁|丢|扔|塞|拷|(?:收|归|存|转|搬)(?=到|进|入))(?:一?份|个)?(?:到|在|进|去)?(?![^，]{0,10}(?:${TEXT_SPOT}))[^，]{1,12}(?:上|里|中|内|盘|地方)\\s*$`,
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
const withoutDescription = (clause: string) => clause.replace(DESCRIPTION, (described: string, request: string) => (
  NEEDS_A_LOOK.test(described) || LOCAL_STATE.test(described) || [ACT, SHAPE].some((work) => work.test(described.slice(request.length).replace(MODALS_ZH, ''))) ? described : request
));

// “列一份清单”, “给我三个点子” and “translate this” produce something that can be put somewhere as well.
const PRODUCES = requestStart(`${WRITES_ZH}|给出|想|起(?=个|${NUMBER})|推荐|翻译|(?:一|两|三|\\d)[个份条句段]`, 'give|list|suggest|translate|summari[sz]e|come up with|think of|make');

function asksToPlace(clause: string): boolean {
  const { action, body } = actionOf(clause);
  if (WRITE.test(action) || SHAPE.test(action) || PRODUCES.test(body)) {
    const request = before(clause.replace(HOW_MODIFIER, '').replace(IN_CHAT, ' '), HOW);
    return WRITES_TO_PLACE.test(request) || WRITES_TO_PLACE_EN.test(request);
  }
  return ASKS_TO_PLACE.test(action) || ASKS_TO_PLACE_EN.test(action);
}

const HOW_MODIFIER = /(?:如何|怎么|怎样|为什么|为何)[^，]*?的/gu;
const ABOUT_STORING = /解释|讲解|介绍|区别|意思|含义|是否|要不要|该不该|\b(?:explain|describe|means?|difference)\b/iu;

function asksToStore(clause: string): boolean {
  const { action } = actionOf(clause);
  // “写一份如何学英语的报告存起来” stores the report; “告诉我怎么把照片存起来” only asks how.
  const writes = WRITE.test(action) || SHAPE.test(action);
  if (!writes && ABOUT_STORING.test(clause)) return false;
  const request = before(writes ? clause.replace(HOW_MODIFIER, '') : clause, HOW);
  return STORES.some((pattern) => pattern.test(request));
}

const isWriting = (action: string) => WRITE.test(action) || (GIVEN_TEXT.test(action) && SHAPE.test(action));

function asksForWork(clause: string, wantsReply: boolean): boolean {
  if (asksToStore(clause) || asksToPlace(clause)) return true;
  const request = before(clause, HOW);
  if (ELSEWHERE.some((pattern) => pattern.test(request))) return true;
  if (COMMAND.test(request) && !ABOUT_COMMAND.test(clause)) return true;
  if (LOCAL_STATE.test(request) && !ABOUT_COMMAND.test(clause)) return true;
  const { action, body, isBa } = actionOf(clause);
  if (ACT.test(action)) return true;
  const inChat = IN_CHAT.test(clause) || REPLY_NOUN.test(clause);
  const writes = isWriting(action);
  if (writes || SHAPE.test(action)) {
    if (!(inChat || (writes && wantsReply))) return true;
    return new RegExp(inChat ? ARTIFACT : `${ARTIFACT}|${CODE}`, 'iu').test(before(request, ABOUT));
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

// “我在学 Node.js，给我三条建议” opens with background or a manner, not with the request.
const BACKGROUND = /^\s*(?:[把将][^，]{1,20}放在?(?:[开句段]头|结尾|末尾|最[前后]|[前后]面|中间)|我们?(?!要|想|需要|希望|得)|今天|现在|如果|因为|由于|关于|对于|用|以|I(?:['’]m| am| have)\b|we(?:['’]re| are| have)\b|(?:my|if|since|because|in|for|as|about|regarding)\b)/iu;

/** Is this the kind of request a reply answers? An unknown verb is not. */
function asksForReply(clause: string, wantsReply: boolean): boolean {
  if ((IS_BA.test(clause) ? TALK_AFTER_BA : TALK_REQUEST).test(clause)) return true;
  if (IN_CHAT.test(clause) || DIRECT_REPLY.test(clause)) return true;
  const { body } = actionOf(clause);
  return wantsReply && (isWriting(body) || GIVEN_TEXT.test(body));
}

export function isReplyOnlyGoal(fullGoal: string, fullCondition: string): boolean {
  if ([fullGoal, fullCondition].some((text) => requestClauses(text).some((clause) => clause.length > LONGEST_CLAUSE))) return false;
  const [goal, reviewCondition] = [fullGoal, fullCondition].map(withoutAskedAboutFiles);
  const clauses = requestClauses(goal);
  // The goal contract closes with limits such as “只修改与目标直接相关的文件”; those ask for nothing.
  const conditions = requestClauses(reviewCondition).filter((clause) => !/^\s*(?:只|仅|only )(?:修改|改动|change|edit|modify|touch)/iu.test(clause));
  if (namesFile(goal) || namesFile(reviewCondition)) return false;
  if (goal !== fullGoal && clauses.some((clause) => ACTUAL_FILE.test(clause))) return false;
  if (asksWhatACommandPrints(goal) || asksWhatACommandPrints(reviewCondition)) return false;
  const wantsReply = clauses.some((clause) => IN_CHAT.test(clause) || DIRECT_REPLY.test(clause));
  // “Do X and tell me” must not pass on “tell me”, so the opening request has to be one a reply answers.
  const opening = clauses.find((clause) => !BACKGROUND.test(clause) || asksForReply(clause, wantsReply)) ?? '';
  if (!asksForReply(opening, wantsReply)) return false;
  // A format or an object such as “PDF 版” or “这些图片” outside the subject is something to deliver or work on.
  if (clauses.some((clause) => new RegExp(ARTIFACT, 'iu').test(before(actionOf(clause).action, ABOUT)))) return false;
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
  const forbidden = [...masked.matchAll(NEGATED_SPAN)].map((span) => [span.index, span.index + span[0].length]);
  return [...goal.matchAll(QUOTED_TEXT)]
    .filter(({ index }) => LITERAL_REPLY_INTRO.test(goal.slice(0, index)) && !NOT_JUST.test(masked.slice(0, index))
      && !forbidden.some(([from, to]) => index >= from && index < to))
    .map(([quoted]) => quoted.slice(1, -1));
}
