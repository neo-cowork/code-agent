import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isPrivateOrLocalHost } from '../../security/ssrfGuard';
import { isPageReadRequest } from './pageReadRequest';

export function foregroundPageUrl(text: string): string | undefined {
  const links = text.match(/https?:\/\/[^\s<>"'，。！？、；（）]+/giu);
  if (links?.length !== 1 || (text.match(/https?:\/\//gi)?.length ?? 0) !== 1) return;
  // An English question mark after the link can be punctuation. Never
  // remove a question mark inside an existing query or fragment.
  const link = links[0].replace(/[.,!;)]+$/, '');
  const candidate = /^[^?#]+\?$/.test(link) && text.trimEnd().endsWith(link)
    ? link.slice(0, -1) : link;
  // A question can immediately follow a bare host. No top-level domain mixes
  // ASCII and other scripts, so split there. After a slash the text may be a
  // path: split only a known question suffix, never a path or query.
  const raw = candidate
    .replace(/^(https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?)[^ -~](?!.*\.[a-z]{2,}(?:[:/?#]|$)).*$/iu, '$1')
    .replace(/^(https?:\/\/[a-z0-9.-]+(?::\d+)?\/)的(?:网页|页面|文章)?标题(?:是什么呢?|叫什么|是啥)$/i, '$1');
  if (raw.includes('\\') || text.includes('@') || !/^https?:\/\/[^/]/i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.hostname.includes('.') && !url.hostname.includes(':')) return;
  if (isPrivateOrLocalHost(url.hostname) || /\.(?:internal|local|lan)\.?$/i.test(url.hostname)) return;
  return isPageReadRequest(text.replace(raw, ' @ ')) ? url.href : undefined;
}

export function matchesForegroundPage(prompt: string | undefined, target: unknown): boolean {
  return !!prompt && typeof target === 'string' && URL.canParse(target)
    && foregroundPageUrl(extractUserRequest(prompt)) === new URL(target).href;
}
