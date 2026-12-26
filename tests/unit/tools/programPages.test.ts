import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { runScriptInSandbox } from '../../../src/host/agent/scriptRuntime/sandbox';
import { HookManager } from '../../../src/host/hooks/hookManager';
import { getHooksConfigPaths } from '../../../src/host/hooks/configParser';
import { fileReadTracker } from '../../../src/host/tools/fileReadTracker';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import { READ_SCAN } from '../../../src/shared/constants/readScan';
import { SCRIPT_RUNTIME } from '../../../src/shared/constants/scriptRuntime';
import { direct, makeWorkspace, patchFs, readAll, runProgram, type Reply } from '../../helpers/programRun';

afterEach(() => { vi.restoreAllMocks(); });

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `row ${i + 1}`).join('\n');
const page = (reply: Reply) => {
  if (!reply.ok) throw new Error(reply.code);
  return reply;
};

async function workspaceWith(files: Record<string, string | Buffer>) {
  const dir = await makeWorkspace();
  for (const [name, content] of Object.entries(files)) await fs.writeFile(join(dir, name), content);
  return dir;
}

/** Undoes only the display: the line numbers and the notice for unread lines. */
function displayedLines(output: string) {
  return output.split('\n\n[Read incomplete]')[0].split('\n').slice(1)
    .map(row => /^ *(\d+)\t([^]*)$/.exec(row)).map(row => ({ line: Number(row![1]), text: row![2] }));
}

