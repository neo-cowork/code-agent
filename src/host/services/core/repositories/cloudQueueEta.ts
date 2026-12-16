// ============================================================================
// cloudQueueEta — 纯队列预计开始时刻推导（ADR-087 §7）
// ============================================================================
// 只用账户历史 succeeded 耗时中位数 + 当前在飞 run 推算预计开始时刻；
// 任一前提不满足时省略，永不猜测，禁裸取当前时间（clock 由调用方传入）。
// ============================================================================

import type { CloudRunState } from '../../../../shared/contract/cloudRun';

export const CLOUD_QUEUE_ETA_SAMPLE_LIMIT = 20;
const CLOUD_QUEUE_ETA_MIN_SAMPLES = 3;

interface InFlightRunForEta {
  sessionId: string;
  state: CloudRunState;
  firstRunningAt: number | null;
}

interface QueuedRunForEta {
  runId: string;
  sessionId: string;
  promotable?: boolean;
}

interface EstimateCloudQueueStartsInput {
  now: number;
  maxInFlight: number;
  completedDurationsMs: readonly number[];
  inFlightRuns: readonly InFlightRunForEta[];
  queuedRuns: readonly QueuedRunForEta[];
}

function medianDurationMs(samples: readonly number[]): number | null {
  const valid = samples.filter((value) => Number.isFinite(value) && value > 0);
  if (valid.length < CLOUD_QUEUE_ETA_MIN_SAMPLES) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1
    ? Math.round(sorted[mid])
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return median > 0 ? median : null;
}

/**
 * 推导账户下每条排队 run 的预计开始时刻（epoch ms）。
 * 无法推出时对应 runId 不在返回的 Map 里（调用方必须省略该字段，不得填 null 或默认值）。
 */
export function estimateCloudQueueStarts(input: EstimateCloudQueueStartsInput): Map<string, number> {
  const estimates = new Map<string, number>();
  if (input.queuedRuns.length === 0 || input.maxInFlight <= 0 || !Number.isFinite(input.now)) {
    return estimates;
  }

  const medianMs = medianDurationMs(input.completedDurationsMs);
  if (medianMs === null) return estimates;

  const active: Array<{ sessionId: string; endsAt: number }> = [];
  for (const run of input.inFlightRuns) {
    if (run.state !== 'running') return estimates;
    if (run.firstRunningAt === null || !Number.isFinite(run.firstRunningAt)) return estimates;
    const endsAt = Math.round(run.firstRunningAt + medianMs);
    if (endsAt <= input.now) return estimates;
    active.push({ sessionId: run.sessionId, endsAt });
  }

  const remaining = [...input.queuedRuns];
  let currentTime = input.now;

  while (remaining.length > 0) {
    for (let i = active.length - 1; i >= 0; i--) {
      if (active[i].endsAt <= currentTime) {
        active.splice(i, 1);
      }
    }

    while (active.length < input.maxInFlight && remaining.length > 0) {
      const activeSessions = new Set(active.map((entry) => entry.sessionId));
      const earlierQueuedSessions = new Set<string>();
      let pickedIndex = -1;
      for (let i = 0; i < remaining.length; i++) {
        const candidate = remaining[i];
        if (
          candidate.promotable !== false
          && !activeSessions.has(candidate.sessionId)
          && !earlierQueuedSessions.has(candidate.sessionId)
        ) {
          pickedIndex = i;
          break;
        }
        earlierQueuedSessions.add(candidate.sessionId);
      }
      if (pickedIndex === -1) break;
      const [picked] = remaining.splice(pickedIndex, 1);
      if (currentTime > input.now) {
        estimates.set(picked.runId, currentTime);
      }
      active.push({ sessionId: picked.sessionId, endsAt: currentTime + medianMs });
    }

    if (remaining.length === 0 || active.length === 0) break;

    let nextEnd = Number.POSITIVE_INFINITY;
    for (const run of active) {
      if (run.endsAt < nextEnd) nextEnd = run.endsAt;
    }
    if (!Number.isFinite(nextEnd) || nextEnd <= currentTime) break;
    currentTime = nextEnd;
  }

  return estimates;
}
