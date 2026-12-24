import type { Translations } from '../i18n';

export function numbersDocumentCopy(
  copy: Translations['toolErrors']['codes']['NUMBERS_NO_OPEN_DOCUMENT'],
  documents: unknown,
  sanitize: (value: unknown) => string | null,
) {
  const { summary } = copy;
  if (typeof documents !== 'string') return { summary };
  try {
    const names: unknown = JSON.parse(documents);
    if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) return { summary };
    if (!names.length) return { summary, detail: copy.empty };
    const list = sanitize(names.map(sanitize).filter(Boolean).join(copy.separator));
    return list ? { summary, detail: copy.detail.replace('{documents}', () => list) } : { summary };
  } catch {
    // A malformed history record must never expose the raw metadata.
    return { summary };
  }
}
