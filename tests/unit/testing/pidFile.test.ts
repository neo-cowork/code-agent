import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPidFile } from '../../helpers/pidFile';

describe('readPidFile', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pid-file-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('missing file → null', () => {
    expect(readPidFile(join(dir, 'absent.pid'))).toBeNull();
  });

  it('zero-byte file → null: writeFileSync created it before the pid landed', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '');
    expect(readPidFile(file)).toBeNull();
  });

  it('whitespace-only file → null', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '  \n\t\n');
    expect(readPidFile(file)).toBeNull();
  });

  it('"0" → null: kill(0) would signal the reader\'s own process group', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '0\n');
    expect(readPidFile(file)).toBeNull();
  });

  it('"1" → null: init is never a child of this process', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '1');
    expect(readPidFile(file)).toBeNull();
  });

  it.each(['abc', '12.5', '-5', 'Infinity', '123abc'])('non-integer content %j → null', (content) => {
    const file = join(dir, 'ready');
    writeFileSync(file, content);
    expect(readPidFile(file)).toBeNull();
  });

  it('pid with a trailing newline → the pid', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '424242\n');
    expect(readPidFile(file)).toBe(424242);
  });

  it('goes from null to the pid once the writer fills the file in', () => {
    const file = join(dir, 'ready');
    writeFileSync(file, '');
    expect(readPidFile(file)).toBeNull();
    writeFileSync(file, '424243');
    expect(readPidFile(file)).toBe(424243);
  });

  it('rethrows read errors other than ENOENT', () => {
    expect(() => readPidFile(dir)).toThrow(expect.objectContaining({ code: 'EISDIR' }));
  });
});
