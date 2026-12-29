import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const host = 'host-user-copy';
const renderer = 'renderer-cjk-expanded';
const tool = 'tool-schema';
const kinds = [host, renderer, tool] as const;
type Kind = typeof kinds[number];
const scripts = {
  [host]: 'scripts/ci/host-user-copy-cjk-ratchet.mjs',
  [renderer]: 'scripts/ci/renderer-cjk-expanded-ratchet.mjs',
  [tool]: 'scripts/check-copy.mjs',
  manager: 'scripts/ci/cjk-baselines-manage.mjs',
};
const manifest = (kind: Kind) => 'scripts/ci/' + kind + (kind === renderer ? '' : '-cjk') + '-baseline.json';
const shards = (kind: Kind) => 'scripts/ci/cjk-baselines/' + kind;
const agent = 'src/host/agent/runtime/a.ts';
const service = 'src/host/services/mail/b.ts';
const card = 'src/renderer/components/features/chat/Card.ts';
const shared = 'src/shared/externalEngineManifest.ts';
const schema = 'tools/modules/chat/send.schema.ts';
const plugin = 'plugins/builtin/audio/play.schema.ts';
const hostSource = 'const x = { title: "标题" };';
const literal = 'const text = ["原文"];';
const repeated = 'const text = ["原文", "原文"];';

