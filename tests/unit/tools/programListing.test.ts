import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { direct, makeWorkspace, patchFs, readAll, runProgram, type Reply } from '../../helpers/programRun';

afterEach(() => { vi.restoreAllMocks(); });

const page = (reply: Reply) => {
  if (!reply.ok) throw new Error(reply.code);
  return reply;
};

/** `outside` sits next to the workspace, where a link can reach but a program must not. */
async function tree(files: string[], links: Record<string, string> = {}) {
  const outer = await makeWorkspace();
  const dir = join(outer, 'workspace');
  await fs.mkdir(dir);
  for (const file of files) {
    await fs.mkdir(join(dir, file, '..'), { recursive: true });
    await fs.writeFile(join(dir, file), file);
  }
  for (const [name, target] of Object.entries(links)) await fs.symlink(target, join(dir, name));
  return dir;
}

const listing = (dir: string, args: Record<string, unknown>) => runProgram(dir, async call => page(await call('Glob', args)))
  .then(({ result, evidence }) => ({ reply: JSON.parse(result.output!), evidence }));

const readListed = (dir: string, pattern: string) => runProgram(dir, async call => {
  const pages = await readAll(call, 'Glob', { pattern });
  for (const file_path of pages.flatMap(({ data }) => data.paths)) await readAll(call, 'Read', { file_path });
  return pages.at(-1).coverage.state;
});

it.each(['path', 'name', 'mtime', 'size'])('lists what a direct call lists, in the same order by %s', async sort => {
  const dir = await tree(['b/z.txt', 'a/z.txt', 'a/b.txt', 'node_modules/x.txt', '.hidden/y.txt', 'skip.txt']);
  await fs.writeFile(join(dir, '.gitignore'), 'skip.txt\n');
  for (const args of [{}, { offset: 1, limit: 1 }, { respect_gitignore: false }]) {
    const shown = await direct(dir, 'Glob', { pattern: '**/*.txt', sort, ...args });
    const { reply } = await listing(dir, { pattern: '**/*.txt', sort, ...args });
    expect(reply.data.paths).toEqual(shown.metadata!.matches);
    expect(reply.data.total).toBe(shown.metadata!.totalMatches);
    expect(reply.data.omits).toEqual(expect.arrayContaining(['.*', '**/node_modules/**']));
  }
});

it('orders names that collation calls equal the same way every time', async () => {
  const names = ['a\u200b.txt', 'a.txt', 'a\u2060.txt'];
  const dir = await tree(names);
  expect('a\u200b'.localeCompare('a')).toBe(0);
  const seen: string[][] = [];
  for (const reverse of [false, true]) {
    patchFs('fs', 'readdir', readdir => (folder: string, options: unknown, cb: (error: unknown, entries?: unknown[]) => void) =>
      readdir(folder, options, (error: unknown, entries?: unknown[]) => cb(error, reverse ? entries && [...entries].reverse() : entries)));
    seen.push((await listing(dir, { pattern: '*.txt' })).reply.data.paths);
    seen.push((await direct(dir, 'Glob', { pattern: '*.txt' })).metadata!.matches as string[]);
  }
  expect(new Set(seen.map(paths => JSON.stringify(paths))).size).toBe(1);
  expect(seen[0]).toEqual([...names].sort());
});

