import type { AgentEvent } from '../../../shared/contract';
import { CUA_TOOL_PREFIX } from '../../agent/runtime/doomLoopGuard';
import { recordVoiceWorkEvent } from './voiceTelemetry';

function observes(action: string): boolean {
  return action === 'screenshot' || action.startsWith('get_') || action.startsWith('list_');
}

/** One admitted voice task. Only completed observations before the first action count. */
export class VoiceFirstStepClock {
  private firstCuaAt?: number;
  private readonly observations = new Map<string, number>();
  private observeMs = 0;
  private action?: { id: string; name: string; start: number };

  constructor(private readonly speechStoppedAt: number) {}

  get reason() {
    return this.firstCuaAt === undefined ? 'no_cua_call' : 'observation_only';
  }

  /** Return true when the first action has ended and the ledger can release this clock. */
  record(workItemId: string, dispatchedAt: number, event: AgentEvent): boolean {
    if (event.type === 'tool_call_start' && !this.action) {
      const { id, name } = event.data;
      if (!name.startsWith(CUA_TOOL_PREFIX)) return false;
      const bare = name.slice(CUA_TOOL_PREFIX.length);
      if (!/^[a-zA-Z0-9_-]+$/.test(bare)) return false;
      const now = Date.now();
      this.firstCuaAt ??= now;
      if (observes(bare)) this.observations.set(id, now);
      else this.action = { id, name: bare, start: now };
      return false;
    }
    if (event.type !== 'tool_call_end' || this.firstCuaAt === undefined) return false;
    const id = event.data.toolCallId;
    if (!this.action) {
      const start = this.observations.get(id);
      if (start !== undefined) {
        this.observeMs += Date.now() - start;
        this.observations.delete(id);
      }
      return false;
    }
    if (this.action.id !== id) return false;
    const speechToFirstActionMs = this.action.start - this.speechStoppedAt;
    recordVoiceWorkEvent({
      phase: 'first_cua_action',
      workItemId,
      speechStoppedAt: this.speechStoppedAt,
      firstCuaAt: this.firstCuaAt,
      speechToDispatchMs: dispatchedAt - this.speechStoppedAt,
      speechToFirstCuaMs: this.firstCuaAt - this.speechStoppedAt,
      speechToFirstActionMs,
      observeMs: this.observeMs,
      thinkMs: speechToFirstActionMs - this.observeMs,
      actMs: Date.now() - this.action.start,
      firstAction: this.action.name,
    });
    return true;
  }
}
