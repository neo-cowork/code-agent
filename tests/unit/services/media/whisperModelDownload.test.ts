import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_DIR_NEW } from '../../../../src/shared/constants/configDir';
import { WHISPER_DEFAULT_MODEL } from '../../../../src/shared/constants/voice';
import { downloadDefaultWhisperModel } from '../../../../src/host/services/media/whisperModelDownload';
import { findWhisperModel } from '../../../../src/host/services/media/whisperBinary';

vi.mock('../../../../src/shared/constants/voice', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/constants/voice')>();
  return { ...original, WHISPER_DEFAULT_MODEL: { ...original.WHISPER_DEFAULT_MODEL } };
});

const fixture = Buffer.from('verified whisper fixture');
const fixtureModel: { url: string; sha256: string; byteSize: number } = WHISPER_DEFAULT_MODEL;

describe('default Whisper model download', () => {
  let home: string;
  let dir: string;
  let dest: string;
  let requests: number;
  let body: Buffer;
  let server: ReturnType<typeof createServer>;

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'neo-whisper-download-'));
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, CONFIG_DIR_NEW));
    vi.stubEnv('no_proxy', '127.0.0.1');
    dir = path.join(home, '.cache', 'whisper');
    dest = path.join(dir, WHISPER_DEFAULT_MODEL.fileName);
    requests = 0;
    body = fixture;
    server = createServer((_req, res) => {
      requests += 1;
      res.write(body.subarray(0, 8));
      res.end(body.subarray(8));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    fixtureModel.url = `http://127.0.0.1:${address.port}/model`;
    fixtureModel.sha256 = createHash('sha256').update(fixture).digest('hex');
    fixtureModel.byteSize = fixture.length;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  it('verifies and publishes one file for concurrent requests', async () => {
    await Promise.all([downloadDefaultWhisperModel(), downloadDefaultWhisperModel()]);
    expect(requests).toBe(1);
    expect(await readFile(dest)).toEqual(fixture);
    expect(await readdir(dir)).toEqual([WHISPER_DEFAULT_MODEL.fileName]);
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBe(dest);
  });

  it('rejects wrong bytes of the expected length and removes all temporary files', async () => {
    body = Buffer.alloc(fixture.length, 'x');
    await expect(downloadDefaultWhisperModel()).rejects.toThrow('WHISPER_MODEL_HASH_MISMATCH');
    expect(requests).toBe(1);
    expect(await readdir(dir)).toEqual([]);
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBeNull();

    body = fixture;
    await downloadDefaultWhisperModel();
    expect(await readFile(dest)).toEqual(fixture);
  });

  it('makes no request when the verified default model is already present', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(dest, fixture);
    await downloadDefaultWhisperModel();
    expect(requests).toBe(0);
    expect(await readFile(dest)).toEqual(fixture);
  });

  it('replaces an empty, truncated, or wrong-hash default model', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(dest, '');
    await downloadDefaultWhisperModel();
    expect(requests).toBe(1);
    expect(await readFile(dest)).toEqual(fixture);
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBe(dest);
    expect((await readdir(dir)).some((name) => name.endsWith('.download') || name.startsWith('.download-'))).toBe(false);

    requests = 0;
    await writeFile(dest, Buffer.alloc(4));
    await downloadDefaultWhisperModel();
    expect(requests).toBe(1);
    expect(await readFile(dest)).toEqual(fixture);

    requests = 0;
    await writeFile(dest, Buffer.alloc(fixture.length, 'x'));
    await downloadDefaultWhisperModel();
    expect(requests).toBe(1);
    expect(await readFile(dest)).toEqual(fixture);

    const turbo = path.join(dir, 'ggml-large-v3-turbo.bin');
    await writeFile(turbo, Buffer.alloc(fixture.length + 8));
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBe(dest);
  });
});