it('follows pages to a finished set and then to its contents', async () => {
  const dir = await tree(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']);
  const { evidence } = await runProgram(dir, async call => {
    const pages = await readAll(call, 'Glob', { pattern: '*.txt', limit: 2 });
    expect(pages.map(({ data }) => data.paths)).toEqual([['a.txt', 'b.txt'], ['c.txt', 'd.txt'], ['e.txt']]);
    expect(pages.map(({ coverage }) => [coverage.state, coverage.observed])).toEqual([['more', 2], ['more', 4], ['complete', 5]]);
    for (const file_path of pages.flatMap(({ data }) => data.paths)) await call('Read', { file_path });
  });
  expect(evidence).toMatchObject({ state: 'complete', calls: 8, unresolved: [] });
});

it.each([
  ['a missing middle page', [[0, 2], [4, 2]], [[3, 4]]],
  ['overlapping pages whose sizes add up', [[0, 3], [1, 2]], [[4, 5]]],
  ['only the last page', [[3, 9]], [[1, 3]]],
  ['an empty page past the end', [[9, 2]], [[1, 5]]],
])('does not treat %s as the whole set', async (_label, windows, ranges) => {
  const dir = await tree(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']);
  const { evidence } = await runProgram(dir, async call => {
    for (const [offset, limit] of windows) {
      expect(page(await call('Glob', { pattern: '*.txt', offset, limit })).coverage.state).not.toBe('complete');
    }
    for (const name of 'abcde') await call('Read', { file_path: `${name}.txt` });
  });
  expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_RANGE', ranges }] });
});

it('counts listed files that were never read, and knows nothing about an empty set', async () => {
  const dir = await tree(['a.txt', 'b.txt', 'c.txt']);
  const some = await runProgram(dir, async call => {
    await call('Glob', { pattern: '*.txt' });
    await call('Read', { file_path: 'b.txt' });
    return { finished: true };
  });
  expect(some.evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_FILE', count: 2 }] });
  const none = await listing(dir, { pattern: '*.log' });
  expect(none.reply.coverage).toMatchObject({ state: 'complete', observed: 0, expected: 0 });
  expect(none.evidence).toMatchObject({ state: 'unknown', unresolved: [] });
});

it('keeps an unreadable folder open after a non-permission I/O error', async () => {
  const dir = await tree(['a.txt', 'closed/b.txt']);
  patchFs('fs', 'readdir', readdir => (folder: string, options: unknown, cb: (error: unknown) => void) => {
    if (folder === join(dir, 'closed')) return queueMicrotask(() => cb(Object.assign(new Error('I/O error'), { code: 'EIO' })));
    return readdir(folder, options, cb);
  });
  const { result, evidence } = await readListed(dir, '**/*.txt');
  expect(JSON.parse(result.output!)).toBe('unknown');
  expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREADABLE_FOLDER' }] });
  const { reply } = await listing(dir, { pattern: '**/*.txt' });
  expect(reply.data.gaps).toEqual([{ code: 'UNREADABLE_FOLDER', count: 1, paths: ['closed'] }]);
});

it.skipIf(process.getuid?.() === 0)('stops after an operating-system denial in a child folder', async () => {
  const dir = await tree(['a.txt', 'closed/b.txt']);
  await fs.chmod(join(dir, 'closed'), 0o000);
  try {
    // The direct tool still returns partial matches; the program must stop.
    const shown = await direct(dir, 'Glob', { pattern: '**/*.txt' });
    expect(shown.success).toBe(true);
    expect(shown.metadata!.matches).toEqual(['a.txt']);
    expect(shown.output).toContain('[partial]');
    const { result, evidence } = await runProgram(dir, async call => {
      expect(await call('Glob', { pattern: '**/*.txt' })).toEqual({
        ok: false, code: 'EACCES', retryable: false, execution: 'completed',
      });
      expect(await call('Read', { file_path: 'a.txt' })).toEqual({
        ok: false, code: 'NESTED_CALL_STOPPED', retryable: false, execution: 'not_started',
      });
      return { finished: true };
    });
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', calls: 1, sourceRefs: [], unresolved: [
      { code: 'EACCES' }, { code: 'NESTED_CALL_STOPPED' },
    ] });
  } finally {
    await fs.chmod(join(dir, 'closed'), 0o755);
  }
});

it.each(['read directory', 'stat the root', 'lstat a selected path', 'stat for sorting'])('does not publish a page after EPERM: %s', async access => {
  const dir = await tree(['a.txt']);
  let refusals = 0;
  const denied = () => {
    refusals++;
    return Object.assign(new Error('listing refused'), { code: 'EPERM' });
  };
  if (access === 'read directory') {
    patchFs('fs', 'readdir', readdir => (folder: string, options: unknown, cb: (error: unknown) => void) => {
      if (folder === dir) return queueMicrotask(() => cb(denied()));
      return readdir(folder, options, cb);
    });
  } else {
    const method = access === 'lstat a selected path' ? 'lstat' : 'stat';
    const target = access === 'stat the root' ? dir : join(dir, 'a.txt');
    patchFs('fs/promises', method, stat => async (file: string, ...args: unknown[]) => {
      if (file === target) throw denied();
      return stat(file, ...args);
    });
  }
  const { result, evidence } = await runProgram(dir, async call => {
    const pattern = access === 'lstat a selected path' ? 'a.txt' : '*.txt';
    expect(await call('Glob', { pattern, sort: 'size' })).toEqual({
      ok: false, code: 'EPERM', retryable: false, execution: 'completed',
    });
    expect(await call('Glob', { pattern: '*' })).toMatchObject({ ok: false, code: 'NESTED_CALL_STOPPED' });
  });
  expect(refusals).toBe(1);
  expect(result.success).toBe(false);
  expect(evidence).toMatchObject({ state: 'partial', calls: 1, sourceRefs: [], unresolved: [
    { code: 'EPERM' }, { code: 'NESTED_CALL_STOPPED' },
  ] });
});

