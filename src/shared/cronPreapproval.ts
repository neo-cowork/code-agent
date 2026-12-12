/** The rules and phrases shown for the exact task prompt being saved. */
export interface CronPreapprovalPreview {
  confirmation: string;
  rules: Array<{ rule: string; roleId?: string; phrases: string[] }>;
  checked?: number[];
}

export const CRON_PREAPPROVAL_CHANGED = 'CRON_PREAPPROVAL_CHANGED';

/** Encode selected rule indices alongside the preview confirmation hash. */
export function encodeCronPreapprovalConfirmation(
  confirmation: string,
  checked: readonly number[],
): string {
  const indices = [...new Set(checked)].sort((a, b) => a - b);
  return `${confirmation}:${indices.join(',')}`;
}

/**
 * Decode a confirmation token into its base hash and selected rule indices.
 * A bare hash without `:` selects all rules for backwards compatibility.
 */
export function parseCronPreapprovalConfirmation(
  confirmation: string,
  ruleCount: number,
): { hash: string; selectedIndices: number[] } | null {
  const colonIndex = confirmation.lastIndexOf(':');
  if (colonIndex === -1) {
    return {
      hash: confirmation,
      selectedIndices: Array.from({ length: ruleCount }, (_, index) => index),
    };
  }
  const hash = confirmation.slice(0, colonIndex);
  const raw = confirmation.slice(colonIndex + 1);
  if (!hash) return null;
  if (raw === '') return { hash, selectedIndices: [] };
  const parts = raw.split(',');
  const seen = new Set<number>();
  const selectedIndices: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    const index = Number(part);
    if (!Number.isSafeInteger(index) || index >= ruleCount || seen.has(index)) return null;
    seen.add(index);
    selectedIndices.push(index);
  }
  selectedIndices.sort((a, b) => a - b);
  return { hash, selectedIndices };
}
