import { AsyncLocalStorage } from 'node:async_hooks';

type PromptClock = { now: Date; timeZone: string };

// The system prompt is evaluated lazily, sometimes again after a tool call.
// Keep the clock local to this async run, including concurrent jobs in other zones.
const scheduledClock = new AsyncLocalStorage<PromptClock>();

export function withScheduledPromptClock<T>(timeZone: string | undefined, send: (clock: PromptClock) => T): T {
  const clock = { now: new Date(), timeZone: resolveTimeZone(timeZone) };
  return scheduledClock.run(clock, send, clock);
}

export function readPromptClock(): PromptClock {
  return scheduledClock.getStore() ?? { now: new Date(), timeZone: resolveTimeZone() };
}

export function resolveTimeZone(timeZone?: string): string {
  if (timeZone) {
    try {
      new Intl.DateTimeFormat(undefined, { timeZone });
      return timeZone;
    } catch {
      // 非法 IANA 名：回落宿主时区（保持旧行为）
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
