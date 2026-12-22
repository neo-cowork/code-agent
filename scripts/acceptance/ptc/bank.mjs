import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import pins from '../../../.claude/test-cases/ptc-exploration.json' with { type: 'json' };

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function check(ok, code) {
  if (!ok) throw new Error(code);
}

function frozen(path, digest) {
  const bytes = readFileSync(path);
  check(hash(bytes) === digest, 'freeze');
  return bytes.toString().replace(/^\uFEFF/, '').trimEnd();
}

export function oracle(name) {
  return JSON.parse(frozen(join(process.env.NEO_EVAL_ANSWERS_DIR, 'oracles', name), pins[name]));
}

// Only pinned CSV revisions are supported. Neither revision uses quoted fields.
export function loadBank(root) {
  const answers = oracle('ptc-00e.json');
  frozen(join(root, 'judge/answers.csv'), pins['judge/answers.csv']);
  const schedule = frozen(join(root, 'judge/runs.csv'), pins['judge/runs.csv']);
  const questions = frozen(join(root, 'questions.csv'), pins['questions.csv']);
  const manifest = frozen(join(root, 'judge/sha256.txt'), pins['judge/sha256.txt']);
  const bank = {};
  for (const line of questions.split(/\r?\n/).slice(1)) {
    const [id, question] = line.split(',');
    const files = {};
    for (const entry of manifest.split(/\r?\n/)) {
      const [digest, path] = entry.split('  ');
      if (!path.startsWith('inputs/' + id + '/')) continue;
      const bytes = readFileSync(join(root, path));
      check(hash(bytes) === digest, 'input');
      const name = path.slice(('inputs/' + id + '/').length);
      if (id === 'M05' && !['a.log', 'c.log'].includes(name)) continue;
      files[name] = { bytes, digest };
    }
    const sources = Object.keys(files).filter(name => id !== 'M02' || name.endsWith('.log'));
    const input = hash(JSON.stringify([line, Object.values(files).map(file => file.digest)]));
    bank[id] = { id, files, sources, input, question, answer: answers[id] };
  }
  check(schedule.split(/\r?\n/).length === 49 && Object.keys(bank).length === 12, 'bank');
  return bank;
}

export function plan(bank, config) {
  const version = hash(JSON.stringify(config));
  const tasks = [];
  for (const condition of ['cold', 'warm']) {
    for (const { id, input } of Object.values(bank)) {
      const pair = condition + '-' + id;
      const flip = parseInt(hash(config.seed + pair)[0], 16) % 2;
      for (const group of flip ? ['B', 'A′'] : ['A′', 'B']) {
        const key = pair + '-' + group;
        tasks.push({ key, id, group, condition, input, version, known: id === 'T01',
          session: hash(JSON.stringify([key, version, input])) });
      }
    }
  }
  return tasks;
}

// No judge data, group labels or harness instructions in the model envelope.
export function workspace(base, task, item, create) {
  const cwd = join(base, task.session);
  if (create) {
    mkdirSync(cwd, { mode: 0o700 });
    for (const [name, file] of Object.entries(item.files)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), file.bytes, { flag: 'wx', mode: 0o400 });
    }
  }
  const expected = new Set(Object.keys(item.files));
  for (const name of Object.keys(item.files)) {
    if (dirname(name) !== '.') expected.add(dirname(name));
  }
  for (const name of ['', ...expected]) {
    const path = join(cwd, name);
    const stat = lstatSync(path);
    if (item.files[name]) {
      check(stat.isFile() && stat.nlink === 1 && hash(readFileSync(path)) === item.files[name].digest, 'copy');
    } else {
      check(stat.isDirectory(), 'root');
      const children = [...expected].filter(p => dirname(p) === (name || '.'));
      check(isDeepStrictEqual(readdirSync(path).map(p => join(name, p)).sort(), children.sort()), 'leak');
    }
  }
  return { question: item.question, cwd, roots: [cwd] };
}