it.each([
  ['a folder link the walk skips', '**/*.txt', ['a.txt'], 'link'],
  ['a folder link the pattern names', 'link/*.txt', [], 'link'],
  ['a file behind a named link', 'link/secret.txt', [], 'link/secret.txt'],
  ['a missing file behind a named link', 'link/absent.txt', [], 'link/absent.txt'],
  ['a linked file', '*.txt', ['a.txt'], 'file.txt'],
  ['a parent path', '../outside/*.txt', [], '../outside'],
])('neither lists nor hides what lies outside the workspace: %s', async (_label, pattern, paths, gap) => {
  const dir = await tree(['a.txt']);
  await fs.mkdir(join(dir, '../outside'));
  await fs.writeFile(join(dir, '../outside/secret.txt'), 'secret');
  await fs.symlink('../outside', join(dir, 'link'));
  if (gap === 'file.txt') await fs.symlink('../outside/secret.txt', join(dir, 'file.txt'));
  const { reply, evidence } = await listing(dir, { pattern });
  expect(reply.data.paths).toEqual(paths);
  expect(reply.data.gaps).toEqual([{ code: 'OUTSIDE_WORKSPACE', count: 1, paths: [gap] }]);
  expect(reply.coverage.state).toBe('unknown');
  expect(evidence.unresolved.map(({ code }) => code)).toContain('OUTSIDE_WORKSPACE');
});

it.each(['realpath', 'readdir'])('does not follow a folder that became a link to outside during the walk: %s', async moment => {
  const dir = await tree(['a.txt', 'sub/b.txt']);
  await fs.mkdir(join(dir, '../outside'));
  await fs.writeFile(join(dir, '../outside/secret.txt'), 'secret');
  let moved = false;
  const swap = async (folder: unknown) => {
    if (moved || !String(folder).endsWith('/sub')) return;
    moved = true;
    await fs.rm(join(dir, 'sub'), { recursive: true });
    await fs.symlink('../outside', join(dir, 'sub'));
  };
  if (moment === 'realpath') patchFs('fs/promises', 'realpath', realpath => async (target: unknown, ...rest: unknown[]) => { await swap(target); return realpath(target, ...rest); });
  else patchFs('fs', 'readdir', readdir => (folder: unknown, ...rest: unknown[]) => { void swap(folder).then(() => readdir(folder, ...rest)); });
  const { reply, evidence } = await listing(dir, { pattern: '**/*.txt' });
  expect(moved).toBe(true);
  expect(JSON.stringify(reply)).not.toContain('secret');
  expect(reply.coverage.state).toBe('unknown');
  expect(evidence.state).toBe('partial');
});

it('separates harmless aliases from links that hide files', async () => {
  const dir = await tree(['real/a.txt', '.dot/b.txt'], { alias: 'real', node_modules: '/', 'copy.txt': 'real/a.txt' });
  const clean = await readListed(dir, '**/*.txt');
  expect(clean.evidence).toMatchObject({ state: 'complete', unresolved: [] });
  await fs.symlink('.dot', join(dir, 'unwalked'));
  await fs.symlink('nowhere', join(dir, 'broken'));
  const { reply } = await listing(dir, { pattern: '**/*.txt' });
  expect(reply.data.gaps).toEqual([
    { code: 'BROKEN_LINK', count: 1, paths: ['broken'] }, { code: 'UNFOLLOWED_LINK', count: 1, paths: ['unwalked'] },
  ]);
  // A pattern that could not have entered the link is not affected by it.
  expect((await listing(dir, { pattern: '*.txt' })).reply.data.gaps).toEqual([]);
});

