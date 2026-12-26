import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Ear } from './ledger';

type ManifestRow = {
  sessionId: string;
  set: string;
  sha256: string;
  byteLength: number;
  playedMs: number;
};

type Receipt = {
  line: number;
  ear: Ear;
  receivedSha256: string;
  byteLength: number;
  readySentAt: number;
  firstAudioAt: number;
  lastAudioAt: number;
};

const round4 = (value: number) => Number(value.toFixed(4));
const signed = (value: number) => (value >= 0 ? `+${value}` : String(value));

function loadManifest(file: string): { rows: ManifestRow[]; sets: [string, number][] } {
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
    format?: { sampleRate?: unknown; channels?: unknown; encoding?: unknown };
    sets?: Record<string, { count?: unknown }>;
    rows?: unknown;
    interrupts?: unknown;
  };
  const useRows = manifest?.rows !== undefined;
  if (useRows && manifest.interrupts !== undefined) throw Error('invalid manifest');
  const format = manifest?.format;
  const rawRows = useRows ? manifest?.rows : manifest?.interrupts;
  if (!format || format.sampleRate !== 16000 || format.channels !== 1 || format.encoding !== 's16le'
    || !Array.isArray(rawRows) || !rawRows.length) {
    throw Error('invalid manifest');
  }
  const sets: [string, number][] = [];
  const counts = new Map<string, number>();
  if (useRows) {
    if (!manifest.sets || typeof manifest.sets !== 'object' || Array.isArray(manifest.sets)
      || !Object.keys(manifest.sets).length) {
      throw Error('invalid manifest');
    }
    for (const [name, meta] of Object.entries(manifest.sets)) {
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)
        || !Number.isSafeInteger(meta.count) || (meta.count as number) < 0) {
        throw Error('invalid manifest');
      }
      sets.push([name, meta.count as number]);
      counts.set(name, 0);
    }
  } else {
    sets.push(['interrupt', rawRows.length]);
    counts.set('interrupt', 0);
  }
  const seenSha = new Set<string>();
  const rows: ManifestRow[] = [];
  for (const item of rawRows) {
    const r = item as Record<string, unknown> | null;
    const setName = useRows ? r?.set : 'interrupt';
    if (!r || typeof r.sessionId !== 'string' || !r.sessionId
      || typeof setName !== 'string' || !counts.has(setName)
      || typeof r.sha256 !== 'string' || !r.sha256 || seenSha.has(r.sha256)
      || typeof r.byteLength !== 'number' || !Number.isSafeInteger(r.byteLength) || r.byteLength <= 0
      || typeof r.playedMs !== 'number' || !Number.isFinite(r.playedMs) || r.playedMs < 0) {
      throw Error('invalid manifest');
    }
    seenSha.add(r.sha256);
    counts.set(setName, (counts.get(setName) ?? 0) + 1);
    rows.push({
      sessionId: r.sessionId,
      set: setName,
      sha256: r.sha256,
      byteLength: r.byteLength,
      playedMs: r.playedMs,
    });
  }
  for (const [name, expected] of sets) {
    if (counts.get(name) !== expected) throw Error('invalid manifest');
  }
  return { rows, sets };
}

