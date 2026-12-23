import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { InteractiveFrames, ResultPipe } from '../../../../src/host/agent/scriptRuntime/interactiveFrames';
import { INTERACTIVE_SCRIPT as limits } from '../../../../src/shared/constants/interactiveScript';

describe('host byte framing', () => {
  it('rejects an overlong frame before newline, including split writes', () => {
    const input = new InteractiveFrames();
    const block = Buffer.alloc(65536, 32);
    for (let index = 0; index < 64; index++) input.push(block, () => expect.unreachable());
    expect(() => input.push(Buffer.from('x'), () => expect.unreachable())).toThrow('FRAME_LIMIT');
  });

  it('decodes split UTF-8 once and accepts exactly one full frame', () => {
    const input = new InteractiveFrames();
    const values: unknown[] = [];
    const receive = (value: unknown) => values.push(value);
    const first = Buffer.from('{"k":"界🙂"}');
    input.push(Buffer.alloc(limits.frameBytes - first.length, 32), receive);
    for (const byte of first) input.push(Buffer.from([byte]), receive);
    input.push(Buffer.from('\n{}\n'), receive);
    input.end();
    expect(values).toEqual([{ k: '界🙂' }, {}]);
  });

  it('rejects invalid UTF-8, malformed JSON, non-objects and partial EOF', () => {
    for (const data of [Buffer.from([123,34,255,34,58,49,125,10]), Buffer.from('{x}\n'),
      Buffer.from('null\n'), Buffer.from('[]\n'), Buffer.from('{}')]) {
      const input = new InteractiveFrames();
      let received = false;
      expect(() => {
        input.push(data, () => { received = true; });
        input.end();
      }).toThrow();
      expect(received).toBe(false);
    }
  });

  it('waits for drain and keeps sent results charged until acknowledgment', () => {
    const writes: number[] = [];
    let release!: () => void;
    const stream = new Writable({
      highWaterMark: 1, write(chunk, _, callback) {
        writes.push(chunk.length);
        release = callback;
      },
    });
    const pipe = new ResultPipe(stream, () => expect.unreachable());
    const line = 'a'.repeat(limits.frameBytes);
    pipe.send(1, line);
    pipe.send(2, line);
    expect(writes).toEqual([limits.frameBytes + 1]);
    expect(pipe.peak).toBe(limits.backlogBytes);
    expect(() => pipe.send(3, 'x')).toThrow('BACKLOG_LIMIT');
    expect(() => pipe.acknowledge(2)).toThrow('INVALID_FRAME');
    release();
    expect(writes).toHaveLength(2);
    expect(() => pipe.send(3, 'x')).toThrow('BACKLOG_LIMIT');
    pipe.acknowledge(1);
    pipe.send(3, 'x');
    pipe.close();
    release();
    expect(writes).toHaveLength(2);
    stream.destroy();
  });
});
