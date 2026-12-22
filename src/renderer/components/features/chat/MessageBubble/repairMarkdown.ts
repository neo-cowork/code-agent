import remend from 'remend';

const TRAILING_EMPTY_LIST_MARKER_RE = /(?:\r?\n)+[ \t]*(?:\d+[.)]|[-*+])[ \t]*(?:\r?\n)*$/u;

// A half-open numeric interval has no closing square bracket. remend otherwise
// treats all following prose as link text, even across paragraph boundaries.
// Also strip dangling empty list items (e.g. trailing "3.") left when a stream
// cuts off right after emitting the next list number (NEO-082).
export default function repairMarkdown(source: string): string {
  const withoutEmptyListTail = source.replace(TRAILING_EMPTY_LIST_MARKER_RE, '');
  const normalized = withoutEmptyListTail.trim().length > 0 ? withoutEmptyListTail : source;
  const fixed = remend(normalized);
  if (fixed.endsWith('](streamdown:incomplete-link)')) {
    const last = normalized.lastIndexOf('[');
    if (last >= 0 && /^\[\s*[+-]?\d+(?:\.\d+)?\s*[,，]\s*[+-]?\d+(?:\.\d+)?\s*\)/.test(normalized.slice(last))) {
      return normalized;
    }
  }
  return fixed;
}
