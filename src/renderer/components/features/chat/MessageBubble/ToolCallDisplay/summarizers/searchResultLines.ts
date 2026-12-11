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

/** Only a whole legacy result line can be a count banner. Match contents and filenames are data. */
export function legacySearchCount(name: 'Glob' | 'Grep', lines: string[]): number | undefined {
  if (lines.length !== 1) return undefined;
  const line = lines[0];
  if (/^(?:No matches(?: found)?|No files matched the pattern)$/i.test(line)) return 0;
  const banner = name === 'Glob' ? /^(?:Found )?(\d+) files?$/i : /^(?:Found )?(\d+) match(?:es)?$/i;
  const count = banner.exec(line);
  return count ? Number(count[1]) : undefined;
}
