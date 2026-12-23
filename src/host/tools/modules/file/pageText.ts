import { createHash } from 'crypto';
import type * as fs from 'fs/promises';
import type { ProgramRange, ToolContext } from '../../../protocol/tools';
import { READ_SCAN as limits } from '../../../../shared/constants/readScan';
import { decodeUtf8, TextDecodeError } from '../../../utils/decodeText';
import { PageCursors, pageBinding } from './pageCursors';
import { withStableSource } from './scanText';

interface Request {
  file: string;
  encoding: 'utf-8' | 'gbk';
  start: number;
  limit: number;
  cursor?: string;
}

/** Rows split on LF exactly like a direct Read. Joining `text` restores the line. */
interface Row {
  line: number;
  text: string;
  /** 1-based UTF-16 column, present when the text does not start the line. */
  column?: number;
  /** The rest of this line opens the next page. */
  continues?: true;
}

interface Position {
  /** Byte offset of the first unit not returned yet. */
  offset: number;
  line: number;
  /** UTF-16 units of `line` already returned. */
  column: number;
}

interface State extends Position {
  digest: string;
  total: number;
  endsWithNewline: boolean;
  /** Last line returned to its end, or `start - 1`. */
  done: number;
}

const cursors = new PageCursors<State>();
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const withoutBom = (bytes: Buffer) => bytes.subarray(0, 3).equals(BOM) ? bytes.subarray(3) : bytes;

async function* chunks(handle: fs.FileHandle, offset: number, size: number, signal: AbortSignal) {
  while (offset < size) {
    signal.throwIfAborted();
    const buffer = Buffer.alloc(Math.min(limits.chunkBytes, size - offset));
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, offset + filled);
      if (!bytesRead) throw new Error('SCAN_NO_PROGRESS');
      filled += bytesRead;
    }
    yield { bytes: buffer, offset };
    offset += filled;
  }
  signal.throwIfAborted();
  // A virtual file may advertise a size smaller than what it yields.
  if ((await handle.read(Buffer.alloc(1), 0, 1, size)).bytesRead) throw new Error('SCAN_UNSTABLE_SIZE');
}

/** The largest cut up to `limit` that separates two characters. `bytes` is longer and starts on one, after any signature. */
function characterCut(bytes: Buffer, limit: number, encoding: Request['encoding'], fileStart: boolean): number {
  if (encoding === 'gbk') {
    for (let at = fileStart ? bytes.length - withoutBom(bytes).length : 0; ;) {
      const size = bytes[at] < 0x81 ? 1 : bytes[at + 1] >= 0x30 && bytes[at + 1] <= 0x39 ? 4 : 2;
      if (at + size > limit) return at;
      at += size;
    }
  }
  // No character has four continuation bytes, so four in a row end one before
  // `limit`. That holds for damaged text too: each side decodes as it would joined.
  for (let at = limit; at > limit - 4; at--) if ((bytes[at] & 0xc0) !== 0x80) return at;
  return limit;
}

class Page {
  readonly rows: Row[] = [];
  /** Consecutive lines whose end is on this page. */
  completed?: ProgramRange;
  invalidSequences = 0;
  next?: Position;
  private used = 0;
  /** The line being read, from where this page entered it. */
  private open?: Position & { text: string; invalid: number };

  constructor(private readonly encoding: Request['encoding'], private readonly limit: number, private readonly from: Position) {}

  wants(line: number): boolean {
    return !this.next && line >= this.from.line;
  }

  /** The next whole characters of a line, which may not be all of it. */
  add(bytes: Buffer, offset: number, line: number): void {
    const open = this.open ??= { offset, line, column: line === this.from.line ? this.from.column : 0, text: '', invalid: 0 };
    const { text, invalid } = this.decode(bytes, offset);
    if (this.used + open.text.length + text.length <= limits.programChars) {
      open.text += text;
      open.invalid += invalid;
      return;
    }
    if (this.rows.length) {
      // A line that fits on a page of its own is never split.
      this.next = { offset: open.offset, line, column: open.column };
      this.open = undefined;
      return;
    }
    this.next = { offset, line, column: open.column + open.text.length };
    this.push(open, true);
  }

  /** `following` is where another line certainly starts. */
  endLine(following?: Position): void {
    if (!this.open) return;
    const { line } = this.open;
    this.push(this.open);
    this.completed = [this.completed?.[0] ?? line, line];
    if (this.rows.length >= this.limit) this.next = following;
  }

