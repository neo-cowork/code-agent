import type { HomePage } from './homePage';

// The link is @, and quoted/mentioned text is #. Resolve the noun phrase
// attached to the link before looking for navigation to a different page.
// A page label can be any topic; only its attachment and the relation matter.
const ZH_PAGE = '(?:页面|页(?!面)|网站|站点)(?![脚眉码数边首尾])';
const EN_PAGE = '(?:(?:web ?)?pages?|(?:web ?)?sites?)\\b';
const ZH_LABEL = `[^@#，。！？；：,.!?;:\n]{1,32}?`;
const EN_WORD = "(?!(?:and|or|then|of|from|on|at|to|with|after|before|that|which)\\b)[a-z\\d'-]+";
const EN_LABEL = `(?:${EN_WORD} ){0,7}${EN_WORD}`;
// Definite self-references have no child-page relation, despite the possessive
// particle. Whether a site's home page is the same page depends on the URL.
const PAGE_NAME_END = '(?=的|写|讲|说|介绍|有|[，。！？；,.!?;]|$)';
const SELF_PAGE = new RegExp(`@ ?的?(?:整个|整张|当前的?|这(?:个|张|篇)|同一(?:个|张)|所给的?|该|本)?(?:网页|页面)${PAGE_NAME_END}`);
const ZH_SITE = '(?:(?:这(?:个|家)|该|本)?(?:官网|官方网站|网站))';
const SITE_HOME = [
  // Not 首页链接 / 首页按钮, which are parts of the supplied page.
  new RegExp(`@ ?的?(?:${ZH_SITE}的?)?(?:首页|主页)(?!面| ?的?(?:链接|按钮|入口|图标|地址|网址))`),
  /\b(?:the )?(?:[a-z]+ )?home ?page (?:of|for|on) @|@'s home ?page\b/,
];
const ATTACHED_LABELS = [
  SELF_PAGE,
  // @ 这个<label>的…, @ 是一个<label>，…, 看看<page label> @.
  new RegExp(`@ (?:这(?:个|张|篇)|该)${ZH_LABEL}(?=的|[，。！？；,.!?;]|$)`),
  new RegExp(`@ (?:是|就是)(?:一个|一张|一篇)${ZH_LABEL}(?=[，。！？；,.!?;]|$)`),
  new RegExp(`${ZH_LABEL}${ZH_PAGE} (?:(?:[：:]) ?)?@`),
  // This <label> @, the <page label> at @, @ is a <label>, …
  new RegExp(`\\b(?:this|that|the|an?) ${EN_LABEL} @`),
  new RegExp(`\\b(?:this|that|the|an?) (?:${EN_LABEL} )?${EN_PAGE} at @`),
  new RegExp(`@ (?:is|is also) an? ${EN_LABEL}(?=[,.;!?]|$)`),
];

