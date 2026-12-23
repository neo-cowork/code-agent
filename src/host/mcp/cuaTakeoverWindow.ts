/**
 * Takeover window: tells the desktop shell when to listen for the user's stop gesture.
 *
 * Every run that operates the desktop owns one window. It opens at the run's first
 * desktop write that passes the gates and closes at end_session or when the run ends.
 * The pointer counts as held only while a foreground call or a drag is in flight.
 *
 * The stateful tool takes and releases the input lock for every single action, under its
 * own Surface scope. That release is not the end of the operation, so it does not close a
 * window. A run-long lock (raw driver tools) that another owner now holds does.
 */
import { randomUUID } from 'node:crypto';
import type { CuaTakeoverSnapshot } from '../../shared/ipc';
import { createLogger } from '../services/infra/logger';
import { CUA_READONLY_TOOLS } from './cuaSessionLock';

const logger = createLogger('CuaTakeoverWindow');

export interface CuaTakeoverOwner {
  /** The conversation whose Stop button stops this run. Sub-agents carry their parent's. */
  sessionId?: string;
  runId?: string;
  agentId?: string;
  emit?: (event: string, data: unknown) => void;
}

interface TakeoverWindow {
  takeoverId: string;
  sessionId: string;
  lockScope: string;
  emit: NonNullable<CuaTakeoverOwner['emit']>;
  pointerCalls: Set<string>;
  /** Time of the last signal. The window that signalled last operates the desktop. */
  at: number;
}

const windows = new Map<string, TakeoverWindow>();

function windowKey(owner: CuaTakeoverOwner): string {
  return JSON.stringify([owner.sessionId?.trim(), owner.runId?.trim(), owner.agentId?.trim() || 'primary']);
}

function publish(window: TakeoverWindow, phase: 'start' | 'update' | 'end'): void {
  window.at = Date.now();
  try {
    window.emit('cua_takeover', {
      phase,
      takeoverId: window.takeoverId,
      ownerSessionId: window.sessionId,
      pointerHeld: window.pointerCalls.size > 0,
      at: window.at,
    });
  } catch (error) {
    // The signal must never decide whether a desktop call or a run cleanup succeeds.
    logger.warn('Takeover signal was not delivered', {
      phase, sessionId: window.sessionId, error: error instanceof Error ? error.message : String(error),
    });
  }
}

function close(key: string): void {
  const window = windows.get(key);
  if (!window) return;
  windows.delete(key);
  window.pointerCalls.clear();
  publish(window, 'end');
}

/** Call once a driver call has passed the lock and budget gates, right before it is sent. */
export function noteCuaTakeoverCall(call: {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  lockScope: string;
  owner?: CuaTakeoverOwner;
}): void {
  const { owner, lockScope } = call;
  const sessionId = owner?.sessionId?.trim();
  if (!owner || !sessionId) return;
  const key = windowKey(owner);
  if (call.toolName === 'end_session') {
    close(key);
    return;
  }
  if (CUA_READONLY_TOOLS.has(call.toolName) || !owner.emit) return;
  for (const [otherKey, other] of [...windows]) {
    if (other.lockScope === other.sessionId && other.lockScope !== lockScope) close(otherKey);
  }
  const current = windows.get(key);
  const window = current ?? {
    takeoverId: randomUUID(), sessionId, lockScope, emit: owner.emit, pointerCalls: new Set<string>(), at: 0,
  };
  windows.set(key, window);
  if (call.args.delivery_mode === 'foreground' || call.toolName === 'drag') window.pointerCalls.add(call.toolCallId);
  // Later writes repeat the signal, so the page knows which run operates the desktop right now.
  publish(window, current ? 'update' : 'start');
}

/** Call when a driver call has settled, whatever the outcome. */
export function finishCuaTakeoverCall(toolCallId: string): void {
  for (const window of windows.values()) {
    if (window.pointerCalls.delete(toolCallId) && window.pointerCalls.size === 0) publish(window, 'update');
  }
}

/** For a page that may have missed signals: it reloaded, its event stream broke, or a run ended. */
export function listCuaTakeovers(): CuaTakeoverSnapshot {
  return {
    at: Date.now(),
    windows: [...windows.values()].map((window) => ({
      takeoverId: window.takeoverId,
      ownerSessionId: window.sessionId,
      pointerHeld: window.pointerCalls.size > 0,
      at: window.at,
    })),
  };
}

/** Call when the run that operated the desktop is over, whatever the outcome. */
export function endCuaTakeover(owner: Omit<CuaTakeoverOwner, 'emit'>): void {
  close(windowKey(owner));
}
