import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VOICE_UPSTREAM_SAMPLE_RATE } from '../../../src/shared/constants/voice';
import { synthesizeSegmentToPcm16 } from './earlyFirstStepFixtures';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(CURRENT_DIR, 'fixtures');
const AUDIO_DIR = path.join(FIXTURES_DIR, 'audio');
const BACKCHANNELS_DIR = path.join(AUDIO_DIR, 'backchannels');
const BYSTANDERS_DIR = path.join(AUDIO_DIR, 'bystanders');
const TURN_TAKING_PATH = path.join(FIXTURES_DIR, 'turnTaking.json');
const TURN_TAKING_AUDIO_PATH = path.join(FIXTURES_DIR, 'turnTakingAudio.json');
const REPLAY_MANIFEST_PATH = path.join(AUDIO_DIR, 'turnTakingReplay.json');

const BYTES_PER_SAMPLE = 2;
const BYTES_PER_MS = (VOICE_UPSTREAM_SAMPLE_RATE * BYTES_PER_SAMPLE) / 1000;
const SYNTHESIZED_PLAYED_MS = 5000;

interface TurnTakingFixture {
  floors: Record<string, number>;
  backchannels: string[];
  bystanders: Array<{
    text: string;
    durationMs: number;
  }>;
}

interface TurnTakingAudioInterruptRow {
  sessionId: string;
  text: string;
  pcm: string;
  sha256: string;
  byteLength: number;
  durationMs: number;
  playedMs: number;
}

interface TurnTakingAudioManifest {
  dataset: string;
  revision: string;
  format: {
    sampleRate: number;
    channels: number;
    encoding: string;
  };
  interrupts: TurnTakingAudioInterruptRow[];
}

type ReplaySetName = 'interrupt' | 'backchannel' | 'bystander';
type ReplayRowProvenance = 'emilia-duplex-sim' | 'say-tingting';

interface TurnTakingReplayRow {
  sessionId: string;
  set: ReplaySetName;
  provenance: ReplayRowProvenance;
  text: string;
  pcm: string;
  sha256: string;
  byteLength: number;
  durationMs: number;
  playedMs: number;
}

interface TurnTakingReplayManifest {
  format: {
    sampleRate: number;
    channels: 1;
    encoding: 's16le';
  };
  provenance: {
    generatorScript: string;
    ttsEngine: 'macOS say (offline)';
    voice: 'Tingting';
    voiceLocale: 'zh_CN';
    afconvertCommand: string;
    interruptsDataset: string;
    interruptsRevision: string;
  };
  sets: {
    interrupt: {
      count: number;
      floor: 'interruptAcceptRate';
    };
    backchannel: {
      count: number;
      floor: 'backchannelResumeRate';
    };
    bystander: {
      count: number;
      floor: 'bystanderHoldRate';
    };
  };
  rows: TurnTakingReplayRow[];
}

function formatClipStem(prefix: 'backchannel' | 'bystander', index: number): string {
  return `${prefix}-${String(index + 1).padStart(2, '0')}`;
}

function synthesizeClipRow(
  tmpDir: string,
  outDir: string,
  subdir: 'backchannels' | 'bystanders',
  set: 'backchannel' | 'bystander',
  stem: string,
  text: string,
): TurnTakingReplayRow {
  const pcmBuffer = synthesizeSegmentToPcm16(tmpDir, stem, text);
  if (pcmBuffer.byteLength === 0 || pcmBuffer.byteLength % BYTES_PER_SAMPLE !== 0) {
    throw new Error(`Invalid PCM byteLength ${pcmBuffer.byteLength} for ${stem}`);
  }
  const relativePcmPath = `${subdir}/${stem}.pcm`;
  fs.writeFileSync(path.join(outDir, `${stem}.pcm`), pcmBuffer);
  return {
    sessionId: stem,
    set,
    provenance: 'say-tingting',
    text,
    pcm: relativePcmPath,
    sha256: createHash('sha256').update(pcmBuffer).digest('hex'),
    byteLength: pcmBuffer.byteLength,
    durationMs: pcmBuffer.byteLength / BYTES_PER_MS,
    playedMs: SYNTHESIZED_PLAYED_MS,
  };
}

function validateReplayRow(row: TurnTakingReplayRow): void {
  if (!row.sessionId) {
    throw new Error('Replay row sessionId must be non-empty');
  }
  const diskBytes = fs.readFileSync(path.join(AUDIO_DIR, row.pcm));
  if (diskBytes.byteLength !== row.byteLength || row.byteLength <= 0 || row.byteLength % 2 !== 0) {
    throw new Error(`PCM size mismatch for ${row.sessionId}: disk=${diskBytes.byteLength}, row=${row.byteLength}`);
  }
  const actualHash = createHash('sha256').update(diskBytes).digest('hex');
  if (actualHash !== row.sha256) {
    throw new Error(`PCM sha256 mismatch for ${row.sessionId}: expected ${row.sha256}, got ${actualHash}`);
  }
  if (!Number.isFinite(row.playedMs) || row.playedMs < 0) {
    throw new Error(`Invalid playedMs ${row.playedMs} for ${row.sessionId}`);
  }
  if (Math.abs(row.durationMs - row.byteLength / BYTES_PER_MS) > 1) {
    throw new Error(`durationMs out of tolerance for ${row.sessionId}: ${row.durationMs}`);
  }
}

