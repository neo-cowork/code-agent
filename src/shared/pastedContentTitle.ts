const PASTED_TAG_DETECTOR_RE = /<\/?pasted_/i;
const CLOSED_PASTED_BLOCK_RE = /<pasted_content\b[^>]*>([\s\S]*?)<\/pasted_content\b[^>]*>/gi;
const UNCLOSED_PASTED_BLOCK_RE = /<pasted_content\b(?:[^>]*>([\s\S]*)|[^>]*)$/i;
const STRAY_OR_TRUNCATED_PASTED_TAG_RE = /<\/?pasted_content\b[^>]*>?|<\/?pasted_[a-z_]*(?:\s+[^>]*)?$/gi;

/**
 * Strip Claude Code `<pasted_content ...>...</pasted_content ...>` blocks from a session title candidate.
 * - Removes closed pasted blocks (whose closing tag may also carry `id="..."`) and drops any unclosed opening tag to the end.
 * - If nothing remains outside the pasted blocks, uses the first non-empty line inside the first pasted block.
 * - Never returns a `<pasted_content` tag fragment.
 */
export function stripPastedContentTitle(input: string): string {
  if (!PASTED_TAG_DETECTOR_RE.test(input)) return input;

  let firstBlockBody: string | undefined;
  const withoutClosed = input.replace(CLOSED_PASTED_BLOCK_RE, (_match, body: string) => {
    firstBlockBody ??= body;
    return '\n';
  });

  const unclosedMatch = UNCLOSED_PASTED_BLOCK_RE.exec(withoutClosed);
  if (unclosedMatch) {
    firstBlockBody ??= unclosedMatch[1] ?? '';
  }

  const outside = (unclosedMatch ? withoutClosed.slice(0, unclosedMatch.index) : withoutClosed)
    .replace(STRAY_OR_TRUNCATED_PASTED_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (outside) return outside;

  if (firstBlockBody) {
    for (const rawLine of firstBlockBody.split(/\r?\n/u)) {
      const line = rawLine.replace(STRAY_OR_TRUNCATED_PASTED_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
      if (line) return line;
    }
  }
  return '';
}