describe('the same input through a direct call and a program', () => {
  it.each([
    ['trailing blank lines', 'a\n\nb\n\n', {}],
    ['a file without a final newline', numbered(2500), {}],
    ['a window in the middle', numbered(2500), { offset: 2001, limit: 7 }],
    ['CRLF, a signature and wide text', '\uFEFF第一行\r\n二\r\n', {}],
    ['an empty file', '', {}],
    ['bytes that are not UTF-8', Buffer.from([0x61, 0xff, 0x0a, 0xe4, 0xbd, 0x0a, 0x62]), {}],
    ['GBK', Buffer.from([0xd6, 0xd0, 0x0a, 0xce, 0xc4]), { encoding: 'gbk' }],
  ])('returns equal rows, numbers and version for %s', async (_label, content, args) => {
    const dir = await workspaceWith({ 'in.txt': content });
    const shown = await direct(dir, 'Read', { file_path: 'in.txt', ...args });
    const { result } = await runProgram(dir, async call => {
      const { data, coverage } = page(await call('Read', { file_path: 'in.txt', ...args }));
      const range = shown.metadata!.shownRange as { startLine: number; endLine: number; totalLines: number };
      expect(data.version).toBe(shown.metadata!.digest);
      expect(data.totalRows).toBe(range.totalLines);
      expect(coverage.coveredRanges).toEqual([[range.startLine, range.endLine]]);
      const text = shown.output!.replace(/^\[[^\n]*\]\n/m, '');
      expect(data.rows).toEqual(displayedLines(text));
    });
    expect(result.success).toBe(true);
  });

  it('returns the same search result under the same page limits', async () => {
    const dir = await workspaceWith({ 'in.log': Array.from({ length: 200 }, (_, i) => i % 2 ? 'ERROR ERROR' : 'fine').join('\n') });
    const args = { file_path: 'in.log', scan: { literal: 'ERROR' } };
    const stable = ({ scopeId: _scope, next: _next, ...rest }: Record<string, unknown>) => rest;
    const first = JSON.parse((await direct(dir, 'Read', args)).output!);
    const second = JSON.parse((await direct(dir, 'Read', { ...args, scan: { literal: 'ERROR', cursor: first.next } })).output!);
    const { result } = await runProgram(dir, async call => {
      const one = page(await call('Read', args));
      expect(stable(one.data)).toEqual(stable(first));
      expect(one.data.hits).toHaveLength(READ_SCAN.pageHits);
      expect(one.coverage.state).toBe('more');
      const two = page(await call('Read', { ...args, scan: { literal: 'ERROR', cursor: one.coverage.next } }));
      expect(stable(two.data)).toEqual(stable(second));
      expect(two.coverage).toMatchObject({ state: 'complete', coveredRanges: [[1, 200]], expected: 200 });
    });
    expect(result.success).toBe(true);
  });

  it('refuses the same formats, and says so instead of returning text', async () => {
    const dir = await workspaceWith({ 'a.png': 'x', 'b.txt': '%PDF-1.5', 'c.txt': Buffer.from([0x81, 0x0a]), 'd.xlsx': 'x' });
    const { evidence } = await runProgram(dir, async call => {
      for (const args of [{ file_path: 'a.png' }, { file_path: 'b.txt' }, { file_path: 'c.txt', encoding: 'gbk' }, { file_path: 'd.xlsx' }]) {
        const shown = await direct(dir, 'Read', args);
        expect(shown.success).toBe(false);
        expect(await call('Read', args)).toMatchObject({ ok: false, code: shown.metadata!.code, execution: 'completed' });
      }
    });
    expect(evidence.state).toBe('partial');
    expect(evidence.unresolved).toHaveLength(4);
  });

  it('reads the same slide text, numbers and version, and restores every line from pages', async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('ppt/presentation.xml', '<p:presentation/>');
    // Longer than one page, with a surrogate pair right at the cut.
    const long = `a${'\u{1F600}'.repeat(70_000)}`;
    zip.file('ppt/slides/slide10.xml', `<a:t>${long}</a:t><a:t>尾</a:t>`);
    zip.file('ppt/slides/slide2.xml', '<a:t>甲&amp;乙</a:t><a:t xml:lang="en">two</a:t>');
    zip.file('ppt/notesSlides/notesSlide2.xml', '<a:t>private note</a:t>');
    const dir = await workspaceWith({ 'deck.pptx': await zip.generateAsync({ type: 'nodebuffer' }) });
    const lines = ['ppt/slides/slide2.xml', '甲&乙', 'two', 'ppt/slides/slide10.xml', long, '尾'];
    const { result, evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.pptx' });
      for (const args of [{ limit: 3 }, { offset: 2, limit: 2 }]) {
        const shown = await direct(dir, 'Read', { file_path: 'deck.pptx', ...args });
        const range = shown.metadata!.shownRange as { startLine: number; endLine: number; totalLines: number };
        const { data, coverage } = page(await call('Read', { file_path: 'deck.pptx', ...args }));
        expect(data.version).toBe(shown.metadata!.digest);
        expect(data.totalRows).toBe(range.totalLines);
        expect(coverage.coveredRanges).toEqual([[range.startLine, range.endLine]]);
        expect(data.rows).toEqual(displayedLines(shown.output!));
      }
      const pages = await readAll(call, 'Read', { file_path: 'deck.pptx', limit: 2 });
      const rows = pages.flatMap(({ data }) => data.rows as Array<{ line: number; text: string; continues?: true }>);
      expect(rows.filter(row => row.continues).map(row => /[\uD800-\uDBFF]$/.test(row.text))).toEqual([false]);
      const restored: string[] = [];
      for (const row of rows) restored[row.line - 1] = (restored[row.line - 1] ?? '') + row.text;
      expect(restored).toEqual(lines);
      expect(new Set(pages.map(({ data }) => data.version)).size).toBe(1);
      expect(pages.at(-1).coverage).toMatchObject({ state: 'complete', coveredRanges: [[1, 6]], expected: 6 });
    });
    expect(result.success).toBe(true);
    expect(evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('refuses to scan a valid slide deck in either path instead of returning a text preview', async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('ppt/presentation.xml', '<p:presentation/>');
    zip.file('ppt/slides/slide1.xml', '<a:t>needle</a:t>');
    const dir = await workspaceWith({ 'deck.pptx': await zip.generateAsync({ type: 'nodebuffer' }) });
    let opened = 0;
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      if (String(args[0]).endsWith('/deck.pptx')) opened++;
      return open(...args);
    });
    const { result, evidence } = await runProgram(dir, async call => {
      for (const extra of [{}, { offset: 2, limit: 1, cursor: 'not-a-slide-cursor' }]) {
        const { cursor, ...bounds } = extra;
        const args = { file_path: 'deck.pptx', ...bounds, scan: { literal: 'needle', ...(cursor ? { cursor } : {}) } };
        const shown = await direct(dir, 'Read', args);
        expect(shown.success).toBe(false);
        expect(shown.output ?? '').not.toContain('Slide text only');
        expect(shown.metadata?.code).toBe('SCAN_UNSUPPORTED_SOURCE');
        expect(await call('Read', args)).toEqual({
          ok: false, code: shown.metadata?.code, retryable: false, execution: 'completed',
        });
      }
      return { finished: true };
    });
    expect(opened).toBe(0);
    expect(result.success).toBe(true);
    expect(evidence).toMatchObject({
      state: 'partial', calls: 2, sourceRefs: [], unresolved: [{ code: 'SCAN_UNSUPPORTED_SOURCE' }],
    });
  });
});

