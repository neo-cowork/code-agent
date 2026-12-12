import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WHISPER_DEFAULT_MODEL } from '@shared/constants/voice';
import { getUserConfigDir } from '../../config/configPaths';

function identity(file: string) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size !== WHISPER_DEFAULT_MODEL.byteSize) return;
    return {
      path: file, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
      ino: stat.ino, sha256: WHISPER_DEFAULT_MODEL.sha256,
    };
  } catch {
    return;
  }
}

type Identity = NonNullable<ReturnType<typeof identity>>;
const pending = new Map<string, Promise<boolean>>();
let volatileResult: { key: string; valid: boolean } | undefined;

function markerPath() {
  return path.join(getUserConfigDir(), 'whisper-model-integrity.json');
}

function readResult(info: Identity): boolean | undefined {
  const key = JSON.stringify(info);
  if (volatileResult?.key === key) return volatileResult.valid;
  try {
    const record = JSON.parse(fs.readFileSync(markerPath(), 'utf8')) as Record<string, unknown>;
    if (typeof record.valid === 'boolean' && Object.entries(info).every(([k, v]) => record[k] === v)) {
      return record.valid;
    }
  } catch {
    // Missing or malformed marker: verify on the next asynchronous probe.
  }
}

export function cachedWhisperIntegrity(file: string): boolean | undefined {
  const info = identity(file);
  return info ? readResult(info) : false;
}

async function remember(info: Identity, valid: boolean): Promise<void> {
  const marker = markerPath();
  const temp = marker + '.' + randomUUID();
  try {
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(temp, JSON.stringify({ ...info, valid }), { flag: 'wx', mode: 0o600 });
    await rename(temp, marker);
    volatileResult = undefined;
  } catch {
    // A read-only cache must not force a download or a full hash on every poll.
    volatileResult = { key: JSON.stringify(info), valid };
    await rm(temp, { force: true }).catch(() => {});
  }
}

export async function verifyWhisperIntegrity(file: string): Promise<boolean> {
  const info = identity(file);
  if (!info) return false;
  const cached = readResult(info);
  if (cached !== undefined) return cached;
  const key = JSON.stringify(info);
  const active = pending.get(key);
  if (active) return active;
  const check = (async () => {
    const hash = createHash('sha256');
    try {
      await pipeline(fs.createReadStream(file), hash);
    } catch {
      return false;
    }
    // Never attach a digest to a replacement that arrived during the read.
    if (JSON.stringify(identity(file)) !== key) return false;
    const valid = hash.digest('hex') === info.sha256;
    await remember(info, valid);
    return valid;
  })();
  pending.set(key, check);
  try {
    return await check;
  } finally {
    pending.delete(key);
  }
}
