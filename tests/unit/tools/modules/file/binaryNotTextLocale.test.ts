// ============================================================================
// 二进制拒绝的界面句跟随 ui.language；工具名只留在给模型的 error。
// 走 Read / Blob 公开入口，语言经 getConfigService().getSettings().ui.language。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';

const uiLanguage = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));

vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: uiLanguage.current } }),
  }),
}));

import { blobModule } from '../../../../../src/host/tools/modules/file/blob';
import { readModule } from '../../../../../src/host/tools/modules/file/read';

const ZH = '这个文件是图片或其他非文字格式，不能按文字读取。';
const EN = "This file is an image or another non-text format, so it can't be read as text.";
const RULE = "If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user's language and do not quote this message or name tools.";
const TOOL_NAMES = /\b(?:Blob|Read|ffprobe|image_analyze|ToolSearch|browser_action|Bash|sqlite3|unzip|read_pdf|read_xlsx|read_docx|read_base64)\b/;

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(workingDir: string, requestToolNames: readonly string[]): ToolContext {
  return {
    sessionId: 'binary-locale',
    workingDir,
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
    requestToolNames,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bin-locale-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function writeSample(name: string): Promise<string> {
  const file = path.join(tmpDir, name);
  await fs.writeFile(file, Buffer.from('NEVER-DECODE-BODY'));
  return file;
}

describe.each(['zh', 'en'] as const)('ui.language=%s binary refusal stays user-facing', (locale) => {
  beforeEach(() => {
    uiLanguage.current = locale;
  });

  const expectedUserMessage = locale === 'zh' ? ZH : EN;

  it('Read refuses .pdf, .png, .mp4 and .wasm with a plain userMessage and model guidance', async () => {
    const handler = await readModule.createHandler();
    const cases = [
      ['draft.pdf', ['read_pdf']],
      ['receipt.png', ['image_analyze']],
      ['clip.mp4', ['ffprobe', 'Blob stat']],
      ['mod.wasm', ['read_base64', 'Blob stat']],
    ] as const;
    for (const [name, guidance] of cases) {
      const file = await writeSample(name);
      const result = await handler.execute(
        { file_path: file },
        makeCtx(tmpDir, ['Read', 'Blob', 'image_analyze', 'Bash', 'read_pdf']),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
      expect(result.userMessage).toBe(expectedUserMessage);
      expect(result.userMessage).not.toMatch(TOOL_NAMES);
      if (locale === 'zh') expect(result.userMessage).not.toMatch(/[A-Za-z]/);
      expect(result.error).toContain(RULE);
      expect(result.error).toContain(`Path: ${file}`);
      expect(result.error).not.toMatch(/Cannot read /);
      expect(result.error).not.toContain('NEVER-DECODE-BODY');
      for (const needle of guidance) expect(result.error).toContain(needle);
      expect(result.userMessage).not.toContain('Blob stat');
      expect(result.error).not.toContain(expectedUserMessage);
    }
  });

  it('Blob read_text refuses .png, .mp4 and .wasm the same way, and keeps imageExtraHint out of userMessage', async () => {
    const handler = await blobModule.createHandler();
    const cases = [
      ['receipt.png', ['image_analyze', 'Blob stat still returns size/mime for images.']],
      ['clip.mp4', ['ffprobe', 'Blob stat']],
      ['mod.wasm', ['read_base64', 'Blob stat']],
    ] as const;
    for (const [name, guidance] of cases) {
      const file = await writeSample(name);
      const result = await handler.execute(
        { action: 'read_text', file_path: file },
        makeCtx(tmpDir, ['Blob', 'Read', 'image_analyze', 'Bash']),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
      expect(result.userMessage).toBe(expectedUserMessage);
      expect(result.userMessage).not.toMatch(TOOL_NAMES);
      if (locale === 'zh') expect(result.userMessage).not.toMatch(/[A-Za-z]/);
      expect(result.userMessage).not.toContain('Blob stat');
      expect(result.userMessage).not.toContain('size/mime');
      expect(result.error).toContain(RULE);
      expect(result.error).toContain(`Path: ${file}`);
      expect(result.error).not.toMatch(/Cannot read /);
      for (const needle of guidance) expect(result.error).toContain(needle);
      if (name.endsWith('.png')) {
        expect(result.error).toContain('Blob stat still returns size/mime for images.');
      } else {
        expect(result.error).not.toContain('for images');
      }
    }
  });
});
