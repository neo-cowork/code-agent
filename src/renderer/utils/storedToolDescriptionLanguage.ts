import type { Translations } from '../i18n';

const CJK_PATTERN = /[㐀-䶿一-鿿豈-﫿]/;

function collectStringValues(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(collectStringValues);
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).flatMap(collectStringValues);
  return [];
}

function removeArgumentValues(description: string, args: Record<string, unknown> | undefined): string {
  let remainder = description;
  for (const value of new Set(collectStringValues(args))) {
    remainder = remainder.split(value).join('');
    const maxTruncatedLength = Math.min(value.length - 1, description.length);
    for (let length = maxTruncatedLength; length >= 1; length -= 1) {
      remainder = remainder.split(`${value.slice(0, length)}…`).join('');
    }
  }
  return remainder;
}

export function storedDescriptionUsableInUi(
  description: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
): boolean {
  if (!CJK_PATTERN.test(t.toolStepHumanize.writeFallback)) return true;
  return CJK_PATTERN.test(removeArgumentValues(description, args));
}
