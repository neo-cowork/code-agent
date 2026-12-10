// ============================================================================
// Glob Summarizer - Smart summaries for glob search results
// ============================================================================

import type { ToolCall } from '@shared/contract';
import type { Translations } from '../../../../../../i18n';
import { interpolatePlural } from '../../../../../../i18n/interpolate';
import { searchResultLines } from './searchResultLines';

/** The tool's own wording for a search that found nothing (rows stored without a count). */
const NO_MATCH_SENTINEL = /^(?:No files matched the pattern|No matches|0 matches)\b/i;

/** How many files a Glob result holds, and the first one as the tool printed it. */
function globFiles(toolCall: ToolCall): { count: number; first: string | null } {
  const result = toolCall.result;
  const output = result?.output;
  // Older rows stored the matches as an array instead of newline-separated text.
  if (Array.isArray(output)) {
    return { count: output.length, first: output.length > 0 ? String(output[0]) : null };
  }

  const lines = searchResultLines(typeof output === 'string' ? output : '');
  const totalMatches = result?.metadata?.totalMatches;
  // The count in metadata is the source of truth. The text also carries pagination
  // and archive trailers, and lists only one page when the result is long.
  if (typeof totalMatches === 'number') {
    const first = lines[0] ?? null;
    return { count: totalMatches, first: first && !NO_MATCH_SENTINEL.test(first) ? first : null };
  }

  const first = lines[0] ?? null;
  if (!first || NO_MATCH_SENTINEL.test(first)) return { count: 0, first: null };
  return { count: lines.length, first };
}

export function summarizeGlob(toolCall: ToolCall, t: Translations): string | null {
  const { count, first } = globFiles(toolCall);
  if (count === 0) return t.toolStatus.grepNoMatches;
  if (count === 1 && first) {
    return t.toolResultSummary.singleFile.replace('{file}', () => shortenPath(first));
  }
  return interpolatePlural(t.toolStatus.globFiles, count);
}

function shortenPath(path: string): string {
  const parts = path.split('/');
  if (parts.length <= 3) return path;
  return '.../' + parts.slice(-2).join('/');
}