it('notices an entry added while the walk is running', async () => {
  const dir = await tree(['a/1.txt', 'b/1.txt']);
  let added = false;
  patchFs('fs', 'readdir', readdir => (folder: string, options: unknown, cb: (error: unknown, entries?: unknown[]) => void) =>
    readdir(folder, options, async (error: unknown, entries?: unknown[]) => {
      if (!added && folder.endsWith('/a')) {
        added = true;
        await fs.writeFile(join(dir, 'a/2.txt'), 'late');
      }
      cb(error, entries);
    }));
  const { result, evidence } = await readListed(dir, '**/*.txt');
  expect(added).toBe(true);
  expect(JSON.parse(result.output!)).toBe('unknown');
  expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'CHANGED_WHILE_LISTING' }] });
});

it('refuses to continue a listing that changed, and needs the new one in full', async () => {
  const dir = await tree(['b.txt', 'c.txt', 'd.txt']);
  const run = (restart: boolean) => runProgram(dir, async call => {
    const { coverage } = page(await call('Glob', { pattern: '*.txt', limit: 2 }));
    // Sorts first, so an offset alone would return c.txt twice and skip nothing visibly.
    await fs.writeFile(join(dir, restart ? 'a.txt' : 'a0.txt'), 'late');
    const next = { pattern: '*.txt', limit: 2, cursor: coverage.next };
    expect(await call('Glob', next)).toMatchObject({ ok: false, code: 'LISTING_CHANGED', retryable: false });
    expect(await call('Glob', next)).toMatchObject({ ok: false, code: 'SCAN_INVALID_CURSOR' });
    if (!restart) return;
    const pages = await readAll(call, 'Glob', { pattern: '*.txt', limit: 2 });
    for (const file_path of pages.flatMap(({ data }) => data.paths)) await call('Read', { file_path });
  });
  expect((await run(false)).evidence.state).toBe('partial');
  expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
});

it('does not join two listings whose names match but whose links moved', async () => {
  const dir = await tree(['one/x', 'two/x', 'b.txt'], { 'a.txt': 'one/x' });
  const run = (restart: boolean) => runProgram(dir, async call => {
    const { coverage, data } = page(await call('Glob', { pattern: '*.txt', limit: 1 }));
    expect(data.paths).toEqual(['a.txt']);
    await fs.rm(join(dir, 'a.txt'));
    await fs.symlink(restart ? 'one/x' : 'two/x', join(dir, 'a.txt'));
    const next = await call('Glob', { pattern: '*.txt', limit: 1, cursor: coverage.next });
    expect(next).toMatchObject({ ok: false, code: 'LISTING_CHANGED' });
    if (restart) await readAll(call, 'Glob', { pattern: '*.txt', limit: 1 });
    for (const file_path of ['a.txt', 'b.txt']) await call('Read', { file_path });
  });
  expect((await run(false)).evidence).toMatchObject({ state: 'partial', unresolved: [
    { code: 'LISTING_CHANGED' }, { code: 'UNREAD_FILE', count: 1 },
  ] });
  // The link still points at two/x here, so this run moves it back.
  expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
});

it('never reads ignore rules from outside the workspace', async () => {
  const dir = await tree(['a.txt', 'skip.txt', 'rules'], { '.gitignore': '../outside-rules' });
  await fs.writeFile(join(dir, '../outside-rules'), 'a.txt\n');
  await fs.writeFile(join(dir, 'rules'), 'skip.txt\n');
  const opened: string[] = [];
  patchFs('fs/promises', 'readFile', readFile => (file: unknown, ...rest: unknown[]) => {
    opened.push(String(file));
    return readFile(file, ...rest);
  });
  const refused = await runProgram(dir, async call => {
    expect(await call('Glob', { pattern: '*.txt' })).toMatchObject({ ok: false, code: 'RUN_WORKSPACE_BOUNDARY' });
    expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'NESTED_CALL_STOPPED' });
  });
  expect(refused.result.success).toBe(false);
  expect(opened.filter(file => /ignore|rules/.test(file))).toEqual([]);
  // Not asked for, so not looked at.
  expect((await listing(dir, { pattern: '*.txt', respect_gitignore: false })).reply.data.paths).toEqual(['a.txt', 'skip.txt']);
  await fs.rm(join(dir, '.gitignore'));
  await fs.symlink('rules', join(dir, '.gitignore'));
  expect((await listing(dir, { pattern: '*.txt' })).reply.data.paths).toEqual(['a.txt']);
});

