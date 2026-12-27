import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error JS command line tool
import { compareCard, smoke, whisper } from '../../scripts/deploy/release-business-smoke.mjs';

const today = '2026-12-27';
const card = `97 text 管理员
203 heading 云端评估用量
205 text 今天调用（UTC）
206 text 0
207 text 今天预估费用
208 text $0.0000
209 text 近 14 天每日用量（UTC）
220 row 2026-12-26 7 $0.0370 0
230 heading 用户用量`;
const rows = [['2026-12-26', '7', '0.037']];
describe('production usage readback', () => {
  it('distinguishes daily rows, zero today and empty', () => {
    compareCard(card, rows, today);
    compareCard(card.replace('12-26', '12-14'), [['2026-12-14','7','0.037']], today);
    compareCard('97 text 管理员\n203 heading 云端评估用量\n204 text 近 14 天没有云端评估调用。', [], today);
  });
  it('ignores table headers without overlooking a malformed daily row', () => {
    const headed = card.replace('220 row', '212 row 日期 调用次数 预估费用 活跃用户\n220 row');
    compareCard(headed, rows, today);
    compareCard(headed.replace('212 row 日期 调用次数 预估费用 活跃用户','212 row'), rows, today);
    expect(() => compareCard(headed.replace('220 row', '220 row 2026-12-25 invalid\n221 row'), rows, today))
      .toThrow('row_format');
  });
  it('fails mismatched amounts, stale dates, missing data and errors', () => {
    for (const wrong of ['0.0360','0.0371']) {
      expect(() => compareCard(card.replace('0.0370', wrong), rows, today)).toThrow();
    }
    expect(() => compareCard(card.replace('12-26','12-13'), [['2026-12-13','7','0.037']], today)).toThrow();
    expect(() => compareCard(card, rows, rows[0][0])).toThrow();
    expect(() => compareCard(card.replace('row ', 'row text '), rows, today)).toThrow('row_format');
    expect(() => compareCard(card, [], today)).toThrow();
    expect(() => compareCard(card + '重试', rows, today)).not.toThrow(); // other sections ignored
    expect(() => compareCard(card.replace('今天调用','重试'), rows, today)).toThrow();
  });
  it('does not expose errors or pretend missing access is a pass', async () => {
    const result = await smoke('1.2.3', 'usage', undefined, () => { throw Error('private details'); });
    expect(result.status).toBe('BLOCKED');
    expect(JSON.stringify(result)).not.toContain('private details');
  });
});

describe('post-publication boundary', () => {
  it('only runs the read-only download job for successful stable releases', () => {
    const wf = load(readFileSync('.github/workflows/business-smoke.yml', 'utf8')) as {
      on: unknown; permissions: unknown;
      jobs: { runtime: { if: string; steps: { run?: string; env?: Record<string, string> }[] } };
    };
    expect(wf.on).toEqual({ workflow_run: { workflows: ['Build and Release'], types: ['completed'] } });
    expect(wf.permissions).toEqual({ contents: 'read' });
    const job = wf.jobs.runtime;
    for (const guard of ["conclusion == 'success'", "event == 'push'", 'head_repository.full_name == github.repository',
      "startsWith(github.event.workflow_run.head_branch, 'v')", "!contains(github.event.workflow_run.head_branch, '-')"]) {
      expect(job.if).toContain(guard);
    }
    const step = job.steps.find(s => s.run?.includes('node scripts/deploy/release-business-smoke.mjs'));
    expect(step?.run).toContain(' assets |');
    expect(step?.env?.NEO_DEPLOY_SMOKE_RUN).toBe('${{ github.run_id }}');
  });
  it('rejects ordinary CI jobs before opening the network or the desktop', () => {
    for (const scope of ['assets', 'usage']) {
      const p = spawnSync(process.execPath, ['scripts/deploy/release-business-smoke.mjs', '1.2.3', scope], {
        env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request' }, encoding: 'utf8', timeout: 5000,
      });
      expect(p.status).toBe(1);
      expect(p.stderr).toContain('not_release_smoke');
    }
  });
});

describe('versioned distribution', () => {
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const root = 'https://agent-neo-releases.oss-cn-shanghai.aliyuncs.com/v1.2.3/runtime-assets/';
  const bytes = Buffer.from('example');
  function fixture(bad = '') {
    const platform = 'darwin-arm64';
    const asset = {id: 'whisper-cli', platform, archiveFile: root + 'whisper-cli-darwin-arm64-1.2.3.tar.gz',
      archiveBytes: bytes.length, archiveSha256: sha(bytes)};
    const manifest = Buffer.from(JSON.stringify({payload: {kind:'agent_neo_runtime_assets', platform,
      appVersion:'1.2.3', assets: bad === 'missing' ? [] : [asset]}}));
    const update = {success: true, latestVersion: bad === 'old' ? '1.2.2' : '1.2.3', runtimeAssets: {
      manifestUrl: root + 'runtime-assets-manifest-darwin-arm64.json', manifestSha256: sha(manifest)}};
    return vi.fn().mockResolvedValueOnce(Buffer.from(JSON.stringify(update)))
      .mockResolvedValueOnce(manifest).mockResolvedValueOnce(bad === 'broken' ? Buffer.from('changed') : bytes);
  }
  it('checks the actual download before native inspection', async () => {
    const inspect = vi.fn().mockReturnValue('team');
    expect((await whisper('1.2.3','arm64',fixture(),inspect)).sha256).toBe(sha(bytes));
    for (const bad of ['missing','old','broken']) await expect(whisper('1.2.3','arm64',fixture(bad),inspect)).rejects.toThrow();
    expect(inspect).toHaveBeenCalledTimes(1);
  });
  it('requires both signed artifacts, leaves the desktop checks pending and rejects prereleases', async () => {
    const result = await smoke('1.2.3','assets', () => ({team:'one'}));
    expect(result.status).toBe('PASS');
    expect(result.pending).toContain('jev-usage');
    expect((await smoke('1.2.3','assets', (_: string, team: string) => ({team}))).status).toBe('FAIL');
    await expect(smoke('1.2.3-beta','assets')).rejects.toThrow();
  });
});
