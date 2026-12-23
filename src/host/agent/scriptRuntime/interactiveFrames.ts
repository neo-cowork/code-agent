import type { Writable } from 'node:stream';
import { INTERACTIVE_SCRIPT as limits } from '../../../shared/constants/interactiveScript';

// A fixed buffer also bounds the allocation count for a line split into
// millions of one-byte chunks. Decode only after finding a complete line.
export class InteractiveFrames {
  private readonly buffer = Buffer.allocUnsafe(limits.frameBytes);
  private length = 0;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  push(chunk: Buffer, receive: (frame: Record<string, unknown>) => void) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const stop = end < 0 ? chunk.length : end;
      if (this.length + stop - start > limits.frameBytes) throw Error('FRAME_LIMIT');
      this.length += chunk.copy(this.buffer, this.length, start, stop);
      if (end < 0) return;
      const value: unknown = JSON.parse(this.decoder.decode(this.buffer.subarray(0, this.length)));
      this.length = 0;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_FRAME');
      receive(value as Record<string, unknown>);
      start = end + 1;
    }
  }

  end() {
    if (this.length) throw Error('INVALID_FRAME');
  }
}

// Keep bytes charged through consumption in the child, even once the OS
// accepts a write. A blocked pipe never gets another write until drain.
export class ResultPipe {
  private readonly pending: { id: number; line: string }[] = [];
  private readonly sent = new Map<number, number>();
  private blocked = false;
  private bytes = 0;
  peak = 0;

  constructor(private readonly stream: Writable, private readonly fail: () => void) {}

  send(id: number, line: string) {
    const bytes = Buffer.byteLength(line);
    if (bytes > limits.frameBytes) throw Error('FRAME_LIMIT');
    if (this.bytes + bytes > limits.backlogBytes) throw Error('BACKLOG_LIMIT');
    this.bytes += bytes;
    this.peak = Math.max(this.peak, this.bytes);
    this.pending.push({ id, line });
    this.flush();
  }

  private flush = () => {
    try {
      while (!this.blocked && this.pending.length) {
        const next = this.pending.shift();
        if (!next) return;
        const { id, line } = next;
        this.sent.set(id, Buffer.byteLength(line));
        this.blocked = !this.stream.write(line + '\n');
        if (this.blocked) this.stream.once('drain', this.resume);
      }
    } catch {
      this.fail();
    }
  };

  private resume = () => {
    this.blocked = false;
    this.flush();
  };

  acknowledge(id: number) {
    const size = this.sent.get(id);
    if (!size) throw Error('INVALID_FRAME');
    this.sent.delete(id);
    this.bytes -= size;
  }

  get outstanding() { return this.bytes > 0; }

  close() {
    this.stream.removeListener('drain', this.resume);
    this.pending.length = 0;
    this.sent.clear();
  }
}
