// ============================================================================
// 本地 whisper 转写程序与模型的唯一查找入口（N-FIX-WHISPER-CLI-BINARY-NAME）
//
// Homebrew 的 whisper-cpp 新版装出来的命令叫 whisper-cli，旧版叫 whisper-cpp。
// 之前桌面录音、前置检查、local_speech_to_text 三处各写死 whisper-cpp，
// 装了新版的机器上全都判成「没有转写引擎」。
// ============================================================================

import { cachedWhisperIntegrity } from './whisperModelIntegrity';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { WHISPER_DEFAULT_MODEL, WHISPER_LEGACY_DEFAULT_MODEL_FILE } from '@shared/constants/voice';
import { getHomeDir } from '../../config/configPaths';
import { meetsMinDarwinRelease, RUNTIME_ASSET_DEFINITIONS } from '../../runtime/runtimeAssetRegistry';
import { resolveManagedRuntimeAssetPath } from '../../runtime/runtimeAssetResolver';
import { createLogger } from '../infra/logger';

const logger = createLogger('WhisperBinary');

const WHISPER_BINARY_NAMES = ['whisper-cli', 'whisper-cpp'];
const WHISPER_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
// 按需下载的 whisper-cli 组件（runtimeAssetRegistry 与 scripts/build-runtime-assets.mjs 同名分组）
// 在安装根里的位置。
const MANAGED_WHISPER_ASSET_ID = 'whisper-cli';
const MANAGED_WHISPER_BINARY = 'bin/whisper-cli';

// 前置检查会被轮询：同一状态只记一次日志，状态变了再记。
let lastManagedState: string | null = null;
function reportManagedState(state: string, write: () => void): void {
  if (state === lastManagedState) return;
  lastManagedState = state;
  write();
}

/** 已安装的 whisper-cli 组件；没装返回 null 不记日志，装了却用不了（系统太旧、文件没了、记录坏了）留下原因再回落 */
function managedWhisperBinary(exists: (p: string) => boolean): string | null {
  let managed: string | null;
  try {
    managed = resolveManagedRuntimeAssetPath(MANAGED_WHISPER_ASSET_ID, MANAGED_WHISPER_BINARY);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    reportManagedState(`unusable:${reason}`, () => logger.warn(
      'Managed whisper-cli install record unusable, falling back to Homebrew/PATH',
      { error: reason },
    ));
    return null;
  }
  if (!managed) return null;
  const minDarwinRelease = RUNTIME_ASSET_DEFINITIONS.find((asset) => asset.id === MANAGED_WHISPER_ASSET_ID)?.minDarwinRelease;
  if (!meetsMinDarwinRelease({ minDarwinRelease })) {
    reportManagedState(`os-too-old:${managed}`, () => logger.warn(
      'Managed whisper-cli needs a newer macOS, falling back to Homebrew/PATH',
      { path: managed, darwinRelease: os.release(), minDarwinRelease },
    ));
    return null;
  }
  if (!exists(managed)) {
    reportManagedState(`missing:${managed}`, () => logger.warn(
      'Managed whisper-cli is recorded as installed but missing on disk, falling back to Homebrew/PATH',
      { path: managed },
    ));
    return null;
  }
  reportManagedState(`using:${managed}`, () => logger.info('Using managed whisper-cli', { path: managed }));
  return managed;
}

