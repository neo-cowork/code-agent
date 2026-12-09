// ============================================================================
// 录麦克风用哪个程序的唯一查找入口
//
// 之前「设置里显示能不能录」和「真开始录音」各写一份候选路径和 PATH 查找，
// 两边一改就对不上。现在前置检查（audioCapturePrerequisites）和真实录音
// （desktopAudioCapture）都调这里，状态说能录，录音用的就是同一个程序。
//
// macOS 上优先解析随包内置的 Swift AVFoundation 采集工具（scripts/microphone-capture），
// 找不到再回落到本机 ffmpeg / sox rec。Rust 壳（src-tauri/src/native_desktop.rs）
// 同样优先内置 microphone-capture，回落 find_ffmpeg_binary，都缺时返回稳定码
// recorder_missing（@shared/contract/audioCapture），不带安装命令。
// ============================================================================

import fs from 'fs';
import path from 'path';
import { getUserConfigDir } from '../../config/configPaths';
import { resolveExistingResource } from '../../runtime/runtimeAssetResolver';
import { createLogger } from '../infra/logger';
import { whichOnPath } from '../media/whisperBinary';

const logger = createLogger('MicrophoneRecorder');

const MICROPHONE_CAPTURE_NAME = 'microphone-capture';
// ffmpeg 走 AVFoundation 采集（sox CoreAudio 在 Tauri 子进程里拿不到麦克风权限），有它就用它
const FFMPEG_PATHS = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
// sox 的 rec：没有 ffmpeg 时的回落
const REC_PATHS = ['/opt/homebrew/bin/rec', '/usr/local/bin/rec', '/usr/bin/rec'];

let lastLoggedResolutionKey: string | null = null;

function findBundledMicrophoneCapture(): string | null {
  if (process.platform !== 'darwin') return null;
  const resourcePath = resolveExistingResource(`scripts/${MICROPHONE_CAPTURE_NAME}`);
  if (resourcePath) return resourcePath;
  const userBin = path.join(getUserConfigDir(), 'bin', MICROPHONE_CAPTURE_NAME);
  return fs.existsSync(userBin) ? userBin : null;
}

function findProgram(name: string, candidates: string[]): string | null {
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) return found;
  const resolved = whichOnPath(name);
  return resolved && fs.existsSync(resolved) ? resolved : null;
}

function logResolutionChange(
  resolved: { kind: 'bundled' | 'ffmpeg' | 'rec'; path: string } | null,
): void {
  const key = resolved ? `${resolved.kind}:${resolved.path}` : 'missing';
  if (key === lastLoggedResolutionKey) return;
  lastLoggedResolutionKey = key;
  if (resolved) {
    logger.info('[音频采集] 解析麦克风录音程序', {
      resolver: 'findMicrophoneRecorder',
      kind: resolved.kind,
      path: resolved.path,
    });
  } else {
    logger.info('[音频采集] 未找到可用麦克风录音程序', {
      resolver: 'findMicrophoneRecorder',
      kind: 'missing',
    });
  }
}

/** 录麦克风用的程序：macOS 优先内置 microphone-capture，再常见安装目录/PATH 的 ffmpeg、rec，都没有返回 null */
export function findMicrophoneRecorder(): { kind: 'bundled' | 'ffmpeg' | 'rec'; path: string } | null {
  const bundled = findBundledMicrophoneCapture();
  if (bundled) {
    const resolved = { kind: 'bundled' as const, path: bundled };
    logResolutionChange(resolved);
    return resolved;
  }
  const ffmpeg = findProgram('ffmpeg', FFMPEG_PATHS);
  if (ffmpeg) {
    const resolved = { kind: 'ffmpeg' as const, path: ffmpeg };
    logResolutionChange(resolved);
    return resolved;
  }
  const rec = findProgram('rec', REC_PATHS);
  const resolved = rec ? { kind: 'rec' as const, path: rec } : null;
  logResolutionChange(resolved);
  return resolved;
}
