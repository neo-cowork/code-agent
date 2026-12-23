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
const CHAT_DESTINATION = /(?:在|到|于)\s*(?:当前|本次?|这个?|此|我们的?)?\s*(?:对话|聊天|会话)(?:框|窗口)?(?:里面?|中|内|上)?|(?:当前|本次|这个|此)\s*(?:对话|聊天|会话)(?:里面?|中|内)?|\bin (?:(?:this|the|our|current|the current) )?(?:chat|conversation)\b(?! (?:app|page|window|component|ui|server|view|list)\b)|\bin (?:your|the|a|one|this) (?:chat )?(?:reply|answer|response|message)\b/iu;
const REPLY_NOUN = /回复|回答|答复|\b(?:reply|answer|response)\b/iu;

// ---- Text that describes instead of asking ---------------------------------
const PRODUCED = '创建|新建|生成|保存|写|运行|执行|修改|改动|调用|使用|访问|产生';
const NEGATED_SPAN = new RegExp(
  `(?:无需|无须|不需要?|不用|不必|不要(?!忘|只|仅|光)|不得|不准|不许|(?<![分个特区识鉴告离辨差类级性国派各])别(?!忘|只|仅|光|的|人|名)|请勿|切勿|禁止|避免`
  + `|(?:没有|没|未|不)(?=${PRODUCED})`
  + `|\\b(?:without|no need|do not|don['’]t|never|must not|should not|shouldn['’]t|need not|avoid)\\b(?! (?:forget|just|only)\\b)`
  + `|(?<!\\bthere (?:is|are) )(?<!\\bif )\\bno (?:new |extra |other )?(?:files?|documents?|commands?|terminal|tools?|code)\\b(?! exists?\\b))`
  + `(?:(?!而是|但是?|不过|然后|并|\\b(?:but|instead|then|rather|and)\\b|\\.(?:\\s|$))[^，,。；;！!？?\\n])*`,
  'giu',
);
const CLAUSE_BREAK = /[，,。；;！!：:\n]+|(?<=[?？])|(?<=[\p{L}\p{N}]{2}|□)\.(?=\s|$)|然后|接着|随后|(?<!合)并且?|同时|而是|但是?|\b(?:and|then|but|instead)\b/iu;
// What follows is the subject being explained, not something to carry out.
const HOW = /如何|怎么|怎样|为什么|为何|\bhow\b|\bwhy\b|\bways? to\b/iu;
const TALK_ZH = '回复|答复|回答|作答|告诉|解释|讲解|讲讲|讲(?=一|个)|说(?=说|出|一|清)|说明(?!书|文档|页|文件)|介绍(?!页|文档|稿|信|视频|图)|描述|列出|列举|总结|概括|翻译|推荐|比较|对比|复述|重复|引用|评价|解读|计算|判断';
const TALK_EN = '\\b(?:reply|respond|answer|tell|explain|describe|list|name|say|summari[sz]e|translate|compare|recommend|suggest|define|outline|discuss|quote|repeat|what|who|when|where|which|whether)\\b';
const QUESTION = '什么|哪|是否|是不是|多少|吗|谁|[?？]$';
const ADVICE = '建议|方法|步骤|技巧|思路|理由|原因|想法|点子|例子|示例|区别|好处|优点|缺点|要点|标题|名字|含义|意思|方案|流程|注意事项';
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
  '保存|另存|存(?=为|到|成|入|进|在|下|好|一|个)|导出|导入|下载|上传|运行(?!时|原理|机制)|执行(?!官|摘要|力|者)|跑(?!步|车|鞋|道|题|偏|腿)|启动|重启|停止|关闭|打开|进入|登录|安装|卸载|编译|构建(?!工具|者)|打包|部署|测试(?!报告|用例|题)|修复|修(?=一下|好|掉)|重构|删除|删掉|移除|移动|移到|清理|清空|重命名|替换|添加|新增|加(?=一|个|上|入)|提交|推送|发布|发送|发(?=到|往|一|邮件|消息|条)|点击|截图|复制|开发|搭建|实现|配置|设置|安排|预约|预订|备份|同步|归档|合并|读取|打印|填写|迁移|升级|扫描|抓取',
  'save|export|import|download|upload|run|re-?run|execute|launch|(?:re)?start (?:the|my|a|up)|install|compile|deploy|test|fix|debug|edit|update|modify|refactor|delete|remove|rename|move|copy|replace|commit|push|publish|send|email|open|click|log ?in|configure|set up|implement|develop|clean|back up|merge|read|print|fetch|schedule|book',
);
const WRITE = requestStart(
  '写(?!作|法|手|过|字|真)|撰写|起草|改写|润色|编(?=一|个|写)|生成(?!式)|输出|做(?=一|个|份|张|出|\\d|[两三])',
  'write|draft|compose|rewrite|put|(?:create|make|generate|produce|prepare)(?= (?:me )?(?:a|an|one|two|three|some|\\d+)\\b)',
);
const SHAPE = requestStart(
  '做(?!什么|到)|制作|创建|新建|设计|画|绘制|整理|改(?=成|为|一下|得|掉)|修改|更新|编辑|优化|转(?=成|为|换)',
  'create|make|generate|produce|prepare|improve|design|draw|build|organi[sz]e|convert|turn',
);
const ARTIFACT = '(?:(?:文件(?!系统)|文档|网页|网站|页面|桌面|PPT|Word|Excel|PDF|幻灯片|演示文稿|电子表格|图片|照片|海报|视频|音频|动画|应用|小程序|软件|游戏|看板|仓库|目录|文件夹)(?!的|名|标题|设计|开发|大纲|文案)|\\b(?:files?|documents?|docs?|web ?(?:page|site)|(?<!-)page|site|slides?|slide deck|presentation|spreadsheet|image|picture|poster|video|app|application|game|dashboard|repo|repository|folder|directory|desktop)\\b)';
const CODE = '(?:脚本|程序|代码|函数|接口|组件|模块|功能|插件|服务|测试|\\b(?:script|program|code|function|component|module|feature|plugin|service|tests?)\\b)';
const ABOUT = /关于|有关|介绍|说明|解释|描述|\b(?:about|of|for|on|explaining|describing|that)\b/iu;

