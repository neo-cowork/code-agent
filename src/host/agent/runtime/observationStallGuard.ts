import { createHash } from 'node:crypto';
import {
  browserObservationDigestInput, CUA_TOOL_PREFIX, isBrowserObservationCall,
  POLL_STALL_WINDOW_MS, stableStringify, type GuardCallResult, type GuardToolCall,
} from './doomLoopGuard';
import { isReadLikeToolCall } from './readLoopSeal';

type ReadContext = Parameters<typeof isReadLikeToolCall>[0];
type Chain = { first: number; digest: string; count: number };

function observes(ctx: ReadContext, call: GuardToolCall): boolean {
  if (isBrowserObservationCall(call)) return call.arguments?.action !== 'wait';
  if (call.name.startsWith(CUA_TOOL_PREFIX)) {
    const action = call.name.slice(CUA_TOOL_PREFIX.length);
    return action === 'screenshot' || action.startsWith('get_') || action.startsWith('list_');
  }
  return isReadLikeToolCall(ctx, { name: call.name, arguments: call.arguments ?? {} });
}

/** One run. Alternating observations retain independent evidence until an action or wait. */
export class ObservationStallGuard {
  private readonly chains = new Map<string, Chain>();
  private sealedAt?: number;
  private waiting?: 'first' | 'warned';

  constructor(private readonly now: () => number) {}

  reset(keepWatching = false): void {
    this.waiting = keepWatching ? 'first' : undefined;
    this.chains.clear();
    this.sealedAt = undefined;
  }

  get waitingForAction(): boolean {
    return this.waiting !== undefined;
  }

  checkWaitFirst(ctx: ReadContext, calls: GuardToolCall[]): 'nudge' | 'finish' | undefined {
    if (!this.waiting || !calls.some(call => observes(ctx, call))) return;
    if (this.waiting === 'warned') {
      // A subsequent tool_use must reach MessageProcessor's forced-final seal.
      this.waiting = undefined;
      return 'finish';
    }
    this.waiting = 'warned';
    return 'nudge';
  }

  blocks(ctx: ReadContext, calls: GuardToolCall[]): boolean {
    if (this.sealedAt === undefined) return false;
    if (this.now() - this.sealedAt > POLL_STALL_WINDOW_MS) this.reset();
    return this.sealedAt !== undefined && calls.some(call => observes(ctx, call));
  }

  record(ctx: ReadContext, results: GuardCallResult[]): boolean {
    const now = this.now();
    for (const call of results) {
      if (!observes(ctx, call)) {
        this.reset();
        continue;
      }
      const key = call.name + ':' + stableStringify(call.arguments ?? {});
      if (!call.summary.trim()) {
        this.chains.delete(key);
        continue;
      }
      const digest = createHash('sha256').update(String(call.success))
        .update(browserObservationDigestInput(call.summary)).digest('hex');
      const chain = this.chains.get(key);
      if (chain?.digest !== digest || now - chain.first > POLL_STALL_WINDOW_MS) {
        this.chains.set(key, { first: now, digest, count: 1 });
      } else if (++chain.count === 3) {
        this.sealedAt = chain.first;
      }
    }
    return this.sealedAt !== undefined;
  }
}
