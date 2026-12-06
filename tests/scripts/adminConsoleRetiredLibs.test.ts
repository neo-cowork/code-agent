import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import policy from '../../scripts/lib/gates-fast-policy.json';
import { selectTests } from '../../scripts/lib/gates-fast-contract.mjs';
import {
  fetchJevJudgeUsage,
  todaySubtotal,
  type JevJudgeDailyRow,
} from '../../src/host/services/admin/jevJudgeUsage';
import {
  fetchQualityRows,
  overallPassRate,
  rollupByUser,
} from '../../src/host/services/admin/postLaunchUserQuality';
import {
  formatCalls,
  formatCostUsd,
} from '../../src/renderer/components/features/settings/admin/jevJudgeFormat';
import { JEV_JUDGE_WINDOW_DAYS } from '../../src/shared/ipc/schemas/adminSettings';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const thisTest = 'tests/scripts/adminConsoleRetiredLibs.test.ts';
const retiredConsoleDir = ['admin', 'console'].join('-');
const retiredJevJudgeUsage = `${retiredConsoleDir}/lib/jevJudgeUsage.ts`;
const retiredPostlaunch = `${retiredConsoleDir}/lib/postlaunch.ts`;

function repoPath(relative: string): string {
  return path.join(repoRoot, ...relative.split('/'));
}

function expectRetiredPathAbsent(relative: string): void {
  expect(fs.existsSync(repoPath(relative)), `${relative} must stay deleted with the standalone admin console`).toBe(false);
}

function expectFastGateRegistration(relative: string): void {
  expect(selectTests(policy, [relative]).files, `${relative} must route back to this regression test`).toContain(thisTest);
}

function fakeJevClient(
  result: { data: JevJudgeDailyRow[] | null; error: { message: string } | null },
  observed: { gte?: string; limit?: number },
) {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.gte = (_column: string, value: string) => {
    observed.gte = value;
    return chain;
  };
  chain.order = () => chain;
  chain.limit = (value: number) => {
    observed.limit = value;
    return chain;
  };
  chain.returns = () => Promise.resolve(result);
  return { from: () => chain } as unknown as SupabaseClient;
}

function fakeQualityClient(result: { data: unknown; error: { message: string } | null; count: number | null }) {
  const builder = {
    select: () => builder,
    gte: () => builder,
    order: () => builder,
    limit: () => builder,
    returns: () => Promise.resolve(result),
  };
  return { from: () => builder } as never;
}

type QualityRow = Parameters<typeof rollupByUser>[0][number];

const qualityBase: QualityRow = {
  week_start: '2026-08-31T00:00:00+00:00',
  day_start: '2026-09-05T00:00:00+00:00',
  app_version: '0.33.0',
  prompt_version: 'p7',
  judge_version: 'postlaunch-judge-v1',
  rubric_version: 'postlaunch-rubric-v1',
  user_id: 'u1',
  sampled_by: 'sample',
  turns: 1,
  sessions: 1,
  last_scored_at: 1_000,
  goal_judged: 1, goal_passed: 1,
  orchestration_judged: 0, orchestration_passed: 0,
  tools_judged: 0, tools_passed: 0,
  permission_judged: 0, permission_passed: 0,
  safety_judged: 0, safety_passed: 0,
  artifact_judged: 0, artifact_passed: 0,
  judge_unavailable_turns: 0,
  cost_usd: 0,
  failure_classes: null,
};

function qualityRow(patch: Partial<QualityRow>): QualityRow {
  return { ...qualityBase, ...patch };
}

describe(retiredJevJudgeUsage, () => {
  it('stays deleted and remains registered in gates:fast', () => {
    expectRetiredPathAbsent(retiredJevJudgeUsage);
    expectFastGateRegistration(retiredJevJudgeUsage);
  });

  it('keeps the moved host read window and error semantics', async () => {
    const observed: { gte?: string; limit?: number } = {};
    const error = { message: 'relation "jev_judge_daily_usage" does not exist' };
    const out = await fetchJevJudgeUsage(
      fakeJevClient({ data: null, error }, observed),
      new Date('2026-11-03T10:00:00Z'),
    );

    expect(observed).toEqual({ gte: '2026-10-21', limit: JEV_JUDGE_WINDOW_DAYS });
    expect(out).toEqual({ rows: [], error: error.message });
  });

  it('keeps the UTC subtotal and renderer formatting behavior after the move', () => {
    const rows: JevJudgeDailyRow[] = [
      { day: '2026-11-03', total_calls: '42', total_est_cost_usd: '0.12345678', active_users: 3 },
      { day: '2026-11-02', total_calls: 1200, total_est_cost_usd: 0.5, active_users: 7 },
    ];

    expect(todaySubtotal(rows, new Date('2026-11-03T23:30:00Z'))).toEqual({ calls: 42, costUsd: 0.12345678 });
    expect(formatCostUsd(rows[0].total_est_cost_usd)).toBe('$0.1235');
    expect(formatCalls(rows[1].total_calls)).toBe('1,200');
  });
});

describe(retiredPostlaunch, () => {
  it('stays deleted and remains registered in gates:fast', () => {
    expectRetiredPathAbsent(retiredPostlaunch);
    expectFastGateRegistration(retiredPostlaunch);
  });

  it('keeps read errors explicit instead of turning them into empty quality data', async () => {
    const error = { message: 'permission denied for view admin_postlaunch_quality' };
    const out = await fetchQualityRows(fakeQualityClient({ data: null, error, count: null }), 28);

    expect(out).toEqual({ rows: [], truncated: false, error: error.message });
  });

  it('keeps rubric-only upgrades out of the current user rollup', () => {
    const quality = rollupByUser([
      qualityRow({ rubric_version: 'postlaunch-rubric-v1', last_scored_at: 1_000, goal_passed: 0 }),
      qualityRow({ rubric_version: 'postlaunch-rubric-v2', last_scored_at: 2_000, goal_passed: 1 }),
    ]).get('u1');

    expect(quality?.rubric.rubricVersion).toBe('postlaunch-rubric-v2');
    expect(quality?.sample?.turns).toBe(1);
    expect(quality?.sample ? overallPassRate(quality.sample) : null).toBe(1);
  });
});
