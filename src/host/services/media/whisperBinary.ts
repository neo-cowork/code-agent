// ============================================================================
// 本地 whisper 转写程序与模型的唯一查找入口（N-FIX-WHISPER-CLI-BINARY-NAME）
//
// Homebrew 的 whisper-cpp 新版装出来的命令叫 whisper-cli，旧版叫 whisper-cpp。
// 之前桌面录音、前置检查、local_speech_to_text 三处各写死 whisper-cpp，
// 装了新版的机器上全都判成「没有转写引擎」。
// ============================================================================

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { getHomeDir } from '../../config/configPaths';
import { createLogger } from '../infra/logger';

const WHISPER_BINARY_NAMES = ['whisper-cli', 'whisper-cpp'];
const WHISPER_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

/** PATH 里找一个命令；找不到返回 null（录音程序的查找也用它，见 desktop/microphoneRecorder） */
export function whichOnPath(name: string): string | null {
  try {
    return execFileSync('which', [name], { encoding: 'utf-8' }).trim() || null;
  } catch {
    return null;
  }
}

/** 找本机 whisper 命令：先查 Homebrew 常见目录，再查 PATH；两个名字都认 */
export function findWhisperBinary(
  exists: (p: string) => boolean = fs.existsSync,
  which: (name: string) => string | null = whichOnPath,
): string | null {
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

const logger = createLogger('WhisperModel');
let lastFallback: { requested: string; used: string } | undefined;

export function getWhisperModelDir(homeDir: string = getHomeDir()): string {
  return path.join(homeDir, '.cache', 'whisper');
}

/**
 * 找 whisper 模型文件，前置检查和真实转写都走这里，两边读到的永远是同一份。
 * 目录跟着 getHomeDir（设了 CODE_AGENT_HOME 就用它）；有首选文件名且存在就用它，
 * 否则用目录里任意一个 ggml-*.bin。
 */
export function findWhisperModel(preferredName?: string, homeDir: string = getHomeDir()): string | null {
  const dir = getWhisperModelDir(homeDir);
  try {
    if (preferredName && fs.existsSync(path.join(dir, preferredName))) return path.join(dir, preferredName);
    const fallback = fs.readdirSync(dir).find((f) => f.startsWith('ggml-') && f.endsWith('.bin'));
    if (!fallback) return null;
    if (preferredName && preferredName !== fallback
      && (lastFallback?.requested !== preferredName || lastFallback.used !== fallback)) {
      lastFallback = { requested: preferredName, used: fallback };
      logger.warn('Using an installed Whisper model in place of the requested model', lastFallback);
    }
    return path.join(dir, fallback);
  } catch {
    return null;
  }
}

/** 模型目录里有没有任何 ggml-*.bin（有程序没模型同样转不了字） */
export function hasWhisperModel(homeDir: string = getHomeDir()): boolean {
  return findWhisperModel(undefined, homeDir) !== null;
}

/**
 * whisper 的语言参数。指定中文时它会随机输出繁体（11-14 真机：同一句话系统音频一路简体、
 * 麦克风一路繁体），给一句简体提示让输出稳定在简体——国内用户要的是简体，两路去重也才对得上字。
 */
export function whisperLanguageArgs(language: string): string[] {
  return language === 'zh' ? ['-l', 'zh', '--prompt', '以下是普通话的句子。'] : ['-l', language];
}