function serializeReplayManifest(manifest: TurnTakingReplayManifest): string {
  const skeleton = JSON.stringify(
    {
      format: manifest.format,
      provenance: manifest.provenance,
      sets: manifest.sets,
      rows: [],
    },
    null,
    2,
  );
  const rowLines = manifest.rows.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
  const emptyRowsSuffix = '\n  "rows": []\n}';
  if (!skeleton.endsWith(emptyRowsSuffix)) {
    throw new Error('Unexpected manifest skeleton suffix');
  }
  return `${skeleton.slice(0, -emptyRowsSuffix.length)}\n  "rows": [\n${rowLines}\n  ]\n}\n`;
}

function synthesizeTurnTakingReplayFixtures(): TurnTakingReplayManifest {
  if (process.platform !== 'darwin') {
    throw new Error('--synthesize requires macOS with installed local Tingting voice and afconvert');
  }

  const fixture = JSON.parse(fs.readFileSync(TURN_TAKING_PATH, 'utf8')) as TurnTakingFixture;
  const audioManifest = JSON.parse(fs.readFileSync(TURN_TAKING_AUDIO_PATH, 'utf8')) as TurnTakingAudioManifest;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-taking-replay-tts-'));
  try {
    fs.mkdirSync(BACKCHANNELS_DIR, { recursive: true });
    fs.mkdirSync(BYSTANDERS_DIR, { recursive: true });

    const interruptRows: TurnTakingReplayRow[] = audioManifest.interrupts.map((row) => ({
      sessionId: row.sessionId,
      set: 'interrupt',
      provenance: 'emilia-duplex-sim',
      text: row.text,
      pcm: row.pcm,
      sha256: row.sha256,
      byteLength: row.byteLength,
      durationMs: row.durationMs,
      playedMs: row.playedMs,
    }));

    const backchannelRows: TurnTakingReplayRow[] = fixture.backchannels.map((text, index) =>
      synthesizeClipRow(
        tmpDir,
        BACKCHANNELS_DIR,
        'backchannels',
        'backchannel',
        formatClipStem('backchannel', index),
        text,
      ),
    );

    const bystanderRows: TurnTakingReplayRow[] = fixture.bystanders.map((item, index) =>
      synthesizeClipRow(
        tmpDir,
        BYSTANDERS_DIR,
        'bystanders',
        'bystander',
        formatClipStem('bystander', index),
        item.text,
      ),
    );

    const rows: TurnTakingReplayRow[] = [...interruptRows, ...backchannelRows, ...bystanderRows];
    for (const row of rows) {
      validateReplayRow(row);
    }

    const manifest: TurnTakingReplayManifest = {
      format: {
        sampleRate: VOICE_UPSTREAM_SAMPLE_RATE,
        channels: 1,
        encoding: 's16le',
      },
      provenance: {
        generatorScript: 'tests/eval/voice/turnTakingReplay.ts',
        ttsEngine: 'macOS say (offline)',
        voice: 'Tingting',
        voiceLocale: 'zh_CN',
        afconvertCommand: `afconvert -f WAVE -d LEI16@${VOICE_UPSTREAM_SAMPLE_RATE} -c 1 <segment>.aiff <segment>.wav`,
        interruptsDataset: audioManifest.dataset,
        interruptsRevision: audioManifest.revision,
      },
      sets: {
        interrupt: {
          count: interruptRows.length,
          floor: 'interruptAcceptRate',
        },
        backchannel: {
          count: backchannelRows.length,
          floor: 'backchannelResumeRate',
        },
        bystander: {
          count: bystanderRows.length,
          floor: 'bystanderHoldRate',
        },
      },
      rows,
    };

    fs.writeFileSync(REPLAY_MANIFEST_PATH, serializeReplayManifest(manifest), 'utf8');
    return manifest;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runCli(argv: string[]): void {
  const mode = argv[0];
  if (mode === '--synthesize') {
    const manifest = synthesizeTurnTakingReplayFixtures();
    console.log(
      JSON.stringify(
        {
          manifest: path.relative(process.cwd(), REPLAY_MANIFEST_PATH),
          totalRows: manifest.rows.length,
          sets: manifest.sets,
        },
        null,
        2,
      ),
    );
    return;
  }
  throw new Error('Usage: npx tsx tests/eval/voice/turnTakingReplay.ts --synthesize');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
