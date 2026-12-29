import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/e2e-feature-map-gen.mjs');
const DOCS = 'docs/e2e';
const WRITE = 'node scripts/ci/e2e-feature-map-gen.mjs --write';

let root: string;
let source: string;
let output: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'feature-map-'));
  source = path.join(root, DOCS, 'feature-map');
  output = path.join(root, DOCS, 'feature-map.md');
  cpSync(path.join(ROOT, DOCS, 'feature-map'), source, { recursive: true });
  cpSync(path.join(ROOT, DOCS, 'feature-map.md'), output);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function succeeds(...args: string[]) {
  const result = run(...args);
  expect(result.status, result.stderr).toBe(0);
}

function rejects(mode: string, message: string) {
  const before = readFileSync(output);
  const result = run(mode);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(readFileSync(output).equals(before)).toBe(true);
  return result.stderr;
}

function shard(id: string) {
  return path.join(source, 'flows', `${id}.json`);
}

function readFlow(id: string) {
  return JSON.parse(readFileSync(shard(id), 'utf8'));
}

// Keep the boundary cases independent of future additions to the real map.
function setFlowCount(count: number) {
  const template = readFlow('F05');
  const dir = path.join(source, 'flows');
  const remaining = new Set(readdirSync(dir));
  for (let n = 1; n <= count; n++) {
    const id = `F${String(n).padStart(2, '0')}`;
    if (remaining.delete(`${id}.json`)) continue;
    writeFileSync(shard(id), JSON.stringify({ ...template, id }));
  }
  for (const name of remaining) rmSync(path.join(dir, name));
  writeFileSync(path.join(source, 'touched-paths.json'), JSON.stringify([
    { paths: ['src/host/permissions'], flows: ['F05'] },
  ]));
}

describe('e2e-feature-map-gen', () => {
  it('rebuilds a missing map byte for byte and stays identical across writes and checks', () => {
    const original = readFileSync(output);
    rmSync(output);
    const missing = run('--check');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(WRITE);
    succeeds('--write');
    expect(readFileSync(output).equals(original)).toBe(true);
    succeeds('--check');
    succeeds('--write');
    succeeds();
    expect(readFileSync(output).equals(original)).toBe(true);
  });

  it('reports the first changed byte even for an equal-length manual edit', () => {
    const edited = readFileSync(output);
    edited[0] = 33;
    writeFileSync(output, edited);
    expect(rejects('--check', 'line 1, byte 1')).toContain(WRITE);
  });

  it('detects stale F05 content in default and explicit check modes, then rebuilds both sections', () => {
    const flow = readFlow('F05');
    flow.index.prompt = 'Updated prompt';
    flow.card.steps = 'Updated steps';
    writeFileSync(shard('F05'), JSON.stringify(flow));
    expect(run().status).toBe(1);
    expect(rejects('--check', 'drift')).toContain(WRITE);
    succeeds('--write');
    const map = readFileSync(output, 'utf8');
    expect(map).toContain('| F05 | Updated prompt |');
    expect(map).toContain('- **Steps**: Updated steps');
    succeeds('--check');
  });

  it('orders F19 before F20 in the index and cards without rewriting other shards', () => {
    setFlowCount(18);
    const dir = path.join(source, 'flows');
    const originals = readdirSync(dir).map(name => [name, readFileSync(path.join(dir, name))] as const);
    const flow = readFlow('F05');
    delete flow.card.proof;
    for (const id of ['F20', 'F19']) {
      flow.id = id;
      flow.title = `Title ${id}`;
      flow.index.prompt = `Prompt ${id}`;
      writeFileSync(shard(id), JSON.stringify(flow));
    }
    succeeds('--write');
    succeeds('--check');
    const [index, cards] = readFileSync(output, 'utf8').split('## 索引')[1].split('## 流程卡');
    const expectedIds = Array.from({ length: 20 }, (_, i) => `F${String(i + 1).padStart(2, '0')}`);
    expect([...index.matchAll(/^\| (F\d{2}) \|/gm)].map(m => m[1])).toEqual(expectedIds);
    expect([...cards.matchAll(/^### (F\d{2}) — /gm)].map(m => m[1])).toEqual(expectedIds);
    expect(index).toContain('| F19 | Prompt F19 |');
    expect(cards).toContain('### F19 — Title F19');
    expect(cards.split('### F19')[1]).not.toContain('- **Proof**:');
    for (const [name, original] of originals) {
      expect(readFileSync(path.join(dir, name)).equals(original), name).toBe(true);
    }
  });

  it.each(['preconditions', 'steps', 'selectors', 'expectedUi', 'observable', 'failureLooksLike'])(
    'refuses to write without card.%s',
    key => {
      const flow = readFlow('F05');
      delete flow.card[key];
      writeFileSync(shard('F05'), JSON.stringify(flow));
      rejects('--write', `F05.json: card.${key}`);
    },
  );

  it.each([
    ['card', 'steps', '  '],
    ['index', 'prompt', ''],
    ['index', 'surface', 'desktop'],
    ['index', 'automation', null],
    ['index', 'evidence', 42],
  ] as const)('rejects invalid %s.%s', (section, key, value) => {
    const flow = readFlow('F05');
    flow[section][key] = value;
    writeFileSync(shard('F05'), JSON.stringify(flow));
    rejects('--check', `F05.json: ${section}.${key}`);
  });

  it.each([
    ['F5', 'invalid flow id'],
    ['F99', 'filename must match'],
    ['F01', 'duplicate flow id'],
  ])('rejects invalid id %s in F05.json', (id, reason) => {
    writeFileSync(shard('F05'), JSON.stringify({ ...readFlow('F05'), id }));
    rejects('--write', reason);
  });

  it('rejects unknown touched-path references', () => {
    const file = path.join(source, 'touched-paths.json');
    const entries = JSON.parse(readFileSync(file, 'utf8'));
    entries[0].flows.push('F99');
    writeFileSync(file, JSON.stringify(entries));
    rejects('--check', 'unknown flow id F99');
  });

  it.each([14, 21])('rejects a count of %i flows before writing', count => {
    setFlowCount(count);
    rejects('--write', `Expected 15-20 flows, found ${count}`);
  });
});
