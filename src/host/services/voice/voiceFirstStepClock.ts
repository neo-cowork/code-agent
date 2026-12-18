import type { AgentEvent } from '../../../shared/contract';
import { normalizeBrowserComputerCatalogToolName } from '../../../shared/utils/browserComputerActionCatalog';
import { CUA_TOOL_PREFIX } from '../../agent/runtime/doomLoopGuard';
import { createLogger } from '../infra/logger';
import { recordVoiceWorkEvent } from './voiceTelemetry';

const logger = createLogger('VoiceFirstStepClock');

function observes(action: string): boolean {
  return action === 'screenshot' || action.startsWith('get_') || action.startsWith('list_');
}

function resolveTimedBareToolName(name: string, args: unknown): string | null {
  if (name.startsWith(CUA_TOOL_PREFIX)) {
    const bare = name.slice(CUA_TOOL_PREFIX.length);
    return /^[a-zA-Z0-9_-]+$/.test(bare) ? bare : null;
  }
  const catalogTool = normalizeBrowserComputerCatalogToolName(name);
  const action = args && typeof args === 'object'
    ? (args as Record<string, unknown>).action
    : undefined;
  if (catalogTool === 'computer_use' && action === 'open_application') {
    return 'open_application';
  }
  if (catalogTool === 'browser_action' && action === 'navigate') {
    return 'navigate';
  }
  return null;
}

interface VoiceFirstStepClockOptions {
  utteranceId?: string;
  turnId?: string;
}

interface CompletedActionSnapshot {
  workItemId: string;
  dispatchedAt: number;
  firstCuaAt: number;
  actionName: string;
  actionStart: number;
  actionEnd: number;
  observeMs: number;
}

/**
 * One admitted voice task. Only completed observations before the first action count.
 * Supports both post-speech dispatch (speechStoppedAt known at admission) and early
 * first-step dispatch (speechStoppedAt attached when the matching utterance finishes).
 */
export class VoiceFirstStepClock {
  private speechStoppedAt?: number;
  private readonly utteranceId?: string;
  private readonly turnId?: string;
  private firstCuaAt?: number;
  private readonly observations = new Map<string, number>();
  private observeMs = 0;
  private action?: { id: string; name: string; start: number };
  private completed?: CompletedActionSnapshot;
  private emitted = false;

  constructor(speechStoppedAt?: number, options: VoiceFirstStepClockOptions = {}) {
    this.speechStoppedAt = speechStoppedAt;
    this.utteranceId = options.utteranceId;
    this.turnId = options.turnId;
  }

  get reason(): 'no_cua_call' | 'observation_only' {
    return this.firstCuaAt === undefined ? 'no_cua_call' : 'observation_only';
  }

  get hasCompletedAction(): boolean {
    return this.completed !== undefined;
  }

  get awaitingSpeechEnd(): boolean {
    return !this.emitted && this.completed !== undefined && this.speechStoppedAt === undefined;
  }

  matchesUtterance(utteranceId: string | undefined): boolean {
    return Boolean(this.utteranceId && utteranceId && this.utteranceId === utteranceId);
  }

  /**
   * Bind the matching utterance's speech-end timestamp.
   * Returns true if this flushed and emitted the buffered first-action event.
   */
  attachSpeechStoppedAt(speechStoppedAt: number): boolean {
    if (this.emitted || this.speechStoppedAt !== undefined) return false;
    this.speechStoppedAt = speechStoppedAt;
    if (!this.completed) return false;
    this.emitCompleted(this.completed, speechStoppedAt);
    return true;
  }

  /** Return true when the first action has ended and has been emitted so the ledger can release this clock. */
  record(workItemId: string, dispatchedAt: number, event: AgentEvent): boolean {
    if (this.emitted || this.completed) return false;
    if (event.type === 'tool_call_start' && !this.action) {
      const { id, name } = event.data;
      const bare = resolveTimedBareToolName(name, event.data.arguments);
      if (!bare) return false;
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
    const snapshot: CompletedActionSnapshot = {
      workItemId,
      dispatchedAt,
      firstCuaAt: this.firstCuaAt,
      actionName: this.action.name,
      actionStart: this.action.start,
      actionEnd: Date.now(),
      observeMs: this.observeMs,
    };
    this.completed = snapshot;
    if (this.speechStoppedAt === undefined) {
      // Buffer until the matching utterance's speech end arrives.
      return false;
    }
    this.emitCompleted(snapshot, this.speechStoppedAt);
    return true;
  }

  private emitCompleted(snapshot: CompletedActionSnapshot, speechStoppedAt: number): void {
    if (this.emitted) return;
    this.emitted = true;
    const speechToDispatchMs = snapshot.dispatchedAt - speechStoppedAt;
    const speechToFirstCuaMs = snapshot.firstCuaAt - speechStoppedAt;
    const speechToFirstActionMs = snapshot.actionStart - speechStoppedAt;
    const thinkMs = speechToFirstActionMs - snapshot.observeMs;
    const actMs = snapshot.actionEnd - snapshot.actionStart;
    recordVoiceWorkEvent({
      phase: 'first_cua_action',
      workItemId: snapshot.workItemId,
      ...(this.turnId ? { turnId: this.turnId } : {}),
      speechStoppedAt,
      firstCuaAt: snapshot.firstCuaAt,
      speechToDispatchMs,
      speechToFirstCuaMs,
      speechToFirstActionMs,
      observeMs: snapshot.observeMs,
      thinkMs,
      actMs,
      firstAction: snapshot.actionName,
    });
    logger.info('voice first step timed', {
      workItemId: snapshot.workItemId,
      ...(this.utteranceId ? { utteranceId: this.utteranceId } : {}),
      ...(this.turnId ? { turnId: this.turnId } : {}),
      firstAction: snapshot.actionName,
      actionStartedAt: snapshot.actionStart,
      actionEndedAt: snapshot.actionEnd,
      speechStoppedAt,
      speechToDispatchMs,
      speechToFirstCuaMs,
      speechToFirstActionMs,
      observeMs: snapshot.observeMs,
      thinkMs,
      actMs,
    });
  }
}
