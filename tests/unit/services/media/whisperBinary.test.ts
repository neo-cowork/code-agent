import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findWhisperBinary, findWhisperModel, hasWhisperModel, whisperLanguageArgs } from '../../../../src/host/services/media/whisperBinary';

import { inspectWhisperCppReadiness } from '../../../../src/host/services/media/whisperCppTranscriber';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '../../../../src/shared/contract/speech';

const exists = (present: string[]) => (p: string) => present.includes(p);
const noWhich = () => null;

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
