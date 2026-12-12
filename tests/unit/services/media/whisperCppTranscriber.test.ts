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
  LocalSpeechTranscriptionError,
  transcribeWithWhisperCpp,
} from '../../../../src/host/services/media/whisperCppTranscriber';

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
