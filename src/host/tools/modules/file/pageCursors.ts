import { createHash, randomUUID } from 'crypto';
import type { ToolContext } from '../../../protocol/tools';
import { READ_SCAN as limits } from '../../../../shared/constants/readScan';

/** A cursor only resumes the caller, program and request that produced it. */
export function pageBinding(ctx: ToolContext, request: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify([
    ctx.sessionId, ctx.agentId, ctx.workingDir, ctx.program?.id, request,
  ])).digest('hex');
}

/** Single-use, expiring continuations kept in the host. Callers only hold an opaque id. */
export class PageCursors<State> {
  private readonly entries = new Map<string, { binding: string; expires: number; state: State }>();

  claim(binding: string, cursor: string): State {
    const entry = this.entries.get(cursor);
    if (!entry || entry.expires <= Date.now() || entry.binding !== binding) {
      throw new Error('SCAN_INVALID_CURSOR');
    }
    // Claim before any await. A failed page must restart.
    this.entries.delete(cursor);
    return entry.state;
  }

  issue(binding: string, state: State): string {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now || this.entries.size >= limits.cursors) this.entries.delete(key);
    }
    const cursor = randomUUID();
    this.entries.set(cursor, { binding, state, expires: now + limits.ttlMs });
    return cursor;
  }
}
