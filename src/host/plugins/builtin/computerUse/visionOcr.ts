import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { app } from '../../../platform';

const BINARY_NAME = 'vision-ocr';
export const DEFAULT_LANGUAGES = ['zh-Hans', 'zh-Hant', 'en-US'];
const EXEC_TIMEOUT_MS = 60_000;

export interface OcrRegion {
  text: string;
  confidence: number;
  boundingBox: { x: number; y: number; width: number; height: number };
}

interface OcrSwiftOutput {
  ok: boolean;
  path: string;
  error?: string;
  details?: string;
  fullText?: string;
  regions?: OcrRegion[];
  imageSize?: { width: number; height: number };
  languages?: string[];
}

let cachedBinaryPath: string | null = null;

export function findVisionOcrBinary(): string | null {
  if (cachedBinaryPath && fs.existsSync(cachedBinaryPath)) return cachedBinaryPath;

  const appPath = app.getAppPath();
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const roots = [
    process.cwd(),
    appPath,
    ...(resourcesPath ? [path.join(resourcesPath, '_up_'), resourcesPath] : []),
  ];
  const candidates = roots.map((root) => (
    path.join(root, 'scripts', BINARY_NAME)
  ));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        cachedBinaryPath = candidate;
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function runVisionOcr(
  binary: string,
  imagePath: string,
  languages: string[],
  abortSignal: AbortSignal,
): Promise<OcrSwiftOutput> {
  return new Promise((resolve) => {
    const args = ['--photo', imagePath, '--languages', languages.join(',')];
    const child = execFile(
      binary,
      args,
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf-8' },
      (err, stdout, stderr) => {
        if (abortSignal.aborted) {
          resolve({ ok: false, path: imagePath, error: 'aborted' });
          return;
        }
        if (err) {
          try {
            const parsed = JSON.parse(stdout) as OcrSwiftOutput;
            if (!parsed.ok) {
              resolve(parsed);
              return;
            }
          } catch {
            // not JSON, fallthrough
          }
          const parsedError = stderr.trim() || err.message;
          resolve({ ok: false, path: imagePath, error: parsedError });
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as OcrSwiftOutput;
          resolve(parsed);
        } catch (parseErr) {
          resolve({
            ok: false,
            path: imagePath,
            error: 'invalid_json_output',
            details: parseErr instanceof Error ? parseErr.message : String(parseErr),
          });
        }
      },
    );

    if (abortSignal.aborted) {
      child.kill('SIGTERM');
      return;
    }
    const onAbort = () => {
      child.kill('SIGTERM');
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    child.once('close', () => abortSignal.removeEventListener('abort', onAbort));
  });
}
