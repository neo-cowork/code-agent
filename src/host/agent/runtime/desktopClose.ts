import type { DesktopWrite } from '../../task/desktopVerification';

type Receipt = { writeId: string; readId: string; status?: string };

function matches(value: string, quote: string): boolean {
  return value === quote || (value.length === quote.length + 1 && value.startsWith(quote) && /[.。!！]$/u.test(value));
}

// Independent content is known by its declared source, never by its wording or its place in the reply.
export function declaredDesktopReport(write: DesktopWrite, raw: string): string {
  const text = raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  const block = /^<!--neo-report:([\w.:-]{1,128})-->\n([\s\S]+?)\n<!--\/neo-report-->$/m.exec(text);
  if (!block || !write.sources.includes(block[1])) return '';
  // Exactly one closed block. The effect stays outside it and is not repeated inside.
  const rest = (text.slice(0, block.index) + text.slice(block.index + block[0].length)).trim();
  const outside = new Set(rest.split('\n').map(line => line.trim()));
  const lines = block[2].split('\n').map(line => line.trim());
  if (!rest || (rest + block[2]).includes('neo-report') || lines.some(line => line && outside.has(line))) return '';
  return block[2].trim();
}

// The model alone judges the effect. The host checks provenance and literal citation integrity.
export function reviewDesktopReceipt(write: DesktopWrite, receipt: Receipt | undefined, visible: string, declaration?: string) {
  const observation = write.observation;
  if (!write.window || !observation || receipt?.writeId !== write.id || receipt.readId !== observation.id) return 'source';
  if (receipt.status !== 'confirmed') return 'status';
  // On replay the stripped answer carries the citation, possibly with terminal punctuation.
  const statement = visible.trimEnd().split('\n').at(-1) ?? '';
  const quotes = declaration === undefined ? [statement, statement.replace(/[.。!！]$/u, '')] : [declaration];
  return quotes.some(item => item.trim().length >= 4 && item.length <= 160 && !/-->|[|\r\n]/.test(item)
    && observation.values.some(value => matches(value, item)) && matches(statement, item)) ? 'confirmed' : 'statement';
}
