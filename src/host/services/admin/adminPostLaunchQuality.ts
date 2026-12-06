import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ADMIN_QUALITY_DIMENSIONS,
  ADMIN_QUALITY_WINDOW_DAYS,
  type AdminPostLaunchQualityData,
} from '../../../shared/ipc/schemas/adminTelemetry';

type QualityBucket = AdminPostLaunchQualityData['buckets'][number];
type Dimension = (typeof ADMIN_QUALITY_DIMENSIONS)[number];
type QualityRow = {
  week_start: string;
  app_version: string | null;
  prompt_version: string | null;
  judge_version: string;
  rubric_version: string;
  sampled_by: QualityBucket['sampledBy'];
} & Record<`${Dimension}_${'judged' | 'passed'}`, number>;

const QUALITY_READ_LIMIT = 2000;
const QUALITY_COLUMNS = [
  'week_start', 'app_version', 'prompt_version', 'judge_version', 'rubric_version', 'sampled_by',
  ...ADMIN_QUALITY_DIMENSIONS.flatMap((dim) => [`${dim}_judged`, `${dim}_passed`]),
].join(',');

function passRate({ passed, judged }: { passed: number; judged: number }): number | null {
  return judged > 0 ? passed / judged : null;
}

function rollupByWeek(rows: QualityRow[]): QualityBucket[] {
  const buckets = new Map<string, QualityBucket>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.week_start, row.app_version, row.prompt_version, row.judge_version, row.rubric_version, row.sampled_by,
    ]);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        weekStart: row.week_start,
        appVersion: row.app_version,
        promptVersion: row.prompt_version,
        judgeVersion: row.judge_version,
        rubricVersion: row.rubric_version,
        sampledBy: row.sampled_by,
        dims: {
          goal: { judged: 0, passed: 0, rate: null },
          orchestration: { judged: 0, passed: 0, rate: null },
          tools: { judged: 0, passed: 0, rate: null },
          permission: { judged: 0, passed: 0, rate: null },
          safety: { judged: 0, passed: 0, rate: null },
          artifact: { judged: 0, passed: 0, rate: null },
        },
      };
      buckets.set(key, bucket);
    }
    for (const dimension of ADMIN_QUALITY_DIMENSIONS) {
      bucket.dims[dimension].judged += row[`${dimension}_judged`];
      bucket.dims[dimension].passed += row[`${dimension}_passed`];
    }
  }

  const result = [...buckets.values()];
  for (const bucket of result) {
    for (const tally of Object.values(bucket.dims)) tally.rate = passRate(tally);
  }
  return result.sort((a, b) =>
    b.weekStart.localeCompare(a.weekStart)
    || (a.appVersion ?? '').localeCompare(b.appVersion ?? '')
    || a.sampledBy.localeCompare(b.sampledBy)
    || a.key.localeCompare(b.key),
  );
}

export async function getSettingsPostLaunchQuality(client: SupabaseClient): Promise<AdminPostLaunchQualityData> {
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - ADMIN_QUALITY_WINDOW_DAYS);
  const { data, count, error } = await client.from('admin_postlaunch_quality')
    .select(QUALITY_COLUMNS, { count: 'exact' })
    .gte('day_start', since.toISOString())
    .order('day_start', { ascending: false })
    .order('app_version').order('prompt_version').order('judge_version')
    .order('rubric_version').order('sampled_by').order('user_id')
    .limit(QUALITY_READ_LIMIT).returns<QualityRow[]>();
  if (error || count === null) throw new Error('ADMIN_SETTINGS_POST_LAUNCH_QUALITY_FAILED');
  return { buckets: rollupByWeek(data), partial: count > data.length };
}
