import { createLogger } from '../services/infra/logger';
import type { SessionState } from './taskManagerTypes';

const logger = createLogger('AutomationRunTracker');

class AutomationRunTracker {
  private readonly sessions = new Map<string, Set<SessionState>>();

  constructor(private readonly notify: (sessionId: string) => void) {}

  get count(): number {
    let count = 0;
    for (const runs of this.sessions.values()) count += runs.size;
    return count;
  }

  get(sessionId: string): SessionState | undefined {
    return this.sessions.get(sessionId)?.values().next().value;
  }

  merge(states: ReadonlyMap<string, SessionState>): Map<string, SessionState> {
    const merged = new Map(states);
    for (const sessionId of this.sessions.keys()) {
      const state = this.get(sessionId);
      if (state) merged.set(sessionId, state);
    }
    return merged;
  }

  async run<T>(sessionId: string, jobId: string, operation: () => Promise<T>): Promise<T> {
    const runs = this.sessions.get(sessionId) ?? new Set<SessionState>();
    const state: SessionState = { status: 'running', startTime: Date.now() };
    runs.add(state);
    this.sessions.set(sessionId, runs);
    try {
      logger.info('Automation run tracked', { sessionId, jobId });
      this.notify(sessionId);
      return await operation();
    } finally {
      runs.delete(state);
      if (runs.size === 0) this.sessions.delete(sessionId);
      logger.info('Automation run released', { sessionId, jobId });
      this.notify(sessionId);
    }
  }
}

const trackers = new WeakMap<object, AutomationRunTracker>();

export function registerAutomationRunTracker(owner: object, notify: (sessionId: string) => void) {
  const tracker = new AutomationRunTracker(notify);
  trackers.set(owner, tracker);
  return tracker;
}

export function withTrackedAutomationRun<T>(
  owner: object,
  sessionId: string,
  jobId: string,
  operation: () => Promise<T>,
): Promise<T> {
  return trackers.get(owner)?.run(sessionId, jobId, operation) ?? operation();
}
