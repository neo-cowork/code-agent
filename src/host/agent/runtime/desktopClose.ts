import type { DesktopWrite } from '../../task/desktopVerification';

type Receipt = { writeId: string; readId: string; status?: string };

function matches(value: string, quote: string): boolean {
  return value === quote || (value.length === quote.length + 1 && value.startsWith(quote) && /[.。!！]$/u.test(value));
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
