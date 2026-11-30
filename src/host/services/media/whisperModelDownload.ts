import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import axios from 'axios';
import { UPDATE } from '@shared/constants/misc';
import { WHISPER_DEFAULT_MODEL } from '@shared/constants/voice';
import { getWhisperModelDir } from './whisperBinary';

export const WHISPER_MODEL_HASH_MISMATCH = 'WHISPER_MODEL_HASH_MISMATCH';

const downloads = new Map<string, Promise<void>>();

export async function downloadDefaultWhisperModel(): Promise<void> {
  const dir = getWhisperModelDir();
  const dest = path.join(dir, WHISPER_DEFAULT_MODEL.fileName);
  if (existsSync(dest)) return;

  const pending = downloads.get(dest);
  if (pending) return pending;

  const download = downloadVerifiedModel(dir, dest);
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
    if (!existsSync(dest)) await rename(temp, dest);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
