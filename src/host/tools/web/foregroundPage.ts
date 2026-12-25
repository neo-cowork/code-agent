import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isPrivateOrLocalHost } from '../../security/ssrfGuard';
import { pageRequestKind } from './pageReadRequest';

// Chinese text can immediately follow a bare host. No top-level domain mixes
// Latin and Chinese characters, so such a host cannot exist and the question
// starts at the first Chinese character. Compare the normalized form, because
// full-width letters and dots are part of a real host.
const CHINESE = /[\p{Script=Han}”’」』》】：]/u;
function withoutAttachedQuestion(link: string): string {
  const authority = link.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  const lastLabel = authority.normalize('NFKC').split('.').at(-1) ?? '';
  const host = link.slice(0, Math.max(0, link.search(CHINESE)));
  return /[a-z0-9]/i.test(lastLabel) && CHINESE.test(lastLabel)
    && /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?$/i.test(host) ? host : link;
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
  const kind = pageRequestKind(text.replace(raw, ' @ '));
  if (!kind) return;
  return kind === 'other-pages' ? { kind } : { kind, url: url.href };
}

export function matchesForegroundPage(prompt: string | undefined, target: unknown): boolean {
  return !!prompt && typeof target === 'string' && URL.canParse(target)
    && foregroundPageRequest(extractUserRequest(prompt))?.url === new URL(target).href;
}