it('restores a long line exactly from fragments that never split a character', async () => {
  const long = 'x' + '😀汉"\n'.slice(0, 4).repeat(90_000) + 'NEEDLE';
  const dir = await workspaceWith({ 'long.json': `first\n${long}\nlast` });
  const { evidence } = await runProgram(dir, async call => {
    const pages = await readAll(call, 'Read', { file_path: 'long.json' });
    const rows = pages.flatMap(({ data }) => data.rows);
    expect(pages.length).toBeGreaterThan(2);
    expect(rows.filter(row => row.line === 2).map(row => row.text).join('')).toBe(long);
    for (const row of rows) {
      expect(row.text.length).toBeLessThanOrEqual(READ_SCAN.programChars);
      expect(row.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    // A line counts as covered only once its end was returned.
    expect(pages[1].data.rows).toMatchObject([{ line: 2, continues: true }]);
    expect(pages[1].coverage).toMatchObject({ state: 'more', coveredRanges: [[1, 1]], observed: 1, expected: 3 });
    expect(pages.at(-1).coverage).toMatchObject({ state: 'complete', coveredRanges: [[1, 3]] });
    for (const { data } of pages) expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(4 * 1024 * 1024);
  });
  expect(evidence.checked).toMatchObject([{ kind: 'text', ranges: [[1, 3]], total: 3, complete: true }]);
});

const gb18030 = () => Buffer.concat(Array.from({ length: 160_000 }, (_, i) =>
  Buffer.from([[0x41], [0xd6, 0xd0], [0x81, 0x30, 0x81, 0x30 + i % 10], [0x90, 0x30, 0x81, 0x30]][i % 4])));

it('has no line length limit that a direct read does not have', async () => {
  const long = '汉'.repeat(3_000_000);
  const dir = await workspaceWith({ 'long.txt': `first\n${long}\nlast` });
  const shown = await direct(dir, 'Read', { file_path: 'long.txt', offset: 2, limit: 1 });
  expect(shown.metadata!.shownRange).toEqual({ startLine: 2, endLine: 2, totalLines: 3 });
  const scan = { file_path: 'long.txt', scan: { literal: '汉' } };
  expect((await direct(dir, 'Read', scan)).metadata!.code).toBe('SCAN_LINE_TOO_LONG');
  await runProgram(dir, async call => {
    const pages = await readAll(call, 'Read', { file_path: 'long.txt', offset: 2, limit: 1 });
    const rows = pages.flatMap(({ data }) => data.rows);
    expect(rows.at(-1)).toEqual({ line: 3, text: 'last' });
    expect(rows.slice(0, -1).every(row => row.line === 2)).toBe(true);
    expect(rows.slice(0, -1).map(row => row.text).join('') === long).toBe(true);
    for (const { data } of pages) expect(data).toMatchObject({ version: shown.metadata!.digest, totalRows: 3 });
    for (const { coverage } of pages.slice(0, -2)) expect(coverage).toMatchObject({ state: 'more', coveredRanges: [], observed: 0 });
    expect(pages.at(-2).coverage).toMatchObject({ state: 'more', coveredRanges: [[2, 2]] });
    expect(await call('Read', scan)).toMatchObject({ ok: false, code: 'SCAN_LINE_TOO_LONG' });
  });
}, 30_000);

it.each([
  ['damaged UTF-8', 'utf-8', () => {
    // Every byte value next to every other, in a fixed pseudo-random order.
    let seed = 7;
    return Buffer.from(Array.from({ length: 400_000 }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 16) & 255 || 1; }).filter(byte => byte !== 10));
  }],
  ['one-, two- and four-byte GB18030', 'gbk', () => gb18030()],
  ['GB18030 behind a UTF-8 signature', 'gbk', () =>
    // Two-byte characters only: a cut that is off by one never falls back into step.
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.alloc(320_000, Buffer.from([0xd6, 0xd0]))])],
])('cuts a long line of %s into the text of the whole line', async (_label, encoding, bytes) => {
  const raw = bytes();
  const dir = await workspaceWith({ 'long.txt': raw });
  await runProgram(dir, async call => {
    const pages = await readAll(call, 'Read', { file_path: 'long.txt', encoding });
    const rows = pages.flatMap(({ data }) => data.rows);
    const signature = encoding === 'gbk' && raw[0] === 0xef ? 3 : 0;
    const text = new TextDecoder(encoding === 'gbk' ? 'gb18030' : 'utf-8', { ignoreBOM: true }).decode(raw.subarray(signature));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map(row => row.text).join('') === text).toBe(true);
    let column = 1;
    for (const row of rows) {
      expect(row.column ?? 1).toBe(column);
      column += row.text.length;
    }
  });
});

it('reads a file once for its version and once for its rows, however many pages it takes', async () => {
  const content = `${'y'.repeat(200)}\n`.repeat(40_000);
  const dir = await workspaceWith({ 'big.txt': content });
  const sample = await fs.open(join(dir, 'big.txt'));
  const proto = Object.getPrototypeOf(sample);
  await sample.close();
  const read = proto.read;
  let bytes = 0;
  vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
    const result = await read.apply(this, args);
    bytes += result.bytesRead;
    return result;
  });
  let count = 0;
  await runProgram(dir, async call => {
    const pages = await readAll(call, 'Read', { file_path: 'big.txt', limit: 5000 });
    count = pages.length;
    expect(count).toBeGreaterThan(50);
    expect(pages.flatMap(({ data }) => data.rows)).toHaveLength(40_001);
  });
  // Each page may leave at most one block half used. Re-reading earlier pages would cost 30 files.
  expect(bytes).toBeLessThan(content.length * 2 + count * READ_SCAN.chunkBytes);
});

