// See voice-early-replay.md for offline proof and authorized Mini replay.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { REALTIME_VOICE_PRICING_PER_1M } from '../../src/shared/constants/pricing';
import { QWEN_OMNI_REALTIME_MODEL as model } from '../../src/shared/constants/voice';
import { estimateRealtimeVoiceCost } from '../../src/shared/pricing/estimateRealtimeVoiceCost';
import manifest from '../../tests/eval/voice/fixtures/earlyFirstStep.json';

const rates = REALTIME_VOICE_PRICING_PER_1M[model];
const cap = 20n;
const scale = 10n ** 18n;
const forecast = {
  inputTextTokens: 8000, inputAudioTokens: 1000, outputTextTokens: 500, outputAudioTokens: 500,
  inputTokens: 9000, outputTokens: 1000, totalTokens: 10000,
};
const count = z.int().nonnegative();
const tokens = z.strictObject({
  inputTextTokens: count, inputAudioTokens: count, outputTextTokens: count, outputAudioTokens: count,
  inputTokens: count, outputTokens: count, totalTokens: count,
});
const row = z.strictObject({
  arm: z.enum(['off', 'on']), clipId: z.string(), usage: z.unknown().optional(),
});
type Call = z.infer<typeof row>;
class ReplayError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ReplayError(message);
}

function estimate(usage: unknown) {
  const parsed = tokens.safeParse(usage);
  check(parsed.success, 'Missing or invalid token counts.');
  const u = parsed.data;
  check(u.inputTokens === u.inputTextTokens + u.inputAudioTokens
    && u.outputTokens === u.outputTextTokens + u.outputAudioTokens
    && u.totalTokens === u.inputTokens + u.outputTokens, 'Token totals do not match.');
  const price = estimateRealtimeVoiceCost(model, u);
  check(price && price.currency === 'CNY' && Number.isFinite(price.amount) && price.amount >= 0,
    'No valid CNY estimate available.');
  // One tenth of a yuan per million tokens gives seven fractional places.
  return price.amount.toFixed(7);
}

// Keep decimal digits from Mini's displayed CNY string, including sub-cent charges.
function units(value: unknown): bigint {
  check(typeof value === 'string' && /^\d+(?:\.\d{1,18})?$/.test(value), 'Missing or invalid CNY charge.');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(18, '0'));
}

function money(value: bigint) {
  const fraction = String(value % scale).padStart(18, '0').replace(/0+$/, '').padEnd(2, '0');
  return `CNY ${value / scale}.${fraction}`;
}

function liveDial(adapter: string, instances: Record<Call['arm'], string>, dir: string, call: Call) {
  const inst = instances[call.arm];
  const name = `${call.clipId}.${call.arm}`;
  const file = join(dir, name + '.summary.json');
  check(!existsSync(file), 'A previous call result already exists.');
  const started = Date.now();
  // Mini joins CALLS_DIR to the parent of the instance, even for absolute paths.
  const result = spawnSync(process.execPath, ['--import', 'tsx', adapter, inst, call.arm, call.clipId], {
    env: { ...process.env, CALLS_DIR: relative(dirname(inst), dir) }, stdio: 'ignore',
  });
  check(result.status === 0, 'Call process failed.');
  check(existsSync(file), 'Missing call result.');
  const stat = lstatSync(file);
  check(stat.isFile() && stat.mtimeMs >= started, 'Stale or invalid call result.');
  const summary = JSON.parse(readFileSync(file, 'utf8'));
  check(summary?.name === name, 'Call result does not match the recording and arm.');
  check(summary.err == null, 'Call failed.');
  check(!('currency' in summary) || summary.currency === 'CNY', 'Expected a CNY charge.');
  return summary.cny;
}

function options() {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, 'offline-usage': { type: 'string' }, live: { type: 'boolean' },
    round: { type: 'string' }, adapter: { type: 'string' }, off: { type: 'string' }, on: { type: 'string' },
  } });
  return values;
}

