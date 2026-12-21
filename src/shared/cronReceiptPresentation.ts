import { isCronUrgency } from './cronUrgency';

// A model may append the tier to the conclusion, including Markdown emphasis.
// Only remove a complete protocol value, never a sentence discussing urgency.
const tierSuffix = /(?:^|[;；,，]|([.。!?！？]))[ \t]*(?:\*\*)?urgency[ \t]*:[ \t]*(\w+)(?:\*\*)?([.。]?)[ \t]*$/i;

export function hideReceiptUrgency(text: string): string {
  return text.split(/\r?\n/).flatMap(line => {
    const cleaned = line.replace(tierSuffix, (original: string, stop: string | undefined, value: string, punctuation: string, offset: number) =>
      isCronUrgency(value.toLowerCase()) ? stop ?? (offset ? punctuation : '') : original);
    return cleaned || !line.trim() ? [cleaned] : [];
  }).join('\n').trim();
}
