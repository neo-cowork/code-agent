import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isPrivateOrLocalHost } from '../../security/ssrfGuard';
import { homePageOf } from './homePage';
import { pageRequestKind } from './pageReadRequest';

// Adjacent Chinese prose can be part of the same token as a bare Latin host.
// A path/query/fragment or a port after Han text makes the authority explicit.
// For a bare token, only consider a split if the final label is mixed script.
const HAN = /\p{Script=Han}/u;
function withoutAttachedQuestion(link: string, message: string): string {
  const authority = link.replace(/^https?:\/\//i, '');
  if (/[/?#]/.test(authority)) return link;
  const hostName = authority.replace(/:\d+$/, '');
  const lastLabel = hostName.normalize('NFKC').split('.').at(-1) ?? '';
  if (!/[a-z0-9]/i.test(lastLabel) || !HAN.test(lastLabel) || (hostName !== authority && HAN.test(hostName))) return link;
  // In otherwise English prose the Han text is part of the address, not an
  // attached Chinese question. There is no need to reinterpret the host.
  const prose = message.replace(link, '');
  if (/[a-z]{2}/i.test(prose) && !HAN.test(prose)) return link;
  const host = link.slice(0, link.search(HAN));
  return /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?$/i.test(host) ? host : link;
}

type ForegroundPageRequest =
  | { kind: 'supplied-page' | 'unclear'; url: string }
  | { kind: 'other-pages'; url?: never };

export function foregroundPageRequest(text: string): ForegroundPageRequest | undefined {
  const links = text.match(/https?:\/\/[^\s<>"'，。！？、；（）]+/giu);
  if (links?.length !== 1 || (text.match(/https?:\/\//gi)?.length ?? 0) !== 1) return;
  // A question mark that ends the link is punctuation: an empty query names the
  // same page. Never remove one inside an existing query or fragment.
  const link = links[0].replace(/[.,!;)]+$/, '');
  const candidate = /^[^?#]+\?$/.test(link) ? link.slice(0, -1) : link;
  // After a slash the text may be a path: split only a known question suffix,
  // never a path or query.
  const raw = withoutAttachedQuestion(candidate, text)
    .replace(/^(https?:\/\/[a-z0-9.-]+(?::\d+)?\/)的(?:网页|页面|文章)?标题(?:是什么呢?|叫什么|是啥)$/i, '$1');
  if (raw.includes('\\') || text.includes('@') || !/^https?:\/\/[^/]/i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.hostname.includes('.') && !url.hostname.includes(':')) return;
  if (isPrivateOrLocalHost(url.hostname) || /\.(?:internal|local|lan)\.?$/i.test(url.hostname)) return;
  const kind = pageRequestKind(text.replace(raw, ' @ '), homePageOf(url));
  if (!kind) return;
  return kind === 'other-pages' ? { kind } : { kind, url: url.href };
}

export function matchesForegroundPage(prompt: string | undefined, target: unknown): boolean {
  return !!prompt && typeof target === 'string' && URL.canParse(target)
    && foregroundPageRequest(extractUserRequest(prompt))?.url === new URL(target).href;
}
