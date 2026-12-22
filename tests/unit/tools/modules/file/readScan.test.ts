import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'crypto';
import { appendFileSync, truncateSync } from 'fs';
import * as fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { registerMigratedTools } from '../../../../../src/host/tools/modules';
import { ToolRegistry } from '../../../../../src/host/tools/registry';
import { getChatUploadRoots } from '../../../../../src/host/tools/file/pathUtils';
import { fileReadTracker } from '../../../../../src/host/tools/fileReadTracker';
import { getPermissionModeManager } from '../../../../../src/host/permissions/modes';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { READ_SCAN } from '../../../../../src/shared/constants/readScan';

const registry = new ToolRegistry();
registerMigratedTools(registry);
let dir: string;
let file: string;
let ctx: ToolContext;
let controller: AbortController;

beforeEach(async () => {
  vi.stubEnv('CODE_AGENT_PTC_ENABLED', '0');
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scan-'));
  file = path.join(dir, 'events.log');
  controller = new AbortController();
  ctx = {
    workingDir: dir, sessionId: randomUUID(), abortSignal: controller.signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: () => undefined,
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await fs.rm(dir, { recursive: true, force: true });
});

async function read(scan: unknown, args = {}, context = ctx, allow = true) {
  const handler = await registry.resolve('Read');
  return handler.execute({ file_path: file, scan, ...args }, context,
    async () => allow ? { allow: true } : { allow: false, reason: 'denied' });
}

async function page(literal: string, cursor?: string, args = {}) {
  const result = await read({ literal, cursor }, args);
  if (!result.ok) throw new Error(result.error);
  return JSON.parse(String(result.output));
}

// Observe real file reads including the independent magic-byte probe.
async function observeReads(onRead: (handle: fs.FileHandle, bytes: number) => void) {
  const sample = await fs.open(file);
  const proto: { read: (buf: Buffer, offset: number, length: number, position: number) =>
    Promise<{bytesRead: number; buffer: Buffer}> } = Object.getPrototypeOf(sample);
  await sample.close();
  const original = proto.read;
  vi.spyOn(proto, 'read').mockImplementation(async function (this: fs.FileHandle, ...args) {
    const result = await original.apply(this, args);
    onRead(this, result.bytesRead);
    return result;
  });
}

describe('registered Read scan', () => {
  it('checks every line for hits and absence without granting a read receipt', async () => {
    const positions = [17, 2001, 92003];
    const input = Array.from({ length: 100000 }, (_, i) => positions.includes(i + 1) ? 'A.*' : 'a.*').join('\n');
    await fs.writeFile(file, input);
    for (const literal of ['A.*', 'absent']) {
      const result = await page(literal);
      expect(result.hits.map((hit: {line: number}) => hit.line)).toEqual(literal === 'A.*' ? positions : []);
      expect(result).toMatchObject({
        state: 'complete', termination: 'EOF', coveredRanges: [[1, 100000]], unreadRanges: [],
        source: expect.any(String), snapshot: expect.any(String),
        prefixSha256: createHash('sha256').update(input).digest('hex'),
      });
    }
    expect(fileReadTracker.getReadRecord(file)).toBeUndefined();
  });

  it('keeps path, permission, stop and binary guards', async () => {
    const scan = { literal: 'x' };
    getPermissionModeManager().markUnattendedSession(ctx.sessionId);
    expect(await read(scan, { file_path: 'relative' })).toMatchObject({ code: 'WORKING_DIRECTORY_REQUIRED' });
    expect(await read(scan, {}, ctx, false)).toMatchObject({ code: 'PERMISSION_DENIED' });
    await fs.writeFile(file, '%PDF-1.5');
    expect(await read(scan)).toMatchObject({ ok: false });
    controller.abort();
    expect(await read(scan)).toMatchObject({ code: 'ABORTED' });
  });

  it('excludes only the initial UTF-8 BOM from columns and hashes original bytes', async () => {
    const input = '\uFEFF' + 'a'.repeat(2000) + 'needle\n\uFEFFtail';
    await fs.writeFile(file, input);
    expect(await page('needle')).toMatchObject({
      hits: [{ line: 1, columns: [2001], occurrences: 1 }],
      matchingLines: 1, occurrences: 1, state: 'complete',
      prefixSha256: createHash('sha256').update(input).digest('hex'),
    });
    expect(await page('\uFEFF')).toMatchObject({ hits: [{ line: 2, columns: [1] }], occurrences: 1 });
  });

  it('preserves missing file and expired upload errors', async () => {
    const scan = { literal: 'item' };
    expect(await read(scan)).toMatchObject({ ok: false, code: 'ENOENT' });
    const missing = path.join(getChatUploadRoots()[0], randomUUID(), 'missing.txt');
    expect(await read(scan, { file_path: missing })).toMatchObject({
      ok: false, code: 'ENOENT', meta: { hostReason: expect.any(Object) },
    });
    expect(await read(scan, { file_path: dir })).toMatchObject({ code: 'SCAN_UNSUPPORTED_SOURCE' });
  });

  it('decodes split UTF-8, CRLF, trailing blank lines and non-overlapping repeats beyond the preview', async () => {
    const width = READ_SCAN.chunkBytes - 1;
    await fs.writeFile(file, 'x'.repeat(width) + '汉汉汉汉汉\r\n\r\n\n');
    expect(await page('汉汉')).toMatchObject({
      coveredRanges: [[1, 3]], matchingLines: 1, occurrences: 2,
      hits: [{ line: 1, columns: [width + 1, width + 3], occurrences: 2 }],
    });
    expect(await page('汉', undefined, { file_path: file + ' lines 2-2' })).toMatchObject({
      coveredRanges: [[2, 2]], matchingLines: 0, termination: 'range_end',
    });
    await fs.writeFile(file, '');
    expect(await page('x')).toMatchObject({ coveredRanges: [], state: 'complete', termination: 'EOF' });
  });

  it('distinguishes clipped positions from coverage and rejects malformed requests', async () => {
    await fs.writeFile(file, 'x'.repeat(10000));
    expect(await page('x')).toMatchObject({ positionsTruncated: true, occurrences: 10000, matchingLines: 1 });
    for (const options of [{ literal: '' }, { literal: 'a\nb' }, { literal: 'x', regex: true }, null]) {
      expect(await read(options)).toMatchObject({ code: 'INVALID_ARGS' });
    }
    expect(await read({ literal: 'x' }, { limit: 0 })).toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('decodes split GBK and refuses malformed input', async () => {
    const prefix = Buffer.alloc(READ_SCAN.chunkBytes - 1, 65);
    await fs.writeFile(file, Buffer.concat([prefix, Buffer.from([0xd6, 0xd0])]));
    expect(await page('中', undefined, { encoding: 'gbk' })).toMatchObject({
      hits: [{ line: 1, columns: [prefix.length + 1] }],
    });
    expect(await read({ literal: 'x' })).toMatchObject({ ok: false, code: 'SCAN_INVALID_ENCODING' });
    await fs.writeFile(file, Buffer.from([0x81]));
    expect(await read({ literal: 'x' }, { encoding: 'gbk' })).toMatchObject({ code: 'SCAN_INVALID_ENCODING' });
  });

  it('binds cursor to identity, session, query, range, encoding and version, refusing skips and replay', async () => {
    const input = 'X\n'.repeat(200);
    await fs.writeFile(file, input);
    const other = path.join(dir, 'other.log');
    await fs.writeFile(other, input);
    const first = await page('X');
    const scan = { literal: 'X', cursor: first.next };
    expect(first).toMatchObject({ state: 'more', unreadRanges: [[65, null]] });
    expect(await read(scan, {}, ctx, false)).toMatchObject({ code: 'PERMISSION_DENIED' });
    for (const args of [{ file_path: other }, { offset: 2 }, { limit: 100 }, { encoding: 'gbk' }]) {
      expect(await read(scan, args)).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    }
    expect(await read(scan, {}, { ...ctx, sessionId: randomUUID() })).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    expect(await read({ ...scan, literal: 'Y' })).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    expect(await read({ ...scan, cursor: randomUUID() })).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    const second = await page('X', first.next);
    expect(second).toMatchObject({ scopeId: first.scopeId, pageRanges: [[65, 128]], state: 'more' });
    expect(await read(scan)).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    await fs.writeFile(file, input.replace('X', 'Y'));
    expect(await read({ ...scan, cursor: second.next })).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
    const fresh = await page('X');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + READ_SCAN.ttlMs + 1);
    expect(await read({ ...scan, cursor: fresh.next })).toMatchObject({ code: 'SCAN_INVALID_CURSOR' });
  });

  it('reads consecutive pages linearly, including probes', async () => {
    const row = 'x'.repeat(4095) + '\n';
    const input = row.repeat(4096);
    await fs.writeFile(file, input);
    let actualBytes = 0;
    await observeReads((_, bytes) => { actualBytes += bytes; });
    const start = performance.now();
    let cursor: string | undefined;
    let pages = 0;
    let total = 0;
    let position = 1;
    do {
      const result = await page('x', cursor);
      total += result.bytesRead;
      expect(result.pageRanges[0][0]).toBe(position);
      position = result.pageRanges[0][1] + 1;
      expect(result.coveredRanges).toEqual([[1, position - 1]]);
      cursor = result.next;
      expect(result.state).toBe(cursor ? 'more' : 'complete');
      if (!cursor) {
        expect(result.matchingLines).toBe(4096);
        expect(result.prefixSha256).toBe(createHash('sha256').update(input).digest('hex'));
      }
      expect(++pages).toBeLessThan(100);
    } while (cursor);
    expect(total).toBe(input.length);
    expect(actualBytes).toBeGreaterThanOrEqual(total);
    expect(actualBytes).toBeLessThan(total * 1.01);
    process.stdout.write(JSON.stringify({ pages, total, actualBytes, ms: performance.now() - start,
      maxRSSKiB: process.resourceUsage().maxRSS }) + '\n');
  });

  it.each(['truncate', 'append'])('refuses mid-page change: %s', async action => {
    await fs.writeFile(file, 'x\n'.repeat(100000));
    let changed = false;
    await observeReads((_, bytes) => {
      if (changed || bytes <= 16) return;
      changed = true;
      if (action === 'truncate') truncateSync(file);
      else appendFileSync(file, 'new');
    });
    expect(await read({ literal: 'none' })).toMatchObject({
      ok: false, code: action === 'truncate' ? 'SCAN_NO_PROGRESS' : 'SCAN_UNSTABLE_SIZE',
      error: expect.stringContaining('unreadRanges'),
    });
  });

  it('refuses over-budget lines instead of treating a prefix as EOF', async () => {
    await fs.writeFile(file, 'x'.repeat(READ_SCAN.maxLineBytes + 1));
    expect(await read({ literal: 'none' })).toMatchObject({ ok: false, code: 'SCAN_LINE_TOO_LONG' });
  });

  it('closes the live descriptor on mid-read cancellation', async () => {
    await fs.writeFile(file, 'x\n'.repeat(100000));
    const handles = new Set<fs.FileHandle>();
    await observeReads((handle, bytes) => {
      handles.add(handle);
      if (bytes > 16) controller.abort();
    });
    expect(await read({ literal: 'none' })).toMatchObject({ ok: false, code: 'ABORTED' });
    expect(handles.size).toBeGreaterThan(1);
    for (const handle of handles) expect(handle.fd).toBe(-1);
  });
});
