import { isSensitiveLogKey, redactCommandSecrets } from '../security/secretRedaction';

const LABELLED_VALUE = /([\w.-]{1,64})(\s*[:=：]\s*)(\S+)/gu;

/**
 * One display line from text anyone may have written (document content, tool arguments): no line breaks,
 * no direction or zero-width tricks, no secrets. Invisible characters go first so they cannot split a
 * secret past the redactor.
 */
export function cleanPreviewText(raw: string): string {
  const visible = raw
    .replace(/[\p{Bidi_Control}\u200b\u2060\ufeff]/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
  return redactCommandSecrets(visible)
    .replace(LABELLED_VALUE, (match, key: string, separator: string) => (
      isSensitiveLogKey(key) ? `${key}${separator}***REDACTED***` : match
    ))
    .trim();
}

/** Cut by whole characters and say how many were cut. */
export function capPreviewText(text: string, max: number): { text: string; omitted: number } {
  if (text.length <= max) return { text, omitted: 0 };
  const chars = Array.from(text);
  return chars.length > max
    ? { text: chars.slice(0, max).join(''), omitted: chars.length - max }
    : { text, omitted: 0 };
}
