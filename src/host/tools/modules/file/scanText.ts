import { createHash, randomUUID } from 'crypto';
import type { BigIntStats } from 'fs';
import * as fs from 'fs/promises';
import type { ToolContext } from '../../../protocol/tools';
import { READ_SCAN as limits } from '../../../../shared/constants/readScan';

interface Request {
  file: string;
  encoding: 'utf-8' | 'gbk';
  start: number;
  end: number | null;
  literal: string;
  cursor?: string;
}

interface Hit {
  line: number;
  text: string;
  occurrences: number;
  columns: () => Generator<number>;
}

function initialState(binding: string) {
  return {
    binding, expires: 0, scopeId: randomUUID(),
    hash: createHash('sha256'), pending: Buffer.alloc(0),
    position: 0, lines: 0, matchingLines: 0, occurrences: 0,
  };
}

type State = ReturnType<typeof initialState>;
const cursors = new Map<string, State>();

function resume(binding: string, cursor?: string) {
  if (cursor === undefined) return initialState(binding);
  const state = cursors.get(cursor);
  if (!state || state.expires <= Date.now() || state.binding !== binding) {
    throw new Error('SCAN_INVALID_CURSOR');
  }
  // Single-use claim before any await. A failed page must restart.
  cursors.delete(cursor);
  return state;
}

function save(state: State) {
  const now = Date.now();
  for (const [key, entry] of cursors) {
    if (entry.expires <= now || cursors.size >= limits.cursors) cursors.delete(key);
  }
  const cursor = randomUUID();
  state.expires = now + limits.ttlMs;
  cursors.set(cursor, state);
  return cursor;
}

function version(stat: BigIntStats) {
  if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('SCAN_UNSUPPORTED_SOURCE');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function match(text: string, literal: string, line: number): Hit | undefined {
  const first = text.indexOf(literal);
  if (first < 0) return;
  // Keep all locations reproducible without allocating one object per occurrence.
  function* columns() {
    for (let i = first; i >= 0; i = text.indexOf(literal, i + literal.length)) yield i + 1;
  }
  let occurrences = 0;
  for (let i = first; i >= 0; i = text.indexOf(literal, i + literal.length)) occurrences++;
  return { line, text, columns, occurrences };
}

async function readPage(handle: fs.FileHandle, size: number, state: State, req: Request, signal: AbortSignal) {
  const decoder = new TextDecoder(req.encoding === 'gbk' ? 'gb18030' : 'utf-8', {
    fatal: true, ignoreBOM: true,
  });
  const hits: Hit[] = [];
  const firstByte = state.position;
  const firstLine = Math.max(req.start, state.lines + 1);
  let bytesRead = 0;
  let partial = '';
  let lineBytes = 0;
  let pageFull = false;
  // LF is never a continuation byte in either encoding. Only checkpoint at
  // whole lines, retaining at most one unread chunk and no open descriptor.
  while (state.position < size && state.lines !== req.end) {
    signal.throwIfAborted();
    let chunk = state.pending;
    if (!chunk.length) {
      const buf = Buffer.alloc(Math.min(limits.chunkBytes, size - state.position));
      const read = await handle.read(buf, 0, buf.length, state.position);
      signal.throwIfAborted();
      if (!read.bytesRead) throw new Error('SCAN_NO_PROGRESS');
      bytesRead += read.bytesRead;
      chunk = buf.subarray(0, read.bytesRead);
    }
    let offset = 0;
    while (offset < chunk.length) {
      const lf = chunk.indexOf(10, offset);
      const end = lf < 0 ? chunk.length : lf + 1;
      const more = lf < 0 && state.position + end < size;
      let bytes = chunk.subarray(offset, lf < 0 ? end : lf);
      lineBytes += bytes.length;
      if (lineBytes > limits.maxLineBytes) throw new Error('SCAN_LINE_TOO_LONG');
      // Strip the signature once, before either decoder. The digest still
      // covers the original chunk, and later U+FEFF characters are data.
      if (!state.position && !offset && bytes[0] === 0xef) {
        if (more && bytes.length < 3) throw new Error('SCAN_SHORT_SIGNATURE');
        if (bytes[1] === 0xbb && bytes[2] === 0xbf) {
          bytes = bytes.subarray(3);
        }
      }
      try {
        partial += decoder.decode(bytes, { stream: more });
      } catch {
        throw new Error('SCAN_INVALID_ENCODING');
      }
      offset = end;
      if (more) break;
      state.lines++;
      if (state.lines >= req.start) {
        const text = lf >= 0 && partial.endsWith('\r') ? partial.slice(0, -1) : partial;
        const hit = match(text, req.literal, state.lines);
        if (hit) {
          hits.push(hit);
          state.matchingLines++;
          state.occurrences += hit.occurrences;
        }
      }
      partial = '';
      lineBytes = 0;
      pageFull = state.lines === req.end || hits.length >= limits.pageHits ||
          (state.lines >= req.start && state.position + offset - firstByte >= limits.pageBytes);
      if (pageFull) break;
    }
    state.hash.update(chunk.subarray(0, offset));
    state.position += offset;
    state.pending = chunk.subarray(offset);
    if (pageFull) break;
  }
  const eof = state.position === size;
  // A virtual file may advertise zero size despite yielding data.
  if (eof && (await handle.read(Buffer.alloc(1), 0, 1, size)).bytesRead) throw new Error('SCAN_UNSTABLE_SIZE');
  const complete = eof || state.lines === req.end;
  if (!complete && state.lines < firstLine) throw new Error('SCAN_NO_PROGRESS');
  const range = (from: number) => state.lines >= from ? [[from, state.lines]] : [];
  return {
    hits, bytesRead, scopeId: state.scopeId,
    matchingLines: state.matchingLines, occurrences: state.occurrences,
    requested: [req.start, req.end], pageRanges: range(firstLine),
    // Single-use continuation fixes the next line to priorEnd + 1, so
    // the union is always a single interval (or empty beyond EOF).
    coveredRanges: range(req.start), unreadRanges: complete ? [] : [[state.lines + 1, req.end]],
    state: complete ? 'complete' : 'more',
    termination: eof ? 'EOF' : complete ? 'range_end' : 'page_limit',
    digestBytes: state.position, prefixSha256: state.hash.copy().digest('hex'),
  };
}

/** Call only after Read authorization and binary checks. */
export async function scanText(req: Request, ctx: ToolContext) {
  const canonical = await fs.realpath(req.file);
  const before = await fs.stat(req.file, { bigint: true });
  const stamp = version(before);
  const source = createHash('sha256').update(canonical).digest('hex');
  const snapshot = createHash('sha256').update(stamp).digest('hex');
  const binding = createHash('sha256').update(JSON.stringify([ctx.sessionId, ctx.agentId, ctx.workingDir, source, snapshot,
    req.literal, req.encoding, req.start, req.end])).digest('hex');
  const state = resume(binding, req.cursor);
  const handle = await fs.open(req.file, 'r');
  try {
    if (version(await handle.stat({ bigint: true })) !== stamp) throw new Error('SCAN_SOURCE_CHANGED');
    const page = await readPage(handle, Number(before.size), state, req, ctx.abortSignal);
    if (version(await handle.stat({ bigint: true })) !== stamp ||
        version(await fs.stat(req.file, { bigint: true })) !== stamp || await fs.realpath(req.file) !== canonical) {
      throw new Error('SCAN_SOURCE_CHANGED');
    }
    ctx.abortSignal.throwIfAborted();
    return { ...page, source, snapshot, encoding: req.encoding, next: page.state === 'more' ? save(state) : undefined };
  } finally {
    await handle.close();
  }
}
