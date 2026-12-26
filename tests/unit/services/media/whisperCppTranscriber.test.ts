// 本机识别缺件（N-FIX-LOCAL-TRANSCRIBE-MISSING-MODEL-RAW-ZH-CURL-PATH）：
// host 只给稳定码 NOT_INITIALIZED + 结构化 missingComponent，message 是不带命令、链接、
// 路径和中文的短英文；人话由 renderer i18n 生成。
// 模型查找走真实 findWhisperModel（CODE_AGENT_HOME 指向空临时目录 = 真没下过模型），
// 只有「这台机器装没装 whisper 程序」由夹具决定（CI 与开发机的 Homebrew 目录不可控）。
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { findWhisperBinaryMock, execFileMock } = vi.hoisted(() => ({
  findWhisperBinaryMock: vi.fn<() => string | null>(),
  execFileMock: vi.fn(),
}));

vi.mock('../../../../src/host/services/media/whisperBinary', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/host/services/media/whisperBinary')>(
    '../../../../src/host/services/media/whisperBinary',
  );
  return { ...actual, findWhisperBinary: findWhisperBinaryMock };
});

vi.mock('child_process', async () => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process');
  return { ...actual, execFile: execFileMock };
});

import {
  LOCAL_SPEECH_CONFIG,
  LocalSpeechTranscriptionError,
  transcribeWithWhisperCpp,
} from '../../../../src/host/services/media/whisperCppTranscriber';
import { languages } from '../../../../src/renderer/i18n';
import { resolveHostSpeechErrorMessage } from '../../../../src/renderer/utils/voiceInputError';

/** 用户看得见也好、模型看得见也好，这些都不许出现在 message 里。 */
const FORBIDDEN_IN_MESSAGE = /curl|brew|huggingface|https?:\/\/|\/Users\/|~\/|[一-鿿]/;

let tempHome: string;
let audioDir: string;

async function captureFailure(promise: Promise<unknown>): Promise<LocalSpeechTranscriptionError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(LocalSpeechTranscriptionError);
    return error as LocalSpeechTranscriptionError;
  }
  throw new Error('expected transcribeWithWhisperCpp to fail');
}

function writeAudio(name: string): string {
  const filePath = path.join(audioDir, name);
  fs.writeFileSync(filePath, Buffer.alloc(2048, 1));
  return filePath;
}

beforeEach(() => {
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-whisper-missing-home-'));
  audioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-whisper-missing-audio-'));
  vi.stubEnv('CODE_AGENT_HOME', tempHome);
  // 数据目录也指进同一个临时目录：被测链路上任何读用户配置目录的地方都不碰真实数据
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(tempHome, 'data'));
  findWhisperBinaryMock.mockReturnValue(path.join(audioDir, 'whisper-cli'));
  execFileMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tempHome, { recursive: true, force: true });
  fs.rmSync(audioDir, { recursive: true, force: true });
});

describe('transcribeWithWhisperCpp — 本机缺件', () => {
  it('没下过语音模型：稳定码 + missingComponent=speech-model，message 不带 curl、链接、家目录路径和中文', async () => {
    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.wav'),
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('NOT_INITIALIZED');
    expect(error.missingComponent).toBe('speech-model');
    expect(error.message).toContain('speech model missing');
    expect(error.message).not.toMatch(FORBIDDEN_IN_MESSAGE);
    expect(error.message).not.toContain(tempHome);
    // 模型检查先于执行程序：缺模型时根本不去跑 whisper / ffmpeg。
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('没装转写程序：missingComponent=transcription-program，不再给 brew 命令', async () => {
    findWhisperBinaryMock.mockReturnValue(null);

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.wav'),
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('NOT_INITIALIZED');
    expect(error.missingComponent).toBe('transcription-program');
    expect(error.message).not.toMatch(FORBIDDEN_IN_MESSAGE);
  });

  it('非 WAV 输入而本机没有 ffmpeg：missingComponent=ffmpeg，不再给 brew 命令', async () => {
    const modelDir = path.join(tempHome, '.cache', 'whisper');
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'ggml-base.bin'), Buffer.alloc(64, 1));
    // ffmpeg 跑不起来，`which ffmpeg` 也找不到 = 真没装
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error) => void;
      callback(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }));
    });

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.m4a'),
      model: 'base',
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('NOT_INITIALIZED');
    expect(error.missingComponent).toBe('ffmpeg');
    expect(error.message).not.toMatch(FORBIDDEN_IN_MESSAGE);
    expect(execFileMock.mock.calls.map((call) => call[0])).toEqual(['ffmpeg', 'which']);
  });
});

