import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import axios from 'axios';
import * as ort from 'onnxruntime-node';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { loadVadRuntime } from '../../../../src/host/services/desktop/audioVadRuntime';
import type { PrepareAudioCaptureResult } from '../../../../src/shared/contract/audioCapture';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../../src/shared/ipc';
import { WHISPER_DEFAULT_MODEL } from '../../../../src/shared/constants/voice';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createHash: vi.fn(actual.createHash) };
});

const mocks = vi.hoisted(() => ({
  loadVadRuntime: vi.fn<typeof loadVadRuntime>(),
  findMicrophoneRecorder: vi.fn<() => { kind: 'bundled' | 'ffmpeg' | 'rec'; path: string } | null>(),
  prepareRuntimeAssetOnDemand: vi.fn<(assetId: string) => Promise<unknown>>(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  userConfigDir: '/tmp/prepare-audio-config',
  verifiedModel: Buffer.from('default model fixture'),
}));

vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: () => ({
      info: mocks.loggerInfo,
      warn: mocks.loggerWarn,
      error: vi.fn(),
      debug: vi.fn(),
    }),
  };
});

vi.mock('../../../../src/host/services/desktop/audioVadRuntime', () => ({
  isOrtTensor: vi.fn(() => false),
  loadVadRuntime: mocks.loadVadRuntime,
}));

vi.mock('../../../../src/host/services/desktop/nativeDesktopService', () => ({
  getNativeDesktopService: () => ({
    getStatus: () => ({ sqliteDbPath: null, running: false }),
    getCurrentContext: () => ({ app: 'test' }),
    getStats: () => ({ total: 0 }),
    listAudioSegments: () => [],
  }),
}));

vi.mock('../../../../src/host/services/desktop/desktopVisionAnalyzer', () => ({
  startDesktopVisionAnalyzer: vi.fn(),
}));

vi.mock('../../../../src/host/services/desktop/microphoneRecorder', () => ({
  findMicrophoneRecorder: () => mocks.findMicrophoneRecorder(),
}));

vi.mock('../../../../src/host/services/cloud/updateService', () => ({
  prepareRuntimeAssetOnDemand: (assetId: string) => mocks.prepareRuntimeAssetOnDemand(assetId),
}));

vi.mock('../../../../src/shared/constants/voice', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/constants/voice')>();
  return {
    ...original,
    WHISPER_DEFAULT_MODEL: {
      ...original.WHISPER_DEFAULT_MODEL,
      byteSize: mocks.verifiedModel.length,
      sha256: createHash('sha256').update(mocks.verifiedModel).digest('hex'),
    },
  };
});

vi.mock('../../../../src/host/config/configPaths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/host/config/configPaths')>()),
  getUserConfigDir: () => mocks.userConfigDir,
}));

import { registerDesktopHandlers } from '../../../../src/host/ipc/desktop.ipc';
import { findWhisperModel } from '../../../../src/host/services/media/whisperBinary';
import { prepareAudioCapture } from '../../../../src/host/services/desktop/prepareAudioCapture';
import { getAudioCaptureStatus } from '../../../../src/host/services/desktop/desktopAudioCapture';

const originalPlatform = process.platform;
const originalArch = process.arch;
const originalHome = process.env.CODE_AGENT_HOME;
const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
const originalActiveManifest = process.env.AGENT_NEO_RUNTIME_ACTIVE_MANIFEST;
const originalPath = process.env.PATH;

function setRuntimeTarget(platform: NodeJS.Platform, arch: string): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform });
  Object.defineProperty(process, 'arch', { configurable: true, value: arch });
}

