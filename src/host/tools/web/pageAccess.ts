// What does the user allow Neo to do with the supplied link?
//
// A ban is decided by its object, never by its position or by a matching word:
//   elsewhere  searching, looking things up, other pages: the link stays allowed
//   link       the link or the page itself: refused
//   network    going online at all: refused, or unclear if the same message
//              also tells Neo to open this link
//   either     could mean elsewhere or the network ("don't browse the web")
// A page can also be about working offline. Only a ban addressed to Neo counts.
//
// Input comes from pageReadRequest.ts: lower case, the link is "@", words the
// user only mentions are "#".

export type PageAccess = 'allowed' | 'refused' | 'unclear';
type BanObject = 'elsewhere' | 'link' | 'network' | 'either';
/** What the text after a negation rules out, and how much of it says so. */
type Banned = { object: BanObject; length: number };

const END = '，。,!?！？；;：:()（）\\n';
const HAN = '[\\u4e00-\\u9fa5]';
const length = (match: RegExpExecArray | null) => match?.[0].length ?? 0;

// ---- Objects ---------------------------------------------------------------

// 网络用语, 上网课: only a network that ends the phrase or carries a verb is meant.
const ZH_ONLINE = /^(?:联网|上网(?![课吧址])|连网|(?:使?用|访问|连接?|通过) ?(?:互联网|网络|外网)(?=$|[^\u4e00-\u9fa5]|[搜查检找去来就也还能可吗直解回告说看读访]|的(?:情况|前提|条件|方式|话))|网上)/;
const ZH_SEARCH = /^(?:搜|查|检索|找|核[对实验]|比对|谷歌|百度|google|参考)[索询找证一下]*/;
const ZH_OPEN = /^(?:打开|读取?|访问|抓取?|加载|进入?|看(?!看))(?:一下)? ?/;
const ZH_THIS = '(?:这|该|此|那|本|上面|给)的?[个条张篇]?';
const ZH_LINK = new RegExp(`^(?:$|(?=[${END}])|@|它(?!们)|${ZH_THIS}(?:链接|网址|地址|网页|页面|网站|站点|文章)|(?:链接|网址|原文))`);
const ZH_ANY_PAGE = /^(?:任何)?(?:网页|页面|网站|站点)(?![版端源设里上中的])/;
/** 链接里的…, 链接以外的… is something other than the link. */
const ZH_OTHER_THAN = /^ ?(?:的(?!情况|前提)|里|中|上|以外|之外|列出|指向)/;

