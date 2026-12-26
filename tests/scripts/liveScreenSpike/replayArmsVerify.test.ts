import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { plan } from '../../../scripts/live-screen-spike/plan';

type ReplayManifest = {
  format: { sampleRate: number; channels: number; encoding: string };
  sets: Record<string, { count: number; floor: string }>;
  rows: {
    sessionId: string;
    set: 'interrupt' | 'backchannel' | 'bystander';
    provenance: string;
    text: string;
    pcm: string;
    sha256: string;
    byteLength: number;
    durationMs: number;
    playedMs: number;
  }[];
};

const REAL_MANIFEST_PATH = resolve('tests/eval/voice/fixtures/audio/turnTakingReplay.json');
const REAL_AUDIO_DIR = dirname(REAL_MANIFEST_PATH);
const realManifest = JSON.parse(readFileSync(REAL_MANIFEST_PATH, 'utf8')) as ReplayManifest;

const parent = process.env.SPIKE_TEST_OUT ?? tmpdir();
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(join(parent, 'replay-arms-verify-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function runCli(script: string, args: string[], env?: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const [code] = await once(child, 'exit') as [number | null];
  return { code, stdout, stderr };
}

function buildMiniManifest(dir: string) {
  mkdirSync(dir, { recursive: true });
  const pickShortest = (setName: 'interrupt' | 'backchannel' | 'bystander') =>
    [...realManifest.rows]
      .filter(r => r.set === setName)
      .sort((a, b) => a.byteLength - b.byteLength)[0];

  const chosen = [
    { row: pickShortest('interrupt'), playedMs: 80 },
    { row: pickShortest('backchannel'), playedMs: 110 },
    { row: pickShortest('bystander'), playedMs: 95 },
  ];

  const rows = chosen.map(({ row, playedMs }) => {
    const dest = join(dir, row.pcm);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(REAL_AUDIO_DIR, row.pcm), dest);
    return { ...row, playedMs };
  });

  const manifest: ReplayManifest = {
    format: realManifest.format,
    sets: {
      interrupt: { count: 1, floor: 'interruptAcceptRate' },
      backchannel: { count: 1, floor: 'backchannelResumeRate' },
      bystander: { count: 1, floor: 'bystanderHoldRate' },
    },
    rows,
  };
  const file = join(dir, 'miniReplay.json');
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  return { file, manifest };
}

