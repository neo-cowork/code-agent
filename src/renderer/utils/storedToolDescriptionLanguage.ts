import type { Translations } from '../i18n';

const CJK_PATTERN = /[㐀-䶿一-鿿豈-﫿]/;

function collectStringValues(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(collectStringValues);
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).flatMap(collectStringValues);
  return [];
}

function markMatches(description: string, needle: string, covered: boolean[]): void {
  let index = description.indexOf(needle);
  while (index >= 0) {
    covered.fill(true, index, index + needle.length);
    index = description.indexOf(needle, index + 1);
  }
}

function removeArgumentValues(description: string, args: Record<string, unknown> | undefined): string {
  const covered = Array.from({ length: description.length }, () => false);
  for (const value of new Set(collectStringValues(args))) {
    markMatches(description, value, covered);
    const maxTruncatedLength = Math.min(value.length - 1, description.length);
    for (let length = maxTruncatedLength; length >= 1; length -= 1) {
      markMatches(description, `${value.slice(0, length)}…`, covered);
    }
  }
  let remainder = '';
  for (let index = 0; index < description.length; index += 1) {
    if (!covered[index]) remainder += description[index];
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
