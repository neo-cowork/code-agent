import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { plan, hash, workspace } = load('../../../scripts/acceptance/ptc/bank.mjs');
const { ledger, grade, configuration } = load('../../../scripts/acceptance/ptc/judge.mjs');

const digest = hash('sample');
const config = configuration.parse({ seed: 17, mode: 'synthetic', currency: 'USD',
  build: digest, model: digest, provider: digest, settings: digest, prices: digest });
const item = { id: 'M05', question: 'sample', input: digest, sources: ['file'],
  files: { file: { digest, bytes: Buffer.from('sample') } }, answer: { value: 'private' } };
const bank = { M05: item };
const tasks = plan(bank, config);
const attempt = { kind: 'primary', requests: 1, uncached: 2, cacheRead: 3,
  cacheWrite: 4, output: 5, source: 'invoice', micros: 7 };
function fixture() {
  const hosts = tasks.map((task: { condition: string; session: string }) => ({
    task, status: task.condition === 'cold' ? 'success' : 'timeout', route: 'direct',
    elapsedMs: 3, approvalMs: 1, evidence: digest, attempts: [{ ...attempt }],
    cache: 'unknown', complete: true, reads: ['file'],
    pages: [{ file: 'file', start: 0, end: 6, digest, eof: true }],
  }));
  const replies = hosts.map(({ task }: { task: { session: string } }) =>
    ({ session: task.session, complete: true, result: item.answer }));
  return { hosts, replies };
}

it('pairs reproducibly and binds each session to its version and input', () => {
  const full = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, { ...item, id: 'case' + i }]));
  const pairs = plan(full, config);
  expect(pairs).toEqual(plan(full, config));
  expect(new Set(pairs.map((t: { key: string }) => t.key)).size).toBe(48);
  expect(new Set(pairs.map((t: { session: string }) => t.session)).size).toBe(48);
  const order = (seed: number) => plan(full, { ...config, seed }).map((t: { group: string }) => t.group);
  expect(order(17)).not.toEqual(order(18));
  for (let i = 0; i < pairs.length; i += 2) {
    expect(pairs[i].id).toBe(pairs[i + 1].id);
    expect(pairs[i].condition).toBe(pairs[i + 1].condition);
    expect(pairs[i].group).not.toBe(pairs[i + 1].group);
  }
});

it('restricts the envelope and rejects an extra file inside the authorized copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'ptc-test-'));
  try {
    const envelope = workspace(root, tasks[0], item, true);
    expect(envelope).toEqual({ cwd: envelope.cwd, roots: [envelope.cwd], question: item.question });
    writeFileSync(join(envelope.cwd, 'leak'), 'private');
    expect(() => workspace(root, tasks[0], item, false)).toThrow('leak');
  } finally {
    rmSync(root, { recursive: true });
  }
});

it('requires independent scope, version and terminal coverage even for a correct reply', () => {
  const { hosts, replies } = fixture();
  const host = hosts[0];
  expect(grade(item, host, replies[0])).toBe('pass');
  for (const patch of [{ reads: undefined }, { reads: ['file', 'extra'] }, { pages: [] },
    { pages: [{ ...host.pages[0], digest: hash('changed') }] }, { complete: false }]) {
    expect(grade(item, { ...host, ...patch }, replies[0])).not.toBe('pass');
  }
});

it('rejects missing, duplicate, mixed or leaking records and strips raw results', () => {
  const { hosts, replies } = fixture();
  for (const records of [hosts.slice(1), [hosts[1], ...hosts.slice(1)],
    [{ ...hosts[0], task: { ...tasks[0], version: hash('different') } }, ...hosts.slice(1)],
    [{ ...hosts[0], answer: item.answer }, ...hosts.slice(1)]]) {
    expect(() => ledger(bank, config, records, replies)).toThrow();
  }
  expect(() => ledger(bank, config, hosts, [])).toThrow('missing-reply');
  expect(() => ledger(bank, config, hosts, replies.concat(replies[0]))).toThrow();
  expect(JSON.stringify(ledger(bank, config, hosts, replies))).not.toContain('private');
});

it('keeps direct B, failures, retries, tools and delegation in the assigned group', () => {
  const { hosts, replies } = fixture();
  for (const host of hosts) {
    if (host.status === 'timeout') {
      if (host.task.group === 'B') host.status = 'failed';
      for (const kind of ['retry', 'tool', 'delegate', 'repair']) host.attempts.push({ ...attempt, kind });
    }
  }
  const { groups, rows } = ledger(bank, config, hosts, replies);
  expect(rows).toHaveLength(4);
  expect(groups.B).toEqual(groups['A′']);
  expect(groups.B).toMatchObject({ qualified: 1, costs: { invoice: { total: 42, perQualified: 42 } },
    usage: { requests: 6, uncached: 12, cacheRead: 18, cacheWrite: 24, output: 30 } });
});

it('distinguishes unknown, mixed and zero-denominator costs', () => {
  const { hosts, replies } = fixture();
  for (const host of hosts) {
    if (host.status === 'timeout') host.attempts[0].source = 'estimate';
    if (host.task.group === 'B') {
      host.status = 'failed';
      host.attempts[0] = { ...attempt, source: 'unknown', micros: null };
    }
  }
  const { groups } = ledger(bank, config, hosts, replies);
  expect(groups['A′'].costs).toEqual({ invoice: { total: 7, perQualified: null },
    estimate: { total: 7, perQualified: null } });
  expect(groups.B).toMatchObject({ deliverable: false, qualified: 0, unknown: 2,
    costs: { invoice: { total: null, perQualified: null } } });
});
