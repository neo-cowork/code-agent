import * as cheerio from 'cheerio';
import type { CDPSession, Page } from 'playwright';
import { BROWSER_TIMEOUTS, KEPT_RESULT_PAGE_SNAPSHOT_MAX_CHARS as CAP } from '../../../../shared/constants';
import { createLogger } from '../logger';

const logger = createLogger('KeptPageResources');
type Counts = { readFailed: number; overBudget: number; timedOut: number };

function absolute(value: string, base: string): string {
  if (value.startsWith('#') || value.startsWith('data:')) return value;
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}

// Keep quoted strings and comments opaque. Imports are expanded before asset substitution.
const cssTokens = /\/\*[\s\S]*?\*\/|@import\s*(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s);]+))\s*\)?\s*([^;]*);|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;

async function rewriteCss(css: string, replace: (match: RegExpMatchArray) => Promise<string>): Promise<string> {
  let out = '';
  let start = 0;
  for (const match of css.matchAll(cssTokens)) {
    if (!/^(@import|url\()/i.test(match[0])) continue;
    out += css.slice(start, match.index) + await replace(match);
    start = match.index + match[0].length;
  }
  return out + css.slice(start);
}

function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, value => '<\\/' + value.slice(2));
}

async function collect(session: CDPSession, raw: string, counts: Counts, check: () => void) {
  await session.send('Page.enable');
  check();
  const { frameTree: { frame, resources } } = await session.send('Page.getResourceTree');
  check();
  const loaded = new Map(resources.map(item => [item.url, item]));
  let cacheSize = 0;
  const cache = new Map<string, string | null>();
  async function read(url: string, sheet: boolean) {
    check();
    const key = url.split('#')[0];
    const resource = loaded.get(key);
    if (!resource || (sheet ? resource.type !== 'Stylesheet' : !['Image', 'Font'].includes(resource.type))) {
      if (sheet) counts.readFailed++;
      return null;
    }
    if (cache.has(key)) return cache.get(key);
    if (resource.failed || resource.canceled) {
      counts.readFailed++;
      cache.set(key, null);
      return null;
    }
    let value: string | null = null;
    try {
      const { content, base64Encoded } = await session.send('Page.getResourceContent', { frameId: frame.id, url: key });
      if (content.length > CAP && !(sheet && base64Encoded)) {
        counts.overBudget++;
      } else if (sheet) {
        value = base64Encoded ? Buffer.from(content, 'base64').toString('utf8') : content;
      } else {
        const mime = resource.mimeType.split(';')[0];
        if (!/^[\w.+-]+\/[\w.+-]+$/.test(mime)) throw new Error('Invalid MIME type');
        value = 'data:' + mime + ';base64,' + (base64Encoded ? content : Buffer.from(content).toString('base64'));
      }
    } catch {
      counts.readFailed++;
    }
    check();
    if (!value || cacheSize + value.length <= CAP) {
      cacheSize += value?.length ?? 0;
      cache.set(key, value);
    }
    return value;
  }

  const $ = cheerio.load(raw);
  const base = absolute($('base[href]').first().attr('href') ?? '', frame.url);
  $('base[href]').first().attr('href', base);
  $('[src],[href],[poster],[action],[formaction],[background],[xlink\\:href],object[data]').each((_, node) => {
    const el = $(node);
    for (const name of ['src', 'href', 'poster', 'action', 'formaction', 'background', 'xlink:href', 'data']) {
      const ref = el.attr(name);
      if (ref != null && (name !== 'data' || node.tagName === 'object')) el.attr(name, absolute(ref, base));
    }
  });
  $('[srcset],[imagesrcset]').each((_, node) => {
    for (const attr of ['srcset', 'imagesrcset']) {
      const set = $(node).attr(attr);
      if (set) $(node).attr(attr, set.replace(/(^|,\s*)(data:\S+|[^\s,]+)/gi,
        (_, prefix: string, ref: string) => prefix + absolute(ref, base)));
    }
  });

  let remaining = CAP - $.html().length;
  function fits(delta: number) {
    if (delta > remaining) {
      counts.overBudget++;
      return false;
    }
    remaining -= delta;
    return true;
  }

  async function expand(css: string, origin: string, ancestors: Set<string>): Promise<string> {
    return rewriteCss(css, async match => {
      check();
      const [, a, b, c, condition, d, e, f] = match;
      const url = absolute((a ?? b ?? c ?? d ?? e ?? f).trim(), origin);
      const reference = 'url("' + url.replace(/"/g, '%22') + '")';
      if (condition === undefined) return reference;
      if (ancestors.has(url)) return '';
      const fallback = '@import ' + reference + ' ' + condition + ';';
      const text = await read(url, true);
      if (text == null || !fits(text.length)) return fallback;
      const imported = await expand(text, url, new Set([...ancestors, url]));
      return condition ? '@media ' + condition + '{' + imported + '}' : imported;
    });
  }

  // Account for imports inside a sheet transaction, then charge the serialized result once.
  for (const node of $('link[href],style,[style]').toArray()) {
    check();
    const el = $(node);
    const before = remaining;
    if (node.tagName === 'link') {
      const rel = el.attr('rel')?.toLowerCase().split(/\s+/);
      if (!rel?.includes('stylesheet') || rel.includes('alternate') || el.is('[disabled]')) continue;
      const url = el.attr('href') ?? '';
      const text = await read(url, true);
      if (text == null || text.length > remaining + $.html(el).length) {
        if (text != null) counts.overBudget++;
        continue;
      }
      remaining -= text.length - $.html(el).length;
      const style = $('<style>').text(escapeStyle(await expand(text, url, new Set([url]))));
      const media = el.attr('media');
      if (media != null) style.attr('media', media);
      remaining = before;
      if (fits($.html(style).length - $.html(el).length)) el.replaceWith(style);
    } else if (node.tagName === 'style') {
      const text = escapeStyle(await expand(el.text(), base, new Set()));
      remaining = before;
      if (fits(text.length - el.text().length)) el.text(text);
    } else {
      const value = el.attr('style') ?? '';
      const text = await expand(value, base, new Set());
      remaining = before;
      if (fits(text.length - value.length)) el.attr('style', text);
    }
  }

  remaining = CAP - $.html().length;
  for (const node of $('img').toArray()) {
    check();
    const img = $(node);
    const sources = img.parent('picture').children('source');
    const candidates = [...sources.toArray(), node].flatMap(item =>
      Array.from(($(item).attr('srcset') ?? '').matchAll(/(?:^|,\s*)(data:\S+|[^\s,]+)/gi), match => match[1]));
    const src = img.attr('src');
    if (src) candidates.push(src);
    if (src && /^https?:/i.test(src) && !candidates.some(url => loaded.has(url.split('#')[0]))) {
      counts.readFailed++;
    }
    for (const url of new Set(candidates.filter(Boolean))) {
      const data = await read(url, false);
      if (!data) continue;
      const replacement = img.clone().attr('src', data + url.slice(url.split('#')[0].length)).removeAttr('srcset sizes');
      if (fits($.html(replacement).length - $.html(img).length - $.html(sources).length)) {
        sources.remove();
        img.replaceWith(replacement);
        break;
      }
    }
  }

  for (const node of $('style,[style]').toArray()) {
    const el = $(node);
    const block = node.tagName === 'style';
    const css = block ? el.text() : el.attr('style') ?? '';
    const text = await rewriteCss(css, async match => {
      check();
      const url = match[5] ?? match[6] ?? match[7];
      if (!url || /^(data:|#)/i.test(url)) return match[0];
      const data = await read(url, false);
      if (!data) return match[0];
      const replacement = 'url("' + data + url.slice(url.split('#')[0].length) + '")';
      return fits(replacement.length - match[0].length) ? replacement : match[0];
    });
    if (block) el.text(text);
    else el.attr('style', text);
  }
  const html = $.html();
  check();
  if (html.length <= CAP) return html;
  counts.overBudget++;
  return raw;
}

export async function inlineKeptPageResources(page: Page, raw: string): Promise<string> {
  if (!raw.trim() || raw.length > CAP) return raw;
  const counts = { readFailed: 0, overBudget: 0, timedOut: 0 };
  const limit = BROWSER_TIMEOUTS.KEPT_RESULT_SNAPSHOT_RESOURCES;
  const deadline = performance.now() + limit;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let session: CDPSession | undefined;
  function check() {
    if (counts.timedOut || performance.now() >= deadline) {
      counts.timedOut = 1;
      throw new Error('Snapshot deadline');
    }
  }
  async function capture() {
    const opened = await page.context().newCDPSession(page);
    if (counts.timedOut) {
      await opened.detach();
      return raw;
    }
    session = opened;
    return collect(opened, raw, counts, check);
  }
  try {
    return await Promise.race([capture(), new Promise<string>(resolve => {
      timer = setTimeout(() => {
        counts.timedOut = 1;
        resolve(raw);
      }, limit);
    })]);
  } catch {
    if (!counts.timedOut) counts.readFailed++;
    return raw;
  } finally {
    clearTimeout(timer);
    void session?.detach().catch(() => undefined);
    if (Object.values(counts).some(Boolean)) logger.warn('Kept page resource fallback', { ...counts });
  }
}