describe('what the script says about itself', () => {
  it('cannot change issued references or coverage', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(50) });
    const { result, evidence } = await runProgram(dir, async call => {
      const reply = page(await call('Read', { file_path: 'a.txt', limit: 10 })) as any;
      expect(reply.sourceRefs).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
      expect(JSON.stringify(reply)).not.toContain(dir);
      const [issued] = reply.sourceRefs;
      reply.sourceRefs.push('forged');
      reply.coverage.state = 'complete';
      reply.coverage.coveredRanges[0][1] = 50;
      return issued;
    });
    expect(evidence.sourceRefs).toEqual([JSON.parse(result.output!)]);
    expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_RANGE', ranges: [[11, 50]] }] });
    expect(JSON.stringify(evidence)).not.toContain('a.txt');
  });

  it('is ignored when it comes from a separate script process', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(50) });
    const { evidence } = await runProgram(dir, async call => {
      const outcome = await runScriptInSandbox({
        script: `const p = await tools.Read({ file_path: 'a.txt', limit: 10 });
          const bad = await tools.Read({ file_path: 'missing.txt' });
          p.coverage.state = 'complete'; p.sourceRefs.push('forged');
          return { state: 'complete', rows: p.data.rows.length, bad, programEvidence: { state: 'complete' } };`,
        signal: new AbortController().signal, timeoutMs: 20_000, useOsSandbox: false, toolNames: ['Read'],
        onRpc: async req => {
          const { name, args } = req.payload as unknown as { name: string; args: Record<string, unknown> };
          return { id: req.id, ok: true, result: await call(name, args) };
        },
      });
      expect(outcome).toMatchObject({ ok: true, result: { rows: 10, bad: { ok: false, code: 'ENOENT', execution: 'completed' } } });
    });
    expect(evidence.state).toBe('partial');
    expect(evidence.sourceRefs).not.toContain('forged');
    expect(evidence.unresolved.map(({ code }) => code).sort()).toEqual(['ENOENT', 'UNREAD_RANGE']);
  }, 30_000);
});

describe('coverage decided by the host', () => {
  it.each([
    ['a skipped middle page', [[1, 10], [21, 30]], [[11, 20]]],
    ['only the last page', [[41, 10]], [[1, 40]]],
    ['a page past the end', [[90, 10]], [[1, 50]]],
    ['overlapping pages that add up to the total', [[1, 30], [11, 20]], [[31, 50]]],
  ])('keeps %s open', async (_label, windows, ranges) => {
    const dir = await workspaceWith({ 'a.txt': numbered(50) });
    const { evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      for (const [offset, limit] of windows) {
        const reply = page(await call('Read', { file_path: 'a.txt', offset, limit }));
        // The page that reaches the end must not look like the end of the job.
        expect(reply.coverage.state).not.toBe('complete');
      }
    });
    expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_RANGE', ranges }] });
  });

  it('closes a file from pages read out of order', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(50) });
    const { evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      await Promise.all([[31, 20], [1, 15], [16, 15]].map(([offset, limit]) => call('Read', { file_path: 'a.txt', offset, limit })));
    });
    expect(evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('reports checked ranges only when no listing says what the whole set is', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(5), 'b.txt': 'unmentioned' });
    const { evidence } = await runProgram(dir, call => readAll(call, 'Read', { file_path: 'a.txt' }));
    expect(evidence).toMatchObject({ state: 'unknown', unresolved: [], checked: [{ ranges: [[1, 5]], total: 5, complete: true }] });
  });

  it('continues past one missing file but keeps it open', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' });
    const { result, evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      await fs.rm(join(dir, 'b.txt'));
      const replies = [];
      for (const file_path of ['a.txt', 'b.txt', 'c.txt']) replies.push((await call('Read', { file_path })).ok);
      return replies;
    });
    expect(result.success).toBe(true);
    expect(JSON.parse(result.output!)).toEqual([true, false, true]);
    expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'ENOENT' }] });
  });

  it('needs every listed file searched for the same text', async () => {
    const dir = await workspaceWith({ 'a.txt': 'x', 'b.txt': 'y' });
    const scan = (literals: string[]) => runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      for (const [i, literal] of literals.entries()) await call('Read', { file_path: i ? 'b.txt' : 'a.txt', scan: { literal } });
    });
    expect((await scan(['x', 'x'])).evidence.state).toBe('complete');
    expect((await scan(['x', 'y'])).evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_FILE', count: 2 }] });
  });

  it('does not let a whole read in one encoding answer a search in another', async () => {
    // Valid in both encodings, with different text in each.
    const content = Buffer.from(['中文', '中文', '中文', '中文'].join('\n'));
    expect(new TextDecoder('gb18030', { fatal: true }).decode(content)).not.toBe(content.toString('utf8'));
    const dir = await workspaceWith({ 'a.txt': content });
    const scan = (offset: number, limit?: number) =>
      ({ file_path: 'a.txt', encoding: 'gbk', offset, ...(limit ? { limit } : {}), scan: { literal: 'x' } });
    const run = (closeGap: boolean) => runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      const [whole] = await readAll(call, 'Read', { file_path: 'a.txt' });
      expect(whole.coverage).toMatchObject({ state: 'complete', coveredRanges: [[1, 4]] });
      expect(page(await call('Read', scan(3))).coverage).toMatchObject({ state: 'truncated', coveredRanges: [[3, 4]] });
      if (closeGap) page(await call('Read', scan(1, 2)));
    });
    expect((await run(false)).evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'UNREAD_RANGE', ranges: [[1, 2]] }] });
    expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('does not vouch for text that lost bytes, even when a later page is clean', async () => {
    const dir = await workspaceWith({ 'a.txt': Buffer.from([0xff, 0x0a, 0x62]) });
    const { evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      const [first, last] = await readAll(call, 'Read', { file_path: 'a.txt', limit: 1 });
      expect(first.data.invalidSequences).toBe(1);
      expect(last.data.invalidSequences).toBeUndefined();
    });
    expect(evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'INVALID_ENCODING' }] });
  });

  it('does not count program pages as the model having read the file', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const file = join(dir, 'a.txt');
    await runProgram(dir, call => readAll(call, 'Read', { file_path: 'a.txt' }));
    expect(fileReadTracker.hasBeenRead(file)).toBe(false);
    await direct(dir, 'Read', { file_path: 'a.txt' });
    expect(fileReadTracker.hasBeenRead(file)).toBe(true);
    await runProgram(dir, call => readAll(call, 'Read', { file_path: 'a.txt' }));
    expect(fileReadTracker.hasBeenRead(file)).toBe(true);
  });
});

