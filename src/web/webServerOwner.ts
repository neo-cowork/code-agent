import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OWNER_FILE = 'web-server-owner.json';
const OWNER_FILE_BYTES_LIMIT = 4096;
const OWNER_SCHEMA_VERSION = 1;

type OwnerRecord = {
  schemaVersion: number;
  pid: number;
  port: number;
  entry: string;
  startTime: string | null;
};

function ownerPath(dataDir: string): string {
  return path.join(dataDir, OWNER_FILE);
}

function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function readProcessStartTime(pid: number): string | null {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch {
    return null;
  }
}

function parseOwnerRecord(raw: string): OwnerRecord | null {
  if (raw.length > OWNER_FILE_BYTES_LIMIT) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.schemaVersion !== OWNER_SCHEMA_VERSION) return null;
  if (typeof candidate.pid !== 'number' || !Number.isInteger(candidate.pid) || candidate.pid <= 0) return null;
  if (typeof candidate.port !== 'number' || !Number.isInteger(candidate.port) || candidate.port <= 0) return null;
  if (typeof candidate.entry !== 'string' || candidate.entry.length === 0) return null;
  if (typeof candidate.startTime !== 'string' && candidate.startTime !== null) return null;
  return {
    schemaVersion: OWNER_SCHEMA_VERSION,
    pid: candidate.pid,
    port: candidate.port,
    entry: candidate.entry,
    startTime: candidate.startTime,
  };
}

function readOwnerRecord(dataDir: string): OwnerRecord | null {
  try {
    return parseOwnerRecord(fs.readFileSync(ownerPath(dataDir), 'utf8'));
  } catch {
    return null;
  }
}

export function writeWebServerOwnerRecord(
  dataDir: string,
  port: number,
  entry: string | undefined,
  onError?: (message: string, error: unknown) => void,
  pid: number = process.pid,
): void {
  if (!entry) return;
  try {
    const record: OwnerRecord = {
      schemaVersion: OWNER_SCHEMA_VERSION,
      pid,
      port,
      entry: canonicalPath(entry),
      startTime: readProcessStartTime(pid),
    };
    fs.mkdirSync(dataDir, { recursive: true });
    const target = ownerPath(dataDir);
    const temporary = `${target}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, target);
  } catch (error) {
    onError?.('Failed to write webServer ownership record', error);
  }
}

export function verifyWebServerOwnerRecord(input: {
  dataDir: string | undefined;
  pid: string;
  port: number;
  expectedEntry: string;
  processStartTime: string | null;
}): boolean {
  if (!input.dataDir?.trim() || !input.processStartTime) return false;
  const record = readOwnerRecord(input.dataDir);
  if (!record?.startTime) return false;
  if (record.pid !== Number(input.pid) || record.port !== input.port) return false;
  if (record.startTime !== input.processStartTime) return false;
  return canonicalPath(record.entry) === canonicalPath(input.expectedEntry);
}