it.each([
  ['before they are opened', 'realpath', '.gitignore'],
  ['while they are read', 'open', 'rules'],
])('stops when a link to ignore rules moves outside after the folder was admitted, %s', async (_label, operation, name) => {
  const dir = await tree(['a.txt', 'skip.txt', 'rules'], { '.gitignore': 'rules' });
  await fs.writeFile(join(dir, 'rules'), 'skip.txt\n');
  await fs.writeFile(join(dir, '../outside-rules'), 'a.txt\n');
  expect((await listing(dir, { pattern: '*.txt' })).reply.data.paths).toEqual(['a.txt']);
  let moved = false;
  const opened: string[] = [];
  const move = async (file: unknown) => {
    if (moved || !String(file).endsWith(`/${name}`)) return;
    moved = true;
    await fs.rm(join(dir, '.gitignore'));
    await fs.symlink('../outside-rules', join(dir, '.gitignore'));
  };
  // Reading by path is covered too: that is how the rules would leak in.
  for (const [method, triggers] of [[operation, true], ['readFile', operation === 'realpath'], ['open', false]] as const) {
    patchFs('fs/promises', method, original => async (file: unknown, ...rest: unknown[]) => {
      if (method !== 'realpath') opened.push(String(file));
      if (triggers) await move(file);
      return original(file, ...rest);
    });
  }
  const { result, evidence } = await runProgram(dir, async call => {
    expect(await call('Glob', { pattern: '*.txt' })).toMatchObject({ ok: false, code: 'RUN_WORKSPACE_BOUNDARY' });
    expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'NESTED_CALL_STOPPED' });
  });
  expect(moved).toBe(true);
  expect(opened.filter(file => file.endsWith('outside-rules'))).toEqual([]);
  expect(result.success).toBe(false);
  expect(evidence).toMatchObject({ state: 'partial', sourceRefs: [] });
});

it.each(['EACCES', 'EPERM'])('stops when the system refuses ignore rules with %s, and takes missing rules as none', async code => {
  const dir = await tree(['a.txt', 'skip.txt']);
  await fs.writeFile(join(dir, '.gitignore'), 'skip.txt\n');
  let failures = 0;
  patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
    if (String(args[0]).endsWith('.gitignore')) {
      failures++;
      throw Object.assign(new Error(code), { code });
    }
    return open(...args);
  });
  const { result, evidence } = await runProgram(dir, async call => {
    expect(await call('Glob', { pattern: '*.txt' })).toMatchObject({ ok: false, code, retryable: false });
    expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'NESTED_CALL_STOPPED' });
  });
  expect(failures).toBe(1);
  expect(result.success).toBe(false);
  expect(evidence).toMatchObject({ state: 'partial', calls: 1, sourceRefs: [] });
  await fs.rm(join(dir, '.gitignore'));
  expect((await listing(dir, { pattern: '*.txt' })).reply.data.paths).toEqual(['a.txt', 'skip.txt']);
});

it('does not take an I/O error reading ignore rules as permission to publish the unfiltered list', async () => {
  const dir = await tree(['a.txt', 'skip.txt']);
  await fs.writeFile(join(dir, '.gitignore'), 'skip.txt\n');
  patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
    if (String(args[0]).endsWith('/.gitignore')) throw Object.assign(new Error('I/O error'), { code: 'EIO' });
    return open(...args);
  });
  const { result, evidence } = await runProgram(dir, async call => {
    expect(await call('Glob', { pattern: '*.txt' })).toEqual({
      ok: false, code: 'EIO', retryable: false, execution: 'completed',
    });
    expect(page(await call('Read', { file_path: 'a.txt' })).data.rows).toEqual([{ line: 1, text: 'a.txt' }]);
  });
  expect(result.success).toBe(true);
  expect(evidence).toMatchObject({ state: 'partial', calls: 2, unresolved: [{ code: 'EIO' }] });
});

it('reports a missing root and rejects a bad pattern without ending the program', async () => {
  const dir = await tree(['a.txt']);
  const { result, evidence } = await runProgram(dir, async call => {
    expect(await call('Glob', { pattern: '*', path: 'absent' })).toMatchObject({ ok: false, code: 'ENOENT', execution: 'completed' });
    expect(await call('Glob', { pattern: '' })).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    expect((await call('Read', { file_path: 'a.txt' })).ok).toBe(true);
  });
  expect(result.success).toBe(true);
  expect(evidence.state).toBe('partial');
});
