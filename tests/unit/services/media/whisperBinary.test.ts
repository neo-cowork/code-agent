import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlPlaneEnvelope } from '../../../../src/shared/contract/controlPlane';
import {
  installRuntimeAssetFromManifest,
  readActiveRuntimeAssets,
  type RuntimeAssetsManifest,
} from '../../../../src/host/runtime/runtimeAssetInstaller';
import { findWhisperBinary, findWhisperModel, hasWhisperModel, whisperLanguageArgs } from '../../../../src/host/services/media/whisperBinary';
import { inspectWhisperCppReadiness } from '../../../../src/host/services/media/whisperCppTranscriber';
import { CONFIG_DIR_NEW } from '../../../../src/shared/constants/configDir';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '../../../../src/shared/contract/speech';

// 安装器靠 SQLite 写锁串行化，setup 里的全局 mock 会让它拿不到锁。
vi.unmock('better-sqlite3');

const repoRoot = path.resolve(__dirname, '../../../..');
const exists = (present: string[]) => (p: string) => present.includes(p);
const noWhich = () => null;
const tempRoots: string[] = [];

function makeTempRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

beforeEach(() => {
  // 默认指向不存在的 active.json：查找结果不受这台机器真实安装状态影响。
  vi.stubEnv('AGENT_NEO_RUNTIME_ACTIVE_MANIFEST', path.join(os.tmpdir(), `neo-whisper-no-runtime-${process.pid}`, 'active.json'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('本地 whisper 程序查找', () => {
  it('新版 Homebrew 只装出 whisper-cli 也认得', () => {
    expect(findWhisperBinary(exists(['/opt/homebrew/bin/whisper-cli']), noWhich)).toBe('/opt/homebrew/bin/whisper-cli');
  });

  it('旧版只有 whisper-cpp 照样认', () => {
    expect(findWhisperBinary(exists(['/usr/local/bin/whisper-cpp']), noWhich)).toBe('/usr/local/bin/whisper-cpp');
  });

  it('两个都没有 → null；PATH 上能找到也算', () => {
    expect(findWhisperBinary(exists([]), noWhich)).toBeNull();
    const which = (name: string) => (name === 'whisper-cli' ? '/opt/custom/bin/whisper-cli' : null);
    expect(findWhisperBinary(exists(['/opt/custom/bin/whisper-cli']), which)).toBe('/opt/custom/bin/whisper-cli');
  });
});

describe('按需下载的 whisper-cli 组件', () => {
  const HOMEBREW_DIRS = ['/opt/homebrew/', '/usr/local/'];
  /** 这台机器上没有 Homebrew 版 whisper：只认真实文件系统里 Homebrew 目录以外的路径 */
  const withoutHomebrew = (p: string) => !HOMEBREW_DIRS.some((dir) => p.startsWith(dir)) && fs.existsSync(p);

  /**
   * 用真实打包脚本把暂存目录（bin/whisper-cli + LICENSE）打成组件，再按 updateService 的做法
   * 去掉签名信封落成 manifest.json，交给真实安装器。
   */
  function buildWhisperCliAsset(root: string) {
    const stageDir = path.join(root, 'stage');
    fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'bin', 'whisper-cli'), '#!/bin/sh\necho stub-whisper-cli\n', { mode: 0o755 });
    fs.writeFileSync(path.join(stageDir, 'LICENSE'), 'MIT License\n');
    const outputDir = path.join(root, 'remote');
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    execFileSync(process.execPath, [
      path.join(repoRoot, 'scripts/build-runtime-assets.mjs'),
      '--asset', 'whisper-cli',
      '--platform', 'darwin-arm64',
      '--app-version', '0.0.0-test',
      '--output-dir', outputDir,
      '--manifest-name', 'manifest.envelope.json',
      '--skip-security-scan',
    ], {
      cwd: repoRoot,
      env: {
        ...process.env,
        WHISPER_CLI_STAGE_DIR: stageDir,
        CONTROL_PLANE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        CONTROL_PLANE_KEY_ID: 'whisper-cli-test-key',
      },
      stdio: 'pipe',
    });
    const envelope = JSON.parse(
      fs.readFileSync(path.join(outputDir, 'manifest.envelope.json'), 'utf8'),
    ) as ControlPlaneEnvelope<RuntimeAssetsManifest>;
    const manifest = envelope.payload;
    const manifestPath = path.join(outputDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const runtimeBaseDir = path.join(root, 'runtime');
    vi.stubEnv('AGENT_NEO_RUNTIME_ACTIVE_MANIFEST', path.join(runtimeBaseDir, 'active.json'));
    return {
      manifest,
      manifestPath,
      archivePath: path.join(outputDir, manifest.assets[0]!.archiveFile),
      runtimeBaseDir,
    };
  }

  it('装好后先用组件里的 whisper-cli：没有 Homebrew 也找得到，Homebrew 和 PATH 上都有时仍用它', async () => {
    const { manifest, manifestPath, runtimeBaseDir } = buildWhisperCliAsset(makeTempRoot('neo-whisper-asset-ok-'));
    expect(manifest.assets.map((asset) => [asset.id, asset.groups, asset.nodeModules])).toEqual([
      ['whisper-cli', ['bin/whisper-cli', 'LICENSE'], []],
    ]);

    const result = await installRuntimeAssetFromManifest({ manifestPath, assetId: 'whisper-cli', runtimeBaseDir });
    const managed = path.join(result.root, 'bin', 'whisper-cli');

    expect(findWhisperBinary(withoutHomebrew, noWhich)).toBe(managed);
    const homebrewAndPath = (p: string) => p === '/opt/homebrew/bin/whisper-cli' || fs.existsSync(p);
    expect(findWhisperBinary(homebrewAndPath, () => '/usr/bin/whisper-cli')).toBe(managed);
    expect(findWhisperBinary()).toBe(managed);
    expect(fs.statSync(managed).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(path.join(result.root, 'LICENSE'), 'utf8')).toContain('MIT License');
  });

  it('系统低于 macOS 13.3（组件的最低系统）：装了也不用它，回落 Homebrew；Homebrew 也没有就找不到', async () => {
    const { manifestPath, runtimeBaseDir } = buildWhisperCliAsset(makeTempRoot('neo-whisper-asset-oldos-'));
    const result = await installRuntimeAssetFromManifest({ manifestPath, assetId: 'whisper-cli', runtimeBaseDir });
    const managed = path.join(result.root, 'bin', 'whisper-cli');
    const homebrew = (p: string) => p === '/opt/homebrew/bin/whisper-cli' || fs.existsSync(p);
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const release = vi.spyOn(os, 'release');
    try {
      release.mockReturnValue('22.3.0'); // macOS 13.2
      expect(findWhisperBinary(homebrew, noWhich)).toBe('/opt/homebrew/bin/whisper-cli');
      expect(findWhisperBinary(withoutHomebrew, noWhich)).toBeNull();
      release.mockReturnValue('22.4.0'); // macOS 13.3
      expect(findWhisperBinary(homebrew, noWhich)).toBe(managed);
    } finally {
      release.mockRestore();
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });

  it('下载的包 sha256 对不上：安装报错，什么都不启用，找不到程序', async () => {
    const { manifestPath, archivePath, runtimeBaseDir } = buildWhisperCliAsset(makeTempRoot('neo-whisper-asset-badsha-'));
    fs.appendFileSync(archivePath, 'tampered');

    await expect(installRuntimeAssetFromManifest({ manifestPath, assetId: 'whisper-cli', runtimeBaseDir }))
      .rejects.toThrow(/^Runtime asset archive sha256 mismatch for whisper-cli/);
    expect(await readActiveRuntimeAssets(runtimeBaseDir)).toBeNull();
    expect(fs.existsSync(path.join(runtimeBaseDir, 'whisper-cli'))).toBe(false);
    expect(findWhisperBinary(withoutHomebrew, noWhich)).toBeNull();
  });

  it('解开后的内容 sha256 对不上：不留半成品，什么都不启用，找不到程序', async () => {
    const { manifest, manifestPath, runtimeBaseDir } = buildWhisperCliAsset(makeTempRoot('neo-whisper-asset-badtree-'));
    const forged = 'f'.repeat(64);
    fs.writeFileSync(manifestPath, JSON.stringify({
      ...manifest,
      assets: [{ ...manifest.assets[0]!, expandedSha256: forged, install: { root: `runtime/whisper-cli/${forged}` } }],
    }));

    await expect(installRuntimeAssetFromManifest({ manifestPath, assetId: 'whisper-cli', runtimeBaseDir }))
      .rejects.toThrow(/^Runtime asset expanded sha256 mismatch for whisper-cli/);
    expect(await readActiveRuntimeAssets(runtimeBaseDir)).toBeNull();
    expect(fs.existsSync(path.join(runtimeBaseDir, 'whisper-cli'))).toBe(false);
    expect(fs.readdirSync(path.join(runtimeBaseDir, '.tmp'))).toEqual([]);
    expect(findWhisperBinary(withoutHomebrew, noWhich)).toBeNull();
  });

  it('manifest 里没有 whisper-cli：报「不在 manifest 里」这一种错，不装别的，找不到程序', async () => {
    const { manifest, manifestPath, runtimeBaseDir } = buildWhisperCliAsset(makeTempRoot('neo-whisper-asset-absent-'));
    const other = manifest.assets[0]!;
    fs.writeFileSync(manifestPath, JSON.stringify({
      ...manifest,
      assets: [{ ...other, id: 'playwright-browser-runtime', install: { root: `runtime/playwright-browser-runtime/${other.expandedSha256}` } }],
    }));

    await expect(installRuntimeAssetFromManifest({ manifestPath, assetId: 'whisper-cli', runtimeBaseDir }))
      .rejects.toThrow('Runtime asset not found in manifest: whisper-cli');
    expect(await readActiveRuntimeAssets(runtimeBaseDir)).toBeNull();
    expect(findWhisperBinary(withoutHomebrew, noWhich)).toBeNull();
  });

  it('安装记录坏了：不抛错，回落到 Homebrew', () => {
    const runtimeBaseDir = makeTempRoot('neo-whisper-asset-corrupt-');
    fs.writeFileSync(path.join(runtimeBaseDir, 'active.json'), '{ not json');
    vi.stubEnv('AGENT_NEO_RUNTIME_ACTIVE_MANIFEST', path.join(runtimeBaseDir, 'active.json'));

    expect(findWhisperBinary(exists(['/opt/homebrew/bin/whisper-cli']), noWhich)).toBe('/opt/homebrew/bin/whisper-cli');
  });

  it('打包时暂存目录里没有程序：打包脚本直接失败，不产出 manifest', () => {
    const root = makeTempRoot('neo-whisper-asset-unstaged-');
    const outputDir = path.join(root, 'remote');
    expect(() => execFileSync(process.execPath, [
      path.join(repoRoot, 'scripts/build-runtime-assets.mjs'),
      '--asset', 'whisper-cli',
      '--platform', 'darwin-x64',
      '--output-dir', outputDir,
      '--dry-run',
      '--skip-security-scan',
    ], { cwd: repoRoot, env: { ...process.env, WHISPER_CLI_STAGE_DIR: path.join(root, 'empty-stage') }, stdio: 'pipe' }))
      .toThrow(/Missing runtime asset entry for whisper-cli: bin\/whisper-cli/);
    expect(fs.existsSync(path.join(outputDir, 'manifest.json'))).toBe(false);
  });
});

describe('whisper 模型', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('keeps default-settings readiness and desktop capture on an existing turbo model', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-whisper-legacy-'));
    dirs.push(home);
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, CONFIG_DIR_NEW));
    const dir = path.join(home, '.cache', 'whisper');
    const oldModel = path.join(dir, 'ggml-large-v3-turbo.bin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(oldModel, 'installed');

    expect(await inspectWhisperCppReadiness()).toMatchObject({
      modelAvailable: true,
      modelFileName: path.basename(oldModel),
    });
    expect(findWhisperModel(DEFAULT_SPEECH_INPUT_SETTINGS.localModel)).toBe(oldModel);

    const defaultModel = path.join(dir, DEFAULT_SPEECH_INPUT_SETTINGS.localModel);
    fs.writeFileSync(defaultModel, '');
    expect(await inspectWhisperCppReadiness(path.basename(oldModel))).toMatchObject({
      modelAvailable: true,
      modelFileName: path.basename(oldModel),
    });
    expect(findWhisperModel(DEFAULT_SPEECH_INPUT_SETTINGS.localModel)).toBe(oldModel);
  });

  it('~/.cache/whisper 下有 ggml-*.bin 才算有模型', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-whisper-home-'));
    dirs.push(home);
    expect(hasWhisperModel(home)).toBe(false);
    fs.mkdirSync(path.join(home, '.cache', 'whisper'), { recursive: true });
    fs.writeFileSync(path.join(home, '.cache', 'whisper', 'readme.txt'), '');
    expect(hasWhisperModel(home)).toBe(false);
    fs.writeFileSync(path.join(home, '.cache', 'whisper', 'ggml-base.bin'), '');
    expect(hasWhisperModel(home)).toBe(false);
    fs.writeFileSync(path.join(home, '.cache', 'whisper', 'ggml-base.bin'), 'x');
    expect(hasWhisperModel(home)).toBe(true);
  });

  it('keeps turbo when the default file is empty or truncated, and fails an explicit missing model', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-whisper-bad-default-'));
    dirs.push(home);
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, CONFIG_DIR_NEW));
    const dir = path.join(home, '.cache', 'whisper');
    fs.mkdirSync(dir, { recursive: true });
    const turbo = path.join(dir, 'ggml-large-v3-turbo.bin');
    const base = path.join(dir, 'ggml-base.bin');
    const small = path.join(dir, DEFAULT_SPEECH_INPUT_SETTINGS.localModel);
    // base is larger and sorts first. The previous default must still win.
    fs.writeFileSync(base, Buffer.alloc(128));
    fs.writeFileSync(turbo, Buffer.alloc(8));
    fs.writeFileSync(small, '');

    expect(findWhisperModel(DEFAULT_SPEECH_INPUT_SETTINGS.localModel)).toBe(turbo);
    expect(await inspectWhisperCppReadiness()).toMatchObject({
      modelAvailable: true,
      modelFileName: 'ggml-large-v3-turbo.bin',
    });

    fs.writeFileSync(small, Buffer.alloc(32));
    expect(findWhisperModel(DEFAULT_SPEECH_INPUT_SETTINGS.localModel)).toBe(turbo);
    expect(await inspectWhisperCppReadiness()).toMatchObject({
      modelAvailable: true,
      modelFileName: 'ggml-large-v3-turbo.bin',
    });

    expect(findWhisperModel('ggml-medium.bin')).toBeNull();
    expect(await inspectWhisperCppReadiness('medium')).toMatchObject({
      modelAvailable: false,
      modelFileName: 'ggml-medium.bin',
    });
    expect(findWhisperModel('ggml-large-v3-turbo.bin')).toBe(turbo);
    expect(await inspectWhisperCppReadiness('ggml-large-v3-turbo.bin')).toMatchObject({
      modelAvailable: true,
      modelFileName: 'ggml-large-v3-turbo.bin',
    });
  });
});

describe('whisper 语言参数', () => {
  it('中文带简体提示（否则会随机出繁体，两路去重对不上字）；其他语言不加', () => {
    expect(whisperLanguageArgs('zh')).toEqual(['-l', 'zh', '--prompt', '以下是普通话的句子。']);
    expect(whisperLanguageArgs('en')).toEqual(['-l', 'en']);
  });
});
