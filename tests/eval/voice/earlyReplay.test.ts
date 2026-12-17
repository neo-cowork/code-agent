import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'early-replay-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function cli(...args: string[]) {
  return spawnSync(process.execPath, [
    '--import', 'tsx', 'scripts/acceptance/voice-early-replay.ts', '--out', join(root, 'batch'), ...args,
  ], { encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH } });
}

function usage(n: number) {
  return { inputAudioTokens: 0, inputTextTokens: 0, inputTokens: 0, outputAudioTokens: 0,
    outputTextTokens: n, outputTokens: n, totalTokens: n };
}

const order = [
  { arm: 'off', clipId: 'early-app' },
  { arm: 'on', clipId: 'early-app' },
  { arm: 'off', clipId: 'early-page' },
];

function offline(second: unknown) {
  const input = join(root, 'usage.json');
  const results = [usage(500000), second, usage(5000)];
  writeFileSync(input, JSON.stringify(order.map((call, i) => ({ ...call, usage: results[i] }))));
  const result = cli('--offline-usage', input);
  const report = readFileSync(join(root, 'batch/report.txt'), 'utf8');
  expect(result.stdout).toBe(report);
  const receipts = readFileSync(join(root, 'batch/dials.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  return { report, receipts, status: result.status };
}

it('settles both arms in order and refuses report reuse', () => {
  const { report, receipts, status } = offline(usage(450000));
  expect(status).toBe(0);
  expect(receipts).toEqual(order);
  expect(report).toMatch(/3 planned calls.*cap CNY 20.*source https:.*Forecast .*per call .*batch.*Call 1 .*cumulative CNY 10.00.*cumulative CNY 19.00.*cumulative CNY 19.10/s);
  const retry = cli('--offline-usage', join(root, 'usage.json'));
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain('already exists');
  expect(readFileSync(join(root, 'batch/report.txt'), 'utf8')).toBe(report);
});

it.each([[500000, 20], [550000, 21]])('prevents the third dial receipt with %i tokens', (n, total) => {
  const { report, receipts, status } = offline(usage(n));
  expect(receipts).toEqual(order.slice(0, 2));
  expect(status).toBe(0);
  expect(report.match(/Budget stop/g)).toHaveLength(1);
  expect(report).toContain(`cap CNY 20 | total CNY ${total}.00 | skipped 1 (off early-page.pcm)`);
});

it.each([undefined, usage(-1), { ...usage(10), totalTokens: 11 }])('halts on bad usage %#', second => {
  const { report, receipts, status } = offline(second);
  expect(status).toBe(1);
  expect(receipts).toEqual(order.slice(0, 2));
  expect(report).toContain('settled so far CNY 10.00 | skipped 1');
});

// File-only stand-in for Mini. No instance, secrets, network or audio.
it.each(['8', '8b'])('honors the single-clip protocol and exact decimal estimates in round %s', round => {
  const adapter = join(root, 'local.mjs');
  const off = join(root, 'off');
  const on = join(root, 'on');
  mkdirSync(off);
  mkdirSync(on);
  writeFileSync(adapter, `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { basename, join } from 'node:path';
    const [inst, arm, clip, ...rest] = process.argv.slice(2);
    if (rest.length || basename(inst) !== arm) process.exit(1);
    const dir = join(inst, '..', process.env.CALLS_DIR);
    const report = readFileSync(join(dir, '..', 'report.txt'), 'utf8');
    const i = (report.match(/^Call /gm) ?? []).length;
    const [expectedArm, file] = report.split('Order | ')[1].split('\\n')[0].split(', ')[i].split(' ');
    if (expectedArm !== arm || file !== clip + '.pcm') process.exit(1);
    const name = clip + '.' + arm;
    const cny = ['19.99999999', '0.000000009', '0.000000001'][i];
    writeFileSync(join(dir, name + '.summary.json'), JSON.stringify({name, cny}));
  `);
  const result = cli('--live', '--round', round, '--adapter', adapter, '--off', off, '--on', on);
  expect(result.stdout).toContain('total CNY 20.00 | skipped 5');
  expect(result.status).toBe(0);
  const arms = round === '8' ? ['off', 'on'] : ['on', 'off'];
  const expected = ['early-app', 'early-page', 'early-app-correction', 'early-page-correction']
    .flatMap((id, i) => [arms[i % 2], arms[1 - i % 2]].map(arm => arm + ' ' + id + '.pcm'));
  expect(result.stdout).toContain('Order | ' + expected.join(', '));
});

it.each([
  ['missing', 'Missing call result'],
  ['stale', 'Stale or invalid'],
  ['failed', 'Call failed'],
  ['unpriced', 'invalid CNY charge'],
  ['negative', 'invalid CNY charge'],
  ['foreign', 'Expected a CNY'],
  ['mismatch', 'does not match'],
])('rejects a %s local summary before another call', (fault, reason) => {
  const adapter = join(root, 'fault.mjs');
  const off = join(root, 'off');
  const on = join(root, 'on');
  mkdirSync(off);
  mkdirSync(on);
  writeFileSync(adapter, `
    import { appendFileSync, utimesSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const [inst, arm, clip] = process.argv.slice(2);
    const dir = join(inst, '..', process.env.CALLS_DIR);
    appendFileSync(join(dir, 'started'), arm + ' ' + clip + '\\n');
    const fault = ${JSON.stringify(fault)};
    const name = clip + '.' + arm;
    const file = join(dir, name + '.summary.json');
    if (fault !== 'missing') writeFileSync(file, JSON.stringify({
      name: fault === 'mismatch' ? 'other' : name,
      err: fault === 'failed' ? 'private detail' : undefined,
      currency: fault === 'foreign' ? 'USD' : undefined,
      cny: fault === 'unpriced' ? undefined : fault === 'negative' ? '-1' : '0.10',
    }));
    if (fault === 'stale') utimesSync(file, 1, 1);
  `);
  const result = cli('--live', '--round', '8', '--adapter', adapter, '--off', off, '--on', on);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain(reason);
  expect(result.stdout + result.stderr).not.toContain('private detail');
  expect(readFileSync(join(root, 'batch/calls/started'), 'utf8')).toBe('off early-app\n');
});
