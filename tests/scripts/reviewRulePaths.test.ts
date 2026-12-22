import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const matcher = 'scripts/review/checklist-match.mjs';
const checklist = 'docs/review/reliability-checklist.md';
const risk = 'RISK-PATHS';
let cwd: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function write(path: string, text: string) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
}

function commit() {
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'review-rules-'));
  git('init', '-q');
  // Model main after adoption, then make independent PR commits above it.
  for (const path of [risk, matcher, checklist]) write(path, readFileSync(join(root, path), 'utf8'));
  git('update-ref', 'refs/remotes/origin/main', commit());
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function hits(paths: string[]): string[] {
  const base = git('show', 'origin/main:RISK-PATHS');
  const result = execFileSync('python3', ['-I', '-c', `
from fnmatch import fnmatchcase
import json, sys
rules = [s.strip() for s in sys.stdin if s.strip() and not s.lstrip().startswith('#')]
print(json.dumps([p for p in sys.argv[1:] if any(
    fnmatchcase(p, r) or fnmatchcase(p, r + '/*') for r in rules)]))
`, ...paths], { input: base, encoding: 'utf8' });
  return JSON.parse(result);
}

it('① Markdown-only checklist change', () => {
  expect(hits([checklist])).toEqual([checklist]);
});

it('② Matcher change', () => {
  expect(hits([matcher])).toEqual([matcher]);
});

it('③ Deleting its own risk line', () => {
  const rules = git('show', 'HEAD:RISK-PATHS').split('\n');
  write(risk, rules.filter(line => line !== checklist).join('\n') + '\n');
  write(checklist, 'changed');
  commit();
  expect(git('show', 'HEAD:RISK-PATHS')).not.toContain(checklist);
  const changed = git('diff', '--name-only', 'origin/main...HEAD').split('\n');
  expect(hits(changed)).toEqual([risk, checklist]);
});

it('④ Unrelated ordinary docs', () => {
  expect(hits(['docs/guides/anything.md', 'docs/releases/v1.0.0.md', 'docs/review/README.md', 'README.md'])).toEqual([]);
});

it('matches nested rules, policies, templates and review scripts case-sensitively', () => {
  const paths = ['docs/review/a/rules.md', 'docs/review/template.md', 'docs/review/a-policy.md',
    'scripts/review/templates/a', 'REVIEW.md/child'];
  expect(hits([...paths, 'docs/review/Rule.md', 'scripts/other.mjs'])).toEqual(paths);
});

function run(...args: string[]) {
  return spawnSync(process.execPath, [join(root, matcher), '--rule-version', ...args], { cwd, encoding: 'utf8' });
}

function version(ref?: string) {
  const result = ref ? run('--ref', ref) : run();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

it.each([checklist, matcher])('⑤ Reusing an old approval after changing %s', path => {
  const first = version();
  write(path, 'changed');
  const head = commit();
  expect(version(head)).not.toBe(first);
  expect(version()).toBe(first);
});

it('⑥ Approval version consistent', () => {
  const first = git('rev-parse', 'HEAD');
  const hash = (path: string) => git('hash-object', path).slice(0, 12);
  const expected = `matcher=${hash(matcher)}+checklist=${hash(checklist)}`;
  expect(version(first)).toBe(expected);
  write('README.md', 'unrelated');
  const second = commit();
  expect(version(second)).toBe(expected);
  write(checklist, 'dirty checklist');
  write(matcher, 'dirty matcher');
  expect(version(second)).toBe(expected);
});

it.each([matcher, checklist])('reports missing %s with exit 2', path => {
  unlinkSync(join(cwd, path));
  const result = run('--ref', commit());
  expect(result.status).toBe(2);
  expect(result.stderr).toContain(path);
});

it('reports a missing ref with exit 2', () => {
  const result = run('--ref', 'missing-ref');
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('missing-ref');
});
