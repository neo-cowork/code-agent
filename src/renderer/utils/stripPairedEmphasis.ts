export function stripPairedEmphasis(text: string): string {
  // Mask code spans at their original offsets so only surrounding emphasis can match.
  const withoutCode = text.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gs, (code) => 'x'.repeat(code.length));
  let summary = '';
  let cursor = 0;
  for (const match of withoutCode.matchAll(/(\*\*|__)(?=\S)(.*?\S)\1/gs)) {
    const end = match.index + match[0].length;
    summary += text.slice(cursor, match.index) + text.slice(match.index + 2, end - 2);
    cursor = end;
  }
  return summary + text.slice(cursor);
}
