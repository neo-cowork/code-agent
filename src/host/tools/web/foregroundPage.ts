import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isPrivateOrLocalHost } from '../../security/ssrfGuard';
import { pageRequestKind } from './pageReadRequest';

// A question can immediately follow a bare host. Split only a recognizable
// Chinese question suffix, not arbitrary Han text which may be part of an IDN.
const HAN = /\p{Script=Han}/u;
const ATTACHED_QUESTION = /^的(?:\p{Script=Han}|\d|(?<=\d)\.(?=\d)){1,40}(?:什么(?:呢)?|叫什么|啥|哪[个儿里]?|多少|吗|么)$/u;
function withoutAttachedQuestion(link: string): string {
  const authority = link.replace(/^https?:\/\//i, '');
  if (/[/?#]/.test(authority)) return link;
  const at = link.search(HAN);
  if (at < 0 || !ATTACHED_QUESTION.test(link.slice(at))) return link;
  const host = link.slice(0, at);
  return /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?$/i.test(host) ? host : link;
}

type ForegroundPageRequest =
  | { kind: 'supplied-page' | 'unclear'; url: string }
  | { kind: 'other-pages'; url?: never };

export function foregroundPageRequest(text: string): ForegroundPageRequest | undefined {
  const links = text.match(/https?:\/\/[^\s<>"'，。！？、；（）]+/giu);
  if (links?.length !== 1 || (text.match(/https?:\/\//gi)?.length ?? 0) !== 1) return;
  // An English question mark after the link can be punctuation. Never
  // remove a question mark inside an existing query or fragment.
  const link = links[0].replace(/[.,!;)]+$/, '');
  const candidate = /^[^?#]+\?$/.test(link) && text.trimEnd().endsWith(link)
    ? link.slice(0, -1) : link;
  // After a slash the text may be a path: split only a known question suffix,
  // never a path or query.
  const raw = withoutAttachedQuestion(candidate)
    .replace(/^(https?:\/\/[a-z0-9.-]+(?::\d+)?\/)的(?:网页|页面|文章)?标题(?:是什么呢?|叫什么|是啥)$/i, '$1');
  if (raw.includes('\\') || text.includes('@') || !/^https?:\/\/[^/]/i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.hostname.includes('.') && !url.hostname.includes(':')) return;
  if (isPrivateOrLocalHost(url.hostname) || /\.(?:internal|local|lan)\.?$/i.test(url.hostname)) return;
  const kind = pageRequestKind(text.replace(raw, ' @ '), url.pathname === '/');
  if (!kind) return;
  return kind === 'other-pages' ? { kind } : { kind, url: url.href };
}

export function matchesForegroundPage(prompt: string | undefined, target: unknown): boolean {
  return !!prompt && typeof target === 'string' && URL.canParse(target)
    && foregroundPageRequest(extractUserRequest(prompt))?.url === new URL(target).href;
}
