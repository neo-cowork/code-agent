// ============================================================================
// local_speech_to_text (native ToolModule) Tests — P1 Wave 4 D2c
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WHISPER_DEFAULT_MODEL } from '../../../../../src/shared/constants/voice';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const { existsSyncMock, unlinkSyncMock, statSyncMock, readdirSyncMock } = vi.hoisted(() => ({
  existsSyncMock: vi.fn().mockReturnValue(true),
  unlinkSyncMock: vi.fn(),
  statSyncMock: vi.fn(),
  readdirSyncMock: vi.fn((..._args: unknown[]) => [] as string[]),
}));

vi.mock('fs', () => {
  // 真实 fs 同时有默认导出和命名导出，夹具保持同样形状
  const mod = {
    existsSync: (...args: unknown[]) => existsSyncMock(...args),
    unlinkSync: (...args: unknown[]) => unlinkSyncMock(...args),
    statSync: (...args: unknown[]) => statSyncMock(...args),
    readdirSync: (...args: unknown[]) => readdirSyncMock(...args),
  };
  return { ...mod, default: mod };
});

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
  // whisper 查找走 PATH 兜底时用；测试里一律视为 PATH 上没有
  execFileSync: () => { throw new Error('not on PATH'); },
}));

vi.mock('util', () => ({
  promisify: (fn: unknown) => {
    return (...args: unknown[]) =>
      new Promise((resolve, reject) => {
        (fn as (...a: unknown[]) => void)(...args, (err: unknown, stdout: string, stderr: string) => {
          if (err) reject(err);
          else resolve({ stdout, stderr });
        });
      });
  },
}));

import { localSpeechToTextModule, executeLocalSpeechToText } from '../../../../../src/host/tools/modules/network/localSpeechToText';
import {
  readBundledHostCapabilityInstallSnapshot,
  writeBundledHostCapabilityInstallState,
} from '../../../../../src/host/services/capabilities/bundledHostCapabilityInstallState';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: '/tmp/work',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

interface ExecCallback {
  (err: unknown, stdout: string, stderr: string): void;
}

function mockExec(handler: (bin: string, args: string[]) => [unknown, string, string]) {
  execFileMock.mockImplementation((...callArgs: unknown[]) => {
    const bin = callArgs[0] as string;
    const args = callArgs[1] as string[];
    const cb = callArgs[callArgs.length - 1] as ExecCallback;
    const [err, stdout, stderr] = handler(bin, args);
    cb(err, stdout, stderr);
  });
}

describe('local_speech_to_text — schema', () => {
  it('declares correct name and category', () => {
    expect(localSpeechToTextModule.schema.name).toBe('local_speech_to_text');
    expect(localSpeechToTextModule.schema.category).toBe('network');
    expect(localSpeechToTextModule.schema.permissionLevel).toBe('read');
    expect(localSpeechToTextModule.schema.readOnly).toBe(true);
  });

  it('requires file_path', () => {
    expect(localSpeechToTextModule.schema.inputSchema.required).toEqual(['file_path']);
  });
});

