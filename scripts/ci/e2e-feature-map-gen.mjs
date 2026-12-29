import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const MAP = 'docs/e2e/feature-map.md';
const WRITE = 'node scripts/ci/e2e-feature-map-gen.mjs --write';
const INDEX_FIELDS = ['prompt', 'surface', 'automation', 'evidence'];
const CARD_FIELDS = {
  preconditions: 'Preconditions',
  steps: 'Steps',
  selectors: 'Selectors',
  expectedUi: 'Expected UI',
  observable: 'Observable',
  failureLooksLike: 'Failure looks like',
  proof: 'Proof',
};

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(file)}: ${error.message}`, { cause: error });
  }
}

function required(value, field) {
  assert(typeof value === 'string' && value.trim(), `${field} must be a non-empty string`);
  return value;
}

function readFlows(dir) {
  const ids = new Set();
  const files = readdirSync(dir).filter(name => name.endsWith('.json')).sort();
  assert(files.length >= 15 && files.length <= 20, `Expected 15-20 flows, found ${files.length}`);
  const rows = [];
  const cards = [];
  for (const file of files) {
    const { id, title, index, card } = readJson(path.join(dir, file));
    assert(typeof id === 'string' && /^F\d{2}$/.test(id), `${file}: invalid flow id ${id}`);
    assert(!ids.has(id), `${file}: duplicate flow id ${id}`);
    assert(file === `${id}.json`, `${file}: filename must match flow id ${id}`);
    ids.add(id);
    required(title, `${file}: title`);
    assert(!/[\r\n]/.test(title), `${file}: title must be one line`);
    const cells = INDEX_FIELDS.map(key => {
      const value = required(index?.[key], `${file}: index.${key}`);
      assert(!/[|\r\n]/.test(value), `${file}: index.${key} must fit one table cell`);
      return value;
    });
    assert(['web', 'shell'].includes(index.surface), `${file}: index.surface must be web or shell`);
    rows.push(`| ${id} | ${cells.join(' | ')} |`);

    const lines = [`### ${id} — ${title}`];
    for (const [key, label] of Object.entries(CARD_FIELDS)) {
      if (key === 'proof' && !Object.hasOwn(card, key)) continue;
      const value = required(card?.[key], `${file}: card.${key}`);
      lines.push(`- **${label}**: ${value}`);
    }
    cards.push(lines.join('\n'));
  }
  return { ids, rows, cards };
}

function renderPaths(entries, ids) {
  assert(Array.isArray(entries) && entries.length, 'touched-paths.json must be a non-empty array');
  return entries.map(({ paths, flows }, i) => {
    const row = `touched-paths.json row ${i + 1}`;
    assert(Array.isArray(paths) && paths.length, `${row}: missing paths`);
    assert(Array.isArray(flows) && flows.length, `${row}: missing flows`);
    for (const id of flows) assert(ids.has(id), `${row}: unknown flow id ${id}`);
    const dirs = paths.map(dir => `\`${required(dir, row)}\``);
    return `| ${dirs.join(' / ')} | ${flows.join(' ')} |`;
  });
}

function generate(dir) {
  const { ids, rows, cards } = readFlows(path.join(dir, 'flows'));
  const paths = renderPaths(readJson(path.join(dir, 'touched-paths.json')), ids);
  const section = name => required(readFileSync(path.join(dir, name), 'utf8'), name).trimEnd();
  return [
    section('header.md'),
    '',
    '## 索引',
    '',
    '| ID | 用户的话 | surface | 现有自动化 | 证据档位 |',
    '|----|---------|---------|-----------|---------|',
    ...rows,
    '',
    '## 流程卡',
    '',
    cards.join('\n\n'),
    '',
    '## 改动路径 → 要复查的流程',
    '',
    '| 改动路径 | 复查流程 |',
    '|----------|---------|',
    ...paths,
    '',
    section('footer.md'),
    '',
  ].join('\n');
}

function main() {
  const { values: { root, write, check } } = parseArgs({
    options: {
      root: { type: 'string', default: path.resolve(import.meta.dirname, '../..') },
      write: { type: 'boolean' },
      check: { type: 'boolean' },
    },
  });
  assert(!(write && check), 'Choose either --write or --check');
  const output = path.resolve(root, MAP);
  const expected = Buffer.from(generate(path.resolve(root, 'docs/e2e/feature-map')));
  if (write) {
    writeFileSync(output, expected);
    console.log(`Wrote ${MAP} (${expected.length} bytes)`);
    return;
  }
  assert(existsSync(output), `${MAP} is missing. Run: ${WRITE}`);
  const actual = readFileSync(output);
  if (!actual.equals(expected)) {
    let offset = 0;
    while (actual[offset] === expected[offset]) offset++;
    const line = expected.subarray(0, offset).toString().split('\n').length;
    throw new Error(`${MAP} drift at line ${line}, byte ${offset + 1} ` +
      `(expected ${expected.length} bytes, found ${actual.length}). Run: ${WRITE}`);
  }
  console.log(`${MAP} is in sync (${expected.length} bytes)`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
