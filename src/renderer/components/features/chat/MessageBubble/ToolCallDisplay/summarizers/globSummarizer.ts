// ============================================================================
// Glob Summarizer - Smart summaries for glob search results
// ============================================================================

import type { ToolCall } from '@shared/contract';
import type { Translations } from '../../../../../../i18n';
import { interpolatePlural } from '../../../../../../i18n/interpolate';
import { legacySearchCount, searchResultLines } from './searchResultLines';

/** How many files a Glob result holds, and the first one as the tool printed it. */
function globFiles(toolCall: ToolCall): { count: number; first: string | null } {
  const result = toolCall.result;
  const output = result?.output;
  const total = result?.metadata?.totalMatches;
  // Older rows stored the matches as an array instead of newline-separated text.
  if (Array.isArray(output)) {
    return { count: typeof total === 'number' ? total : output.length, first: output[0] == null ? null : String(output[0]) };
  }

  const text = typeof output === 'string' ? output : '';
  const lines = searchResultLines(text);
  const legacyCount = legacySearchCount('Glob', text);
  return {
    count: typeof total === 'number' ? total : legacyCount ?? lines.length,
    first: legacyCount === undefined || (typeof total === 'number' && total > 0) ? lines[0] ?? null : null,
  };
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