// 已知失败：message 原文不动（工具调用方和日志还在读它），另带稳定原因码 + 占位符；
// 中文界面按原因码取到的文案必须和 message 逐字节相同，英文界面取到的不含中文。
describe('transcribeWithWhisperCpp — 已知失败带稳定原因码', () => {
  const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

  function installModel(): void {
    const modelDir = path.join(tempHome, '.cache', 'whisper');
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'ggml-base.bin'), Buffer.alloc(64, 1));
  }

  function expectUiCopy(error: LocalSpeechTranscriptionError): void {
    expect(error.failure).toBeDefined();
    expect(resolveHostSpeechErrorMessage(error.code, undefined, 'local-only', languages.zh, error.failure)).toBe(error.message);
    expect(resolveHostSpeechErrorMessage(error.code, undefined, 'local-only', languages.en, error.failure)).not.toMatch(CJK);
  }

  it('音频文件不存在 → FS_ERROR + audioFileMissing', async () => {
    const missing = path.join(audioDir, '不存在.wav');
    const error = await captureFailure(transcribeWithWhisperCpp({ filePath: missing, signal: new AbortController().signal }));

    expect(error.code).toBe('FS_ERROR');
    expect(error.message).toBe(`文件不存在: ${missing}`);
    expect(error.failure).toEqual({ reason: 'audioFileMissing', params: { path: missing } });
    expectUiCopy(error);
  });

  it('不支持的扩展名 → INVALID_ARGS + audioFormatUnsupported', async () => {
    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.xyz'),
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('INVALID_ARGS');
    expect(error.message).toBe(`不支持的音频格式: .xyz。支持: ${LOCAL_SPEECH_CONFIG.SUPPORTED_FORMATS.join(', ')}`);
    expect(error.failure?.reason).toBe('audioFormatUnsupported');
    expectUiCopy(error);
  });

  it('ffmpeg 在但转换跑砸 → 码仍是 UNKNOWN，原因码 audioConvertFailed', async () => {
    installModel();
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, out?: { stdout: string; stderr: string }) => void;
      if (args[0] === 'ffmpeg') callback(new Error('Command failed: ffmpeg $1 exit 1'));
      else callback(null, { stdout: '/usr/bin/ffmpeg', stderr: '' });
    });

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.m4a'),
      model: 'base',
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('UNKNOWN');
    expect(error.message).toBe('音频转换失败: Command failed: ffmpeg $1 exit 1');
    expect(error.failure).toEqual({ reason: 'audioConvertFailed', params: { detail: 'Command failed: ffmpeg $1 exit 1' } });
    expectUiCopy(error);
  });

  it('转写程序被超时杀掉 → TIMEOUT + timeout（秒数进占位符）', async () => {
    installModel();
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error) => void;
      callback(Object.assign(new Error('killed'), { killed: true }));
    });

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.wav'),
      model: 'base',
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('TIMEOUT');
    expect(error.failure).toEqual({ reason: 'timeout', params: { seconds: LOCAL_SPEECH_CONFIG.TIMEOUT_MS / 1000 } });
    expectUiCopy(error);
  });

  it('转写程序没吐出文字 → EMPTY_RESULT + transcriptEmpty', async () => {
    installModel();
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: null, out: { stdout: string; stderr: string }) => void;
      callback(null, { stdout: '', stderr: '' });
    });

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.wav'),
      model: 'base',
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('EMPTY_RESULT');
    expect(error.failure).toEqual({ reason: 'transcriptEmpty' });
    expectUiCopy(error);
  });

  it('转写程序自己报的裸错误不带原因码', async () => {
    installModel();
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error) => void;
      callback(new Error('whisper-cli exited with code 1'));
    });

    const error = await captureFailure(transcribeWithWhisperCpp({
      filePath: writeAudio('meeting.wav'),
      model: 'base',
      signal: new AbortController().signal,
    }));

    expect(error.code).toBe('UNKNOWN');
    expect(error.failure).toBeUndefined();
  });
});
