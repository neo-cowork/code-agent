import { readableCronRunText } from '@shared/cronRunMessage';
import { hideReceiptUrgency } from '@shared/cronReceiptPresentation';

export function displayCronResultText(source: string): string {
  return hideReceiptUrgency(readableCronRunText(source));
}
