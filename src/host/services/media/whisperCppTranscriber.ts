// ============================================================================
// whisper-cpp local speech transcription helper
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { WHISPER_DEFAULT_MODEL } from '@shared/constants/voice';
import type { SpeechFailureDetail, SpeechMissingComponent } from '@shared/contract/speech';
import { findWhisperBinary as findSharedWhisperBinary, findWhisperModel, whisperLanguageArgs } from './whisperBinary';

const execFileAsync = promisify(execFile);

export const LOCAL_SPEECH_CONFIG = {
  DEFAULT_MODEL: WHISPER_DEFAULT_MODEL.fileName,
  DEFAULT_LANGUAGE: 'zh',
  DEFAULT_THREADS: 4,
  TIMEOUT_MS: 300000,
  SUPPORTED_FORMATS: ['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.webm', '.aac', '.wma'],
  WAV_SAMPLE_RATE: 16000,
} as const;

export type LocalSpeechErrorCode =
  | 'ABORTED'
  | 'EMPTY_RESULT'
  | 'FS_ERROR'
  | 'INVALID_ARGS'
  | 'NOT_INITIALIZED'
  | 'SEGMENT_FAILED'
  | 'TIMEOUT'
  | 'UNKNOWN';

export class LocalSpeechTranscriptionError extends Error {
  readonly code: LocalSpeechErrorCode;
  /** 本机缺件时指明缺哪一件；message 只是给日志看的短英文，不含命令、链接和路径。 */
  readonly missingComponent?: SpeechMissingComponent;
  /** 已知失败的稳定原因码与占位符：界面按它取文案，message 原文不变。 */
  readonly failure?: SpeechFailureDetail;

  constructor(
    code: LocalSpeechErrorCode,
    message: string,
    options?: ErrorOptions & { missingComponent?: SpeechMissingComponent; failure?: SpeechFailureDetail },
  ) {
    super(message, options);
    this.name = 'LocalSpeechTranscriptionError';
    this.code = code;
    if (options?.missingComponent) this.missingComponent = options.missingComponent;
    if (options?.failure) this.failure = options.failure;
  }
}

export interface LocalSpeechTranscribeOptions {
  filePath: string;
  workingDir?: string;
  language?: string;
  model?: string;
  threads?: number;
  outputFormat?: 'text' | 'srt' | 'vtt';
  translate?: boolean;
  signal: AbortSignal;
  logger?: {
    debug?: (message: string, meta?: unknown) => void;
  };
  onStart?: (info: { sourcePath: string; model: string; language: string }) => void;
  onConvert?: (info: { sourcePath: string; outputPath: string; extension: string }) => void;
}

export interface LocalSpeechTranscribeResult {
  text: string;
  sourcePath: string;
  model: string;
  modelPath: string;
  language: string;
  outputFormat: 'text' | 'srt' | 'vtt';
  translate: boolean;
  processingTimeMs: number;
}

export interface WhisperCppReadiness {
  binaryAvailable: boolean;
  modelAvailable: boolean;
  modelFileName: string;
  installCommand: string;
}

export async function inspectWhisperCppReadiness(
  modelName?: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<WhisperCppReadiness> {
  const modelFileName = path.basename(normalizeWhisperModelFileName(modelName));
  const modelPath = findWhisperModel(modelFileName);
  const binaryAvailable = await findWhisperBinary(signal) !== null;
  const modelAvailable = modelPath !== null;
  const encodedModel = encodeURIComponent(modelFileName);
  return {
    binaryAvailable,
    modelAvailable,
    modelFileName: modelPath ? path.basename(modelPath) : modelFileName,
    installCommand: [
      'brew install whisper-cpp',
      'mkdir -p "$HOME/.cache/whisper"',
      `curl -L -o "$HOME/.cache/whisper/${modelFileName}" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${encodedModel}"`,
    ].join(' && '),
  };
}

async function findWhisperBinary(signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null;
  return findSharedWhisperBinary();
}

export function normalizeWhisperModelFileName(modelName?: string): string {
  if (!modelName) return LOCAL_SPEECH_CONFIG.DEFAULT_MODEL;
  const trimmed = modelName.trim();
  if (!trimmed) return LOCAL_SPEECH_CONFIG.DEFAULT_MODEL;
  if (trimmed.endsWith('.bin')) return trimmed;
  if (trimmed.startsWith('ggml-')) return `${trimmed}.bin`;
  return `ggml-${trimmed}.bin`;
}

async function convertToWav(
  inputPath: string,
  outputPath: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await execFileAsync(
      'ffmpeg',
      ['-i', inputPath, '-ar', String(LOCAL_SPEECH_CONFIG.WAV_SAMPLE_RATE), '-ac', '1', '-f', 'wav', '-y', outputPath],
      { timeout: 60000, signal },
    );
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    try {
      await execFileAsync('which', ['ffmpeg'], { signal });
    } catch {
      throw new LocalSpeechTranscriptionError('NOT_INITIALIZED', 'Local transcription is not set up: ffmpeg missing', {
        cause: error,
        missingComponent: 'ffmpeg',
      });
    }
    throw new LocalSpeechTranscriptionError('UNKNOWN', `音频转换失败: ${message}`, {
      cause: error,
      failure: { reason: 'audioConvertFailed', params: { detail: message } },
    });
  }
}

function parseWhisperOutput(stdout: string, format: string): string {
  if (format === 'srt' || format === 'vtt') {
    return stdout.trim();
  }
  const lines = stdout.split('\n');
  const textLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/^\[[\d:.]+\s*-->\s*[\d:.]+\]\s*(.*)$/);
    if (match?.[1]) {
      textLines.push(match[1].trim());
    } else if (trimmed && !trimmed.startsWith('[')) {
      textLines.push(trimmed);
    }
  }
  return textLines.join('\n').trim();
}

