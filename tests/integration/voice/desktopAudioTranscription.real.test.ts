import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WHISPER_DEFAULT_MODEL } from '../../../src/shared/constants/voice';

let dir: string;
const database = () => path.join(dir, 'desktop.db');

vi.mock('../../../src/host/services/desktop/nativeDesktopService', () => ({
  getNativeDesktopService: () => ({ getStatus: () => ({ sqliteDbPath: database() }) }),
}));
vi.mock('../../../src/host/config/configPaths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/config/configPaths')>()),
  getUserConfigDir: () => dir,
}));

let stopCapture: (() => void) | undefined;
afterEach(() => {
  try {
    stopCapture?.();
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('transcribes Mandarin from a microphone FIFO through Silero and whisper.cpp', async (ctx) => {
  if (process.platform !== 'darwin') {
    const reason = 'Requires macOS. Run on a Mac with whisper-cli on PATH and the model under CODE_AGENT_HOME/.cache/whisper.';
    process.stderr.write(reason + '\n');
    ctx.skip(reason);
  }
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-fifo-'));
  const { findWhisperBinary, findWhisperModel } = await import('../../../src/host/services/media/whisperBinary');
  const missing = [];
  if (!findWhisperBinary()) missing.push('Missing whisper-cli. Add its bin directory to PATH.');
  if (!findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)) {
    missing.push(`Missing model. Set CODE_AGENT_HOME to a directory containing .cache/whisper/${WHISPER_DEFAULT_MODEL.fileName}.`);
  }
  if (missing.length) {
    const reason = missing.join(' ');
    process.stderr.write(reason + '\n');
    ctx.skip(reason);
  }

  const { loadVadRuntime } = await import('../../../src/host/services/desktop/audioVadRuntime');
  const runtime = loadVadRuntime(path.resolve(__dirname, '../../../src/host/services/desktop'));
  expect(runtime.ok).toBe(true);
  if (!runtime.ok) throw new Error(runtime.reason);

  // Match the actual module chosen by the loader, including managed installations.
  const nodeRequire = createRequire(import.meta.url);
  const loaded = Object.values(nodeRequire.cache).find(entry => entry?.exports === runtime.ort);
  if (!loaded) throw new Error('Cannot locate the loaded onnxruntime-node module');
  const manifest = path.resolve(path.dirname(loaded.filename), '../package.json');
  const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  process.stdout.write(`${name} ${version}\n`);
  expect(name).toBe('onnxruntime-node');
  expect(version).toBe('1.31.1');

  const { startDesktopAudioCapture, stopDesktopAudioCapture, getAudioCaptureStatus } =
    await import('../../../src/host/services/desktop/desktopAudioCapture');
  stopCapture = stopDesktopAudioCapture;
  const fifo = path.join(dir, 'microphone.fifo');
  execFileSync('mkfifo', [fifo]);
  await startDesktopAudioCapture(fifo, 'microphone');
  // Opening a FIFO writer without a reader would block if VAD initialization failed.
  expect(getAudioCaptureStatus().capturing).toBe(true);
  await fs.promises.writeFile(fifo, fs.readFileSync(path.join(__dirname, '../../fixtures/audio/meeting.pcm')));

  const raw = await vi.waitFor(() => {
    const output = execFileSync('sqlite3', ['-json', database(), 'SELECT * FROM audio_segments'], { encoding: 'utf8' });
    if (!output.trim() || !JSON.parse(output).length) throw new Error('No row in audio_segments');
    return output;
  }, { interval: 500, timeout: 130_000 });
  process.stdout.write(raw);
  const [row] = JSON.parse(raw);
  expect(row.asr_engine).toBe('whisper-cpp');
  expect(row.transcript.replace(/[\p{P}\s]/gu, '')).toBe('明天下午三点开会');
}, 160_000);
