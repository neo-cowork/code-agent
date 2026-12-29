import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const HOST = 'host-user-copy';
const RENDERER = 'renderer-cjk-expanded';
const TOOL = 'tool-schema';
export const SCOPE_VERSION = 4;
const baseRefs = new Map([
  [HOST, 'HOST_USER_COPY_RATCHET_BASE_REF'],
  [RENDERER, 'RENDERER_CJK_RATCHET_BASE_REF'],
  [TOOL, 'TOOL_SCHEMA_CJK_RATCHET_BASE_REF'],
]);

function manifest(kind) {
  if (!baseRefs.has(kind)) throw new Error('Unknown CJK baseline kind: ' + kind);
  return {
    schemaVersion: kind === RENDERER ? 3 : 2,
    ...(kind === RENDERER && { scopeVersion: SCOPE_VERSION }),
    layout: 'domain-sharded-v1',
    shardsDir: 'cjk-baselines/' + kind,
  };
}

function domain(kind, file) {
  const parts = file.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[\\\0]/.test(p))) {
    throw new Error('Invalid baseline path: ' + file);
  }
  // Only route by directories. A direct child file stays in its parent domain.
  const dirs = parts.slice(0, -1);
  if (kind === TOOL) {
    const [top, sub, name] = dirs;
    if (name && ((top === 'plugins' && sub === 'builtin') || (top === 'tools' && sub === 'modules'))) {
      return top + '-' + name;
    }
    return parts[0];
  }
  const [src, root, top, sub, name] = dirs;
  if (src !== 'src' || !(kind === HOST ? root === 'host' : ['renderer', 'shared', 'host'].includes(root))) {
    throw new Error('Invalid baseline path: ' + file);
  }
  if (kind === HOST) {
    if (top === 'tools' && sub === 'modules' && name) return 'tools-' + name;
    if (sub && ['agent', 'services', 'tools', 'connectors'].includes(top)) return top + '-' + sub;
    return top ?? 'host';
  }
  if (root === 'renderer' && top === 'components' && sub) {
    return sub === 'features' && name ? 'renderer-feature-' + name : 'renderer-comp-' + sub;
  }
  return top ? root + '-' + top : root;
}

