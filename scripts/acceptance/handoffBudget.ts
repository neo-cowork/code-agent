import { resolveContextWindow } from '../../src/shared/constants';

// Independent check for the fixed evaluation (no extra prompt or hooks).
// Validate every repetition before pooling, including previously saved runs.
export function assertHandoffBudget(
  summaryModel: string,
  windowed: boolean,
  caps: readonly number[],
): void {
  const [provider, model] = summaryModel.split('/');
  const window = resolveContextWindow(model, provider);
  const expected = windowed && window.known
    ? Math.min(120_000, Math.max(12_000, Math.floor(window.tokens / 4)))
    : 12_000;
  if (caps.length !== 1 || caps[0] !== expected) {
    throw new Error(`Stale transcript cap for ${summaryModel}: expected ${expected}, got ${JSON.stringify(caps)}`);
  }
}