describe('live-screen-spike 92-row turn-taking replay arms verify', () => {
  it('plans all 184 two-ear cells (60/26/6 sets) from the real 92-row turnTakingReplay.json manifest', () => {
    const cells = plan({ 'audio-replay': REAL_MANIFEST_PATH });
    expect(cells).toHaveLength(184);

    const setCounts = { interrupt: 0, backchannel: 0, bystander: 0 };
    for (let i = 0; i < realManifest.rows.length; i++) {
      const row = realManifest.rows[i];
      setCounts[row.set] += 1;
      const qwenCell = cells[i * 2];
      const seedCell = cells[i * 2 + 1];
      expect(qwenCell.ear).toBe('qwen');
      expect(seedCell.ear).toBe('seed');
      expect(qwenCell.video).toBe(false);
      expect(seedCell.video).toBe(false);
      expect(qwenCell.playedMs).toBe(row.playedMs);
      expect(seedCell.playedMs).toBe(row.playedMs);
      expect(qwenCell.audio(root).byteLength).toBe(row.byteLength);
      expect(seedCell.audio(root).byteLength).toBe(row.byteLength);
    }
    expect(setCounts).toEqual({ interrupt: 60, backchannel: 26, bystander: 6 });
  });

  it('rejects rows manifests with unknown set names, mismatched set counts, or tampered PCM', () => {
    const fixtureDir = join(root, 'invalid-manifests');
    const { manifest } = buildMiniManifest(fixtureDir);

    const writeVariant = (name: string, data: unknown) => {
      const p = join(fixtureDir, name);
      writeFileSync(p, JSON.stringify(data));
      return p;
    };

    const badSetKey = writeVariant('bad-set.json', {
      ...manifest,
      rows: [{ ...manifest.rows[0], set: 'unlisted' }, ...manifest.rows.slice(1)],
    });
    expect(() => plan({ 'audio-replay': badSetKey })).toThrow('invalid manifest');

    const badSetCount = writeVariant('bad-count.json', {
      ...manifest,
      sets: { ...manifest.sets, interrupt: { count: 2, floor: 'interruptAcceptRate' } },
    });
    expect(() => plan({ 'audio-replay': badSetCount })).toThrow('invalid manifest');

    const missingSets = writeVariant('no-sets.json', {
      format: manifest.format,
      rows: manifest.rows,
    });
    expect(() => plan({ 'audio-replay': missingSets })).toThrow('invalid manifest');

    const bothShapes = writeVariant('both-shapes.json', {
      ...manifest,
      interrupts: manifest.rows,
    });
    expect(() => plan({ 'audio-replay': bothShapes })).toThrow('invalid manifest');

    const tamperedSha = writeVariant('bad-sha.json', {
      ...manifest,
      rows: [{ ...manifest.rows[0], sha256: '0'.repeat(64) }, ...manifest.rows.slice(1)],
    });
    expect(() => plan({ 'audio-replay': tamperedSha })).toThrow('invalid PCM');
  });

  it('replays 3 rows end-to-end against standin.ts, passes replayCheck.ts, and fails on SHA, timing, byteLength, and missing-receipt mutations', async () => {
    const e2eDir = join(root, 'e2e');
    const { file: manifestFile, manifest } = buildMiniManifest(join(e2eDir, 'fixture'));
    const receiptsFile = join(e2eDir, 'receipts.jsonl');
    const runOut = join(e2eDir, 'run');

    const standin = spawn(process.execPath, [
      '--import', 'tsx', 'scripts/live-screen-spike/standin.ts',
      '--port', '0',
      '--receipts', receiptsFile,
      '--manifest', manifestFile,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    try {
      const port = await new Promise<number>((ok, fail) => {
        let outBuf = '';
        let errBuf = '';
        standin.stdout.on('data', chunk => {
          outBuf += chunk.toString();
          const match = /standin listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(outBuf);
          if (match) ok(Number(match[1]));
        });
        standin.stderr.on('data', chunk => { errBuf += chunk.toString(); });
        standin.once('exit', code => fail(new Error(`standin exited early (${code}): ${errBuf}`)));
      });

      const replayRun = await runCli('scripts/live-screen-spike/index.ts', [
        '--offline',
        '--init-ledger',
        '--cap-cny', '0',
        '--out', runOut,
        '--audio-replay', manifestFile,
        '--qwen-url', `ws://127.0.0.1:${port}/qwen`,
        '--seed-url', `ws://127.0.0.1:${port}/seed`,
      ], {
        DASHSCOPE_API_KEY: 'offline-dummy',
        VOLC_SPEECH_API_KEY: 'offline-dummy',
      });
      expect(replayRun.code, replayRun.stderr).toBe(0);
      expect(replayRun.stdout).toContain('100.0% | 0.000000');
      expect(replayRun.stdout).toContain('{"key":"seed interrupt","good":1,"valid":1,"total":1,"stopped":1,"replied":1');
      expect(replayRun.stdout).toContain('ledger {"aliyun":0,"volc":0,"combined":0}');
      const ledgerLines = readFileSync(join(runOut, 'ledger.jsonl'), 'utf8').trim().split('\n');
      expect(ledgerLines[0]).toBe('{"version":1,"offline":true}');
    } finally {
      if (standin.exitCode === null) {
        const exited = once(standin, 'exit');
        standin.kill('SIGTERM');
        await exited;
      }
    }

    const greenCheck = await runCli('scripts/live-screen-spike/replayCheck.ts', [
      '--manifest', manifestFile,
      '--receipts', receiptsFile,
    ]);
    expect(greenCheck.code, greenCheck.stderr).toBe(0);
    const outLines = greenCheck.stdout.trim().split('\n');
    expect(outLines).toHaveLength(1 + 3 + 3);
    for (const row of manifest.rows) {
      expect(greenCheck.stdout).toContain(`${row.sessionId} | ${row.sha256} | ${row.sha256}`);
    }
    expect(outLines.slice(-3)).toEqual([
      'interrupt 1/1',
      'backchannel 1/1',
      'bystander 1/1',
    ]);

    const originalReceipts = readFileSync(receiptsFile, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as {
        ear: 'qwen' | 'seed';
        receivedSha256: string;
        byteLength: number;
        readySentAt: number;
        firstAudioAt: number;
        lastAudioAt: number;
      });
    expect(originalReceipts).toHaveLength(6);

    // Mutation (a): alter one seed arm's receivedSha256
    const shaMutatedFile = join(e2eDir, 'receipts-bad-sha.jsonl');
    const shaMutated = originalReceipts.map(r => ({ ...r }));
    const seedIdx = shaMutated.findIndex(r => r.ear === 'seed');
    const affectedSeedRow = manifest.rows.find(r => r.sha256 === shaMutated[seedIdx].receivedSha256)!;
    shaMutated[seedIdx].receivedSha256 = 'f'.repeat(64);
    writeFileSync(shaMutatedFile, shaMutated.map(r => JSON.stringify(r)).join('\n') + '\n');
    const shaCheck = await runCli('scripts/live-screen-spike/replayCheck.ts', [
      '--manifest', manifestFile,
      '--receipts', shaMutatedFile,
    ]);
    expect(shaCheck.code).toBe(1);
    expect(shaCheck.stderr).toContain(affectedSeedRow.sessionId);
    expect(shaCheck.stderr).toContain('arm seed');

    // Mutation (b): shift one qwen arm's firstAudioAt past --max-start-skew-ms (default 100ms)
    const skewMutatedFile = join(e2eDir, 'receipts-bad-skew.jsonl');
    const skewMutated = originalReceipts.map(r => ({ ...r }));
    const qwenIdx = skewMutated.findIndex(r => r.ear === 'qwen');
    const affectedQwenRow = manifest.rows.find(r => r.sha256 === skewMutated[qwenIdx].receivedSha256)!;
    skewMutated[qwenIdx].firstAudioAt += 500;
    writeFileSync(skewMutatedFile, skewMutated.map(r => JSON.stringify(r)).join('\n') + '\n');
    const skewCheck = await runCli('scripts/live-screen-spike/replayCheck.ts', [
      '--manifest', manifestFile,
      '--receipts', skewMutatedFile,
    ]);
    expect(skewCheck.code).toBe(1);
    expect(skewCheck.stderr).toContain(affectedQwenRow.sessionId);
    expect(skewCheck.stderr).toContain('arm qwen');

    // Mutation (c): remove one receipt line
    const missingMutatedFile = join(e2eDir, 'receipts-missing.jsonl');
    const removed = originalReceipts[0];
    const affectedMissingRow = manifest.rows.find(r => r.sha256 === removed.receivedSha256)!;
    writeFileSync(missingMutatedFile, originalReceipts.slice(1).map(r => JSON.stringify(r)).join('\n') + '\n');
    const missingCheck = await runCli('scripts/live-screen-spike/replayCheck.ts', [
      '--manifest', manifestFile,
      '--receipts', missingMutatedFile,
    ]);
    expect(missingCheck.code).toBe(1);
    expect(missingCheck.stderr).toContain(affectedMissingRow.sessionId);
    expect(missingCheck.stderr).toContain(`arm ${removed.ear}`);

    // Mutation (d): alter one arm's byteLength while keeping SHA matched
    const bytesMutatedFile = join(e2eDir, 'receipts-bad-bytes.jsonl');
    const bytesMutated = originalReceipts.map(r => ({ ...r }));
    bytesMutated[0].byteLength += 2;
    writeFileSync(bytesMutatedFile, bytesMutated.map(r => JSON.stringify(r)).join('\n') + '\n');
    const bytesCheck = await runCli('scripts/live-screen-spike/replayCheck.ts', [
      '--manifest', manifestFile,
      '--receipts', bytesMutatedFile,
    ]);
    expect(bytesCheck.code).toBe(1);
    expect(bytesCheck.stderr).toContain(affectedMissingRow.sessionId);
    expect(bytesCheck.stderr).toContain(`arm ${bytesMutated[0].ear}`);
  }, 90000);
});