export function keyOf({ file, symbol, literal }) {
  return JSON.stringify([file, symbol, literal]);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Keep the original values (including explicit count: 1 and tool-schema zeros)
// until after migration. Both Git and disk use this same validator.
function addEntries(kind, data, entries, shard) {
  const rows = kind === RENDERER ? data.entries : kind === HOST ? data.files : data;
  if (kind === RENDERER ? !Array.isArray(rows) : !isObject(rows)) throw new Error('基线格式无效');
  const pairs = kind === RENDERER ? rows.map(row => [keyOf(row), row]) : Object.entries(rows);
  if (shard && (!pairs.length || (kind !== TOOL && Object.keys(data).length !== 1))) {
    throw new Error('Invalid or empty shard: ' + shard);
  }
  for (const [key, value] of pairs) {
    const file = kind === RENDERER ? value.file : key;
    if (entries.has(key)) throw new Error('基线条目无效或重复：' + key);
    if (kind === RENDERER) {
      const { file, symbol, literal, status, count = 1, reason, ...rest } = value;
      if (![file, symbol, literal].every(x => typeof x === 'string' && x.trim()) ||
          !['todo', 'exempt'].includes(status) || !Number.isSafeInteger(count) || count < 1 ||
          Object.keys(rest).length) throw new Error('基线条目无效或重复：' + key);
      if (status === 'exempt' && (typeof reason !== 'string' || !reason.trim())) {
        throw new Error('例外必须提供非空 reason：' + key);
      }
      if (status === 'todo' && reason !== undefined) throw new Error('todo 不允许 reason：' + key);
    } else {
      const object = kind === HOST && isObject(value);
      const count = object ? value.count : value;
      if (!Number.isSafeInteger(count) || count < (kind === TOOL ? 0 : 1)) {
        throw new Error('基线文件条目计数无效：' + key);
      }
      if (object && (Object.keys(value).length !== 2 || typeof value.reason !== 'string' || !value.reason.trim())) {
        throw new Error('基线对象条目必须提供非空 reason 且仅含 count 和 reason：' + key);
      }
    }
    const expected = domain(kind, file) + '.json';
    if (shard && shard !== expected) throw new Error(`Misplaced entry in ${shard}: ${file} belongs in ${expected}`);
    entries.set(key, value);
  }
}

function decode(kind, data, list, read) {
  const spec = manifest(kind);
  const entries = new Map();
  if (!isObject(data)) throw new Error('基线格式无效');
  if ('layout' in data) {
    if (!isDeepStrictEqual(data, spec)) throw new Error('Invalid CJK baseline manifest');
    for (const name of list(spec.shardsDir)) {
      if (!name.endsWith('.json')) throw new Error('Unexpected shard: ' + name);
      addEntries(kind, read(spec.shardsDir + '/' + name), entries, name);
    }
    return { sharded: true, entries, scopeVersion: spec.scopeVersion };
  }
  if (kind === RENDERER) {
    const scopeVersion = data.scopeVersion ?? 1;
    if (data.schemaVersion === 1 && Number.isInteger(scopeVersion) && scopeVersion > 0 && scopeVersion < SCOPE_VERSION) {
      return { scopeVersion };
    }
    if (data.schemaVersion !== 2 || scopeVersion !== SCOPE_VERSION) throw new Error('基线格式无效');
  }
  if (kind === HOST && data.schemaVersion !== 1) throw new Error('基线 schemaVersion 无效（期望 1）');
  addEntries(kind, data, entries);
  return { sharded: false, entries, scopeVersion: spec.scopeVersion };
}

function diskShards(dir) {
  for (const location of [path.dirname(dir), dir]) {
    if (fs.existsSync(location) && !fs.lstatSync(location).isDirectory()) throw new Error('Invalid shard directory: ' + location);
  }
  if (!fs.existsSync(dir)) return []; // Git does not track empty directories.
  return fs.readdirSync(dir, { withFileTypes: true }).map(item => {
    if (!item.isFile()) throw new Error('Invalid shard: ' + item.name);
    return item.name;
  }).sort();
}

// JSON.parse keeps only the last duplicate property. Count member separators
// outside strings so duplicate paths or counts cannot silently disappear.
function parseJson(text, source) {
  let members = 0;
  const data = JSON.parse(text, (_, value) => {
    if (isObject(value)) members += Object.keys(value).length;
    return value;
  });
  const separators = text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
  if (members !== separators) throw new Error('Duplicate JSON key: ' + source);
  return data;
}

function readJson(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Invalid baseline file: ' + file);
  return parseJson(fs.readFileSync(file, 'utf8'), file);
}

export function readBaseline(kind, file) {
  const dir = path.dirname(file);
  return decode(kind, readJson(file), rel => diskShards(path.join(dir, rel)), rel => readJson(path.join(dir, rel)));
}

// Resolve the manifest and every shard from the same tree. Only an absent
// baseline or an obsolete renderer scope may fall back to HEAD.
export function readCommittedBaseline(kind, repoRoot, file) {
  let cwd = repoRoot;
  const run = args => spawnSync('git', ['-C', cwd, '--literal-pathspecs', ...args], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  const git = (...args) => {
    const result = run(args);
    if (result.status !== 0) throw new Error('无法读取已提交的基线：' + (result.error ?? result.stderr));
    return result.stdout;
  };
  const top = run(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) {
    if (top.error || fs.existsSync(path.join(repoRoot, '.git'))) throw new Error('无法确定 git 工作树');
    return { skipped: '不在 git 工作树内' };
  }
  const root = fs.realpathSync(top.stdout.trim());
  const rel = path.relative(root, fs.realpathSync(file)).split(path.sep).join('/');
  if (rel.startsWith('../') || path.isAbsolute(rel)) throw new Error('基线文件不在仓库内');
  cwd = root;
  const env = baseRefs.get(kind);
  const refs = process.env[env] ? [process.env[env]] : ['origin/main', 'main'];
  let base;
  for (const ref of refs) {
    const result = run(['merge-base', 'HEAD', ref]);
    if (result.status === 0 && result.stdout.trim()) {
      base = result.stdout.trim();
      break;
    }
  }
  if (!base) throw new Error(`无法解析比较基点（试过 ${refs.join(' / ')}）；设置 ${env} 或确保 origin/main / main 可用`);

  const skipped = [];
  for (const ref of [base, 'HEAD']) {
    const label = ref === 'HEAD' ? ref : ref.slice(0, 9);
    const list = target => git('ls-tree', '--name-only', '-z', ref, '--', target).split('\0').filter(Boolean);
    if (!list(rel).length) continue;
    const read = target => parseJson(git('show', ref + ':' + target), target);
    const sibling = name => path.posix.join(path.posix.dirname(rel), name);
    const committed = decode(kind, read(rel),
      dir => list(sibling(dir) + '/').map(name => path.posix.basename(name)),
      name => read(sibling(name)));
    if (!committed.entries) {
      skipped.push(`已提交的基线（${label}）按口径 ${committed.scopeVersion} 录制，当前口径 ${SCOPE_VERSION}`);
      continue;
    }
    return { label, ...committed };
  }
  return { skipped: skipped.join('；') || `比较基点 ${base.slice(0, 9)} 与 HEAD 都还没有已提交的基线（首次引入）` };
}

function payload(kind, pairs) {
  if (kind === RENDERER) return { entries: pairs.map(([, entry]) => entry) };
  const files = Object.fromEntries(pairs);
  return kind === HOST ? { files } : files;
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

export function writeBaseline(kind, file, entries, { sharded, initBaseline = false }) {
  const spec = manifest(kind);
  const sorted = [...entries.keys()].sort().map(key => [key, entries.get(key)]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!sharded) {
    const schema = kind === TOOL ? {} : kind === HOST ? { schemaVersion: 1 } : { schemaVersion: 2, scopeVersion: SCOPE_VERSION };
    writeJson(file, { ...schema, ...payload(kind, sorted) });
    return;
  }
  const groups = new Map();
  for (const pair of sorted) {
    const name = domain(kind, kind === RENDERER ? pair[1].file : pair[0]) + '.json';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(pair);
  }
  const dir = path.join(path.dirname(file), spec.shardsDir);
  const existing = diskShards(dir);
  if (initBaseline && existing.length) throw new Error('Refusing to overwrite existing shards: ' + dir);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, pairs] of groups) {
    const target = path.join(dir, name);
    const data = payload(kind, pairs);
    if (!fs.existsSync(target) || !isDeepStrictEqual(readJson(target), data)) writeJson(target, data);
  }
  for (const name of existing) {
    if (!groups.has(name)) fs.unlinkSync(path.join(dir, name));
  }
  if (initBaseline) writeJson(file, spec);
}

export function migrateShards(kind, file) {
  const previous = readBaseline(kind, file);
  if (!previous.entries) throw new Error('Cannot migrate an obsolete renderer scope');
  if (!previous.sharded) {
    writeBaseline(kind, file, previous.entries, { sharded: true, initBaseline: true });
    const next = readBaseline(kind, file);
    if (!next.sharded || !isDeepStrictEqual(previous.entries, next.entries)) throw new Error('Lossy migration: ' + file);
  }
  console.log(`[cjk-baselines] ${kind}: ${previous.entries.size} entries, domain-sharded-v1`);
}

export function baselineArgs(argv, defaultRoot, baseline, allowPositionals = false) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals,
    options: {
      'repo-root': { type: 'string' }, baseline: { type: 'string' },
      'init-baseline': { type: 'boolean' }, 'update-baseline': { type: 'boolean' },
      'migrate-shards': { type: 'boolean' }, sharded: { type: 'boolean' }, 'allow-stale': { type: 'boolean' },
    },
  });
  const repoRoot = path.resolve(values['repo-root'] ?? defaultRoot);
  const initBaseline = values['init-baseline'];
  const updateBaseline = values['update-baseline'];
  const migrate = values['migrate-shards'];
  if ([initBaseline, updateBaseline, migrate].filter(Boolean).length > 1 ||
      (values.sharded && !initBaseline && !migrate)) throw new Error('Incompatible baseline options');
  return {
    repoRoot, baselinePath: path.resolve(repoRoot, values.baseline ?? baseline),
    initBaseline, updateBaseline, migrate, sharded: values.sharded,
    allowStale: values['allow-stale'] || process.env.CJK_RATCHET_ALLOW_STALE === '1',
    positionals, customBaseline: values.baseline !== undefined,
  };
}
