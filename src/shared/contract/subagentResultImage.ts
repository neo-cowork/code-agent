export interface SubagentResultImage {
  path: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  alt?: string;
  caption?: string;
}

export function readSubagentResultImages(value: unknown): SubagentResultImage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.filter((image: unknown): image is SubagentResultImage => {
    if (!image || typeof image !== 'object') return false;
    const { path, mimeType, alt, caption } = image as Record<string, unknown>;
    if (typeof path !== 'string' || seen.has(path)) return false;
    const valid = (/^\/(?!\/)|^[A-Za-z]:[\\/]/).test(path)
      && typeof mimeType === 'string' && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType)
      && (alt === undefined || typeof alt === 'string')
      && (caption === undefined || typeof caption === 'string');
    if (valid) seen.add(path);
    return valid;
  });
}
