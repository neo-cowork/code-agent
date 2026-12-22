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

interface CssReference {
  raw: string;
  ref: string;
  condition?: string;
}

// Scan forward only. A malformed or unfinished import must not block the host
// while a backtracking expression retries different divisions of whitespace.
function* cssReferences(css: string): Generator<CssReference & { index: number }> {
  const tokens = /\/\*|["']|@import\b|url\(/gi;
  let pos = 0;
  function skipWhitespace() {
    while (pos < css.length && /\s/.test(css[pos])) pos++;
  }
  function readUntil(delimiter: string) {
    const start = pos;
    while (pos < css.length && css[pos] !== delimiter) {
      pos += css[pos] === '\\' ? 2 : 1;
    }
    return css.slice(start, pos);
  }

  while (pos < css.length) {
    tokens.lastIndex = pos;
    const match = tokens.exec(css);
    if (!match) break;
    const { index } = match;
    pos = tokens.lastIndex;
    const token = match[0].toLowerCase();
    if (token === '/*') {
      const end = css.indexOf('*/', pos);
      if (end < 0) break;
      pos = end + 2;
      continue;
    }
    if (token === '"' || token === "'") {
      readUntil(token);
      pos++;
      continue;
    }
    const isImport = token === '@import';
    skipWhitespace();
    const wrapped = !isImport || css.slice(pos, pos + 4).toLowerCase() === 'url(';
    if (isImport && wrapped) {
      pos += 4;
      skipWhitespace();
    }
    const quote = css[pos];
    let ref: string;
    if (quote === '"' || quote === "'") {
      pos++;
      ref = readUntil(quote);
      pos++;
    } else if (wrapped) {
      ref = readUntil(')').trim();
    } else {
      continue;
    }
    if (wrapped) {
      skipWhitespace();
      if (css[pos] !== ')') continue;
      pos++;
    }
    let condition: string | undefined;
    if (isImport) {
      const end = css.indexOf(';', pos);
      if (end < 0) break;
      condition = css.slice(pos, end).trim();
      pos = end + 1;
    }
    yield { index, raw: css.slice(index, pos), ref, condition };
  }
}

// A srcset URL runs to whitespace. Only trailing commas separate descriptorless
// candidates, so a comma within a path or a data URI belongs to the URL.
function resolveSrcset(value: string, base: string, candidates: string[]) {
  let result = '';
  let pos = 0;
  while (pos < value.length) {
    const start = pos;
    while (pos < value.length && /[\s,]/.test(value[pos])) pos++;
    result += value.slice(start, pos);
    if (pos === value.length) break;
    const urlStart = pos;
    while (pos < value.length && !/\s/.test(value[pos])) pos++;
    const token = value.slice(urlStart, pos);
    const ref = token.replace(/,+$/, '');
    const url = absolute(ref, base);
    candidates.push(url);
    result += url + token.slice(ref.length);
    if (token === ref) {
      const comma = value.indexOf(',', pos);
      const end = comma < 0 ? value.length : comma + 1;
      result += value.slice(pos, end);
      pos = end;
    }
  }
  return result;
}

async function rewriteCss(css: string, replace: (match: CssReference) => Promise<string>): Promise<string> {
  let out = '';
  let start = 0;
  for (const match of cssReferences(css)) {
    out += css.slice(start, match.index) + await replace(match);
    start = match.index + match.raw.length;
  }
  return out + css.slice(start);
}

function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, value => '<\\/' + value.slice(2));
}

async function collect(page: Page, session: CDPSession, raw: string, counts: Counts, check: () => void) {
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
  const images = $('img').toArray();
  const selected = $('img[srcset],picture source[srcset]').length
    ? await page.$$eval('img', nodes => nodes.map(img => img.currentSrc)).catch(() => {
      counts.readFailed++;
      return [];
    })
    : [];
  const candidateSets = new Map<typeof images[number], string[]>();
  $('[srcset],[imagesrcset]').each((_, node) => {
    for (const attr of ['srcset', 'imagesrcset']) {
      const set = $(node).attr(attr);
      if (!set) continue;
      const candidates: string[] = [];
      $(node).attr(attr, resolveSrcset(set, base, candidates));
      if (attr === 'srcset') candidateSets.set(node, candidates);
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
      const { condition, ref } = match;
      if (/^data:/i.test(ref)) return match.raw;
      const url = absolute(ref.replace(/\\(["'()\\ ])/g, '$1'), origin);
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
  for (const [index, node] of images.entries()) {
    check();
    const img = $(node);
    const sources = img.parent('picture').children('source');
    const candidates = [...sources.toArray(), node].flatMap(item => candidateSets.get(item) ?? []);
    const src = img.attr('src');
    if (src) candidates.push(src);
    // The tree describes the entire frame. A different element may have loaded
    // a print-only source. Only trust a live selection that belongs to this img.
    const current = selected.length === images.length ? selected[index] : '';
    const choices = current && candidates.includes(current) ? [current] : candidates;
    if (choices.length && choices.every(url => /^https?:/i.test(url) && !loaded.has(url.split('#')[0]))) {
      counts.readFailed++;
    }
    for (const url of new Set(choices)) {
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
      const url = match.condition === undefined ? match.ref : undefined;
      if (!url || /^(data:|#)/i.test(url)) return match.raw;
      const data = await read(url, false);
      if (!data) return match.raw;
      const replacement = 'url("' + data + url.slice(url.split('#')[0].length) + '")';
      return fits(replacement.length - match.raw.length) ? replacement : match.raw;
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

export async function inlineKeptPageResources(page: Page, raw: string, started: number): Promise<string> {
  if (!raw.trim() || raw.length > CAP) return raw;
  const counts = { readFailed: 0, overBudget: 0, timedOut: 0 };
  const available = BROWSER_TIMEOUTS.KEPT_RESULT_SNAPSHOT_CAPTURE - (performance.now() - started);
  // Leave time for the outer capture to store raw HTML after a slow content read.
  const limit = Math.min(BROWSER_TIMEOUTS.KEPT_RESULT_SNAPSHOT_RESOURCES, available * 0.9);
  if (limit <= 0) return raw;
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
    return collect(page, opened, raw, counts, check);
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
