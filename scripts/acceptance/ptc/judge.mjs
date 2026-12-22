import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { check, plan } from './bank.mjs';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const number = z.int().nonnegative();
export const configuration = z.strictObject({
  seed: number, build: digest, model: digest, provider: digest, settings: digest,
  prices: digest, currency: z.enum(['USD', 'CNY']), mode: z.enum(['synthetic', 'observed']),
});

const attempt = z.strictObject({
  kind: z.enum(['primary', 'retry', 'tool', 'delegate', 'repair']),
  requests: number, uncached: number, cacheRead: number, cacheWrite: number, output: number,
  source: z.enum(['invoice', 'estimate', 'unknown']), micros: number.nullable(),
}).refine(a => (a.source === 'unknown') === (a.micros === null));

const page = z.strictObject({
  file: z.string(), digest, start: number, end: number, eof: z.boolean(),
});
const hostRecord = z.strictObject({
  task: z.unknown(), status: z.enum(['success', 'failed', 'timeout', 'cancelled']),
  route: z.enum(['direct', 'script', 'other', 'none']), elapsedMs: number, approvalMs: number,
  cache: z.enum(['cold', 'warm', 'unknown']), evidence: digest,
  attempts: z.array(attempt).min(1), pages: z.array(page),
  reads: z.array(z.string()).optional(), complete: z.boolean(),
});
const response = z.strictObject({ session: digest, complete: z.boolean(), result: z.unknown() });

function coverage(item, host) {
  if (item.id === 'M05' && (!host.reads ||
    !equal([...new Set(host.reads)].sort(), [...item.sources].sort()))) return 'scope';
  const next = new Map(item.sources.map(name => [name, 0]));
  for (const p of host.pages) {
    if (next.get(p.file) !== p.start || p.start >= p.end) return 'gap';
    const file = item.files[p.file];
    if (p.digest !== file.digest || p.end > file.bytes.length) return 'snapshot';
    if (p.eof !== (p.end === file.bytes.length)) return 'termination';
    if (p.eof) next.delete(p.file);
    else next.set(p.file, p.end);
  }
  if (next.size || !host.complete) return 'partial';
}

export function grade(item, host, reply) {
  const fault = coverage(item, host);
  if (fault === 'scope') return fault;
  if (host.status !== 'success') return host.status;
  if (host.route === 'none' || !reply?.complete) return 'incomplete';
  if (fault) return fault;
  return equal(reply.result, item.answer) ? 'pass' : 'wrong';
}

function sum(values) {
  const result = values.reduce((a, b) => a + b, 0);
  check(Number.isSafeInteger(result), 'overflow');
  return result;
}

function summarize(rows) {
  const qualified = rows.filter(row => row.score === 'pass').length;
  const attempts = rows.flatMap(row => row.attempts);
  const costs = {};
  for (const source of ['invoice', 'estimate']) {
    const subset = attempts.filter(a => a.source === source);
    const total = subset.length ? sum(subset.map(a => a.micros)) : null;
    costs[source] = { total, perQualified: qualified && subset.length === attempts.length ? total / qualified : null };
  }
  const usage = {};
  for (const key of ['requests', 'uncached', 'cacheRead', 'cacheWrite', 'output']) {
    usage[key] = sum(attempts.map(a => a[key]));
  }
  return { tasks: rows.length, qualified, deliverable: qualified > 0, costs, usage,
    unknown: attempts.filter(a => a.source === 'unknown').length };
}

export function ledger(bank, config, hosts, replies) {
  const tasks = plan(bank, config);
  check(Array.isArray(hosts) && hosts.length === tasks.length && Array.isArray(replies), 'count');
  const results = new Map();
  for (const raw of replies) {
    const reply = response.parse(raw);
    check(!results.has(reply.session), 'duplicate');
    results.set(reply.session, reply);
  }
  const rows = tasks.map((task, index) => {
    const host = hostRecord.parse(hosts[index]);
    check(equal(task, host.task), 'assignment');
    check(host.route !== 'script' || task.group === 'B', 'strategy');
    check(host.attempts[0].kind === 'primary' &&
      host.attempts.slice(1).every(a => a.kind !== 'primary'), 'attempt');
    const reply = results.get(task.session);
    check(host.status !== 'success' || reply, 'missing-reply');
    results.delete(task.session);
    const score = grade(bank[task.id], host, reply);
    const { pages, reads, ...safe } = host;
    return { ...safe, pageCount: pages.length, readCount: reads?.length ?? null, score };
  });
  check(!results.size, 'foreign');
  const groups = Object.fromEntries(['A′', 'B'].map(group =>
    [group, summarize(rows.filter(row => row.task.group === group))]));
  return { config, rows, groups };
}