  private push({ line, column, text, invalid }: NonNullable<Page['open']>, continues?: true): void {
    this.rows.push({ line, ...(column ? { column: column + 1 } : {}), text, ...(continues ? { continues } : {}) });
    this.used += text.length;
    this.invalidSequences += invalid;
    this.open = undefined;
  }

  private decode(bytes: Buffer, offset: number): { text: string; invalid: number } {
    if (this.encoding === 'gbk') {
      return { text: new TextDecoder('gb18030', { ignoreBOM: true }).decode(offset ? bytes : withoutBom(bytes)), invalid: 0 };
    }
    const { text, bom, invalidSequences } = decodeUtf8(bytes);
    return { text: bom ? `\uFEFF${text}` : text, invalid: invalidSequences };
  }
}

/**
 * A fresh call streams the whole file once, for the same digest and line total a
 * direct Read reports. A cursor continues from its byte offset, so following the
 * pages of a stable file never re-reads the earlier ones.
 */
export async function pageText(req: Request, ctx: ToolContext) {
  const { binding, state, ...result } = await withStableSource(req.file, ctx, async source => {
    ctx.program?.opened(source.canonical, source.snapshot);
    const binding = pageBinding(ctx, ['text', source.source, source.snapshot, req.encoding, req.start, req.limit]);
    const resumed = req.cursor === undefined ? undefined : cursors.claim(binding, req.cursor);
    const from = resumed ?? { offset: 0, line: req.start, column: 0 };
    const page = new Page(req.encoding, Math.min(req.limit, limits.programRows), from);
    const hash = createHash('sha256');
    // One invalid byte anywhere rejects a GBK file, as it does for a direct Read.
    const gbk = !resumed && req.encoding === 'gbk' ? new TextDecoder('gb18030', { fatal: true, ignoreBOM: true }) : undefined;
    const validate = (bytes?: Buffer) => {
      try {
        gbk?.decode(bytes, { stream: bytes !== undefined });
      } catch {
        throw new TextDecodeError();
      }
    };
    let { line, offset: pendingOffset } = resumed ?? { line: 1, offset: 0 };
    // Bytes of the current line that were not handed over yet.
    let pending: Buffer = Buffer.alloc(0);
    const keep = (bytes: Buffer) => {
      if (!page.wants(line)) return;
      pending = pending.length ? Buffer.concat([pending, bytes]) : bytes;
      while (pending.length > limits.programPieceBytes && page.wants(line)) {
        flush(characterCut(pending, limits.programPieceBytes, req.encoding, !pendingOffset));
      }
    };
    const flush = (length: number) => {
      page.add(pending.subarray(0, length), pendingOffset, line);
      pending = pending.subarray(length);
      pendingOffset += length;
    };
    const endLine = (following?: number) => {
      if (page.wants(line)) flush(pending.length);
      page.endLine(following === undefined ? undefined : { offset: following, line: line + 1, column: 0 });
      pending = Buffer.alloc(0);
    };
    let endsWithNewline = false;
    for await (const { bytes, offset } of chunks(source.handle, from.offset, source.size, ctx.abortSignal)) {
      if (!resumed) hash.update(bytes);
      validate(offset ? bytes : withoutBom(bytes));
      let at = 0;
      for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, at)) {
        keep(bytes.subarray(at, lf));
        at = lf + 1;
        endLine(offset + at);
        line++;
        pendingOffset = offset + at;
      }
      keep(bytes.subarray(at));
      endsWithNewline = at === bytes.length;
      if (resumed && page.next) break;
    }
    endLine();
    validate();
    const known = resumed ?? { digest: hash.digest('hex').slice(0, 16), total: line, endsWithNewline, done: req.start - 1 };
    const done = page.completed?.[1] ?? known.done;
    const { digest, total } = known;
    return {
      binding, state: page.next && { ...page.next, digest, total, endsWithNewline: known.endsWithNewline, done },
      file: source.canonical, snapshot: source.snapshot, size: source.size, mtimeMs: source.mtimeMs, digest, total,
      ranges: page.completed ? [page.completed] : [],
      covered: done >= req.start ? [[req.start, done] as const] : [],
      data: {
        rows: page.rows, version: digest, encoding: req.encoding, totalRows: total,
        endsWithNewline: known.endsWithNewline,
        ...(page.invalidSequences ? { invalidSequences: page.invalidSequences } : {}),
      },
    };
  });
  return { ...result, next: state && cursors.issue(binding, state) };
}