function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: 'string' },
      receipts: { type: 'string' },
      'max-start-skew-ms': { type: 'string' },
    },
    strict: true,
  });
  const maxSkewMs = values['max-start-skew-ms'] === undefined ? 100 : Number(values['max-start-skew-ms']);
  if (!values.manifest || !values.receipts || !Number.isFinite(maxSkewMs) || maxSkewMs < 0) {
    console.error('Usage: replayCheck.ts --manifest <file> --receipts <file> [--max-start-skew-ms 100]');
    process.exitCode = 1;
    return;
  }

  const { rows, sets } = loadManifest(values.manifest);
  const rowIndexBySha = new Map<string, number>();
  rows.forEach((row, idx) => rowIndexBySha.set(row.sha256, idx));

  const matched = rows.map(() => ({ qwen: [] as Receipt[], seed: [] as Receipt[] }));
  const errors: string[] = [];

  const rawLines = readFileSync(values.receipts, 'utf8').split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    const lineNo = i + 1;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      errors.push(`receipt line ${lineNo} (row unknown, arm unknown): invalid JSON`);
      continue;
    }
    const ear = parsed?.ear;
    if (ear !== 'qwen' && ear !== 'seed') {
      errors.push(`receipt line ${lineNo} (row unknown, arm ${String(ear)}): invalid ear`);
      continue;
    }
    const { receivedSha256, byteLength, readySentAt, firstAudioAt, lastAudioAt } = parsed;
    if (typeof receivedSha256 !== 'string' || !receivedSha256
      || typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength < 0
      || typeof readySentAt !== 'number' || !Number.isFinite(readySentAt)
      || typeof firstAudioAt !== 'number' || !Number.isFinite(firstAudioAt)
      || typeof lastAudioAt !== 'number' || !Number.isFinite(lastAudioAt)) {
      errors.push(`receipt line ${lineNo} (row unknown, arm ${ear}): invalid receipt fields`);
      continue;
    }
    const receipt: Receipt = {
      line: lineNo,
      ear,
      receivedSha256,
      byteLength,
      readySentAt,
      firstAudioAt,
      lastAudioAt,
    };
    const rowIdx = rowIndexBySha.get(receivedSha256);
    if (rowIdx === undefined) {
      errors.push(`unmatched receipt line ${lineNo} (row unmatched, arm ${ear}): receivedSha256 ${receivedSha256} matches no manifest row`);
    } else {
      matched[rowIdx][ear].push(receipt);
    }
  }

  const outputLines: string[] = [];
  const verifiedBySet = new Map<string, number>(sets.map(([name]) => [name, 0]));

  for (const [index, row] of rows.entries()) {
    const label = `row ${index} (${row.set}/${row.sessionId})`;
    let rowOk = true;
    const armStats: Partial<Record<Ear, { sha: string; offsetMs: number; deviationMs: number }>> = {};

    for (const ear of ['qwen', 'seed'] as const) {
      const list = matched[index][ear];
      if (list.length !== 1) {
        errors.push(`${label} arm ${ear}: expected 1 receipt for sha256 ${row.sha256}, got ${list.length}`);
        rowOk = false;
        continue;
      }
      const receipt = list[0];
      if (receipt.byteLength !== row.byteLength) {
        errors.push(`${label} arm ${ear}: byteLength ${receipt.byteLength} !== expected ${row.byteLength}`);
        rowOk = false;
      }
      const offsetMs = round4(receipt.firstAudioAt - receipt.readySentAt);
      const deviationMs = round4(offsetMs - row.playedMs);
      if (Math.abs(deviationMs) > maxSkewMs) {
        errors.push(`${label} arm ${ear}: |deviation| ${Math.abs(deviationMs)}ms (offset ${offsetMs}ms, playedMs ${row.playedMs}ms) exceeds max-start-skew-ms ${maxSkewMs}ms`);
        rowOk = false;
      }
      armStats[ear] = { sha: receipt.receivedSha256, offsetMs, deviationMs };
    }

    if (rowOk && armStats.qwen && armStats.seed) {
      verifiedBySet.set(row.set, (verifiedBySet.get(row.set) ?? 0) + 1);
      outputLines.push([
        index,
        row.set,
        row.sessionId,
        armStats.qwen.sha,
        armStats.seed.sha,
        row.playedMs,
        armStats.qwen.offsetMs,
        signed(armStats.qwen.deviationMs),
        armStats.seed.offsetMs,
        signed(armStats.seed.deviationMs),
      ].join(' | '));
    }
  }

  if (errors.length > 0) {
    for (const err of errors) console.error(err);
    process.exitCode = 1;
    return;
  }

  console.log('index | set | sessionId | qwenSha256 | seedSha256 | playedMs | qwenOffsetMs | qwenDeviationMs | seedOffsetMs | seedDeviationMs');
  for (const line of outputLines) console.log(line);
  for (const [name, total] of sets) {
    console.log(`${name} ${verifiedBySet.get(name) ?? 0}/${total}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
