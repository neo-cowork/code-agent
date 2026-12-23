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
  /** Byte offset where `line` starts. */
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

class Page {
  readonly rows: Row[] = [];
  /** Consecutive lines whose end is on this page. */
  completed?: ProgramRange;
  invalidSequences = 0;
  next?: Position;
  private used = 0;

  constructor(private readonly encoding: Request['encoding'], private readonly limit: number, private from: Position) {}

  wants(line: number): boolean {
    return !this.next && line >= this.from.line;
  }

  add(bytes: Buffer, at: { offset: number; line: number }): void {
    const column = at.line === this.from.line ? this.from.column : 0;
    const rest = this.decode(bytes, at.line).slice(column);
    const room = limits.programChars - this.used;
    if (rest.length > room && this.rows.length) {
      this.next = { ...at, column };
      return;
    }
    const start = column ? { column: column + 1 } : {};
    if (rest.length > room) {
      const last = rest.charCodeAt(room - 1);
      const cut = last >= 0xd800 && last <= 0xdbff ? room - 1 : room;
      this.rows.push({ line: at.line, ...start, text: rest.slice(0, cut), continues: true });
      this.next = { ...at, column: column + cut };
      return;
    }
    this.rows.push({ line: at.line, ...start, text: rest });
    this.completed = [this.completed?.[0] ?? at.line, at.line];
    this.used += rest.length;
  }

  /** Called where another line certainly follows. */
  endLine(following: { offset: number; line: number }): void {
    if (!this.next && this.rows.length >= this.limit) this.next = { ...following, column: 0 };
  }

  private decode(bytes: Buffer, line: number): string {
    if (this.encoding === 'gbk') {
      return new TextDecoder('gb18030', { ignoreBOM: true }).decode(line === 1 ? withoutBom(bytes) : bytes);
    }
    const { text, bom, invalidSequences } = decodeUtf8(bytes);
    this.invalidSequences += invalidSequences;
    return bom ? `\uFEFF${text}` : text;
  }
}

/**
 * A fresh call streams the whole file once, for the same digest and line total a
 * direct Read reports. A cursor continues from its byte offset, so following the
 * pages of a stable file never re-reads the earlier ones.
 */
export async function pageText(req: Request, ctx: ToolContext) {
  const { binding, state, ...result } = await withStableSource(req.file, ctx.abortSignal, async source => {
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
    let line = resumed?.line ?? 1;
    let lineOffset = from.offset;
    let parts: Buffer[] = [];
    let length = 0;
    const keep = (bytes: Buffer) => {
      if (!page.wants(line)) return;
      parts.push(bytes);
      length += bytes.length;
      if (length > limits.maxLineBytes) throw new Error('SCAN_LINE_TOO_LONG');
    };
    const endLine = () => {
      if (page.wants(line)) page.add(Buffer.concat(parts), { offset: lineOffset, line });
      parts = [];
      length = 0;
    };
    let endsWithNewline = false;
    reading: for await (const { bytes, offset } of chunks(source.handle, from.offset, source.size, ctx.abortSignal)) {
      if (!resumed) hash.update(bytes);
      validate(offset ? bytes : withoutBom(bytes));
      let at = 0;
      for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, at)) {
        keep(bytes.subarray(at, lf));
        endLine();
        at = lf + 1;
        line++;
        lineOffset = offset + at;
        page.endLine({ offset: lineOffset, line });
        if (resumed && page.next) break reading;
      }
      keep(bytes.subarray(at));
      endsWithNewline = at === bytes.length;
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
