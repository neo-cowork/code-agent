import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const gate = 'scripts/ci/check-repository-structure.mjs';
const guide = 'docs/architecture/sample.md';
const map = 'docs/architecture/source-map.md';
const quote = '[`LIMIT: 3_000`](../../src/shared/constants.ts)';
let root: string;

function write(file: string, body = '') {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);
}

function run() {
  return spawnSync(process.execPath, [gate], { cwd: root, encoding: 'utf8' });
}

describe('documentation drift in the repository structure job', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-docs-'));
    expect(spawnSync('git', ['init', '-q', root]).status).toBe(0);
    for (const script of [gate, 'scripts/ci/documentation-drift.mjs']) {
      write(script, fs.readFileSync(path.resolve(import.meta.dirname, '../..', script), 'utf8'));
    }
    for (const folder of ['', 'src/host/', 'tests/', 'scripts/', '.github/', 'packages/mobile/']) {
      write(folder + 'README.md');
    }
    write('.github/workflows/repository-structure.yml');
    write('docs/ARCHITECTURE.md', '### 目录结构\n### 工具体系');
    write('docs/architecture/overview.md');
    write('docs/architecture/repo-map.md');
    write('src/host/task/ledger.ts');
    write('src/shared/constants.ts', '  LIMIT: 3000,\nexport const CAP = 2;');
    write(map, '| `task/` | lifecycle |');
    write(guide, quote);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('accepts live references and ignores examples, external URLs and historical ADRs', () => {
    write('docs/architecture/decisions/history.md', '`src/gone.ts`');
    write('docs/architecture/other page.md');
    write(guide, [
      quote, '[`CAP = 2`](../../src/shared/constants.ts)', '`src/host/task/ledger.ts:12`',
      '[other](other%20page.md#intro)', '[external](https://example.org)', '`nodes[](type)`',
      '~~~md', '[sample](gone.md)', '~~~', '```ts', '`src/missing.ts`', '```',
    ].join('\n'));
    const result = run();
    expect(result.status, result.stderr).toBe(0);
  });

  it('reports both directions of a domain rename and the affected references', () => {
    fs.renameSync(path.join(root, 'src/host/task'), path.join(root, 'src/host/jobs'));
    write(guide, 'see `src/host/task/ledger.ts:12`\n[guide](gone.md#section)');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('obsolete src/host domain: task');
    expect(result.stderr).toContain('document new src/host domain: jobs/');
    expect(result.stderr).toContain(guide + ':1: stale source path: src/host/task/ledger.ts');
    expect(result.stderr).toContain(guide + ':2: missing link target: gone.md');
  });

  it('rejects changed values, prefixes and obsolete declarations in comments', () => {
    write('src/shared/constants.ts', '// LIMIT: 3000,\nLIMIT: 30001,\nexport const CAP = 20;');
    write(guide, quote + '\n[`CAP = 2`](../../src/shared/constants.ts)');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('verify documented constant LIMIT: 3_000');
    expect(result.stderr).toContain('verify documented constant CAP: 2');
  });

  it('uses repository spelling even on case-insensitive volumes', () => {
    write(guide, '`src/host/task/Ledger.ts`\n[task](../../src/host/Task/)');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('stale source path: src/host/task/Ledger.ts');
    expect(result.stderr).toContain('missing link target: ../../src/host/Task/');
  });

  it('rejects escaping and malformed links with file and line', () => {
    write(guide, '[escape](../../../README.md)\n[invalid](%zz.md)');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(guide + ':1: link escapes repository');
    expect(result.stderr).toContain(guide + ':2: invalid link encoding');
  });
});
