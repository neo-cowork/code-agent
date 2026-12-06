import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// N-CRON-FAIL-PLAIN-FU1-PREP-FU1：通知中心截图流程依赖的 stub 与实拍样图。
// stub 走真实入口（node --import <tsx loader>，同 evalTmpSandbox.test.ts），只监听 127.0.0.1，
// 子进程环境只给 PATH、TMPDIR 和 tsconfig，不带模型密钥、代理或数据目录。

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tsxLoader = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const STUB = 'scripts/acceptance/cron-quota-1308-stub.ts';
const CAPTURE_DOC = 'docs/testing/notification-banner-capture.md';
const SAMPLE_PNG = 'docs/testing/notification-banner-capture/agent-neo-dev-banner-sample.png';
const SAMPLE_README = 'docs/testing/notification-banner-capture/README.md';

const exists = (file: string) => fs.existsSync(path.join(repoRoot, file));
const readText = (file: string) => fs.readFileSync(path.join(repoRoot, file), 'utf8');

function readSample(): Buffer {
  expect(exists(SAMPLE_PNG), `${SAMPLE_PNG} is committed`).toBe(true);
  return fs.readFileSync(path.join(repoRoot, SAMPLE_PNG));
}

function pngChunks(png: Buffer): { type: string; data: Buffer }[] {
  const chunks: { type: string; data: Buffer }[] = [];
  for (let offset = 8; offset + 8 <= png.length; offset += 12 + png.readUInt32BE(offset)) {
    const length = png.readUInt32BE(offset);
    chunks.push({ type: png.toString('latin1', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) });
  }
  return chunks;
}

async function waitFor<T>(context: () => string, read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${context()}`);
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

describe(STUB, () => {
  it('header points to the capture procedure that starts this stub', () => {
    const lines = readText(STUB).split('\n');
    const header = lines.slice(0, lines.findIndex((line) => !line.startsWith('//'))).join('\n');
    expect(header).toContain(CAPTURE_DOC);
    expect(exists(CAPTURE_DOC), CAPTURE_DOC).toBe(true);
    expect(readText(CAPTURE_DOC)).toContain(`npx tsx ${STUB} serve`);
  });

  it('serve answers chat completions on loopback with HTTP 429 code 1308 and stops cleanly on SIGTERM', async () => {
    const stub = spawn(process.execPath, ['--import', tsxLoader, STUB, 'serve', '--port', '0'], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), TSX_TSCONFIG_PATH: path.join(repoRoot, 'tsconfig.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(stub);
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      stub.once('close', (code, signal) => resolve({ code, signal }));
    });
    let stdout = '';
    let stderr = '';
    stub.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    stub.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const output = () => `stub exit=${stub.exitCode} stdout=${stdout} stderr=${stderr}`;

    const url = await waitFor(output, () => {
      if (stub.exitCode !== null) throw new Error(output());
      return /^(http:\/\/127\.0\.0\.1:\d+)\n/m.exec(stdout)?.[1];
    });
    const quota = await fetch(`${url}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(quota.status).toBe(429);
    expect(await quota.json()).toEqual({ error: { code: '1308', message: 'Usage limit reached for 5 hour. (1308)' } });
    const other = await fetch(`${url}/models`);
    await other.text();
    expect(other.status).toBe(404);
    // The capture procedure counts these lines as the stub's request count.
    await waitFor(output, () => (stdout.includes('[stub] POST /chat/completions -> 429\n') ? true : undefined));

    stub.kill('SIGTERM');
    expect(await closed).toEqual({ code: 0, signal: null });
  });
});

describe(SAMPLE_PNG, () => {
  it('is linked from the capture README', () => {
    const links = [...readText(SAMPLE_README).matchAll(/\]\(([^)\s]+\.png)\)/g)]
      .map((match) => path.posix.join(path.posix.dirname(SAMPLE_README), match[1]));
    expect(links).toContain(SAMPLE_PNG);
    readSample();
  });

  it('is a complete PNG cropped to the single notification card', () => {
    const png = readSample();
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const chunks = pngChunks(png);
    expect([chunks[0]?.type, chunks.at(-1)?.type]).toEqual(['IHDR', 'IEND']);
    const ihdr = chunks[0].data;
    expect({ width: ihdr.readUInt32BE(0), height: ihdr.readUInt32BE(4) }).toEqual({ width: 344, height: 56 });
  });

  it('keeps home paths and e-mail addresses out of its text metadata', () => {
    const metadata = pngChunks(readSample())
      .filter((chunk) => ['tEXt', 'iTXt', 'eXIf'].includes(chunk.type))
      .map((chunk) => chunk.data.toString('latin1'))
      .join('\n');
    expect(metadata).not.toMatch(/\/Users\/|\/home\/|[\w.+-]+@[\w-]+\.\w+/);
  });
});