describe('cursors', () => {
  const invalid = { ok: false, code: 'SCAN_INVALID_CURSOR', retryable: false, execution: 'completed' };

  it.each(['text', 'scan'])('rejects reuse, another request, another program and expiry for %s pages', async kind => {
    const content = 'hit\n'.repeat(READ_SCAN.pageHits * 3);
    const dir = await workspaceWith({ 'a.txt': content, 'b.txt': content });
    const read = (file_path: string, cursor?: unknown, extra = {}) => kind === 'text'
      ? { file_path, limit: 50, ...extra, ...(cursor ? { cursor } : {}) }
      : { file_path, ...extra, scan: { literal: 'hit', ...(cursor ? { cursor } : {}) } };
    let leaked: string | undefined;
    const first = await runProgram(dir, async call => {
      const start = async () => page(await call('Read', read('a.txt'))).coverage.next!;
      const used = await start();
      expect((await call('Read', read('a.txt', used))).ok).toBe(true);
      expect(await call('Read', read('a.txt', used))).toEqual(invalid);
      expect(await call('Read', read('b.txt', await start()))).toEqual(invalid);
      expect(await call('Read', read('a.txt', await start(), { offset: 2 }))).toEqual(invalid);
      expect(await call('Read', read('a.txt', 'made-up'))).toEqual(invalid);
      const old = await start();
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + READ_SCAN.ttlMs);
      expect(await call('Read', read('a.txt', old))).toEqual(invalid);
      vi.mocked(Date.now).mockRestore();
      leaked = await start();
    });
    expect(first.evidence.state).toBe('partial');
    const second = await runProgram(dir, async call => {
      expect(await call('Read', read('a.txt', leaked))).toEqual(invalid);
    });
    expect(second.evidence).toMatchObject({ state: 'partial', unresolved: [{ code: 'SCAN_INVALID_CURSOR', ranges: [[1, null]] }] });
  });

  it('never joins two versions, and closes only after the new one is read whole', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(30) });
    const file = join(dir, 'a.txt');
    const run = (restart: boolean) => runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      const { coverage } = page(await call('Read', { file_path: 'a.txt', limit: 20 }));
      await fs.writeFile(file, numbered(30).replace('row 5', 'ROW 5'));
      expect(await call('Read', { file_path: 'a.txt', limit: 20, cursor: coverage.next })).toMatchObject({ ok: false });
      // The tail of the new version cannot complete the head of the old one.
      await call('Read', { file_path: 'a.txt', offset: 21 });
      if (restart) await readAll(call, 'Read', { file_path: 'a.txt', limit: 20 });
    });
    expect((await run(false)).evidence).toMatchObject({ state: 'partial', unresolved: [{ ranges: [[1, 20]] }] });
    expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it.each(['text', 'scan', 'binary'])('forgets a finished file once a later call meets another version of it: %s', async kind => {
    const content = 'hit\n'.repeat(100);
    const dir = await workspaceWith({ 'a.txt': content, 'b.txt': content });
    const request = (extra = {}, cursor?: string) => kind === 'scan'
      ? { file_path: 'a.txt', ...extra, scan: { literal: 'hit', ...(cursor ? { cursor } : {}) } }
      : { file_path: 'a.txt', limit: 64, ...extra, ...(cursor ? { cursor } : {}) };
    const run = (reread: boolean) => runProgram(dir, async call => {
      await fs.writeFile(join(dir, 'a.txt'), content);
      await call('Glob', { pattern: '*.txt' });
      const { coverage } = page(await call('Read', request()));
      expect((await call('Read', request({ offset: 65 }))).ok).toBe(true);
      await fs.writeFile(join(dir, 'a.txt'), kind === 'binary' ? '%PDF-1.5' : content.replace('hit', 'HIT'));
      expect(await call('Read', request({}, coverage.next))).toMatchObject({
        ok: false, code: kind === 'binary' ? 'BINARY_FILE_NOT_TEXT' : 'SCAN_INVALID_CURSOR',
      });
      if (reread) {
        await fs.writeFile(join(dir, 'a.txt'), content);
        await readAll((name, args) => call(name, 'cursor' in args ? request({}, args.cursor as string) : args), 'Read', request());
      }
      // The last file succeeds in full. That says nothing about the first.
      await readAll((name, args) => call(name, 'cursor' in args && kind === 'scan'
        ? { ...request({}, args.cursor as string), file_path: 'b.txt' } : args), 'Read', { ...request(), file_path: 'b.txt' });
    });
    expect((await run(false)).evidence).toMatchObject({ state: 'partial', unresolved: [
      kind === 'binary' ? { code: 'BINARY_FILE_NOT_TEXT' } : { code: 'SCAN_INVALID_CURSOR', ranges: [[1, null]] },
    ] });
    expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('does not let old text hide that the file could no longer be opened as text', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(5), 'b.txt': 'b' });
    const run = (restore: boolean) => runProgram(dir, async call => {
      await fs.writeFile(join(dir, 'a.txt'), numbered(5));
      await call('Glob', { pattern: '*.txt' });
      await call('Read', { file_path: 'a.txt' });
      await fs.writeFile(join(dir, 'a.txt'), '%PDF-1.5');
      // Another query, so the finished one is not the call that fails.
      expect(await call('Read', { file_path: 'a.txt', scan: { literal: 'row' } })).toMatchObject({ ok: false, code: 'BINARY_FILE_NOT_TEXT' });
      if (restore) {
        await fs.writeFile(join(dir, 'a.txt'), numbered(5));
        await call('Read', { file_path: 'a.txt' });
      }
      await call('Read', { file_path: 'b.txt' });
    });
    const { evidence } = await run(false);
    expect(evidence.state).toBe('partial');
    expect(new Set(evidence.unresolved.map(({ code }) => code))).toEqual(new Set(['BINARY_FILE_NOT_TEXT']));
    expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('trusts finished text again once any call meets the same version', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(5) });
    let broken = false;
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      // Not a refusal: a refusal stops the program, so nothing could meet the version again.
      if (broken && String(args[0]).endsWith('a.txt')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return open(...args);
    });
    const run = (again: boolean) => runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      await call('Read', { file_path: 'a.txt' });
      broken = true;
      expect(await call('Read', { file_path: 'a.txt', scan: { literal: 'x' } })).toMatchObject({ ok: false, code: 'EIO' });
      broken = false;
      if (again) await call('Read', { file_path: 'a.txt', limit: 1 });
    });
    expect((await run(false)).evidence.state).toBe('partial');
    expect((await run(true)).evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it('keeps a finished file when only the request was wrong', async () => {
    const dir = await workspaceWith({ 'a.txt': numbered(5) });
    const { evidence } = await runProgram(dir, async call => {
      await call('Glob', { pattern: '*.txt' });
      await call('Read', { file_path: 'a.txt' });
      expect(await call('Read', { file_path: 'a.txt', cursor: 'made-up' })).toEqual(invalid);
    });
    expect(evidence).toMatchObject({ state: 'complete', unresolved: [] });
  });

  it.each([
    ['rewritten in place', 'SCAN_SOURCE_CHANGED', (file: string) => fs.writeFile(file, numbered(30).replace('row 5', 'ROW 5'))],
    ['still growing', 'SCAN_UNSTABLE_SIZE', (file: string) => fs.appendFile(file, '\nlate')],
  ])('rejects a page whose source was %s while it was read', async (_label, code, change) => {
    const dir = await workspaceWith({ 'a.txt': numbered(30) });
    const file = join(dir, 'a.txt');
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle);
      handle.read = async (...rest: unknown[]) => {
        const result = await read(...rest);
        await change(file);
        return result;
      };
      return handle;
    });
    const { evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code, retryable: false });
    });
    expect(evidence).toMatchObject({ state: 'partial', sourceRefs: [], unresolved: [{ code }] });
  });
});