/** PATH 里找一个命令；找不到返回 null（录音程序的查找也用它，见 desktop/microphoneRecorder） */
export function whichOnPath(name: string): string | null {
  try {
    return execFileSync('which', [name], { encoding: 'utf-8' }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * 找本机 whisper 命令：先认 Neo 按需下载的 whisper-cli（固定版本、已校验 sha256，和 Homebrew 版
 * 并存时用它，结果可复现），再查 Homebrew 常见目录，最后查 PATH；两个名字都认
 */
export function findWhisperBinary(
  exists: (p: string) => boolean = fs.existsSync,
  which: (name: string) => string | null = whichOnPath,
): string | null {
  const managed = managedWhisperBinary(exists);
  if (managed) return managed;
  for (const dir of WHISPER_BIN_DIRS) {
    for (const name of WHISPER_BINARY_NAMES) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  for (const name of WHISPER_BINARY_NAMES) {
    const resolved = which(name);
    if (resolved && exists(resolved)) return resolved;
  }
  return null;
}

const modelLogger = createLogger('WhisperModel');
let lastFallback: { requested: string; used: string } | undefined;

export function getWhisperModelDir(homeDir: string = getHomeDir()): string {
  return path.join(homeDir, '.cache', 'whisper');
}

function usableModelBytes(filePath: string, fileName: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    if (typeof stat.isFile === 'function' && !stat.isFile()) return null;
    const size = stat.size;
    if (typeof size !== 'number' || size <= 0) return null;
    if (fileName === WHISPER_DEFAULT_MODEL.fileName && cachedWhisperIntegrity(filePath) === false) return null;
    return size;
  } catch {
    return null;
  }
}

function chooseInstalledModel(dir: string, requireVerifiedDefault = false): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const usable = names.filter((name) => (
    name.startsWith('ggml-')
    && name.endsWith('.bin')
    && (!requireVerifiedDefault || name !== WHISPER_DEFAULT_MODEL.fileName
      || cachedWhisperIntegrity(path.join(dir, name)) === true)
    && usableModelBytes(path.join(dir, name), name) !== null
  ));
  if (usable.length === 0) return null;
  if (usable.includes(WHISPER_LEGACY_DEFAULT_MODEL_FILE)) return WHISPER_LEGACY_DEFAULT_MODEL_FILE;
  return [...usable].sort((left, right) => {
    const delta = (usableModelBytes(path.join(dir, right), right) ?? 0)
      - (usableModelBytes(path.join(dir, left), left) ?? 0);
    return delta || left.localeCompare(right);
  })[0] ?? null;
}

/**
 * 找 whisper 模型文件，前置检查和真实转写都走这里。
 * 当前默认文件缺失、大小不对或校验失败时，才改用已装好的旧默认模型；
 * 其它点名找不到就返回 null，不拿目录里另一个文件顶上。
 */
export function findWhisperModel(preferredName?: string, homeDir: string = getHomeDir()): string | null {
  const dir = getWhisperModelDir(homeDir);
  if (preferredName) {
    const exact = path.join(dir, preferredName);
    if (usableModelBytes(exact, preferredName) !== null) return exact;
    if (preferredName !== WHISPER_DEFAULT_MODEL.fileName) return null;
  }
  const chosen = chooseInstalledModel(dir);
  if (!chosen) return null;
  if (preferredName && preferredName !== chosen
    && (lastFallback?.requested !== preferredName || lastFallback.used !== chosen)) {
    lastFallback = { requested: preferredName, used: chosen };
    modelLogger.warn('Using an installed Whisper model in place of the requested model', lastFallback);
  }
  return path.join(dir, chosen);
}

/** 模型目录里有没有任何 ggml-*.bin（有程序没模型同样转不了字） */
export function hasWhisperModel(homeDir: string = getHomeDir()): boolean {
  return chooseInstalledModel(getWhisperModelDir(homeDir), true) !== null;
}

/** Checks the pinned digest without falling back to another installed model. */
export function hasDefaultWhisperModel(homeDir: string = getHomeDir()): boolean {
  const { fileName } = WHISPER_DEFAULT_MODEL;
  return cachedWhisperIntegrity(path.join(getWhisperModelDir(homeDir), fileName)) === true;
}

/**
 * whisper 的语言参数。指定中文时它会随机输出繁体（11-14 真机：同一句话系统音频一路简体、
 * 麦克风一路繁体），给一句简体提示让输出稳定在简体——国内用户要的是简体，两路去重也才对得上字。
 */
export function whisperLanguageArgs(language: string): string[] {
  return language === 'zh' ? ['-l', 'zh', '--prompt', '以下是普通话的句子。'] : ['-l', language];
}
