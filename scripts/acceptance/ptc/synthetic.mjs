import { TextDecoder } from 'node:util';
// Offline respondent for the frozen pack. Receives only the copied tree and case selector.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, hash } from './bank.mjs';
import { grade, ledger } from './judge.mjs';

function scan(id, cwd) {
  const files = readdirSync(cwd, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(cwd.length + 1)).sort();
  const rows = files.flatMap(file => {
    const bytes = readFileSync(join(cwd, file));
    return new TextDecoder(id === 'T04' ? 'gbk' : 'utf8').decode(bytes)
      .split(/\r?\n/).map((text, index) => ({ file, line: index + 1, text }));
  });
  const result = { locations: [] };
  const dictionary = new Map(rows.filter(r => r.file === 'dict.txt').map(r => r.text.split(' ')));
  let occurrences = 0;
  for (const { file, line, text } of rows) {
    const hit = (...fields) => result.locations.push([file, line, ...fields]);
    switch (id) {
      case 'T04':
        if (text.includes('退货')) hit(text.split(' ').at(-1));
        break;
      case 'T06':
        if (text.startsWith('build=')) hit(text.slice(6));
        break;
      case 'M03':
        hit(text.split('=')[1]);
        break;
      case 'M04':
        if (!rows.some(r => r.file !== file && r.text === text)) {
          hit(text);
          (result[file === 'new.txt' ? 'added' : 'removed'] ??= []).push(text);
        }
        break;
      case 'M05':
        if (text.startsWith('stock=0 ')) hit(text.split('sku=')[1]);
        break;
      case 'M06':
        if (file === 'errors.log') {
          const reason = dictionary.get(text) ?? text;
          hit(reason);
          result.reasons ??= {};
          result.reasons[reason] = (result.reasons[reason] ?? 0) + 1;
        }
        break;
      default: {
        if (id === 'T05' && (line < 2 || line > 5)) break;
        if (!file.endsWith('.log')) break;
        const count = text.split('ERROR').length - 1;
        occurrences += count;
        if (count) hit(...(id === 'T02' ? [text.indexOf('ERROR') + 1] : []));
        if (id === 'M01') {
          result.files ??= {};
          result.files[file] = (result.files[file] ?? 0) + Number(count > 0);
        }
      }
    }
  }
  result.count = result.locations.length;
  if (id === 'T03') result.occurrences = occurrences;
  if (id === 'M03') {
    result.records = result.count;
    result.ids = [...new Set(result.locations.map(location => location[2]))].sort();
    result.count = result.ids.length;
  }
  return result;
}

function record(task, item) {
  const pages = [];
  for (const file of item.sources) {
    const { bytes, digest } = item.files[file];
    const width = Math.ceil(bytes.length / 3);
    for (let start = 0; start < bytes.length; start += width) {
      const end = Math.min(start + width, bytes.length);
      pages.push({ file, digest, start, end, eof: end === bytes.length });
    }
  }
  return { task, pages, reads: item.sources, complete: true, route: 'direct', status: 'success',
    elapsedMs: 0, approvalMs: 0, cache: 'unknown', evidence: hash(JSON.stringify(pages)),
    attempts: [{ kind: 'primary', source: 'unknown', micros: null, requests: 0,
      uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 }] };
}

function regressions(item, host, reply) {
  const mutations = [
    (_, r) => r.result.count++,
    (_, r) => { r.result.locations[0][0] = 'wrong'; },
    (_, r) => r.result.locations[0][1]++,
    h => h.pages.splice(1, 1),
    h => { h.complete = false; },
    h => { h.pages.at(-1).eof = false; },
    h => { h.pages[0].digest = hash('changed'); },
    h => h.pages.push(h.pages[0]),
  ];
  if (item.id === 'M05') mutations.push(h => { delete h.reads; }, h => h.reads.push('b.log'));
  for (const [index, mutate] of mutations.entries()) {
    const [h, r] = globalThis.structuredClone([host, reply]);
    mutate(h, r);
    check(grade(item, h, r) !== 'pass', item.id + '-mutation-' + index);
  }
  return mutations.length;
}

export function exercise(bank, config, tasks, base) {
  check(config.mode === 'synthetic', 'mode');
  let rejected = 0;
  const hosts = [];
  const replies = [];
  for (const task of tasks) {
    const item = bank[task.id];
    const host = record(task, item);
    const result = scan(task.id, join(base, task.session));
    const reply = { session: task.session, complete: true, result };
    check(grade(item, host, reply) === 'pass', task.id + '-positive');
    if (task.group === 'B' && task.condition === 'cold') rejected += regressions(item, host, reply);
    hosts.push(host);
    replies.push(reply);
  }
  return { rejected, report: ledger(bank, config, hosts, replies) };
}