const EN_ONLINE = /^(?:go(?:ing)? on ?line\b|(?:(?:us|access|touch|need|hav)(?:e|ing)? |connect(?:ing)? to |go(?:ing)? on )?(?:(?:the|any|an?) )?(?:internet|web|network|wi-?fi)\b(?! ?(?:pages?|sites?|search))(?: (?:access|connection|connectivity|calls?|requests?|at all)\b)*)/;
const EN_SEARCH = /^(?:(?:web|online|internet|google) )?(?:search|google|research|consult|cross-?check|verif|find|compar|refer|rely|check(?:ing)? (?=other|another|any|elsewhere|with)|us(?:e|ing) (?=(?:(?:an?|any|the) )?(?:search|(?:other|another|external|outside)\b))|look(?:ing)? (?:(?!at\b|@)\S+ ){0,3}?(?:up|for|elsewhere|around|further|online)\b)\w*/;
const EN_BROWSE = /^brows(?:e|ing)(?= (?:the )?(?:web|internet|net)\b|$|[^\w ])(?: (?:the )?(?:web|internet|net)\b)?/;
const EN_OPEN = /^(?:open|read|fetch|visit|load|access|brows|look(?:ing)? at|go(?:ing)? to)\w*/;
const EN_LINK = new RegExp(`^ ?(?:$|(?=[${END}.])|@|it\\b|th(?:is|at)\\b(?! \\w)|(?:the|this|that)(?: (?:given|supplied|linked|above|actual|live|original))? (?:web ?)?(?:page|link|url|site|address|article)\\b)`);
const EN_ANY_PAGE = new RegExp(`^ (?:any )?(?:web ?)?(?:sites|pages|(?<=any (?:web ?)?)(?:site|page))\\b(?: at all)?(?=$|[${END}.])`);
/** The page's …, the link below … or a manner of reading ("in a browser", "it all"). */
const EN_OTHER_THAN = /^(?:'s\b| (?:on|in|of|with|below|links?|all|aloud|again|twice)\b)/;
const EN_FOR_MORE = /^ (?:for|to|elsewhere|around)\b/;
const MORE_SOURCES = /^(?:any|more|other|additional|extra|别的|其[他它余])/;

type Grammar = { online: RegExp; joins: RegExp; search: RegExp; open: RegExp; link: RegExp; anyPage: RegExp; otherThan: RegExp };
const ZH: Grammar = { online: ZH_ONLINE, joins: /^(?:去|来|再| )*/, search: ZH_SEARCH, open: ZH_OPEN, link: ZH_LINK, anyPage: ZH_ANY_PAGE, otherThan: ZH_OTHER_THAN };
const EN: Grammar = { online: EN_ONLINE, joins: /^ (?:to|and|for) /, search: EN_SEARCH, open: EN_OPEN, link: EN_LINK, anyPage: EN_ANY_PAGE, otherThan: EN_OTHER_THAN };

function objectOf(rest: string, words: Grammar): Banned | undefined {
  const namesLink = (target: string) => {
    const size = length(words.link.exec(target));
    return words.link.test(target) && !words.otherThan.test(target.slice(size));
  };
  const online = length(words.online.exec(rest));
  if (online) {
    // Going online to do something: what it is for decides.
    const joined = online + length(words.joins.exec(rest.slice(online)));
    const purpose = rest.slice(joined);
    if (MORE_SOURCES.test(purpose)) return { object: 'elsewhere', length: joined };
    const inner = objectOf(purpose, words);
    return inner ? { ...inner, length: joined + inner.length } : { object: 'network', length: online };
  }
  const browse = words === EN ? length(EN_BROWSE.exec(rest)) : 0;
  if (browse) return { object: EN_FOR_MORE.test(rest.slice(browse)) ? 'elsewhere' : 'either', length: browse };
  const search = length(words.search.exec(rest));
  if (search) {
    const target = rest.slice(search).replace(/^ (?=@)/, '');
    return { object: /^(?:@|它(?!们))/.test(target) && namesLink(target) ? 'either' : 'elsewhere', length: search };
  }
  const open = length(words.open.exec(rest));
  if (!open) return;
  const target = rest.slice(open);
  if (namesLink(target)) return { object: 'link', length: open };
  const anyPage = length(words.anyPage.exec(target));
  return { object: anyPage ? 'network' : 'elsewhere', length: open + anyPage };
}

// ---- Addressee -------------------------------------------------------------

const BOUNDARY = new RegExp(`[${END}]|\\.(?=\\s|$)|\\bbut\\b|但是?|不过|而且|并且|同时|(?<=${HAN}) (?=${HAN})`);
const clauseBefore = (text: string, index: number) => (text.slice(0, index).split(BOUNDARY).at(-1) ?? '').trim();
const clauseAfter = (text: string, index: number) => text.slice(index).split(BOUNDARY)[0].trimEnd();

const ZH_TO_NEO = /^(?:请|你|您|我|想|要|能|可以|可否|能否|帮|给|麻烦|直接|先|就|只|全程|保持|在|并|@| )*$/;
/** 别的网站不用看, 评论不用看: the object stands before the ban. */
const ZH_OBJECT_FIRST = /其[他它余]|别的|另外|^(?!.*(?:@|它|链接|网址|网页|页面|文章)$)[^@#]*$/;
const ZH_REPORTED = /(?:说|写|讲|提到?|建议|提醒|要求|为什么|为何|是否)(?:过|了|着|明|大家|用户|读者|我们)*$/;
const ZH_ANSWERS = '(?:回答|作答|分析|解释|说明(?!书)|总结|概括|归纳|说|讲|告诉|介绍|翻译|判断|处理|完成|读|看|打开)';
const ZH_WHILE = '(?:的?(?:状态|情况|环境|前提|条件|模式)下|的?方式|状态|时|地)?';
/** 不联网能用吗, 不联网的功能: the page's subject does without a network, not Neo. */
const ZH_TOPIC = /^(?:的?(?:情况|状态|环境|条件|前提)下|时|后)?(?:也|还|就|都|仍)*(?:(?:能|可以|会|怎[么样]|如何|是否|要|该)(?!告诉|回答|解释|说)|吗|使?用|的(?!话|情况|状态|环境|条件|前提))/;
const ZH_OFFLINE_FOR_NEO = new RegExp(`^${ZH_WHILE}(?:[ ，]*(?:$|[${END}@]|即可|就[行好可]|吧|(?:来|给我|帮我|直接)*${ZH_ANSWERS}))`);

function chineseAddressesNeo(before: string, after: string, imperative: boolean): boolean {
  if (imperative) return !ZH_REPORTED.test(before);
  if (ZH_TOPIC.test(after.trimStart())) return false;
  return ZH_TO_NEO.test(before) || (!after && new RegExp(`^${ZH_ANSWERS}`).test(before));
}

const EN_COURTESY = /^(?:(?:please|kindly|and|so|then|just|now|ok|okay|can you|could you|would you|will you|i want you to|i'd like you to)\s+)+/;
const EN_OTHER_SUBJECT = /\b(?:i|we|they|he|she|people|users?|who|which|that|why|to|should|can)$/;
const EN_NOT_INSTRUCTION = /^(?:what|which|who|whose|when|where|why|how|is|are|was|were|does|do|did|has|have|had|can|could|should|will|would|may|the|an?|this|these|those|my|our|your|i|we|they|he|she|it|there|some|@)\b|^@/;
/** Something in between does without a network: "explain how the app works offline". */
const EN_EMBEDDED = /\b(?:how|whether|if|when|where|why|which|who|that|can|could|does|do|is|are|be|works?|working|us(?:e|es|ed|ing|able)|play\w*|run\w*|available|access\w*|to [a-z]+)\b/;
const EN_ABOUT_LINK = /^(?:(?:explain|tell me|describe|summari[sz]e|say) )?(?:what|who) (?:is @|@ is|(?:does|do) @(?: \w+)?|@ \w+)$/;
const EN_AFTER_ADVERB = /^(?:$|[^\w ]| (?:and|then|please|only|if|what|who|why|how|the|this|@))/;

/** "the hotels on @ without wifi" may describe the hotels rather than how Neo works. */
const EN_DESCRIBES_ITEM = /\b(?:on|in|at|from) @(?: with)?$/;

/** Whom does "offline" / "without internet access" modify? Undefined when it could be either. */
function englishAddressesNeo(before: string, after: string, isNoun = false): boolean | undefined {
  if (!EN_AFTER_ADVERB.test(after)) return false;
  const governor = before.replace(EN_COURTESY, '').replace(/\s*\b(?:please|and|just|only|while(?: (?:you are|you're|staying|remaining|being))?)$/, '').trim();
  if (!governor) return true;
  if (EN_ABOUT_LINK.test(governor)) return undefined;
  if (EN_NOT_INSTRUCTION.test(governor)) return false;
  if (EN_EMBEDDED.test(governor.replace(/^\S+/, ''))) return false;
  return isNoun && EN_DESCRIBES_ITEM.test(governor) ? undefined : true;
}

// ---- Decision --------------------------------------------------------------

const ZH_NOT = /(?:不(?:要|用|必|需要|许|准)?|无需|无须|没必要|用不着|请勿|切勿|勿|禁止|别(?![的人处名]))(?:再|又|去|到|在|从|帮我|给我|另外|额外|专门|特意| )*/g;
const ZH_IMPERATIVE = /^(?:不要|不许|不准|请勿|切勿|勿|禁止|别)/;
const EN_NOT = /\b(?:(?:do not|don't|dont|never|needn't|no need|avoid|without|instead of|rather than)(?: (?:need|have|bother|try|even|ever|to|for)\b)*|no) (?=\w)/g;
const EN_ADVERBIAL = /^(?:without|instead|rather|no )(?!need)/;
const EN_OFFLINE = /\b(?:in )?offline(?: mode)?\b/g;
/** Where a ban on looking elsewhere stops and the request resumes. */
const RESUMES = new RegExp(`[${END}@]|\\.(?=\\s|$)|直接|而是|然后|但|只|就| (?:just|only|simply|but|then|and (?!search|look|brows|find|google|check)|tell|read|summari|explain|what|give|list|translate|quote|describe)`);
/** The ban is about something on, or other than, the link: "any links on @". */
const RELATED_TO_LINK = /\b(?:on|in|at|from|of|other than|besides|beyond|except(?: for)?|apart from) $/;
const OPENS_LINK = [
  new RegExp(`(?:打开|访问|读|看|抓|浏览|进入|点开)[^${END}@]{0,8}(?:@|它|这个?(?:链接|网址|网页|页面|文章))|直接[读看]`),
  new RegExp(`(?:^|[${END}#.] ?|\\b(?:and|then|just|please|only|simply|instead|you) )(?:open|read|visit|fetch|load|access|look at|check(?: out)?|go to|skim|scan)\\b[^${END}.]{0,24}?(?:@|\\bit\\b|\\b(?:the|this|that) (?:page|link|url|site|article)\\b)`),
];

type Cut = { start: number; end: number; by: string };

/** Remove a ban on looking elsewhere, keeping the link when the ban mentions it. */
function cutElsewhere(text: string, start: number, end: number): Cut {
  const resumesAfter = (from: number) => {
    const size = text.slice(from).search(RESUMES);
    return size < 0 ? text.length : from + size;
  };
  const stop = resumesAfter(end);
  if (text[stop] !== '@') return { start, end: stop, by: ' # ' };
  // 不要打开 @ 里的链接, 不要搜 @ 以外的内容: the words after the link belong to the ban.
  if (/^ ?$/.test(text.slice(end, stop)) || /^@ ?(?:以外|之外)/.test(text.slice(stop))) return { start, end: resumesAfter(stop + 1), by: ' @ ' };
  return RELATED_TO_LINK.test(text.slice(start, stop)) ? { start, end: stop, by: ' ' } : { start, end: stop, by: ' # ' };
}

/** `rest` is the request without the bans, so their verbs are not read as instructions. */
export function resolvePageAccess(text: string): { access: PageAccess; rest: string } {
  const found = new Set<BanObject>();
  const cuts: Cut[] = [];

  const negations = [
    ...[...text.matchAll(ZH_NOT)].map(match => ({ match, words: ZH })),
    ...[...text.matchAll(EN_NOT)].map(match => ({ match, words: EN })),
  ];
  for (const { match, words } of negations) {
    const start = match.index;
    // 要不要打开, 看不看 ask whether to, they do not forbid it.
    if (words === ZH && match[0][0] === '不' && text[start - 1] === text[start + 1]) continue;
    const from = start + match[0].length;
    const banned = objectOf(text.slice(from), words);
    if (!banned) continue;
    const before = clauseBefore(text, start);
    const end = from + banned.length;
    let { object } = banned;
    if (words === ZH && object === 'link' && !clauseAfter(text, end) && !ZH_TO_NEO.test(before) && ZH_OBJECT_FIRST.test(before)) {
      found.add('elsewhere');
      cuts.push({ start: start - before.length, end, by: ' # ' });
      continue;
    }
    if (object === 'network') {
      const adverbial = EN_ADVERBIAL.test(match[0]);
      const toNeo = words === ZH ? chineseAddressesNeo(before, clauseAfter(text, end), ZH_IMPERATIVE.test(match[0]))
        : adverbial ? englishAddressesNeo(before, clauseAfter(text, end), !/^\w+ing\b/.test(text.slice(from))) : !EN_OTHER_SUBJECT.test(before);
      if (toNeo === false) continue;
      if (toNeo === undefined) object = 'either';
    }
    found.add(object);
    cuts.push(object === 'elsewhere' ? cutElsewhere(text, start, end) : { start, end, by: /^ ?@/.test(text.slice(end)) ? ' ' : ' # ' });
  }

  for (const match of text.matchAll(EN_OFFLINE)) {
    const end = match.index + match[0].length;
    const toNeo = englishAddressesNeo(clauseBefore(text, match.index), clauseAfter(text, end));
    if (toNeo === false) continue;
    found.add(toNeo ? 'network' : 'either');
    cuts.push({ start: match.index, end, by: ' ' });
  }
  for (const match of text.matchAll(/离线|断网/g)) {
    const end = match.index + match[0].length;
    if (!ZH_TO_NEO.test(clauseBefore(text, match.index)) || !ZH_OFFLINE_FOR_NEO.test(text.slice(end))) continue;
    found.add('network');
    cuts.push({ start: match.index, end, by: ' ' });
  }

  let rest = '';
  let at = 0;
  for (const cut of cuts.sort((a, b) => a.start - b.start)) {
    if (cut.start < at) continue;
    rest += text.slice(at, cut.start) + cut.by;
    at = cut.end;
  }
  rest = (rest + text.slice(at)).replace(/ +/g, ' ');

  const opens = OPENS_LINK.some(form => form.test(rest));
  if (found.has('link')) return { access: 'refused', rest };
  if (found.has('network')) return { access: opens ? 'unclear' : 'refused', rest };
  return { access: found.has('either') && !opens ? 'unclear' : 'allowed', rest };
}
