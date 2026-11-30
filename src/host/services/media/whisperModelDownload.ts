import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import axios from 'axios';
import { UPDATE } from '@shared/constants/misc';
import { WHISPER_DEFAULT_MODEL } from '@shared/constants/voice';
import { getWhisperModelDir } from './whisperBinary';

export const WHISPER_MODEL_HASH_MISMATCH = 'WHISPER_MODEL_HASH_MISMATCH';

const downloads = new Map<string, Promise<void>>();

async function matchesPinnedModel(dest: string): Promise<boolean> {
  const { sha256, byteSize } = WHISPER_DEFAULT_MODEL;
  try {
    const info = await stat(dest);
    if (!info.isFile() || info.size !== byteSize) return false;
    const hash = createHash('sha256');
    await pipeline(createReadStream(dest), hash);
    return hash.digest('hex') === sha256;
  } catch {
    return false;
  }
}

export async function downloadDefaultWhisperModel(): Promise<void> {
  const dir = getWhisperModelDir();
  const dest = path.join(dir, WHISPER_DEFAULT_MODEL.fileName);
  const pending = downloads.get(dest);
  if (pending) return pending;

  // Register before the first await so a second caller joins this attempt.
  const download = (async () => {
    if (await matchesPinnedModel(dest)) return;
    await downloadVerifiedModel(dir, dest);
  })();
  downloads.set(dest, download);
  try {
    await download;
  } finally {
    downloads.delete(dest);
  }
}

async function downloadVerifiedModel(dir: string, dest: string): Promise<void> {
  const { fileName, url, sha256, byteSize } = WHISPER_DEFAULT_MODEL;
  await mkdir(dir, { recursive: true });
  // Stage on the same filesystem, with a private directory per attempt.
  const staging = await mkdtemp(path.join(dir, '.download-'));
  const temp = path.join(staging, `${fileName}.download`);
  try {
    const signal = AbortSignal.timeout(UPDATE.DOWNLOAD_TIMEOUT);
    // Axios uses the environment proxy and NO_PROXY when proxy is unspecified.
    const { data } = await axios.get<Readable>(url, { responseType: 'stream', signal });
    const hash = createHash('sha256');
    let bytes = 0;
    await pipeline(data, async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        bytes += chunk.length;
        if (bytes > byteSize) throw new Error(WHISPER_MODEL_HASH_MISMATCH);
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(temp), { signal });
    if (hash.digest('hex') !== sha256 || bytes !== byteSize) {
      throw new Error(WHISPER_MODEL_HASH_MISMATCH);
    }
    await rename(temp, dest);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
