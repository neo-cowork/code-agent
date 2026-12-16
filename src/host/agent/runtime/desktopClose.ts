import type { DesktopWrite } from '../../task/desktopVerification';

function matchesStatement(value: string, quote: string): boolean {
  return value === quote || value === quote + '.' || value === quote + '。';
}

// Match the entire native value, regardless of UI locale. Normalize for
// uncertainty detection only: normalization must never manufacture a quote.
export const desktopReceiptPolicy = {
  markers: [
    /[待仍尚未没不疑？?]|无法|是否|能否|可能|也许|似乎|好像|应该|大概|或许|复核|核实|核对|(?<!已)确认/,
    /\b(?:not|no|cannot|can't|unable|unsure|uncertain|unclear|unknown|unconfirmed|unverified|undetermined|inconclusive|indeterminate|pending|awaiting|whether|yet|tbd|to be)\b|n['’]t\b/i,
    /\b(?:may|might|maybe|could|possibly|perhaps|seems?|appears?|probably|likely|should|verify|confirm|review|recheck)\b/i,
    /(?<!\b(?:is|was) )\bconfirmed\b|\bconfirmed (?:can|could|may|might|must|shall|should|will|would)\b/i,
  ],

  accepts(write: DesktopWrite, receipt: { writeId: string; readId: string } | undefined,
    visible: string, declaration?: string): boolean {
    const observation = write.observation;
    if (!write.window || !observation || receipt?.writeId !== write.id || receipt.readId !== observation.id) return false;
    const value = observation.text.replace(/^AX(?:TextArea|TextField|StaticText)[ \t]+/, '');
    const normalized = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ');
    if (this.markers.some(marker => marker.test(normalized))) return false;

    // Persisted receipts retain only IDs. Reconstruct the exact statement
    // from the visible answer, allowing only the same optional final stop.
    const quotes = declaration === undefined ? [visible, visible.replace(/[.。]$/, '')] : [declaration];
    return quotes.some(quote => quote.trim().length >= 4 && quote.length <= 160 && !/-->|[\r\n]/.test(quote)
      && matchesStatement(value, quote) && matchesStatement(visible, quote) && !write.priorState?.includes(quote));
  },
} as const;
