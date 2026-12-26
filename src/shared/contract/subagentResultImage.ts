export interface SubagentResultImage {
  path: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  alt?: string;
  caption?: string;
}

export function readSubagentResultImages(value: unknown): SubagentResultImage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((image: unknown): image is SubagentResultImage => {
    if (!image || typeof image !== 'object') return false;
    const { path, mimeType, alt, caption } = image as Record<string, unknown>;
    return typeof path === 'string' && (/^\/(?!\/)|^[A-Za-z]:[\\/]/).test(path)
      && typeof mimeType === 'string' && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType)
      && (alt === undefined || typeof alt === 'string')
      && (caption === undefined || typeof caption === 'string');
  });
}