function stageManagedWhisperCli(dataDir: string): { activeJsonPath: string; binaryPath: string } {
  const runtimeDir = path.join(dataDir, 'runtime');
  const installRoot = path.join(runtimeDir, 'installs', 'whisper-cli', 'v1');
  const binaryPath = path.join(installRoot, 'bin', 'whisper-cli');
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  fs.writeFileSync(binaryPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const activeJsonPath = path.join(runtimeDir, 'active.json');
  fs.writeFileSync(
    activeJsonPath,
    JSON.stringify({
      kind: 'agent_neo_runtime_assets_active',
      assets: {
        'whisper-cli': {
          root: installRoot,
          expandedSha256: 'test-sha256',
          installedAt: new Date().toISOString(),
        },
      },
    }),
  );
  return { activeJsonPath, binaryPath };
}

const { verifiedModel } = mocks;

describe('prepareAudioCapture sequential preparation and IPC route', () => {
  let tempRoot: string;
  let tempHome: string;
  let tempDataDir: string;
  let modelDir: string;
  let modelPath: string;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    setRuntimeTarget('darwin', 'arm64');
    // Mock Darwin kernel release so tests stay deterministic on Linux CI runners (where os.release() is e.g. 6.8.0).
    vi.spyOn(os, 'release').mockReturnValue('24.0.0');
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-audio-test-'));
    tempHome = path.join(tempRoot, 'home');
    tempDataDir = path.join(tempRoot, 'data');
    modelDir = path.join(tempHome, '.cache', 'whisper');
    modelPath = path.join(modelDir, WHISPER_DEFAULT_MODEL.fileName);
    fs.mkdirSync(modelDir, { recursive: true });
    fs.mkdirSync(tempDataDir, { recursive: true });
    vi.spyOn(axios, 'get').mockImplementation(async () => ({ data: Readable.from([verifiedModel]) }));
    process.env.CODE_AGENT_HOME = tempHome;
    process.env.CODE_AGENT_DATA_DIR = tempDataDir;
    process.env.AGENT_NEO_RUNTIME_ACTIVE_MANIFEST = path.join(tempDataDir, 'runtime', 'active.json');
    process.env.PATH = tempRoot; // no Homebrew whisper-cli on PATH
    mocks.userConfigDir = path.join(tempRoot, '.code-agent');

    // Pretend /opt/homebrew/bin and /usr/local/bin have no whisper binary
    const realExistsSync = fs.existsSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((target: fs.PathLike) => {
      const value = String(target);
      if (value.startsWith('/opt/homebrew/bin/whisper') || value.startsWith('/usr/local/bin/whisper')) {
        return false;
      }
      return realExistsSync(target);
    });

    mocks.loadVadRuntime.mockReturnValue({
      ok: true,
      ort,
      modelPath: '/fake/silero_vad_v5.onnx',
    });
    mocks.findMicrophoneRecorder.mockReturnValue({
      kind: 'bundled',
      path: path.join(tempRoot, 'microphone-capture'),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterAll(() => {
    setRuntimeTarget(originalPlatform, originalArch);
    if (originalHome === undefined) delete process.env.CODE_AGENT_HOME;
    else process.env.CODE_AGENT_HOME = originalHome;
    if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    if (originalActiveManifest === undefined) delete process.env.AGENT_NEO_RUNTIME_ACTIVE_MANIFEST;
    else process.env.AGENT_NEO_RUNTIME_ACTIVE_MANIFEST = originalActiveManifest;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });

  it('succeeds through all three steps and is dispatched via registerDesktopHandlers.routes', async () => {
    let stagedBinaryPath = '';

    mocks.prepareRuntimeAssetOnDemand.mockImplementation(async (assetId: string) => {
      expect(assetId).toBe('whisper-cli');
      stagedBinaryPath = stageManagedWhisperCli(tempDataDir).binaryPath;
      return { installed: [{ assetId, root: path.dirname(path.dirname(stagedBinaryPath)), reusedExistingInstall: false }], skipped: [] };
    });

    const handlers = new Map<string, (event: unknown, req: IPCRequest) => Promise<IPCResponse>>();
    registerDesktopHandlers({ handle: (ch: string, fn: (event: unknown, req: IPCRequest) => Promise<IPCResponse>) => handlers.set(ch, fn) } as never);
    expect(Object.keys(registerDesktopHandlers.routes.actions)).toContain('prepareAudioCapture');

    const desktopHandler = handlers.get(IPC_DOMAINS.DESKTOP)!;
    const response = await desktopHandler(null, { action: 'prepareAudioCapture' });

    expect(response.success).toBe(true);
    const result = response.data as PrepareAudioCaptureResult;
    expect(result.ok).toBe(true);
    expect(result.status.prerequisites?.missing).toEqual([]);
    expect(mocks.prepareRuntimeAssetOnDemand).toHaveBeenCalledExactlyOnceWith('whisper-cli');
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(stagedBinaryPath)).toBe(true);
    expect(fs.readFileSync(modelPath)).toEqual(verifiedModel);
  });

  it('downloads the default model when only a 64-byte legacy model is cached', async () => {
    const legacyPath = path.join(modelDir, 'ggml-base.bin');
    const legacy = Buffer.alloc(64, 1);
    fs.writeFileSync(legacyPath, legacy);
    stageManagedWhisperCli(tempDataDir);

    const result = await prepareAudioCapture();

    expect(axios.get).toHaveBeenCalledExactlyOnceWith(WHISPER_DEFAULT_MODEL.url, expect.anything());
    expect(result.ok).toBe(true);
    expect(result.status.prerequisites?.missing).toEqual([]);
    expect(mocks.prepareRuntimeAssetOnDemand).not.toHaveBeenCalled();
    expect(fs.readFileSync(modelPath)).toEqual(verifiedModel);
    expect(fs.readFileSync(legacyPath)).toEqual(legacy);
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBe(modelPath);
    expect(result.status.prerequisites?.canPrepareDefaultTranscriptionModel).toBeUndefined();
  });

  it('offers preparation when only a legacy model is cached', () => {
    stageManagedWhisperCli(tempDataDir);
    fs.writeFileSync(path.join(modelDir, 'ggml-base.bin'), Buffer.alloc(64, 1));

    expect(getAudioCaptureStatus().prerequisites).toMatchObject({
      transcriptionEngine: 'ready',
      missing: [],
      canPrepareDefaultTranscriptionModel: true,
    });
  });

  it('reports same-size corruption through desktop status, repairs once and caches integrity', async () => {
    stageManagedWhisperCli(tempDataDir);
    const corrupt = Buffer.alloc(verifiedModel.length, 1);
    fs.writeFileSync(modelPath, corrupt);
    const handlers = new Map<string, (event: unknown, req: IPCRequest) => Promise<IPCResponse>>();
    registerDesktopHandlers({ handle: (ch: string, fn: (event: unknown, req: IPCRequest) => Promise<IPCResponse>) => handlers.set(ch, fn) } as never);
    const desktop = handlers.get(IPC_DOMAINS.DESKTOP)!;
    const poll = async () => (await desktop(null, { action: 'getAudioCaptureStatus' })).data;
    const missing = { prerequisites: {
      transcriptionEngine: 'missing', missing: ['transcription_model_missing'], canPrepareDefaultTranscriptionModel: true,
    } };
    vi.mocked(createHash).mockClear();
    const results = await Promise.all([poll(), poll()]);
    for (const status of results) expect(status).toMatchObject(missing);
    expect(await poll()).toMatchObject(missing);
    expect(createHash).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(modelPath)).toEqual(corrupt);
    expect(axios.get).not.toHaveBeenCalled();

    const result = await desktop(null, { action: 'prepareAudioCapture' });
    expect(result.data).toMatchObject({ ok: true, status: { prerequisites: { missing: [] } } });
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(modelPath)).toEqual(verifiedModel);
    const marker = path.join(mocks.userConfigDir, 'whisper-model-integrity.json');
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toMatchObject({
      path: modelPath, size: verifiedModel.length, mtimeMs: fs.statSync(modelPath).mtimeMs,
      sha256: WHISPER_DEFAULT_MODEL.sha256, valid: true,
    });
    vi.mocked(createHash).mockClear();
    for (const status of [await poll(), await poll()]) {
      expect(status).toMatchObject({ prerequisites: { transcriptionEngine: 'ready', missing: [] } });
    }
    expect(createHash).not.toHaveBeenCalled();
    fs.unlinkSync(marker);
    expect(await poll()).toMatchObject({ prerequisites: { missing: [] } });
    expect(await poll()).toMatchObject({ prerequisites: { missing: [] } });
    expect(createHash).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(marker)).toBe(true);
    vi.mocked(createHash).mockClear();
    fs.writeFileSync(modelPath, corrupt);
    fs.utimesSync(modelPath, 1, 1);
    expect(await poll()).toMatchObject(missing);
    expect(createHash).toHaveBeenCalledTimes(1);
    const fallback = path.join(modelDir, 'ggml-base.bin');
    fs.writeFileSync(fallback, verifiedModel);
    expect(await poll()).toMatchObject({ prerequisites: {
      transcriptionEngine: 'ready', missing: [], canPrepareDefaultTranscriptionModel: true,
    } });
    expect(findWhisperModel(WHISPER_DEFAULT_MODEL.fileName)).toBe(fallback);
  });

  it('replaces a wrong-hash default of the expected length, then reuses the verified model', async () => {
    stageManagedWhisperCli(tempDataDir);
    fs.writeFileSync(modelPath, Buffer.alloc(verifiedModel.length, 1));

    expect((await prepareAudioCapture()).ok).toBe(true);
    expect(fs.readFileSync(modelPath)).toEqual(verifiedModel);
    expect(axios.get).toHaveBeenCalledTimes(1);

    expect((await prepareAudioCapture()).ok).toBe(true);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(mocks.prepareRuntimeAssetOnDemand).not.toHaveBeenCalled();
  });

  it('stops at step 1 (recorder) with missing_bundled and never calls engine or model download', async () => {
    mocks.findMicrophoneRecorder.mockReturnValue(null);

    const result = await prepareAudioCapture();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.step).toBe('recorder');
      expect(result.reason).toBe('missing_bundled');
    }
    expect(result.status.prerequisites?.missing).toContain('recorder_missing');
    expect(mocks.prepareRuntimeAssetOnDemand).not.toHaveBeenCalled();
    expect(axios.get).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[AudioCapturePrepare]'),
      expect.objectContaining({ step: 'recorder', reason: 'missing_bundled' }),
    );
  });

  it('stops at step 2 (transcription_engine) on os_too_old and never downloads model', async () => {
    vi.spyOn(os, 'release').mockReturnValue('21.6.0'); // macOS 12 < Darwin 22.4

    const result = await prepareAudioCapture();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.step).toBe('transcription_engine');
      expect(result.reason).toBe('os_too_old');
    }
    expect(mocks.prepareRuntimeAssetOnDemand).not.toHaveBeenCalled();
    expect(axios.get).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('[AudioCapturePrepare]'),
      expect.objectContaining({ step: 'transcription_engine', reason: 'os_too_old' }),
    );
  });

  it.each([
    ['runtime assets metadata unavailable', 'asset_unavailable'],
    ['Runtime asset whisper-cli is missing archiveSha256', 'asset_unavailable'],
    ['Runtime asset whisper-cli is missing a valid sha256', 'asset_unavailable'],
    ['Runtime asset whisper-cli sha256 mismatch (checksum_mismatch)', 'checksum_mismatch'],
  ] as const)('stops at step 2 for %s and reports %s', async (error, reason) => {
    mocks.prepareRuntimeAssetOnDemand.mockRejectedValueOnce(new Error(error));

    const result = await prepareAudioCapture();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.step).toBe('transcription_engine');
      expect(result.reason).toBe(reason);
    }
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('preserves active.json and whisper-cli when step 3 (transcription_model) fails, then Retry skips step 2 and finishes', async () => {
    let activeJsonPath = '';
    let binaryPath = '';

    mocks.prepareRuntimeAssetOnDemand.mockImplementation(async (assetId: string) => {
      const staged = stageManagedWhisperCli(tempDataDir);
      activeJsonPath = staged.activeJsonPath;
      binaryPath = staged.binaryPath;
      return { installed: [{ assetId, root: path.dirname(path.dirname(binaryPath)), reusedExistingInstall: false }], skipped: [] };
    });
    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Readable.from([Buffer.alloc(verifiedModel.length, 1)]),
    });

    // First attempt: engine installs, model fails checksum
    const first = await prepareAudioCapture();
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.step).toBe('transcription_model');
      expect(first.reason).toBe('checksum_mismatch');
    }
    // Engine files remain verified on disk
    expect(fs.existsSync(activeJsonPath)).toBe(true);
    expect(fs.existsSync(binaryPath)).toBe(true);
    expect(first.status.prerequisites?.missing).toEqual(['transcription_model_missing']);
    expect(mocks.prepareRuntimeAssetOnDemand).toHaveBeenCalledTimes(1);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(modelPath)).toBe(false);

    // Retry: skips step 2 (whisper-cli already present), completes step 3
    const retry = await prepareAudioCapture();
    expect(retry.ok).toBe(true);
    expect(retry.status.prerequisites?.missing).toEqual([]);
    expect(mocks.prepareRuntimeAssetOnDemand).toHaveBeenCalledTimes(1);
    expect(axios.get).toHaveBeenCalledTimes(2);
    expect(fs.existsSync(activeJsonPath)).toBe(true);
    expect(fs.existsSync(binaryPath)).toBe(true);
    expect(fs.existsSync(modelPath)).toBe(true);
  });
});