describe('domain-sharded CJK baselines', () => {
  let root: string;
  const file = (rel: string) => join(root, rel);
  const read = (rel: string) => JSON.parse(readFileSync(file(rel), 'utf8'));
  function put(rel: string, data: unknown) {
    mkdirSync(dirname(file(rel)), { recursive: true });
    writeFileSync(file(rel), typeof data === 'string' ? data : JSON.stringify(data));
  }
  function git(...args: string[]) {
    return execFileSync('git', ['-C', root, '-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', ...args],
      { encoding: 'utf8' }).trim();
  }
  function commit(message: string) {
    git('add', '-A');
    git('commit', '-qm', message);
  }
  function run(kind: Kind | 'manager', args: string[], status = 0, env: Record<string, string> = {}) {
    const result = spawnSync(process.execPath, [resolve(scripts[kind]), '--repo-root', root, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env, HOST_USER_COPY_RATCHET_BASE_REF: 'main', RENDERER_CJK_RATCHET_BASE_REF: 'main',
        TOOL_SCHEMA_CJK_RATCHET_BASE_REF: 'main', CJK_RATCHET_ALLOW_STALE: '0', ...env,
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(status);
    return result;
  }
  function initialize(sharded = true) {
    for (const kind of kinds) run(kind, sharded ? ['--init-baseline', '--sharded'] : ['--init-baseline']);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cjk-shards-'));
    git('init', '-q', '-b', 'main');
    put(agent, hostSource);
    put(service, hostSource);
    put(card, literal);
    put(shared, literal);
    put('src/shared/constants/placeholder.ts', 'export {};');
    put('src/shared/contract/placeholder.ts', 'export {};');
    put('src/host/diagnostics/placeholder.ts', 'export {};');
    put('src/host/' + schema, literal);
    put('src/host/' + plugin, literal);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('round-trips exact legacy values and routes by directory, including direct files and reviewed exceptions', () => {
    const files = {
      [service]: 1, [agent]: { count: 2, reason: 'reviewed split' }, 'src/host/agent/a.ts': 1,
      'src/host/tools/modules/mail/a.ts': 2, 'src/host/connectors/api/x.ts': 3, 'src/host/model/a.ts': 4,
    };
    const entries = [shared, card, 'src/renderer/components/form/X.ts', 'src/renderer/components/A.ts',
      'src/host/diagnostics/c.ts', 'src/renderer/hooks/a.ts'].map((path, i) => ({
      file: path, symbol: 'text', literal: '"原文"', ...(i ? { status: 'todo' }
        : { status: 'exempt', count: 2, reason: '  reviewed reason  ' }),
    }));
    const counts = { [schema]: 1, [plugin]: 0, 'extra/item.schema.ts': 3 };
    put(manifest(host), { schemaVersion: 1, files });
    put(manifest(renderer), { schemaVersion: 2, scopeVersion: 4, entries });
    put(manifest(tool), counts);
    for (const kind of kinds) {
      run('manager', ['--migrate', '--kind', kind, '--baseline', manifest(kind)]);
      expect(read(manifest(kind))).toEqual({
        ...(kind === renderer ? { schemaVersion: 3, scopeVersion: 4 } : { schemaVersion: 2 }),
        layout: 'domain-sharded-v1', shardsDir: 'cjk-baselines/' + kind,
      });
    }
    function contents(kind: Kind, domains: string[]) {
      const names = readdirSync(file(shards(kind))).sort();
      expect(names).toEqual(domains.map(name => name + '.json').sort());
      return names.map(name => read(shards(kind) + '/' + name));
    }
    const h = contents(host, ['services-mail', 'agent-runtime', 'agent', 'tools-mail', 'connectors-api', 'model']);
    expect(Object.assign({}, ...h.map(row => row.files))).toEqual(files);
    const r = contents(renderer, ['shared', 'renderer-feature-chat', 'renderer-comp-form', 'renderer-components',
      'host-diagnostics', 'renderer-hooks']);
    expect(r.flatMap(row => row.entries).sort((a, b) => a.file.localeCompare(b.file)))
      .toEqual(entries.sort((a, b) => a.file.localeCompare(b.file)));
    expect(Object.assign({}, ...contents(tool, ['tools-chat', 'plugins-audio', 'extra']))).toEqual(counts);
  });

  it('merges independent removals without touching the manifest or any unrelated shard', () => {
    put('src/host/agent/seed.ts', hostSource);
    run(host, ['--init-baseline', '--sharded']);
    commit('base');
    for (const [branch, source, domain] of [['a', agent, 'agent-runtime'], ['b', service, 'services-mail']]) {
      git('checkout', '-qb', branch, 'main');
      const before = statSync(file(manifest(host))).mtimeMs;
      put(source, 'export {};');
      run(host, ['--update-baseline']);
      expect(git('diff', '--name-only', '--', 'scripts')).toBe(shards(host) + '/' + domain + '.json');
      expect(statSync(file(manifest(host))).mtimeMs).toBe(before);
      commit(branch);
    }
    git('merge', '-q', '--no-edit', 'a');
    expect(readdirSync(file(shards(host)))).toEqual(['agent.json']);
    run(host, []);
  });

  it.each(['legacy', 'sharded'])('rejects matching source and manual raises against a %s Git merge base', layout => {
    initialize(layout === 'sharded');
    commit('baseline');
    git('checkout', '-qb', 'change');
    if (layout === 'legacy') {
      for (const kind of kinds) run(kind, ['--migrate-shards', '--sharded']);
    }
    run('manager', ['--check']);
    put(agent, hostSource + ' const y = { title: "标题" };');
    put(card, repeated);
    put('src/host/' + schema, repeated);
    const regression = run('manager', ['--check', '--allow-stale'], 1);
    expect(regression.stderr.match(/current=2 > baseline=1/g)).toHaveLength(2);
    expect(regression.stderr).toContain(schema + ': 2 > 1');
    put(shards(host) + '/agent-runtime.json', { files: { [agent]: { count: 2, reason: 'attempt' } } });
    const feature = shards(renderer) + '/renderer-feature-chat.json';
    const changed = read(feature);
    changed.entries[0].count = 2;
    put(feature, changed);
    put(shards(tool) + '/tools-chat.json', { [schema]: 2 });
    commit('attempt to mask increases on branch HEAD');
    for (const flags of [['--check', '--allow-stale'], ['--tighten']]) {
      const raised = run('manager', flags, 1);
      expect(raised.stderr.match(/基线被手工上调/g)).toHaveLength(3);
      expect(raised.stderr).toContain(agent);
      expect(raised.stderr).toContain(card);
      expect(raised.stderr).toContain(schema);
    }
    expect(git('status', '--porcelain')).toBe('');
  });

  it('distinguishes stale counts from regressions and prunes all three layouts only after a clean preflight', () => {
    initialize();
    commit('base');
    put(agent, 'export {};');
    put(card, 'export {};');
    put('src/host/' + schema, repeated);
    expect(run('manager', ['--tighten'], 1).stderr).toContain(schema + ': 2 > 1');
    expect(git('diff', '--name-only', '--', 'scripts')).toBe('');
    put('src/host/' + schema, 'export {};');
    expect(run('manager', ['--check'], 1).stderr.match(/基线过期/g)).toHaveLength(3);
    expect(run('manager', ['--check', '--allow-stale']).stdout.match(/pending tightening/g)).toHaveLength(3);
    expect(run('manager', ['--check'], 0, { CJK_RATCHET_ALLOW_STALE: '1' }).stdout.match(/pending tightening/g))
      .toHaveLength(3);
    run('manager', ['--tighten']);
    expect(git('diff', '--name-only', '--', 'scripts').split('\n')).toEqual([
      shards(host) + '/agent-runtime.json', shards(renderer) + '/renderer-feature-chat.json', shards(tool) + '/tools-chat.json',
    ]);
    for (const kind of kinds) expect(readdirSync(file(shards(kind)))).toHaveLength(1);
    run('manager', ['--check']);
  });

  it('fails closed on misrouting, malformed JSON, invalid counts and corrupt committed shards', () => {
    run(host, ['--init-baseline', '--sharded']);
    const shard = shards(host) + '/agent-runtime.json';
    const wrong = shards(host) + '/wrong.json';
    renameSync(file(shard), file(wrong));
    expect(run(host, ['--update-baseline'], 1).stderr).toContain('Misplaced entry');
    expect(existsSync(file(wrong))).toBe(true);
    renameSync(file(wrong), file(shard));
    put(shard, '{');
    run(host, ['--allow-stale'], 1);
    put(shard, '{"files":{"' + agent + '":2,"' + agent + '":1}}');
    expect(run(host, [], 1).stderr).toContain('Duplicate JSON key');
    put(shard, { files: { [agent]: -1 } });
    expect(run(host, [], 1).stderr).toContain('计数无效');
    commit('broken base');
    put(shard, { files: { [agent]: 1 } });
    expect(run(host, [], 1).stderr).toContain('计数无效');
  });
});