describe('local_speech_to_text — execute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    existsSyncMock.mockReturnValue(true);
    statSyncMock.mockImplementation((target: unknown) => ({
      isFile: () => true,
      size: String(target).endsWith(WHISPER_DEFAULT_MODEL.fileName) ? WHISPER_DEFAULT_MODEL.byteSize : 8,
    }));
    readdirSyncMock.mockReturnValue([]);
    execFileMock.mockReset();
  });

  it('happy path: WAV → whisper text mode', async () => {
    mockExec(() => [null, '[00:00:00.000 --> 00:00:02.000]  你好世界\n[00:00:02.000 --> 00:00:04.000]  这是一段测试', '']);

    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('你好世界');
      expect(result.meta?.outputFormat).toBe('text');
      expect(result.meta?.artifact).toMatchObject({
        kind: 'text',
        sourceTool: 'local_speech_to_text',
        mimeType: 'text/plain',
        metadata: {
          sourcePath: '/abs/audio.wav',
          mediaKind: 'audio',
          outputFormat: 'text',
          artifactRole: 'transcript',
        },
      });
      expect(result.meta?.mediaKind).toBe('audio');
      expect(result.meta?.contentLength).toBe(result.output.length);
      expect(result.meta?.truncated).toBe(false);
    }
  });

  it('stays available from the media foundation when voice-input is explicitly removed', async () => {
    const dataDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neo-local-stt-no-voice-input-'));
    try {
      await writeBundledHostCapabilityInstallState(
        dataDir,
        'builtin.voice-input',
        'removed',
        '1.0.0',
        1,
        'user',
      );
      await expect(readBundledHostCapabilityInstallSnapshot(dataDir, 'builtin.voice-input')).resolves.toMatchObject({
        record: { state: 'removed' },
      });
      mockExec(() => [null, '[00:00:00.000 --> 00:00:01.000]  主干工具仍可用', '']);

      const result = await executeLocalSpeechToText(
        { file_path: '/abs/audio.wav' },
        makeCtx(),
        allowAll,
      );

      expect(result).toMatchObject({ ok: true });
    } finally {
      await fsPromises.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('SRT format passes raw output through', async () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,000\n你好';
    mockExec(() => [null, srt, '']);

    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav', output_format: 'srt' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toBe(srt);
    }
  });

  it('mp3 file triggers ffmpeg conversion', async () => {
    const calls: Array<{ bin: string; args: string[] }> = [];
    mockExec((bin, args) => {
      calls.push({ bin, args });
      return [null, '[00:00:00.000 --> 00:00:01.000]  test', ''];
    });

    await executeLocalSpeechToText(
      { file_path: '/abs/audio.mp3' },
      makeCtx(),
      allowAll,
    );

    const ffmpegCall = calls.find((c) => c.bin === 'ffmpeg');
    expect(ffmpegCall).toBeDefined();
    if (ffmpegCall) {
      expect(ffmpegCall.args).toContain('-ar');
      expect(ffmpegCall.args).toContain('16000');
    }
    expect(unlinkSyncMock).toHaveBeenCalled();
  });

  it('forwards translate flag', async () => {
    const calls: Array<{ args: string[] }> = [];
    mockExec((_bin, args) => {
      calls.push({ args });
      return [null, '[00:00:00.000 --> 00:00:01.000]  hello', ''];
    });

    await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav', translate: true },
      makeCtx(),
      allowAll,
    );

    const whisperCall = calls.find((c) => c.args.includes('--translate'));
    expect(whisperCall).toBeDefined();
  });

  it('normalizes short whisper model names without duplicating ggml prefix', async () => {
    const calls: Array<{ args: string[] }> = [];
    mockExec((_bin, args) => {
      calls.push({ args });
      return [null, '[00:00:00.000 --> 00:00:01.000]  hello', ''];
    });

    await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav', model: 'small' },
      makeCtx(),
      allowAll,
    );

    const whisperCall = calls.find((c) => c.args.includes('-m'));
    const modelPath = whisperCall?.args[(whisperCall?.args.indexOf('-m') ?? -1) + 1];
    expect(modelPath).toMatch(/ggml-small\.bin$/);
  });

  it('rejects when canUseTool denies', async () => {
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      async () => ({ allow: false, reason: 'no perm' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('PERMISSION_DENIED');
    }
  });

  it('rejects pre-aborted signal', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx({ abortSignal: ctrl.signal }),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ABORTED');
    }
  });

  it('rejects missing file_path', async () => {
    const result = await executeLocalSpeechToText({}, makeCtx(), allowAll);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
    }
  });

  it('returns NOT_INITIALIZED when whisper-cpp missing', async () => {
    existsSyncMock.mockImplementation((p: string) => {
      if (typeof p === 'string' && /whisper-(cpp|cli)/.test(p)) return false;
      return true;
    });
    mockExec(() => [new Error('not found'), '', '']);

    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('NOT_INITIALIZED');
      expect(result.error).toContain('transcription program missing');
      expect(result.error).not.toMatch(/brew|[一-鿿]/);
    }
  });

  it('rejects non-existent input file', async () => {
    existsSyncMock.mockImplementation((p: string) => {
      if (typeof p === 'string' && p.includes('audio.wav')) return false;
      return true;
    });
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('FS_ERROR');
    }
  });

  it('rejects unsupported format', async () => {
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.txt' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('不支持的音频格式');
    }
  });

  it('returns NOT_INITIALIZED when model file missing', async () => {
    existsSyncMock.mockImplementation((p: string) => {
      if (typeof p === 'string' && p.includes('ggml-')) return false;
      return true;
    });
    statSyncMock.mockImplementation((target: string) => {
      if (typeof target === 'string' && target.includes('ggml-')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return { isFile: () => true, size: 8 };
    });
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('NOT_INITIALIZED');
      expect(result.error).toContain('speech model missing');
      // 模型给到的也是人话短句：不带下载命令、链接和本机路径
      expect(result.error).not.toMatch(/curl|huggingface|\/Users\/|~\/|[一-鿿]/);
    }
  });

  it('returns EMPTY_RESULT when whisper produces nothing', async () => {
    mockExec(() => [null, '', '']);
    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('EMPTY_RESULT');
    }
  });

  it('emits onProgress', async () => {
    mockExec(() => [null, '[00:00:00.000 --> 00:00:01.000]  ok', '']);
    const onProgress = vi.fn();
    await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
      onProgress,
    );
    expect(onProgress).toHaveBeenCalledWith({ stage: 'starting', detail: 'local_speech_to_text' });
    expect(onProgress).toHaveBeenCalledWith({ stage: 'completing', percent: 100 });
  });

  it('reports NOT_INITIALIZED for an explicit model that was not downloaded', async () => {
    existsSyncMock.mockImplementation((target: string) => !String(target).endsWith('ggml-medium.bin'));
    statSyncMock.mockImplementation((target: string) => {
      if (String(target).endsWith('ggml-large-v3-turbo.bin')) return { isFile: () => true, size: 64 };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    readdirSyncMock.mockReturnValue(['ggml-large-v3-turbo.bin']);
    mockExec(() => [null, '[00:00:00.000 --> 00:00:01.000]  你好', '']);

    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav', model: 'medium' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('NOT_INITIALIZED');
      expect(result.error).toContain('ggml-medium.bin');
    }
  });

  it('uses the installed turbo model when the default file is empty and base is also present', async () => {
    statSyncMock.mockImplementation((target: string) => {
      const name = String(target);
      if (name.endsWith(WHISPER_DEFAULT_MODEL.fileName)) return { isFile: () => true, size: 0 };
      if (name.endsWith('ggml-base.bin')) return { isFile: () => true, size: 128 };
      if (name.endsWith('ggml-large-v3-turbo.bin')) return { isFile: () => true, size: 8 };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    readdirSyncMock.mockReturnValue(['ggml-base.bin', 'ggml-large-v3-turbo.bin', WHISPER_DEFAULT_MODEL.fileName]);
    const calls: string[][] = [];
    mockExec((_bin, args) => {
      calls.push(args);
      return [null, '[00:00:00.000 --> 00:00:01.000]  你好', ''];
    });

    const result = await executeLocalSpeechToText(
      { file_path: '/abs/audio.wav' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    const modelPath = calls[0]?.[calls[0].indexOf('-m') + 1];
    expect(modelPath).toMatch(/ggml-large-v3-turbo\.bin$/);
  });
});
