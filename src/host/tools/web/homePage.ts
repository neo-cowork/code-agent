// Is this address itself a site's home page? Decided from the URL alone, so
// that 首页 / "home page" can be compared with a fact rather than a wording.
//
//   yes    "/", an index document or /home, alone or below a single language tag
//   maybe  the root of a section or region: /docs/, /docs/index.html, /us/en
//   no     any other page, such as /article

export type HomePage = 'yes' | 'maybe' | 'no';

const INDEX_DOCUMENT = /^(?:(?:index|default)(?:\.[a-z]{2,5}\d?)?|home(?:\.[a-z]{2,5}\d?)?)$/i;
const TAG = /^([a-z]{2,3})(?:[-_][a-z]{4})?(?:[-_]([a-z]{2}|\d{3}))?$/i;
const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

/** /en and /zh-CN are languages. /new and /us only could be: Newari, a region. */
function locale(segment: string): 'language' | 'possible' | undefined {
  const [, language, region] = TAG.exec(segment) ?? [];
  if (!language) return;
  if (languages.of(language.toLowerCase()) && (!region || regions.of(region.toUpperCase()))) {
    return segment.length === 3 ? 'possible' : 'language';
  }
  return segment.length === 2 && regions.of(segment.toUpperCase()) ? 'possible' : undefined;
}

export function homePageOf(url: URL): HomePage {
  const segments = url.pathname.split('/').filter(Boolean);
  const isIndex = INDEX_DOCUMENT.test(segments.at(-1) ?? '');
  if (isIndex) segments.pop();
  const locales = segments.map(locale);
  if (!segments.length || (segments.length === 1 && locales[0] === 'language')) return 'yes';
  return isIndex || url.pathname.endsWith('/') || locales.every(Boolean) ? 'maybe' : 'no';
}