// ---- Requests that count wherever they appear in a clause ------------------
const ELSEWHERE = [
  /(?:保存|另存|导出)(?:到|为|成|进|入|在)|(?:写|存|输出|记录?)(?:入|进|至|到)(?!\s*(?:\d|(?:当前|本|这个?|此)?\s*(?:对话|聊天|会话|回复|正文)))/u,
  /\bsav(?:e|ing) (?:it|them|this|that|the|my|a|an)\b[^,]*\b(?:to|as|in|into|on)\b/iu,
  new RegExp(`(?:写|做|制|整理|生成|转换?|放|存|汇总|归纳|总结|记录?)(?:作|成|为|到|进|入|在)[^，]{0,12}?${ARTIFACT}`, 'iu'),
  new RegExp(`(?:给我|提供|来)\\s*[一两几\\d]+\\s*[份个张篇页][^，]{0,12}?${ARTIFACT}\\s*$|\\bgive me (?:a|an|the|one)\\b[^,]{0,30}?${ARTIFACT}(?=\\s*$| (?:with|of|for)\\b)`, 'iu'),
  /(?:用|使用|在|打开|通过|进入)[^，]{0,6}(?:终端|命令行|控制台|shell|bash)/iu,
  /\b(?:use|using|in|via|from|open) (?:the |a |your |my )?(?:terminal|shell|command line)\b/iu,
  // A result can only be reported once the command has run.
  /(?:运行|执行|跑)(?!过)[^，、]{0,40}(?:结果|输出|日志|报错)|的(?:运行|执行)(?:结果|输出)|(?:测试|构建|编译)[^，]{0,4}通过(?!什么)|退出码/u,
  /(?<![\w./-])[a-z][\w-]*(?: [\w.:/-]+){1,4}\s*(?:的(?:输出|结果)|通?过(?:了|没)|报错)/u,
  // The state of this machine is not something a reply can know by itself.
  /当前\s*(?:git\s*)?(?:目录|文件夹|仓库|分支|工作区)|\bgit\s*(?:状态|分支)|\bgit status\b|\bcurrent (?:git )?(?:branch|directory|folder|repo|repository)\b/iu,
  /\boutput of\b|\bresults? (?:of|from) (?:running|executing|the (?:command|tests?|build|script))\b|\b(?:tests?|build) pass(?:es)?\b|\bexit code\b/iu,
];

