export class EmptySummaryError extends Error {
  constructor(readonly reason: 'reasoning-exhausted' | 'empty', cause?: unknown) {
    super('Empty response from compact model', { cause });
  }
}
