import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { check, hash, loadBank, plan, workspace } from './bank.mjs';
import { configuration, ledger } from './judge.mjs';
import { exercise } from './synthetic.mjs';
import { office } from './office.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n',
  { mode: 0o600, flag: 'wx' });
const verify = (path, data) => check(isDeepStrictEqual(read(path), data), 'mismatch');

async function main(command, output, source, settings, hosts, replies) {
  const dir = resolve(output);
  if (command === 'synthetic-config') {
    check(/^[0-9a-f]{40}$/.test(source), 'revision');
    const config = { seed: 1222, mode: 'synthetic', build: hash(source), currency: 'USD' };
    for (const field of ['model', 'provider', 'settings', 'prices']) config[field] = hash('synthetic-' + field);
    write(dir, configuration.parse(config));
    return { mode: config.mode };
  }
  const create = command === 'prepare' || command === 'office';
  if (create) mkdirSync(dir, { mode: 0o700 });
  check(realpathSync(dir) === dir, 'alias');
  if (command === 'office' || command === 'check-office') {
    const manifest = await office(dir, create);
    (create ? write : verify)(join(dir, 'manifest.json'), manifest);
    return { workbooks: Object.keys(manifest).length };
  }
  const bank = loadBank(source);
  const config = configuration.parse(read(settings));
  const tasks = plan(bank, config);
  const base = join(dir, 'copies');
  if (create) mkdirSync(base, { mode: 0o700 });
  check(realpathSync(base) === base, 'alias');
  const envelopes = tasks.map(task => workspace(base, task, bank[task.id], create));
  (create ? write : verify)(join(dir, 'plan.json'), { config, tasks });
  (create ? write : verify)(join(dir, 'envelopes.json'), envelopes);
  const report = join(dir, 'ledger.json');
  if (create || command === 'verify') return { tasks: tasks.length };
  if (command === 'exercise') {
    const result = exercise(bank, config, tasks, base);
    write(report, result.report);
    return { positives: tasks.length, rejected: result.rejected };
  }
  check(command === 'score' || command === 'check', 'command');
  const result = hosts && replies ? ledger(bank, config, read(hosts), read(replies))
    : command === 'check' && !hosts && !replies ? exercise(bank, config, tasks, base).report : null;
  check(result, 'records');
  (command === 'score' ? write : verify)(report, result);
  return { rows: result.rows.length, mode: config.mode };
}

try {
  process.stdout.write(JSON.stringify(await main(...process.argv.slice(2))) + '\n');
} catch (error) {
  // Never print paths, parser diagnostics, submitted answers or host payloads.
  const reason = error instanceof Error && /^[A-Za-z0-9-]{1,40}$/.test(error.message)
    ? error.message : 'invalid-input';
  process.stderr.write('PTC eval rejected ' + reason + '\n');
  process.exitCode = 1;
}
