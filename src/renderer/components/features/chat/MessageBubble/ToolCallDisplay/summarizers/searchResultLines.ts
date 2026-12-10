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
 */
export function searchResultLines(output: string): string[] {
  const lines: string[] = [];
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[partial\] \d+ paths? could not be searched:$/.test(line)) break;
    if (isHostTrailerLine(line)) continue;
    lines.push(line);
  }
  return lines;
}
