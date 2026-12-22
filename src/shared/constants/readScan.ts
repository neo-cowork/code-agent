export const READ_SCAN = {
  chunkBytes: 64 * 1024,
  maxLineBytes: 8 * 1024 * 1024,
  pageBytes: 4 * 1024 * 1024,
  pageHits: 64,
  previewColumns: 8,
  literalLength: 4096,
  cursors: 64,
  ttlMs: 5 * 60 * 1000,
} as const;