export async function transcribeWithWhisperCpp(
  options: LocalSpeechTranscribeOptions,
): Promise<LocalSpeechTranscribeResult> {
  const startTime = Date.now();
  const { signal } = options;

  if (signal.aborted) {
    throw new LocalSpeechTranscriptionError('ABORTED', 'aborted');
  }

  const whisperBin = await findWhisperBinary(signal);
  if (!whisperBin) {
    throw new LocalSpeechTranscriptionError('NOT_INITIALIZED', 'Local transcription is not set up: transcription program missing', {
      missingComponent: 'transcription-program',
    });
  }

  let filePath = options.filePath;
  if (!path.isAbsolute(filePath)) {
    filePath = path.join(options.workingDir || process.cwd(), filePath);
  }

  if (!fs.existsSync(filePath)) {
    throw new LocalSpeechTranscriptionError('FS_ERROR', `文件不存在: ${filePath}`, {
      failure: { reason: 'audioFileMissing', params: { path: filePath } },
    });
  }

  const ext = path.extname(filePath).toLowerCase();
  if (!LOCAL_SPEECH_CONFIG.SUPPORTED_FORMATS.includes(ext as typeof LOCAL_SPEECH_CONFIG.SUPPORTED_FORMATS[number])) {
    const supported = LOCAL_SPEECH_CONFIG.SUPPORTED_FORMATS.join(', ');
    throw new LocalSpeechTranscriptionError(
      'INVALID_ARGS',
      `不支持的音频格式: ${ext}。支持: ${supported}`,
      { failure: { reason: 'audioFormatUnsupported', params: { ext, supported } } },
    );
  }

  const modelFileName = path.basename(normalizeWhisperModelFileName(options.model));
  const modelPath = findWhisperModel(modelFileName);

  if (!modelPath) {
    // 只带文件名（不是路径），方便日志和调用方认出缺的是哪个模型。
    throw new LocalSpeechTranscriptionError('NOT_INITIALIZED', `Local transcription is not set up: speech model missing (${modelFileName})`, {
      missingComponent: 'speech-model',
    });
  }

  const language = options.language || LOCAL_SPEECH_CONFIG.DEFAULT_LANGUAGE;
  const threads = options.threads || LOCAL_SPEECH_CONFIG.DEFAULT_THREADS;
  const outputFormat = options.outputFormat || 'text';
  options.onStart?.({ sourcePath: filePath, model: path.basename(modelPath), language });

  let wavPath = filePath;
  let tempWav = false;

  if (ext !== '.wav') {
    wavPath = path.join(path.dirname(filePath), `_whisper_temp_${Date.now()}.wav`);
    tempWav = true;
    options.onConvert?.({ sourcePath: filePath, outputPath: wavPath, extension: ext });
    await convertToWav(filePath, wavPath, signal);
  }

  try {
    const whisperArgs: string[] = [
      '-m', modelPath,
      '-f', wavPath,
      ...whisperLanguageArgs(language),
      '-t', String(threads),
      '--no-prints',
    ];
    if (outputFormat === 'srt') {
      whisperArgs.push('--output-srt');
    } else if (outputFormat === 'vtt') {
      whisperArgs.push('--output-vtt');
    }
    if (options.translate) {
      whisperArgs.push('--translate');
    }

    options.logger?.debug?.('local speech whisper-cpp start', {
      file: path.basename(filePath),
      model: path.basename(modelPath),
      language,
      threads,
    });

    const { stdout, stderr } = await execFileAsync(whisperBin, whisperArgs, {
      timeout: LOCAL_SPEECH_CONFIG.TIMEOUT_MS,
      maxBuffer: 50 * 1024 * 1024,
      signal,
    });

    if (stderr) {
      options.logger?.debug?.('local speech whisper-cpp stderr', { stderr: stderr.substring(0, 500) });
    }

    const text = parseWhisperOutput(stdout, outputFormat);
    if (!text) {
      throw new LocalSpeechTranscriptionError('EMPTY_RESULT', '转写结果为空，可能音频中没有可识别的语音内容。', {
        failure: { reason: 'transcriptEmpty' },
      });
    }

    return {
      text,
      sourcePath: filePath,
      model: path.basename(modelPath),
      modelPath,
      language,
      outputFormat,
      translate: options.translate === true,
      processingTimeMs: Date.now() - startTime,
    };
  } catch (error: unknown) {
    if (signal.aborted) {
      throw new LocalSpeechTranscriptionError('ABORTED', 'aborted', { cause: error });
    }
    if (error instanceof LocalSpeechTranscriptionError) {
      throw error;
    }
    const errMeta = error as Record<string, unknown>;
    if (errMeta.killed || errMeta.signal === 'SIGTERM') {
      throw new LocalSpeechTranscriptionError(
        'TIMEOUT',
        `转写超时（超过 ${LOCAL_SPEECH_CONFIG.TIMEOUT_MS / 1000} 秒）。可尝试：\n- 使用更小的模型（如 base 或 small）\n- 增加线程数\n- 分割长音频`,
        { cause: error, failure: { reason: 'timeout', params: { seconds: LOCAL_SPEECH_CONFIG.TIMEOUT_MS / 1000 } } },
      );
    }
    const errMsg = error instanceof Error ? error.message : String(error);
    throw new LocalSpeechTranscriptionError('UNKNOWN', errMsg, { cause: error });
  } finally {
    if (tempWav && fs.existsSync(wavPath)) {
      try {
        fs.unlinkSync(wavPath);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}
