function isExternalRef(url: string): boolean {
  const u = url.trim();
  return (
    u === '' ||
    /^[a-z][a-z0-9+.-]*:/i.test(u) || // http:, https:, data:, blob: ...
    u.startsWith('//') ||
    u.startsWith('/') || // 绝对路径不按产物同目录解析
    u.startsWith('#')
  );
}

/**
 * The styles and scripts a page loads by relative path. The preview inlines exactly these,
 * and a saved copy of the page keeps exactly these, so both sides must read this one list.
 */
export function htmlAssetRefs(html: string): { tag: string; ref: string; kind: 'style' | 'script' }[] {
  const styles = (html.match(/<link\b[^>]*>/gi) ?? [])
    .filter(tag => /rel\s*=\s*["']?\s*stylesheet/i.test(tag))
    .map(tag => ({ tag, ref: tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? '', kind: 'style' as const }));
  const scripts = (html.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi) ?? [])
    .map(tag => ({ tag, ref: tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? '', kind: 'script' as const }));
  return [...styles, ...scripts].filter(({ ref }) => !isExternalRef(ref));
}
