export type BrowserIntent = 'none' | 'inline' | 'show';

// Decides who owns the user's attention when a browser starts, for Neo's managed browser and the
// user's Chrome alike. Read the request clause by clause: find each viewing or comparing verb, take
// the object of that verb, and judge the head noun of the object. A site used as a source, or a price
// asked for in another clause, never answers for a different verb's object.

type ObjectKind = 'page' | 'link' | 'aspect' | 'data' | 'unknown';
type Wish = 'view' | 'look' | 'arrange' | 'visual-compare' | 'analysis' | 'compare' | 'declined' | 'other';

const union = (...parts: RegExp[]) => new RegExp(parts.map(part => part.source).join('|'), 'i');

// --- Names of places on the web, reduced to <url>, <browser>, <site> and <page> ---
const URL_NAME = /https?:\/\/[^\s，。！？；、\u4e00-\u9fff]+|\b[\w-]+(?:\.[\w-]+)*\.(?!(?:pptx?|xlsx?|docx?|pdf|md|csv|txt)\b)[a-z]{2,}\b/gi;
// Chrome is a place only next to a word of use. “Chrome extension notes” is a topic.
const CHROME_NAME = /(?<=(?:用|通过|在|从|启动|打开|切到|切回|把)\s*(?:我|你|本机|用户|已登录|自己|的|\s)*)(?:谷歌|google\s*)?chrome(?:\s*浏览器)?|\bchrome\s*(?=里|中|上)|(?<=\b(?:in|via|using|use|with|open)\s+(?:my |the |your |user's )?)(?:google )?chrome\b/gi;
// “商家后台” and “去后台改” name a console. “在后台调研” and “助手后台调研” describe how to work.
const CONSOLE_NAME = /后台(?=页面|首页|网页|[\u4e00-\u9fff]{2}页)|(?:(?<=去|登录|进入|打开)|(?<=[\w\u4e00-\u9fff])(?<!助手|专家|悄悄|[在请放到转我你它先就都接续然并]))后台/g;
const SITE_NAME = /官方网站|官网|网站|站点|网店|门户|\b(?:web ?)?sites?\b|\b(?:admin|vendor|supplier|customer|booking) (?:portal|console)\b|\bportals?\b/gi;
const PAGE_NAME = /(?:网页|页面|链接|主页|首页|标签页)(?:页面)?|(?<=(?:这|那)?(?:两|俩|三|几)个?)页(?![面数码]|\s*(?:ppt|幻灯|文档|报告|纸))|(?<=[\u4e00-\u9fff]{2}[”」』]?)(?<![第每整本前后上下一二三四五六七八九十]|封面|目录|过渡|章节|结尾|最后)页(?:面)?(?![数码眉脚边签])|\b(?:web ?|home ?)?pages?\b|\blinks?\b|\btabs?\b|\bdashboards?\b/gi;
const PLACE = /<(?:page|site|url|browser)>/;

const CLAUSE_BREAK = /[,，。！？;；!?\n]|\.(?=\s|$)|\b(?:but|then)\b|(?:并且|并|再|然后|接着|\band\s+)(?=把|将|打开|比较|对照|对比|分析|查看|展示|显示|标注|验收|整理|生成|输出|给我|return\b|prepare\b|give\b|compare\b|show\b|open\b|view\b|put\b)/i;

// --- Verbs ---
const SIDE_BY_SIDE = /并排|并列|一左一右|(?:放|摆|排)(?:在|到|成)?(?:一起|一块儿?|一排)|[同分]屏|同时(?:看到?|展示|显示|打开)|side[ -]by[ -]side(?: of)?|next to each other|\btile\b|\bon screen at once/i;
const FOR_USER = /(?:给|让|供)我(?:自己|再|先|来)?(?:确认|核对|检查|过目|过一遍|[看瞧瞅](?:一眼|一下|[看瞧瞅])?)/i;
const ANNOTATE = /标注|批注|\bannotate/i;
const OPEN = union(ANNOTATE, /打开|点开|调出来?|(?:拉|弹|亮|开)出来|验收|\bopen(?! (?:tabs|pages|links)\b)|\binspect|\bpull up|\bbring up|\bsign off(?: on)?/i);
const SHOW = /展示|显示|呈现|\bshow|\bdisplay/i;
// Whoever is told to look may be the assistant doing its work, so LOOK asks for less than SHOW.
// “浏览” and “访问” are always the work itself, so they are not listed.
const LOOK = /查看|[看瞧瞅](?:一下|一眼|一看|[看瞧瞅])|[看瞧瞅](?!板|法|来|起来|到|好)|\bview(?!s\b)|\blook at|\bsee\b|\breview/i;
const VIEWS = /查看|\b(?:re)?view\b/i;
const USER_LOOKS = /(?<![帮给替为])我(?:们|自己|想要?|要|也|再|就|先|来|还|能|可以|亲自|\s)*$|\bi(?:'d| would)? (?:want|need|like) to\s*$|\b(?:let me|can i|i'll)\s*$/i;
const COMPARE = /(?:对照|对比|比较|比对|对着|比(?:一比|一下|比|着))着?(?:分析)?|\bcompare|\bcontrast|\b(?:comparative analysis|comparison) of/i;
const ANALYZE = /分析|\banaly[sz]e/i;
const EXPLICIT_COMPARE = /分析|\banaly[sz]/i;
// In “打开的页面” or “tabs I have open” the verb describes the noun and asks for nothing.
const VERB = new RegExp(`(?:${union(SIDE_BY_SIDE, FOR_USER, OPEN, SHOW, LOOK, COMPARE, ANALYZE).source})(?!的|过的|了的|着的)`, 'gi');
const DESCRIBES_NOUN = /(?:have|had|currently|already|is|are|left|kept|my|the|these|those|two|both|all)\s+$/i;
const NEGATOR = /(?:不要|不用|不必|无需|别|不需要|没必要|\b(?:don't|do not|never|no need to|without))\s*(?:再|自动|直接|急着|为我|auto[- ]?)?$/i;
const IN_BACKGROUND = /后台|\bin the background\b|without opening/i;

// --- Head nouns ---
const RELATION = /(?:之间|上|中|里)?的?(?:在(.{1,8}?)(?:上|方面)的?)?(?:有(?:什么|啥|哪些|何|没有|无)|是否|都?有)?(?:主要|明显|所有|全部|整体)?的?(?:异同|(?:相同和)?不同|差异|差别|区别|不一样|相同|相似|共同)(?:点|之处|的地方|度)?(?:在哪里?|是什么|有哪些)?$/;
const EN_RELATION = /\b(?:differences?|similarit(?:y|ies)|contrasts?)\b(?:\s*(?:and|or)\s*)?/gi;
const QUESTION_TAIL = /(?:怎么样|如何|是否(?:一致|统一|一样)|是不是一样|一样吗|(?:哪|谁)(?:个|家|一个|种)?.*|\b(?:right now|currently|at the moment|now|today))$/i;
const ASPECT = /(?:布局|排版|版式|版面|样式|界面|外观|配色|颜色|色彩|字体|字号|设计|风格|视觉|效果|结构|导航栏?|菜单|交互|体验|观感|排布|首屏|按钮|图标|间距|位置|呈现方式|内容|文案|样子|长(?:什么|啥)样|\b(?:layouts?|appearance|designs?|styl(?:e|es|ing)|visuals?|visually|colou?rs?|typography|fonts?|structures?|navigation|menus?|buttons?|ui|ux|looks?(?: like)?|look and feel|content))$/i;
const DATA = /(?:价格|定价|报价|套餐|方案|条款|订单|物流|库存|进度|参数|规格|数据|信息|评分|评价|优惠|折扣|日期|时间|时长|期限|电话|地址|[价费金额率量数]|\b(?:prices?|pricing|costs?|fees?|quotes?|terms|plans?|orders?|times?|rates?|dates?|numbers?|totals?|data|history|status))$/i;
const DOCUMENT = /(?:报告|表格|报价表|报价单|清单|列表|结果|汇总|总结|文档|文件|结论|摘要|纪要|\b(?:reports?|tables?|summar(?:y|ies)|results?|documents?|files?|spreadsheets?))$/i;
// Turning on a switch or opening a ticket operates the site. It is not a request to look at it.
const SWITCH_OR_TICKET = /(?:开关|通知|提醒|权限|功能|\b(?:accounts?|tickets?|cases?|issues?|disputes?|notifications?))$/i;

const LEADING_FILLER = /^(?:请|麻烦|帮我|帮忙|你|我(?:要|想|来)?|做(?:一次|一下|个)|现场|左右|一起|同时|直接|摆好?|放|在(?:左|右)(?:边|侧)|在(?:屏幕上|旁边|面板里)|一下|下|出来|给我|让我|(?:它们?|二者|两者|这俩|it|them|both)(?=\s*$)|(?:me|us|to me|at|please|can you|could you|let me|for me)\b)\s*/i;
const TRAILING_FILLER = /(?:给我|让我|我|一下|出来|看看|好|即可|就行|就好|之后|以后|后|吧|吗|呢|啊|并|再|来|并且|\b(?:please|for me|to me|and|me|so))\s*$/i;

function trimFiller(text: string): string {
  let value = text.replace(/^[\s:：]+/, '').split(/[:：]/, 1)[0].trim();
  for (let previous = ''; previous !== value;) {
    previous = value;
    value = value.replace(LEADING_FILLER, '').replace(TRAILING_FILLER, '').trim();
  }
  return value;
}

function nounKind(noun: string): ObjectKind {
  if (DOCUMENT.test(noun)) return 'data';
  if (ASPECT.test(noun)) return 'aspect';
  return DATA.test(noun) ? 'data' : 'unknown';
}

function readObject(raw: string): { kind: ObjectKind; relation: boolean; namesPage: boolean } {
  let text = trimFiller(raw).replace(/(?<=>.*)\s+(?:that|which|i|you|we|they|so|while|before|after)\s.*$/i, '');
  const namesPage = /<(?:page|url)>/.test(text);
  let relation = false;
  // English names the object before its place: “prices on the pages”, “differences between the pages”.
  const phrase = /\s+\b(?:on|from|at|across|via|using|between|among|for|of|in|by|regarding|in terms of|with respect to)\b\s+(.*)$/i.exec(text);
  if (phrase) {
    const head = text.slice(0, phrase.index).trim();
    const complement = phrase[1];
    const compared = head.replace(EN_RELATION, '').replace(/^(?:the|any|all|main|key|\s)+/i, '').trim();
    if (head.search(EN_RELATION) >= 0) {
      if (!compared) return { ...readObject(complement), relation: true };
      relation = true;
      text = compared;
    } else if (PLACE.test(head) && !PLACE.test(complement) && nounKind(complement) !== 'unknown') {
      return { kind: nounKind(complement), relation, namesPage };
    } else text = head;
  }
  for (let previous = ''; previous !== text;) {
    previous = text;
    text = text.replace(RELATION, (_match, dimension?: string) => {
      relation = true;
      return dimension ? ` ${dimension}` : '';
    }).replace(QUESTION_TAIL, '').replace(/(?:之间|方面|上|中|里|的|都|各自)$/, '').trim();
  }

  // “A 官网和 B 官网的价格”: the noun at the end belongs to every site in the list.
  let shared: ObjectKind | undefined;
  const kinds = text.split(/和|与|及|以及|、|跟|还有|&|\band\b|\bvs\.?(?=\s)|\bversus\b|\bwith\b/i).filter(part => part.trim()).reverse().map(part => {
    const place = /^.*<(page|site|url|browser)>/s.exec(part);
    const noun = part.slice(place?.[0].length ?? 0).replace(/^(?:之间|上面|里面|上|里|中|内|的|各自|现在|'s|'|\s)+/, '').trim();
    if (place && !noun) return shared ?? (place[1] === 'url' ? 'link' : 'page');
    const kind = nounKind(noun);
    if (place || /的/.test(part)) shared = kind;
    return kind;
  });
  const kind = (['page', 'aspect', 'link', 'data'] as const).find(candidate => kinds.includes(candidate)) ?? 'unknown';
  return { kind, relation, namesPage };
}

function readClause(clause: string, topic: string): Wish[] {
  // Verbs in a row share one object: “并排展示给我”, “打开让我标注”.
  const runs: { text: string; start: number; end: number }[] = [];
  for (const match of clause.matchAll(VERB)) {
    if (/^open$/i.test(match[0]) && DESCRIBES_NOUN.test(clause.slice(0, match.index))) continue;
    const last = runs.at(-1);
    const end = match.index + match[0].length;
    if (last && !trimFiller(clause.slice(last.end, match.index))) {
      last.text += ` ${match[0]}`;
      last.end = end;
    } else runs.push({ text: match[0], start: match.index, end });
  }
  if (!runs.length) return ['other'];

  // “把<object><verb>” and topicalized sentences put the object first. “在官网查看” names a place instead.
  const before = clause.slice(0, runs[0].start).replace(/(?:用|通过|在|\bin|\bvia|\busing)[^，<]{0,8}<browser>(?:里|中|上)?/gi, '');
  const preposed = /(?:在|去|到|从|通过|用|via|using)[^把将]*$/.test(before) ? '' : before.replace(/^.*[把将]/s, '');
  const background = IN_BACKGROUND.test(clause);
  let negated = false;
  let object = '';
  return runs.map((run, index): Wish => {
    const following = clause.slice(run.end, runs[index + 1]?.start);
    object = trimFiller(following) || object || trimFiller(preposed) || topic;
    // In “在网页上标注价格” the page is the annotation surface, not the price's source.
    // Strip that location only for annotation so “不要在网页上标注” still binds the negation.
    const prefix = clause.slice(0, run.start);
    const location = ANNOTATE.test(run.text)
      ? /在[^在<>]{0,12}<(?:page|url|site)>\s*(?:上面?|里|中|内)?\s*$/.exec(prefix)
      : null;
    negated ||= NEGATOR.test(prefix.slice(0, location?.index));
    const { kind, relation, namesPage } = readObject(object);
    const sideBySide = SIDE_BY_SIDE.test(run.text);
    const compares = COMPARE.test(run.text);
    const forUser = SHOW.test(run.text) || FOR_USER.test(run.text)
      || (LOOK.test(run.text) && USER_LOOKS.test(clause.slice(0, run.start)));
    const page = kind === 'page' || kind === 'link';
    const pagePart = page || (kind === 'unknown' && namesPage);
    if (negated) return compares || kind === 'data' ? 'other' : 'declined';
    if (background && !sideBySide) return 'other';
    if (location) return 'view';
    if (OPEN.test(run.text)) {
      const head = trimFiller(object).replace(/\s+(?:on|in|at|from|with)\b.*$/i, '');
      return PLACE.test(object) && !SWITCH_OR_TICKET.test(head) ? 'view' : 'other';
    }
    // Pages put side by side stay the object even when a data point follows the verb.
    if (sideBySide && (pagePart || kind === 'aspect' || readObject(preposed).kind === 'page')) {
      return forUser || LOOK.test(run.text) ? 'view' : 'arrange';
    }
    if (kind === 'aspect') return compares || ANALYZE.test(run.text) ? 'visual-compare' : forUser ? 'view' : 'look';
    if (compares) {
      if (page && forUser) return 'view';
      if (page && LOOK.test(run.text)) return 'look';
      if (pagePart && (relation || EXPLICIT_COMPARE.test(run.text))) return 'analysis';
      return kind === 'page' ? 'compare' : 'other';
    }
    if (forUser || LOOK.test(run.text)) return !page ? 'other' : forUser ? 'view' : 'look';
    return page && relation ? 'analysis' : 'other';
  });
}

// --- Signals about the whole request ---
const DELEGATED = /委派|委托|派助手|让助手|交给(?:助手|专家)|\bdelegate\b|\bhave (?:an?|the) assistant\b/i;
const RESEARCH = /调研|研究|搜集|收集|推荐|\b(?:research|gather|recommend)\b/i;
const TELL_LATER = /顺便|顺手|悄悄|(?:完成|做完|弄完|对照完|比较完|好了|结束|完事)(?:之?后|以后|了)?(?:再|就|请)?(?:告诉|通知|叫|汇报|回复)|\b(?:when (?:you're |you are |it's )?(?:done|finished)|let me know|message me|meanwhile|while you're at it|on your own|quietly)\b/i;
// The user is reading something else or asked for the current view to stay. Nothing may replace it.
const KEEP_VIEW = /(?<![让给])我(?:这边|先|继续|接着|还要|正在|还在|同时|在)+看着?\s*(?:我的|这份|这个|手上的)?\s*(?:ppt|幻灯|演示|文档|稿|材料|报告|视频|合同|别的|其他|deck|slides)|(?:别|不要|不用|不)(?:打断|打扰|影响|切走|挡住|弹)|我?不看<\w+>|\bno pop-?ups?\b|\bbehind the scenes\b|\bwithout (?:interrupting|disturbing)|\b(?:don't|do not) (?:interrupt|disturb)/i;
// Being busy leaves the comparison to Neo, while “open the page, I'll keep editing it” still opens it.
const KEEPS_WORKING = /(?<![让给])我(?:这边|先|继续|接着|正在|还在|同时|在)+(?:改|写|回|做|编辑|处理|讲|开会)|\bwhile i(?:'m| am| keep| continue| work| read| edit| finish)\b|\bi'll (?:keep|continue)\b/i;
const ONLY_RESULT = /(?:只|仅)(?:需要?|要|用|想要?)?(?:给我?|告诉我?|返回|输出|整理|看)?.{0,8}(?:报价|表格?|清单|报告|结论|结果|总结|摘要)|\b(?:only|just)\b.{0,32}\b(?:tables?|quotes?|reports?|summary|conclusions?|results?|answers?)\b/i;
const RESULT = /(?:给我|整理|生成|输出|写|汇总|总结|做).{0,12}(?:报价|表格?|清单|报告|结论|建议|汇总|总结)|\b(?:prepare|return|give|write|produce|make)\b.{0,32}\b(?:tables?|quotes?|reports?|summary|recommendations?)\b/i;
const PRICE = /价格|月费|报价|费用|条款|套餐|定价|\b(?:prices?|costs?|fees?|quotes?|terms|plans?)\b/i;

const SITE_TASK = /(?:用|启动|通过|在|去|上|到|从).{0,12}<(?:browser|page|site)>|(?:调研|浏览|访问|查|核对|修改|调整|更改|抓|盯).{0,60}<\w+>|<(?:page|site|url|browser)>.{0,24}(?:设置|配置|报价|价格|订单|调研|查|抄|抓|改|多少|几)|\b(?:research|visit|change|update|adjust|configure|check|go to|grab|find|fill|log in)\b.{0,60}<(?:url|site|page)>|<site>.{0,32}\bsettings\b/i;
// “去京东查”, “在 12306 上看看”: a named platform. Local containers are excluded.
const PLATFORM_TASK = /(?<![\u4e00-\u9fff])(?:请|帮我|麻烦|你)*(?:去|上|到|从|在)\s*(?!.{0,10}(?:文件|目录|桌面|本地|电脑|表格|合同|项目|代码|仓库|ppt|幻灯|图片|相册|日历|邮[件箱]|笔记|附件|群|会议|知识库|上面|下面|这里|草稿|word|excel))[^，。,\s的]{1,6}\s*[^，。,\s的]{0,8}?(?:查|搜|核实|(?<=上)(?:看|找|填|订|买|抢|比))/i;
const OPERATION = /下载(?!文件夹|目录|好的|下来的)|填(?:写|报)?.{0,8}表|查(?:看|询)?.{0,4}订单|\b(?:download|fill (?:in |out )?(?:the |a )?form|check (?:my )?orders?|(?:use|using|via|in) (?:the |a |my )?(?:neo )?(?:managed )?<browser>)/i;
const TOUCHES_PLACE = union(COMPARE, SHOW, LOOK, OPEN, /整理|汇总|提取|列出/);

// “页面” also names files the user already has. With no site, address or browser named, no verb that looks
// at, opens, visits or compares something, and no shop fact asked from them, handing those pages over
// says nothing about a browser.
const WEB_PLACE = /<(?:site|url|browser)>/;
// Tabs and links exist nowhere but in a browser.
const WEB_ONLY = /标签页|链接|\b(?:tabs?|links?)\b/i;
const VIEWING = union(SIDE_BY_SIDE, FOR_USER, OPEN, SHOW, LOOK, COMPARE, ANALYZE, /浏览|访问|\b(?:visit|browse)\b/);
const SHOP_FACT = union(PRICE, /订单|物流|库存|配送|评分|评价|优惠|折扣|\borders?\b/);

export function browserIntent(prompt: string): BrowserIntent {
  const text = prompt.replace(URL_NAME, '<url>').replace(CHROME_NAME, '<browser>')
    .replace(/浏览器|\bbrowser\b/gi, '<browser>').replace(CONSOLE_NAME, '<site>')
    .replace(SITE_NAME, '<site>').replace(PAGE_NAME, '<page>');
  const namesPlace = PLACE.test(text);
  let topic = '';
  const wishes = text.split(CLAUSE_BREAK).filter(clause => clause?.trim()).flatMap(clause => {
    const found = readClause(clause, topic);
    // “订单页我还没见过，展示给我看”: later clauses refer back to the page, not to the remark about it.
    const place = /^.*<\w+>/s.exec(clause)?.[0];
    if (place) topic = readObject(clause).kind === 'unknown' ? place : clause;
    return found;
  });

  const background = IN_BACKGROUND.test(text) || DELEGATED.test(text);
  const wantsResult = RESULT.test(text) || ONLY_RESULT.test(text);
  if (namesPlace && !KEEP_VIEW.test(text)) {
    if (wishes.includes('view')) return 'show';
    const busy = KEEPS_WORKING.test(text);
    if (!busy && wishes.includes('arrange')) return 'show';
    const stepInOtherWork = background || RESEARCH.test(text) || TELL_LATER.test(text);
    // “看看官网，整理报价” describes how to gather the result, while “查看” names viewing as the task.
    const gathers = ONLY_RESULT.test(text) || (RESULT.test(text) && !VIEWS.test(text));
    if (!busy && !stepInOtherWork && !gathers && wishes.includes('look')) return 'show';
    // A comparison is a request to look only while the user asks for the comparison itself.
    if (!busy && !wishes.includes('declined') && !ONLY_RESULT.test(text)) {
      if (wishes.includes('visual-compare')) return 'show';
      if (!stepInOtherWork && (wishes.includes('analysis') || (wishes.includes('compare') && !RESULT.test(text)))) return 'show';
    }
  }
  const webPages = WEB_PLACE.test(text) || WEB_ONLY.test(prompt) || VIEWING.test(text) || SHOP_FACT.test(text);
  if (namesPlace && webPages && (wantsResult || background || TOUCHES_PLACE.test(text))) return 'inline';
  if (COMPARE.test(text) && PRICE.test(text) && wantsResult) return 'inline';
  return SITE_TASK.test(text) || PLATFORM_TASK.test(text) || OPERATION.test(text) ? 'inline' : 'none';
}
