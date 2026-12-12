// PATH=<stage>/bin:$PATH CODE_AGENT_HOME=<model-home> npx tsx scripts/acceptance/voice-fifo-vad-whisper-real.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WHISPER_DEFAULT_MODEL } from '../../src/shared/constants/voice';

const nodeRequire = createRequire(import.meta.url);
const desktop = '../../src/host/services/desktop';

async function run(dir: string) {
  const { findWhisperBinary, findWhisperModel }: typeof import('../../src/host/services/media/whisperBinary') =
    nodeRequire('../../src/host/services/media/whisperBinary.ts');
  const missing = [];
  if (!findWhisperBinary()) missing.push('whisper-cli (add its bin directory to PATH)');
  const model = findWhisperModel(WHISPER_DEFAULT_MODEL.fileName);
  // The production resolver can fall back to another installed model.
  if (!model || path.basename(model) !== WHISPER_DEFAULT_MODEL.fileName) {
    missing.push(`CODE_AGENT_HOME/.cache/whisper/${WHISPER_DEFAULT_MODEL.fileName}`);
  }
  if (missing.length) {
    console.error(`SKIP missing ${missing.join(' and ')}`);
    process.exitCode = 2;
    return;
  }

  // Load the host through tsx's CommonJS hook so its __dirname matches the host module.
  const { loadVadRuntime }: typeof import('../../src/host/services/desktop/audioVadRuntime') =
    nodeRequire(`${desktop}/audioVadRuntime.ts`);
  const runtime = loadVadRuntime(path.resolve(import.meta.dirname, desktop));
  if (!runtime.ok) throw new Error(runtime.reason);
  const loaded = Object.values(nodeRequire.cache).find(entry => entry?.exports === runtime.ort);
  assert(loaded, 'Cannot locate the loaded onnxruntime-node module');
  const manifest = path.resolve(path.dirname(loaded.filename), '../package.json');
  const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  console.log(name, version);
  assert.equal(name, 'onnxruntime-node');
  assert.equal(version, '1.31.1');

  const { getNativeDesktopService }: typeof import('../../src/host/services/desktop/nativeDesktopService') =
    nodeRequire(`${desktop}/nativeDesktopService.ts`);
  const db = getNativeDesktopService().getStatus().sqliteDbPath;
  assert(db && path.dirname(db) === path.join(dir, 'native-desktop'), 'Expected isolated desktop database');
  const capture: typeof import('../../src/host/services/desktop/desktopAudioCapture') =
    nodeRequire(`${desktop}/desktopAudioCapture.ts`);
  const fifo = path.join(dir, 'microphone.fifo');
  execFileSync('mkfifo', [fifo]);
  // The fixture is a canonical PCM WAV. Only the sample data belongs in the FIFO.
  const wav = fs.readFileSync(new URL('../../tests/fixtures/audio/meeting.wav', import.meta.url));
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  try {
    await capture.startDesktopAudioCapture(fifo, 'microphone');
    assert(capture.getAudioCaptureStatus().capturing, 'FIFO capture did not start');
    await fs.promises.writeFile(fifo, wav.subarray(44));
    const deadline = Date.now() + 130_000;
    do {
      const raw = execFileSync('sqlite3', ['-json', db, 'SELECT * FROM audio_segments'], { encoding: 'utf8' });
      const [row] = JSON.parse(raw.trim() || '[]');
      if (row) {
        process.stdout.write(raw);
        assert.equal(row.asr_engine, 'whisper-cpp');
        assert.equal(row.transcript, '明天下午三点开会。');
        return;
      }
      await delay(500);
    } while (Date.now() < deadline);
    throw new Error('No row in audio_segments');
  } finally {
    capture.stopDesktopAudioCapture();
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-fifo-'));
try {
  process.env.CODE_AGENT_DATA_DIR = dir;
  // The desktop service selects the first existing candidate, including user data.
  fs.mkdirSync(path.join(dir, 'native-desktop'));
  await run(dir);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
