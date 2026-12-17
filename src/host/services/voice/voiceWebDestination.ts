import { validateEarlyFirstStepAction } from './voiceEarlyFirstStepPolicy';

// Match entire DNS labels. Never rewrite dictation, URL paths or a suffix prefix (co in com…).
const DOMAIN = /(?<![@/:.点\w-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.点])+(?:com|org|net|io|dev|ai|app|co|gov|edu|cn|uk|de|jp|me|gg|tv|xyz|info|biz))(?![\w@点-]|\.[\w-]|:\d)(\/[^\s<>'"。，！？、；：）】》]*)?/gi;

export function* voiceDomains(text: string) {
  for (const match of text.matchAll(DOMAIN)) {
    const host = match[1].replaceAll('点', '.').toLowerCase();
    if (host.length > 253) continue;
    const path = (match[2] ?? '').replace(/[.,!?;:)\]]+$/, '');
    const raw = match[1] + path;
    yield { start: match.index, end: match.index + raw.length, raw, url: `https://${host}${path}` };
  }
}

export function explicitVoiceWebOpen(text: string): string | undefined {
  const command = /^(?:请|麻烦|帮我|给我)*\s*打开\s*(?:一下)?\s*(https?:\/\/)?([a-z0-9.点-]+?)(?:[，,]\s*我想先看看首页|吧)?[。！!.]?$/i.exec(text.trim());
  if (!command) return;
  const [, scheme, target] = command;
  const [domain] = voiceDomains(target);
  if (domain?.raw !== target) return;
  const url = scheme ? domain.url.replace('https://', scheme.toLowerCase()) : domain.url;
  const checked = validateEarlyFirstStepAction({ kind: 'navigate', url });
  if (checked.ok && checked.normalized.kind === 'navigate') return checked.normalized.url.replace(/\/$/, '');
}
