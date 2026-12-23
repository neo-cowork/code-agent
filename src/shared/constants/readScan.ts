export const READ_SCAN = {
  chunkBytes: 64 * 1024,
  maxLineBytes: 8 * 1024 * 1024,
  pageBytes: 4 * 1024 * 1024,
  pageHits: 64,
  previewColumns: 8,
  literalLength: 4096,
  cursors: 64,
  ttlMs: 5 * 60 * 1000,
  /** Program pages: at most this many rows and UTF-16 units. JSON escaping can
   * grow a unit to six bytes, so a page stays well inside one 4 MiB frame. */
  programRows: 5_000,
  programChars: 128 * 1024,
  /** Long lines are decoded in pieces of this many bytes, so a page can end inside one. */
  programPieceBytes: 4 * 1024,
} as const;
