// ============================================================================
// Grep Summarizer - Smart summaries for grep search results
// ============================================================================

import type { ToolCall } from '@shared/contract';
import type { Translations } from '../../../../../../i18n';
import { interpolatePlural } from '../../../../../../i18n/interpolate';
import { searchResultLines } from './searchResultLines';

/** The tool's own wording for a search that found nothing (rows stored without a count). */
const NO_MATCH_SENTINEL = /^(?:No matches found|No matches|0 matches)\b/i;

interface GrepHits {
  count: number;
  /** What was counted: matching lines, or the files that contain them. */
  unit: 'matches' | 'files';
  /** First match line as the tool printed it. */
  first: string | null;
}

/** A match prints as path:line:text; a context line around it prints as path-line-text. */
function isContextLine(line: string): boolean {
  return /-\d+-/.test(line) && !/:\d+:/.test(line);
}

function grepHits(toolCall: ToolCall): GrepHits {
  const result = toolCall.result;
  const output = result?.output;
  // Older structured output listed the files that matched, not the matching lines.
  if (output && typeof output === 'object' && 'files' in output) {
    const files = (output as { files: unknown }).files;
    const list: string[] = Array.isArray(files) ? files.map(String) : [];
    return { count: list.length, unit: 'files', first: list[0] ?? null };
  }

  const matches = searchResultLines(typeof output === 'string' ? output : '')
    .filter((line) => line !== '--' && !isContextLine(line));
  const first = matches[0] ?? null;
  // The count in metadata is the source of truth. The text also carries pagination
  // trailers, and lists only one page when the result is long.
  const totalMatches = result?.metadata?.totalMatches;
  if (typeof totalMatches === 'number') {
    return { count: totalMatches, unit: 'matches', first };
  }

  if (!first || NO_MATCH_SENTINEL.test(first)) return { count: 0, unit: 'matches', first: null };
  return { count: matches.length, unit: 'matches', first };
}

/** path:line of a match line, with the path shortened the way the Glob summary does. */
function matchLocation(line: string): string | null {
  const colonIndex = line.indexOf(':');
  if (colonIndex <= 0) return null;
  const lineMatch = /^(\d+):/.exec(line.slice(colonIndex + 1));
  const filePath = line.slice(0, colonIndex);
  return `${shortenPath(filePath)}${lineMatch ? `:${lineMatch[1]}` : ''}`;
}

export function summarizeGrep(toolCall: ToolCall, t: Translations): string | null {
  const { count, unit, first } = grepHits(toolCall);
  if (count === 0) return t.toolStatus.grepNoMatches;

  if (unit === 'files') {
    return count === 1 && first
      ? t.toolResultSummary.singleFile.replace('{file}', () => shortenPath(first))
      : interpolatePlural(t.toolStatus.globFiles, count);
  }

  const location = count === 1 && first ? matchLocation(first) : null;
  return location
    ? t.toolResultSummary.singleMatchAt.replace('{location}', () => location)
    : interpolatePlural(t.toolStatus.grepMatches, count);
}

function shortenPath(path: string): string {
  const parts = path.split('/');
  if (parts.length <= 3) return path;
  return '.../' + parts.slice(-2).join('/');
}
