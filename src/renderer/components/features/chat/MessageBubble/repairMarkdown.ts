import remend from 'remend';

// A half-open numeric interval has no closing square bracket. remend otherwise
// treats all following prose as link text, even across paragraph boundaries.
export default function repairMarkdown(source: string): string {
  const fixed = remend(source);
  if (fixed.endsWith('](streamdown:incomplete-link)')) {
    const last = source.lastIndexOf('[');
    if (last >= 0 && /^\[\s*[+-]?\d+(?:\.\d+)?\s*[,，]\s*[+-]?\d+(?:\.\d+)?\s*\)/.test(source.slice(last))) {
      return source;
    }
  }
  return fixed;
}
