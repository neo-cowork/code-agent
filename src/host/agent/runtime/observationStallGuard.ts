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

function observationKey(call: GuardToolCall): string {
  return call.name + ':' + stableStringify(call.arguments ?? {});
}

/** One run. Alternating observations retain independent evidence until an action or wait. */
export class ObservationStallGuard {
  private readonly chains = new Map<string, Chain>();
  private waiting?: 'first' | 'warned';

  constructor(private readonly now: () => number) {}

  reset(keepWatching = false): void {
    this.waiting = keepWatching ? 'first' : undefined;
    this.chains.clear();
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
    if (!this.chains.size) return false;
    const now = this.now();
    return calls.some(call => {
      const chain = this.chains.get(observationKey(call));
      return !!chain && chain.count >= 3 && now - chain.first <= POLL_STALL_WINDOW_MS && observes(ctx, call);
    });
  }

  record(ctx: ReadContext, results: GuardCallResult[]): boolean {
    const now = this.now();
    let newlySealed = false;
    for (const call of results) {
      if (!observes(ctx, call)) {
        this.reset();
        newlySealed = false;
        continue;
      }
      const key = observationKey(call);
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
        newlySealed = true;
      }
    }
    return newlySealed;
  }
}
