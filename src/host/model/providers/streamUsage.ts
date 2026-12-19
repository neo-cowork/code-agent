import type { StreamCallback } from '../types';
import type { NormalizedTokenUsage } from './wrappers/usageNormalization';

/** A cumulative report covers only output already seen on this SSE request.
 * Keep the observed counters for display, but never settle later output with them. */
export class StreamUsage {
  private latest?: NormalizedTokenUsage;
  private emitted = false;

  outputAdvanced() {
    if (this.latest) this.latest.usageIncomplete = true;
  }

  report(next: NormalizedTokenUsage) {
    // A later prompt breakdown can reclassify input as cached tokens.
    // Keep that breakdown together and accumulate output independently.
    if (this.latest && next.outputTokens >= 0) {
      next.outputTokens = Math.max(this.latest.outputTokens, next.outputTokens);
    }
    this.latest = next;
  }

  finish(charCount: number, onStream?: StreamCallback): NormalizedTokenUsage {
    const usage = this.latest ?? {
      usageIncomplete: true, inputTokens: 0, outputTokens: Math.ceil(charCount / 4),
    };
    // OpenAI-compatible streams may deliver both [DONE] and transport EOF.
    if (!this.emitted && this.latest) {
      this.emitted = true;
      onStream?.({
        type: 'usage',
        ...(usage.usageIncomplete ? { usageIncomplete: true } : {}),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheCreationTokens: usage.cacheCreationTokens,
      });
    }
    return usage;
  }
}