// ---- Names -----------------------------------------------------------------
// Extensions that only files have. `.js`, `.net` and `.io` also end product names.
const FILE_NAME = /[\p{L}\p{N}_-]\.(?:md|markdown|txt|csv|tsv|jsonl?|ya?ml|toml|xml|log|ini|env|docx?|xlsx?|pptx?|pdf|rtf|zip|html?|css|png|jpe?g|gif|svg|webp|mp[34]|mov|wav|tsx?|jsx|mjs|cjs|py|java|go|rs|cpp|sh|sql|vue)(?![A-Za-z0-9_])/iu;
const DOTFILE = /(?:^|[\s`"'「『“‘])\.[a-z_][\w-]*/u;
const EXPLICIT_LOCAL_PATH = /(?:^|[\s`"'「『“‘])(?:\.\.?[/\\]|\\\\)[\p{L}\p{N}_.-]/iu;
const NAME = '[`"\'「『“‘]?[\\w-]+(?:[./\\\\][\\w-]+)+[`"\'」』”’]?';
const EDITS_NAME = new RegExp(
  `(?:修改|编辑|更新|改|删除|打开|读取|创建|新建|生成|写|\\b(?:edit|update|modify|open|read|delete|create|write|generate))\\s*(?:一下|一个)?\\s*${NAME}(?=\\s*(?:$|[\\p{P}]|的|文件|里|中|\\b(?:in|to|with)\\b))`,
  'iu',
);

function namesFile(text: string): boolean {
  return analyzeRequestedOutputs(text).allFiles.length > 0 || extractRawExternalPathTokens(text).length > 0
    || FILE_NAME.test(text) || DOTFILE.test(text) || EXPLICIT_LOCAL_PATH.test(text) || EDITS_NAME.test(text);
}

const before = (text: string, stop: RegExp) => text.slice(0, stop.exec(text)?.index ?? text.length);

function requestClauses(text: string): string[] {
  return text.replace(QUOTED_TEXT, '□').replace(NEGATED_SPAN, ' ')
    // “在当前对话里，写一首诗” is one request.
    .replace(new RegExp(`(${CHAT_DESTINATION.source})\\s*[，,]`, 'giu'), '$1 ')
    .split(CLAUSE_BREAK).filter((clause) => /[\p{L}\p{N}□]/u.test(clause ?? ''));
}

function asksForWork(clause: string, chatOnly: boolean): boolean {
  const request = before(clause, HOW);
  if (ELSEWHERE.some((pattern) => pattern.test(request))) return true;
  const body = request.replace(CHAT_DESTINATION, ' ');
  const isBa = IS_BA.test(body);
  const action = before(body, isBa ? TALK_AFTER_BA : TOPIC_START);
  if (ACT.test(action)) return true;
  const inChat = CHAT_DESTINATION.test(clause) || REPLY_NOUN.test(clause);
  const writes = WRITE.test(action);
  if (writes || SHAPE.test(action)) {
    if (!(inChat || (writes && chatOnly))) return true;
    return new RegExp(inChat ? ARTIFACT : `${ARTIFACT}|${CODE}`, 'iu').test(before(request, ABOUT));
  }
  // “把 X …” acts on X; unless it only shapes the wording, a reply cannot stand in for it.
  if (isBa && !TALK_AFTER_BA.test(body) && !WORDING_AFTER_BA.test(body)) return true;
  return analyzeRequestedOutputs(action).hasNewOutputObligation;
}

const TALK_REQUEST = new RegExp(
  `^${LEAD_ZH}(?:(?:用|以|从|在|就|按|根据|基于|针对)[^，]{0,40}?)?${LEAD_ZH}(?:${TALK_ZH}|给我|给出|提供|列|选|挑|猜|想(?=一|几|出|\\d|[两三])|算)`
  + `|^${LEAD_EN}(?:${TALK_EN}|(?:give|show|pick|choose|select|think|calculate)\\b)|${QUESTION}|^\\s*(?:is|are|does|do|did|was|were)\\b`,
  'iu',
);

// “我在学 Node.js，给我三条建议” opens with background, not with the request.
const BACKGROUND = /^\s*(?:我们?(?!要|想|需要|希望|得)|今天|现在|I(?:['’]m| am| have)\b|we(?:['’]re| are| have)\b|my\b)/iu;

// Longer than any clear request, and long unpunctuated runs make these patterns slow.
const LONGEST_CLAUSE = 300;

export function isReplyOnlyGoal(goal: string, reviewCondition: string): boolean {
  const clauses = requestClauses(goal);
  // The goal contract closes with limits such as “只修改与目标直接相关的文件”; those ask for nothing.
  const conditions = requestClauses(reviewCondition).filter((clause) => !/^\s*(?:只|仅|only\b)/iu.test(clause));
  if ([...clauses, ...conditions].some((clause) => clause.length > LONGEST_CLAUSE)) return false;
  if (namesFile(goal) || namesFile(reviewCondition)) return false;
  const chatOnly = CHAT_DESTINATION.test(clauses.join('\n'));
  // Without a stated destination, “do X and tell me” must not pass on “tell me”.
  const first = clauses.find((clause) => !BACKGROUND.test(clause)) ?? '';
  if (!chatOnly && !(IS_BA.test(first) ? TALK_AFTER_BA : TALK_REQUEST).test(first)) return false;
  return ![...clauses, ...conditions].some((clause) => asksForWork(clause, chatOnly));
}

const LITERAL_REPLY_INTRO = /(?:回复|答复|回答)(?:中|里|正文)?\s*(?:(?:应当?|必须)?(?:出现|包含)|为)?\s*(?:短语|原文|内容)?\s*[:：]?\s*$|\b(?:reply|respond|answer)(?: in (?:this |the )?chat)?(?: (?:with|must contain|should contain))?(?: (?:the )?(?:exact )?(?:phrase|text))?\s*:?\s*$/iu;
// A question or a pick-one request turns a quote such as “yes/no” into options.
const ASKS_OR_OFFERS_CHOICE = /[?？]|吗|是不是|是否|判断|[选挑]|回答|□\s*(?:或|还是|、|\/|or\b)\s*□|\b(?:answer|choose|pick|select|whether|which|either|one of)\b/iu;

/** Texts the goal asks to have repeated as they are; empty when it asks a question. */
export function quotedRepliesRequested(goal: string): string[] {
  if (ASKS_OR_OFFERS_CHOICE.test(goal.replace(QUOTED_TEXT, '□'))) return [];
  return [...goal.matchAll(QUOTED_TEXT)]
    .filter(({ index }) => LITERAL_REPLY_INTRO.test(goal.slice(0, index)))
    .map(([quoted]) => quoted.slice(1, -1));
}
