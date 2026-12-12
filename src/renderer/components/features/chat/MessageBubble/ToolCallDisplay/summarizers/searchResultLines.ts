// ============================================================================
// Search result lines - the result rows inside Glob / Grep text output
// ============================================================================

import { TOOL_RESULT_SPILL } from '@shared/constants';

/**
 * Trailers the host appends to Glob and Grep output. They are protocol, not results:
 * the pagination cursor, the "showing a-b of n" footer, the truncation notice,
 * the archive notice for the full listing, the next-read hint, and Glob's
 * placeholder for a page past the end.
 */
function isHostTrailerLine(line: string): boolean {
  return line.startsWith('nextOffset:')
    || /^\(showing \d+-\d+ of \d+ matches?\)$/.test(line)
    || /^\.\.\. \(\d+ more matches\)$/.test(line)
    || line === '(empty page)'
    || line.startsWith(TOOL_RESULT_SPILL.NOTICE_MARKER)
    || line.startsWith('[next-read]');
}

/**
 * The result rows of a text result: blank lines and host trailers are dropped.
 * A trailing [partial] block lists the paths that could not be searched, so it and
 * everything after it are dropped too (the host always appends it last).
 * `listPage` records whether a host trailer was present: the host appends them only
 * to a page of results, never to its empty-result sentence.
 */
function readSearchText(output: string): { rows: string[]; listPage: boolean } {
  const rows: string[] = [];
  let listPage = false;
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[partial\] \d+ paths? could not be searched:$/.test(line)) break;
    if (isHostTrailerLine(line)) {
      listPage = true;
      continue;
    }
    rows.push(line);
  }
  return { rows, listPage };
}

export function searchResultLines(output: string): string[] {
  return readSearchText(output).rows;
}

/**
 * The count an old text result states in place of result rows, for results saved without
 * metadata.totalMatches. Only a whole output can be such a line, and the format decides it:
 * - a page that carries host trailers (the nextOffset cursor and the like) holds result rows only;
 * - Glob prints one path per line and has never printed a count line, so a file named
 *   "4 files" or "Found 4 files" is still one file;
 * - Grep rows always carry a line number (`path:12:` or `12:`), so a bare "Found 3 matches" line is a count.
 */
export function legacySearchCount(name: 'Glob' | 'Grep', output: string): number | undefined {
  const { rows, listPage } = readSearchText(output);
  if (listPage || rows.length !== 1) return undefined;
  const line = rows[0];
  if (/^(?:No matches(?: found)?|No files matched the pattern)$/i.test(line)) return 0;
  if (name === 'Glob') return undefined;
  const count = /^(?:Found )?(\d+) match(?:es)?$/i.exec(line);
  return count ? Number(count[1]) : undefined;
}