function plan(out: string, values: ReturnType<typeof options>) {
  const { round, adapter, off, on, live } = values;
  const input = values['offline-usage'];
  if (input !== undefined) {
    check(!live && [round, adapter, off, on].every(v => v === undefined), 'Choose offline or live replay exclusively.');
    const rows = z.array(row).min(1).safeParse(JSON.parse(readFileSync(input, 'utf8')));
    check(rows.success, 'Expected an ordered list of recordings and arms.');
    const seen = new Set<string>();
    for (const call of rows.data) {
      const key = call.clipId + '.' + call.arm;
      check(manifest.clips.some(c => c.id === call.clipId) && !seen.has(key), 'Unknown recording or duplicate call.');
      seen.add(key);
    }
    return {
      mode: 'Offline', calls: rows.data,
      dial(call: Call) {
        appendFileSync(join(out, 'dials.jsonl'), JSON.stringify({ arm: call.arm, clipId: call.clipId }) + '\n');
        return estimate(call.usage);
      },
    };
  }
  check(live && adapter && off && on && (round === '8' || round === '8b'),
    'Supply offline usage or explicitly select a live round, adapter and both instances.');
  const instances = { off: realpathSync(off), on: realpathSync(on) };
  check(instances.off !== instances.on, 'Use distinct instances for the two arms.');
  const calls = manifest.clips.flatMap(({ id }, i) => {
    const arms: Call['arm'][] = (i % 2 === 0) === (round === '8') ? ['off', 'on'] : ['on', 'off'];
    return arms.map(arm => ({ arm, clipId: id }));
  });
  const dir = join(out, 'calls');
  mkdirSync(dir, { mode: 0o700 });
  return { mode: 'Live round ' + round, calls, dial: (call: Call) => liveDial(resolve(adapter), instances, dir, call) };
}

function run() {
  const values = options();
  check(values.out, 'Specify a new output directory.');
  const out = resolve(values.out);
  check(!existsSync(out), 'Output directory already exists. Choose a new location.');
  mkdirSync(out, { mode: 0o700 });
  const { mode, calls, dial } = plan(out, values);
  function report(line: string) {
    appendFileSync(join(out, 'report.txt'), line + '\n', { flush: true });
    console.log(line);
  }
  const perCall = units(estimate(forecast));
  report(`${mode} preflight | ${calls.length} planned calls | ${model} | cap CNY ${cap}`);
  report(`CNY per million tokens | input text ${rates.inputText}, audio ${rates.inputAudio} | output text ${rates.outputText}, audio ${rates.outputAudio} | source ${rates.source}`);
  report(`Assumed tokens per call | input text ${forecast.inputTextTokens}, audio ${forecast.inputAudioTokens} | output text ${forecast.outputTextTokens}, audio ${forecast.outputAudioTokens}`);
  report(`Forecast | ${money(perCall)} per call | ${money(perCall * BigInt(calls.length))} batch`);
  const labels = calls.map(c => `${c.arm} ${c.clipId}.pcm`);
  report('Order | ' + labels.join(', '));

  let total = 0n;
  for (const [i, call] of calls.entries()) {
    const remaining = labels.slice(i + 1);
    const skipped = `skipped ${remaining.length}` + (remaining.length ? ' (' + remaining.join(', ') + ')' : '');
    let charge: bigint;
    try {
      charge = units(dial(call));
    } catch (error) {
      const reason = error instanceof ReplayError ? error.message : 'Cannot read or record call result.';
      report(`Stopped at ${labels[i]} | ${reason} | settled so far ${money(total)} | ${skipped}`);
      process.exitCode = 1;
      return;
    }
    total += charge;
    report(`Call ${i + 1} | ${labels[i]} | estimated ${money(charge)} | cumulative ${money(total)}`);
    if (total >= cap * scale) {
      report(`Budget stop | cap CNY ${cap} | total ${money(total)} | ${skipped}`);
      return;
    }
  }
  report(`Completed | total ${money(total)} | skipped 0`);
}

try {
  run();
} catch (error) {
  console.error(error instanceof ReplayError ? error.message : 'Replay halted. Check options, input and output access.');
  process.exitCode = 1;
}