const ZH_SET = '(?:各|每一?|所有|全部|多|这些|那些|这几|那几|其[他它余]|前[几\\d一二两三四五六七八九十]+|[\\d两三四五六七八九十]+)[篇条个则]?';
const ZH_ITEM = '(?:文章|帖子|新闻|博客|博文|链接)';
const ZH_NAMED_ONLY = '(?!的?(?:名称|名字|标题|作者|网址|链接)|(?:分别)?(?:是|叫)(?:哪|什么|啥|谁))';
const EN_SET = '(?:each|every|all(?: of)?(?: the| its)?|other|another|both|multiple|several|many|various|linked|listed|child|related|next|previous|remaining|(?:first|last|top|next) (?:\\d+|two|three|four|five|six|seven|eight|nine|ten|few)|\\d+|two|three|four|five|six|seven|eight|nine|ten) (?:[\\w-]+ ){0,2}?';
const EN_ITEM = '(?:articles?|posts?|stories|links?|items?|entries)\\b';
const CLAUSE = '[^，。,!?！？；;：:\n.]';
const ZH_OTHER = new RegExp([
  // Genitive relation and navigation from a listing or a link. A field of the
  // supplied page (e.g. 页面标题) is not a child page.
  `(?:@的(?!这(?:个|张|篇)|该)|@的?${ZH_SITE}的)${ZH_LABEL}${ZH_PAGE}${PAGE_NAME_END}`,
  `(?:链接(?:到|向)|指向|列出)的${ZH_LABEL}${ZH_PAGE}|(?:列出|链接|指向)的#的?(?:内容|正文)`,
  `(?:列表|清单|目录)[里中内]${CLAUSE}{0,24}${ZH_PAGE}`,
  // A set of pages or ordered child pages (not just their names on the listing).
  `(?<!哪些|哪几个)(?:${ZH_SET}|[上下]一个?|第[二两三四五六七八九十\\d]+个?|子|下级|二级|别的|另一个?)的?(?:子?页面|子?网页|子页|页|网站|站点)(?!脚|眉|码|数|边)${ZH_NAMED_ONLY}`,
  `(?:多少|几)个?子?(?:页面|网页)|(?:总结|概括|归纳|阅读|读|看看|看完|翻译|打开|点开)${CLAUSE}{0,16}?${ZH_SET}${ZH_ITEM}${ZH_NAMED_ONLY}|${ZH_SET}${ZH_ITEM}${ZH_NAMED_ONLY}${CLAUSE}{0,6}(?:内容|讲|说|写|正文|摘要|全文)`,
].join('|'));
// A relative clause attaches the URL to “links to”, not to the noun it follows.
// Check it before reducing noun phrases such as “the pricing page @”.
const EN_LINK_TARGET = new RegExp(`\\b(?:${EN_PAGE}|${EN_ITEM})(?: (?:that|which))? @ links? to\\b`);
const EN_OTHER = new RegExp([
  `\\b(?:pages?|sites?|articles?|links?|that|which) (?:it|@|this page|this site|the page) links? to\\b|\\b(?:articles?|posts?|stories|pages?|sites?) linked (?:from|on|to|in|by)\\b|\\bsub-?pages?\\b|\\bhow many (?:web ?)?pages\\b|\\bbehind (?:the |each )?(?:\\w+ )?links?\\b`,
  `\\b(?!(?:web|home|landing|front|main|this|that|the|whole|entire|full|same|single|current|start|title|one|a) )(?:[a-z'-]+|#) page (?:of|on|from) (?:@|it\\b)|\\band (?:the|its) (?!web|home|landing|main|whole|entire)(?:[a-z'-]+|#) page\\b`,
  `\\b(?:summari[sz]e|read|open|explain|translate|review)\\b${CLAUSE}{0,30}?\\b${EN_SET}${EN_ITEM}|\\b(?:contents?|summary|text) of (?:the )?${EN_SET}${EN_ITEM}|\\bdo (?:the )?${EN_SET}${EN_ITEM}${CLAUSE}*\\b(?:say|cover|discuss)\\b`,
  '\\b(?:summari[sz]e|read|visit|translate) (?:each|all|both|every one)(?: one| of them)?(?=$|[,.;!?\\n])|\\b(?:whole|entire) (?:web ?)?site\\b|\\bsite-?wide\\b|\\b(?:on|across|throughout) the site\\b(?! ?@)',
].join('|'));
const EN_PAGE_SET = new RegExp(`\\b${EN_SET}${EN_PAGE}`);
const BARE_ZH_PAGE_LABEL = new RegExp(`@(?!的|[上里中内]|是不是|是否|有没有|能不能)${ZH_LABEL}${ZH_PAGE}(?=的|写|讲|说|介绍|[，。！？；,.!?;]|$)`);
const PLURAL_LINK_TARGET = new RegExp(`^(?!这|该|this |that )(?:(?:the |an? )?${EN_SET}${EN_PAGE}|.*${ZH_SET}(?:子?页面|子?网页|子页|页)(?!脚|眉|码))`);
const EN_ASKS_SUPPLIED_PAGE = /^(?:does|did) @ (?:contain|describe|include|list|mention|name|reference|recommend|link to)\b.*?(?=[,;.!?]|\b(?:and|then)\b|$)/;
const EN_NAMED_ONLY = new RegExp([
  `^(?:what are|which are|list|name|tell me|show me|give me|find)(?: (?!of\\b)[\\w-]+){0,5} ${EN_PAGE}(?!.*\\b(?:say|about|contents?|cover|summary)\\b)`,
  `^(?:which|what) (?:other )?(?:[\\w-]+ )?${EN_PAGE}`, '\\bdoes @ (?:link to|mention|list|name|reference|recommend)\\b',
].join('|'));

export type PageReferent = 'supplied-page' | 'other-pages' | 'unclear';

const WHEN_HOME: Record<HomePage, PageReferent> = { yes: 'supplied-page', maybe: 'unclear', no: 'other-pages' };

function pointsElsewhere(question: string): boolean {
  const english = question.replace(EN_ASKS_SUPPLIED_PAGE, '@');
  return ZH_OTHER.test(compactChinese(question)) || EN_OTHER.test(english)
    || (EN_PAGE_SET.test(english) && !EN_NAMED_ONLY.test(english));
}

const compactChinese = (text: string) => text.replace(/\s*([\p{Script=Han}@#])\s*/gu, '$1');
const asLink = (text: string, label: RegExpExecArray) =>
  (text.slice(0, label.index) + '@' + text.slice(label.index + label[0].length)).trim();

export function resolvePageReferent(text: string, home: HomePage): { kind: PageReferent; question: string } {
  if (EN_LINK_TARGET.test(text)) return { kind: 'other-pages', question: text };
  const homeLabel = SITE_HOME.map(form => form.exec(text)).find(match => match);
  if (homeLabel) {
    const question = asLink(text, homeLabel);
    return { kind: pointsElsewhere(question) ? 'other-pages' : WHEN_HOME[home], question };
  }
  const label = ATTACHED_LABELS.map(form => form.exec(text)).find(match => match && !PLURAL_LINK_TARGET.test(match[0]));
  const question = label ? asLink(text, label) : text;
  if (pointsElsewhere(question)) return { kind: 'other-pages', question };
  // A bare page description after the link has neither a demonstrative nor a
  // relation such as 的. It might mean the link itself or a page reached from it.
  if (!label && BARE_ZH_PAGE_LABEL.test(compactChinese(question))) return { kind: 'unclear', question };
  return { kind: 'supplied-page', question };
}
