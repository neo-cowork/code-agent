export interface SubagentResultImage {
  path: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  alt?: string;
  caption?: string;
}

export function readSubagentResultImages(value: unknown): SubagentResultImage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((image): image is SubagentResultImage =>
    image != null && typeof image.path === 'string'
    && (/^\/(?!\/)|^[A-Za-z]:[\\/]/).test(image.path)
    && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.mimeType)
    && (image.alt === undefined || typeof image.alt === 'string')
    && (image.caption === undefined || typeof image.caption === 'string'),
  );
}
