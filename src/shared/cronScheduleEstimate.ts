import type { CreateCronJobDefinition, CronJobDefinition, CronJobExecution } from './contract/cron';
import { HIGH_FREQUENCY_RUNS_PER_DAY_THRESHOLD } from './constants/cronSchedule';
import { cronScheduleIntervalRangeSeconds, everyScheduleIntervalSeconds } from './cronScheduleInterval';

const HOURS_PER_DAY = 24;
const SECONDS_PER_DAY = HOURS_PER_DAY * 60 * 60;

// Failed/cancelled runs still persist the meter's final cost, so they count as samples.
// An interrupted run's process died midway, so its partial cost would pull the per-run median down;
// the daily subtotal still counts it because that money was already spent.
const SETTLED_STATUSES: ReadonlySet<CronJobExecution['status']> = new Set(['completed', 'incomplete', 'failed', 'cancelled']);

type ScheduleRunCost =
  | { kind: 'none' | 'unknown' | 'flat-fee' }
  | { kind: 'usd'; perRunUsd: number; perDayUsd: number };

function estimateCost(executions: readonly CronJobExecution[], runsPerDay: number): ScheduleRunCost {
  const completedLocalModelRuns = executions.filter(
    (run) => SETTLED_STATUSES.has(run.status) && run.runsOn !== 'cloud' && run.sessionId,
  );
  const costs = completedLocalModelRuns
    .flatMap(({ cost }) => cost !== undefined && Number.isFinite(cost) && cost > 0 ? [cost] : [])
    .sort((a, b) => a - b);
  if (!costs.length) {
    return completedLocalModelRuns.some((run) => run.flatFee) ? { kind: 'flat-fee' } : { kind: 'unknown' };
  }
  const middle = Math.floor(costs.length / 2);
  const perRunUsd = costs.length % 2 === 0
    ? (costs[middle - 1] + costs[middle]) / 2
    : costs[middle];
  return { kind: 'usd', perRunUsd, perDayUsd: perRunUsd * runsPerDay };
}

// Croner enumerates runs in real time, so in a daylight-saving zone the gaps around a clock change
// differ by an hour. The estimate describes the wall-clock pattern the user chose, so it measures the
// gaps on a calendar without daylight saving.
function wallClockIntervalRangeSeconds(
  schedule: CronJobDefinition['schedule'],
): ReturnType<typeof cronScheduleIntervalRangeSeconds> {
  if (schedule.type !== 'cron') return undefined;
  // The UTC override would hide an invalid time zone, so let croner reject the real one first.
  cronScheduleIntervalRangeSeconds(schedule);
  return cronScheduleIntervalRangeSeconds({ ...schedule, timezone: 'UTC' });
}

export function estimateScheduleRuns(
  schedule: CronJobDefinition['schedule'],
  runsOn: CreateCronJobDefinition['runsOn'],
  actionType: CronJobDefinition['action']['type'],
  executions: readonly CronJobExecution[],
): { runsPerDay: number; exact: boolean; highlight: boolean; cost: ScheduleRunCost } | undefined {
  if (schedule.type !== 'every' && schedule.type !== 'cron') return undefined;

  let range: ReturnType<typeof cronScheduleIntervalRangeSeconds>;
  try {
    range = wallClockIntervalRangeSeconds(schedule);
  } catch {
    // Invalid drafts can reach the preview before save-time validation.
    return undefined;
  }
  const seconds = range?.min ?? everyScheduleIntervalSeconds(schedule);
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;

  const exact = schedule.type === 'every' || (range !== undefined && range.min === range.max);
  const dailyRate = SECONDS_PER_DAY / seconds;
  const runsPerDay = dailyRate < 1 ? dailyRate : Math.round(dailyRate);
  const local = runsOn !== 'cloud';
  return {
    runsPerDay,
    exact,
    highlight: local && runsPerDay > HIGH_FREQUENCY_RUNS_PER_DAY_THRESHOLD,
    cost: local && (actionType === 'agent' || actionType === 'role-wake')
      ? estimateCost(executions, runsPerDay)
      : { kind: 'none' },
  };
}