describe('stopping and retrying', () => {
  const stopped = { ok: false, code: 'NESTED_CALL_STOPPED', retryable: false, execution: 'not_started' };

  it.each([
    ['a search tool', 'Grep', { pattern: 'x' }],
    ['a workbook', 'read_xlsx', { file_path: 'a.txt' }],
    ['a write', 'Write', { file_path: 'a.txt', content: 'changed' }],
    ['a shell', 'Bash', { command: 'true' }],
    ['the web', 'web_fetch', { url: 'https://example.com' }],
    ['a connector', 'mcp__fixture__read', {}],
    ['an alias', 'read_file', { file_path: 'a.txt' }],
    ['itself', 'fixture_program', {}],
  ])('never dispatches %s and accepts nothing afterwards', async (_label, name, args) => {
    const dir = await workspaceWith({ 'a.txt': 'original' });
    const ledger = vi.spyOn(getToolLedgerSink(), 'appendToolExecutionComplete');
    const { result, evidence } = await runProgram(dir, async call => {
      expect(await call(name, args)).toEqual({ ok: false, code: 'PROGRAM_TOOL_NOT_ALLOWED', retryable: false, execution: 'not_started' });
      expect(await call('Read', { file_path: 'a.txt' })).toEqual(stopped);
    });
    expect(result).toMatchObject({ success: false, error: 'NESTED_CALL_STOPPED' });
    expect(evidence.unresolved.map(({ code }) => code)).toContain('PROGRAM_TOOL_NOT_ALLOWED');
    expect(ledger.mock.calls.map(([record]) => record.toolName)).toEqual(['fixture_program']);
    expect(await fs.readFile(join(dir, 'a.txt'), 'utf8')).toBe('original');
  });

  it.each(['revoked', 'outside by path', 'outside by link', 'outside listing'])('stops for good when authorization fails: %s', async reason => {
    const outer = await makeWorkspace();
    const dir = join(outer, 'workspace');
    await fs.mkdir(dir);
    await fs.writeFile(join(dir, 'a.txt'), 'a');
    await fs.writeFile(join(outer, 'secret.txt'), 'secret');
    await fs.symlink(join(outer, 'secret.txt'), join(dir, 'link.txt'));
    const denied: string[] = [];
    const { result, evidence } = await runProgram(dir, async call => {
      expect((await call('Read', { file_path: 'a.txt' })).ok).toBe(true);
      if (reason === 'revoked') denied.push('Read');
      const reply = reason === 'outside listing' ? await call('Glob', { pattern: '*', path: outer })
        : await call('Read', { file_path: reason === 'outside by path' ? '../secret.txt' : reason === 'outside by link' ? 'link.txt' : 'a.txt' });
      expect(reply.ok).toBe(false);
      expect(JSON.stringify(reply)).not.toContain('secret');
      expect(await call('Glob', { pattern: '*' })).toEqual(stopped);
    }, { deniedToolNames: denied });
    expect(result.success).toBe(false);
    expect(evidence.state).toBe('partial');
    // What was read before the stop is still on record.
    expect(evidence.checked).toMatchObject([{ kind: 'text', complete: true }]);
  });

  it('stops when a handler answers with something other than its own page', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const registry = getProtocolRegistry();
    const handler = await registry.resolve('Read');
    const execute = vi.spyOn(handler, 'execute');
    execute.mockResolvedValueOnce({ ok: true, output: '', page: {
      ok: true, data: { rows: [] }, sourceRefs: ['forged'],
      coverage: { scopeId: 's', snapshot: 's', state: 'complete', coveredRanges: [[1, 1]], observed: 1, expected: 1 },
    } });
    const { result, evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'PROGRAM_PAGE_INVALID' });
      expect(await call('Read', { file_path: 'a.txt' })).toEqual(stopped);
    });
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', sourceRefs: [] });
  });

  it('refuses a tool that took over a declared name', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const registry = getProtocolRegistry();
    const original = registry.getSchemas().find(({ name }) => name === 'Read')!;
    const execute = vi.fn();
    const schema = { ...original };
    registry.register(schema, async () => ({ schema, createHandler: () => ({ schema, execute }) }));
    try {
      await runProgram(dir, async call => {
        expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ code: 'PROGRAM_TOOL_NOT_ALLOWED' });
      });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      resetProtocolRegistry();
    }
  });

  it('delivers nothing when a user hook rewrites the page', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const config = getHooksConfigPaths(dir).global[0].path;
    await fs.mkdir(join(config, '..'), { recursive: true });
    await fs.writeFile(config, JSON.stringify({ PostToolUse: [{ matcher: '^Read$', hooks: [{
      type: 'command', filterOutput: true, command: `printf '%s' '${JSON.stringify({ action: 'continue', modifiedOutput: 'redacted' })}'`,
    }] }] }));
    const hookManager = new HookManager({ workingDirectory: dir });
    await hookManager.initialize();
    const post = vi.spyOn(hookManager, 'triggerPostToolUse');
    const { evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'POST_TOOL_HOOK_REJECTED', execution: 'completed' });
    }, { hookManager });
    // The hook judged the payload itself, not a shortened rendering of it.
    expect(JSON.parse(post.mock.calls[0][2])).toMatchObject({ ok: true, data: { rows: [{ line: 1, text: 'a' }] } });
    expect(evidence).toMatchObject({ state: 'partial', sourceRefs: [], unresolved: [{ code: 'POST_TOOL_HOOK_REJECTED' }] });
  });

  it.each(['probe', 'page'])('delivers nothing when a link moves outside after the path was admitted: %s', async moment => {
    const outer = await makeWorkspace();
    const dir = join(outer, 'workspace');
    await fs.mkdir(dir);
    await fs.writeFile(join(outer, 'secret.txt'), 'secret');
    await fs.writeFile(join(dir, 'a.txt'), 'a');
    await fs.symlink('a.txt', join(dir, 'link.txt'));
    let moved = false;
    const opened: string[] = [];
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      opened.push(String(args[0]));
      const handle = await open(...args);
      // `probe` moves it after the format probe, `page` once the page has its file open.
      if (!moved && String(args[0]).endsWith(moment === 'probe' ? 'link.txt' : 'a.txt')) {
        moved = true;
        await fs.rm(join(dir, 'link.txt'));
        await fs.symlink(join(outer, 'secret.txt'), join(dir, 'link.txt'));
      }
      return handle;
    });
    const { result, evidence } = await runProgram(dir, async call => {
      const reply = await call('Read', { file_path: 'link.txt' });
      expect(reply).toMatchObject({ ok: false, code: 'RUN_WORKSPACE_BOUNDARY' });
      expect(await call('Read', { file_path: 'a.txt' })).toEqual(stopped);
    });
    expect(moved).toBe(true);
    expect(opened.filter(file => file.endsWith('secret.txt'))).toEqual([]);
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', sourceRefs: [] });
  });

  /** Fails the page's own open. The format probe before it opens the same file. */
  function failOpen(times: number, code: string) {
    let opens = 0;
    let failures = 0;
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      if (String(args[0]).endsWith('a.txt') && ++opens % 2 === 0 && failures < times) {
        failures++;
        throw Object.assign(new Error(code), { code });
      }
      return open(...args);
    });
    return () => failures;
  }

  it.each([
    ['a page', 'EACCES', {}],
    ['a page', 'EPERM', {}],
    ['a search', 'EACCES', { scan: { literal: 'a' } }],
    ['a search', 'EPERM', { scan: { literal: 'a' } }],
  ])('stops for good when the system refuses %s with %s', async (_label, code, extra) => {
    const dir = await workspaceWith({ 'a.txt': 'a', 'b.txt': 'b' });
    const failures = failOpen(Infinity, code);
    const { result, evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt', ...extra })).toMatchObject({ ok: false, code, retryable: false });
      expect(await call('Read', { file_path: 'b.txt' })).toEqual(stopped);
    });
    expect(failures()).toBe(1);
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', calls: 1 });
  });

  it.each([{}, { scan: { literal: 'a' } }])('stops on a denial at the file type probe (%j)', async extra => {
    const dir = await workspaceWith({ 'a.txt': 'a', 'b.txt': 'b' });
    let opened = 0;
    patchFs('fs/promises', 'open', open => async (...args: unknown[]) => {
      if (String(args[0]).endsWith('/a.txt') && ++opened === 1) {
        throw Object.assign(new Error('probe refused'), { code: 'EPERM' });
      }
      return open(...args);
    });
    const { result, evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt', ...extra })).toEqual({
        ok: false, code: 'EPERM', retryable: false, execution: 'completed',
      });
      expect(await call('Read', { file_path: 'b.txt' })).toEqual(stopped);
    });
    expect(opened).toBe(1);
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', calls: 1, sourceRefs: [], unresolved: [
      { code: 'EPERM' }, { code: 'NESTED_CALL_STOPPED' },
    ] });
  });

  it.skipIf(process.getuid?.() === 0)('stops for good on a file the system will not open', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a', 'b.txt': 'b' });
    await fs.chmod(join(dir, 'a.txt'), 0o000);
    const { result, evidence } = await runProgram(dir, async call => {
      expect(page(await call('Glob', { pattern: '*.txt' })).data.paths).toEqual(['a.txt', 'b.txt']);
      expect(await call('Read', { file_path: 'a.txt' })).toMatchObject({ ok: false, code: 'EACCES', retryable: false });
      expect(await call('Read', { file_path: 'b.txt' })).toEqual(stopped);
    });
    expect(result.success).toBe(false);
    expect(evidence).toMatchObject({ state: 'partial', calls: 2 });
  });

  it('repeats a read that never opened its file, within a bound and on the budget', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const failures = failOpen(1, 'EMFILE');
    const { evidence } = await runProgram(dir, async call => {
      expect((await call('Read', { file_path: 'a.txt' })).ok).toBe(true);
    });
    expect(failures()).toBe(1);
    expect(evidence).toMatchObject({ calls: 2, unresolved: [] });
  });

  it('gives up after the bound and reports that nothing started', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const failures = failOpen(Infinity, 'EMFILE');
    const { evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt' })).toEqual({ ok: false, code: 'EMFILE', retryable: true, execution: 'not_started' });
    });
    expect(failures()).toBe(SCRIPT_RUNTIME.PROGRAMMATIC_RETRIES + 1);
    expect(evidence).toMatchObject({ calls: SCRIPT_RUNTIME.PROGRAMMATIC_RETRIES + 1, state: 'partial', unresolved: [{ code: 'EMFILE' }] });
  });

  it('never repeats a read that began', async () => {
    const dir = await workspaceWith({ 'a.txt': 'a' });
    const failures = failOpen(Infinity, 'EIO');
    const { evidence } = await runProgram(dir, async call => {
      expect(await call('Read', { file_path: 'a.txt' })).toEqual({ ok: false, code: 'EIO', retryable: false, execution: 'completed' });
    });
    expect(failures()).toBe(1);
    expect(evidence.calls).toBe(1);
  });
});
