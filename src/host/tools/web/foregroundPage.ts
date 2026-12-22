import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isPrivateOrLocalHost } from '../../security/ssrfGuard';

// Match the whole request around a single link. A read verb anywhere in a
// longer instruction is insufficient (e.g. "read it and submit the form").
const EN_LINK = String.raw`(?:(?:this|the) )?(?:(?:web ?)?page |article |link |url |site )?@`;
// Coordinate only fields from the same page. An action or a second page
// cannot occupy a field slot, even after a valid first item.
const EN_PASSAGE = String.raw`(?:(?:first|second|third|last|opening|closing|[0-9]+(?:st|nd|rd|th)) )?(?:paragraph|sentence|line|section)`;
const EN_FIELD = String.raw`(?:(?:the|its|a|this page's|the page's) )?(?:(?:web ?)?page |article |site )?`
  + `(?:title|headline|heading|(?:name of (?:the )?)?author|date(?: of (?:the )?publication)?|publication date|`
  + `summary|main points|key points|${EN_PASSAGE})`;
const EN_FIELDS = `${EN_FIELD}(?: (?:and|&) ${EN_FIELD})*`;
const EN_FIELD_ASK = String.raw`(?:(?:tell|give|show) me|what(?: is|'s| are)|find|extract|quote|read|summari[sz]e) ${EN_FIELDS}`;
const EN_ASK = String.raw`(?:${EN_FIELD_ASK}|summari[sz]e (?:it|this|the (?:page|article))`
  + String.raw`|(?:tell me |explain )?what (?:it|this page|the page|the article) (?:says|is about))`;
const EN_LOOK = String.raw`(?:read|fetch|open|visit|check(?: out)?|go to|(?:(?:take|have) a (?:quick )?)?look at)`;
const EN_READ = [
  new RegExp(`^what (?:does|do) ${EN_FIELDS} (?:of|from|on|in) ${EN_LINK} say$`, 'i'),
  /^(?:read|fetch|summari[sz]e|explain|translate)(?: (?:this|the))?(?: (?:web ?page|article|link|url))? ?@(?: (?:for me|in (?:english|chinese)))?$/i,
  /^(?:tell me |explain )?what (?:does @ say|is @ about|@ says|@ is about)$/i,
  new RegExp(`^${EN_LOOK} ${EN_LINK} (?:and (?:then )?|then )?${EN_ASK}$`, 'i'),
  new RegExp(`^${EN_FIELD_ASK} (?:of|from|on|at|for|in) ${EN_LINK}$`, 'i'),
  new RegExp(`^${EN_LINK} ${EN_ASK}$`, 'i'),
];
const ZH_PASSAGE = '(?:第[一二三四五六七八九十百两0-9]+|最后一|开头一|首|末)(?:段落?|句话?|行|节)';
const ZH_FIELD = `(?:标题|作者|内容|摘要|要点|发布时间|主要内容|${ZH_PASSAGE})`;
const ZH_FIELDS = `${ZH_FIELD}(?:(?:和|与|及|以及|、)${ZH_FIELD})*`;
const ZH_ASK = `(?:讲了什么|说了什么|${ZH_FIELDS}(?:是什么呢?|叫什么|是多少|是啥|有哪些|写了什么|讲了什么|说了什么)?)`;
const ZH_READ = [
  /^(?:阅读|读一下|读读|读|看看|看一下|总结一下|总结|概括|翻译)(?:这个|这篇|该)?(?:网页|页面|链接|文章)?@(?:的)?(?:内容|主要内容|要点)?$/,
  new RegExp(`^(?:阅读|读一下|读|看看|看一下|总结|提取|获取|告诉我|引用|摘录)?(?:这个|这篇|该)?(?:网页|页面|链接|文章)?@(?:的|这篇文章|这个页面)?(?:网页|页面|文章)?${ZH_ASK}$`),
  new RegExp(`^(?:总结|概括|读一下|看一下|提取|告诉我|引用|摘录)(?:这个)?(?:网页|页面|文章)?的?${ZH_FIELDS}@$`),
  new RegExp(`^(?:阅读|读一下|读|看看|看一下|打开|访问)(?:这个|这篇|该)?(?:网页|页面|链接|文章)?@(?:然后|并|再)?(?:(?:告诉我|说说|引用|摘录)(?:它|这个?页面|这篇文章)?的?${ZH_ASK}|(?:总结|概括)(?:一下)?)$`),
];

function isPageQuestion(request: string): boolean {
  const en = request.replace(/^(?:please )?(?:(?:can|could|would) you (?:please )?)?(?:use web_fetch to )?/i, '');
  // Consume only leading courtesies, longest first. The entire remaining
  // question must still match a read-only pattern, including its ending.
  const zh = request.replace(/ /g, '')
    .replace(/^(?:(?:想?请问|想问|请教)(?:一下)?|麻烦你?|请你?)/, '')
    .replace(/^(?:你能|能否|可以|可否|能不能)?(?:帮我)?(?:用web_fetch)?/, '');
  return EN_READ.some(pattern => pattern.test(en)) || ZH_READ.some(pattern => pattern.test(zh));
}

export function foregroundPageUrl(text: string): string | undefined {
  const links = text.match(/https?:\/\/[^\s<>"'，。！？、；（）]+/giu);
  if (links?.length !== 1 || (text.match(/https?:\/\//gi)?.length ?? 0) !== 1) return;
  // An English question mark after the link can be punctuation. Never
  // remove a question mark inside an existing query or fragment.
  const link = links[0].replace(/[.,!;)]+$/, '');
  const candidate = /^[^?#]+\?$/.test(link) && text.trimEnd().endsWith(link)
    ? link.slice(0, -1) : link;
  // A Chinese question can immediately follow a bare host. Split only
  // a known question suffix, never Chinese text in a path or query.
  const raw = candidate.replace(
    /^(https?:\/\/[a-z0-9.-]+(?::\d+)?\/?)的(?:网页|页面|文章)?标题(?:是什么呢?|叫什么|是啥)$/i,
    '$1',
  );
  if (raw.includes('\\') || text.includes('@') || !/^https?:\/\/[^/]/i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.hostname.includes('.') && !url.hostname.includes(':')) return;
  if (isPrivateOrLocalHost(url.hostname) || /\.(?:internal|local|lan)\.?$/i.test(url.hostname)) return;
  const request = text.replace(raw, '@').trim().replace(/[。！？?!.,]+$/, '')
    .replace(/[,，:：]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return isPageQuestion(request) ? url.href : undefined;
}

export function matchesForegroundPage(prompt: string | undefined, target: unknown): boolean {
  return !!prompt && typeof target === 'string' && URL.canParse(target)
    && foregroundPageUrl(extractUserRequest(prompt)) === new URL(target).href;
}
