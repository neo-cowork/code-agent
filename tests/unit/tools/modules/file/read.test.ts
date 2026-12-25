// ============================================================================
// Read (native ToolModule) Tests — P0-6.3 Batch 1
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';
import { fileReadTracker } from '../../../../../src/host/tools/fileReadTracker';
import { HostReasonCode, isHostReasonPayload } from '../../../../../src/shared/contract/permission';
import { getUserDataPath } from '../../../../../src/host/platform/appPaths';
import { CHAT_UPLOAD_SUBDIR_NAME } from '../../../../../src/shared/constants/chatUploads';
import { PermissionClassifier, readArgumentsRequirePermission } from '../../../../../src/host/tools/permissionClassifier';
import { evaluateToolSlotDataDirAccess } from '../../../../../src/host/security/slotDataDirGuard';
import { en } from '../../../../../src/renderer/i18n/en';
import { zh } from '../../../../../src/renderer/i18n/zh';
import { resolveHostReasonCopy } from '../../../../../src/renderer/utils/hostReasonPresentation';

vi.mock('../../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { readModule } from '../../../../../src/host/tools/modules/file/read';
import { imageAnalyzeSchema } from '../../../../../src/host/tools/modules/network/imageAnalyze.schema';
import { toolSearchSchema } from '../../../../../src/host/tools/modules/search/toolSearch.schema';
import type { ToolDefinition } from '../../../../../src/shared/contract';

/** Fields of the request ToolDefinition this test needs (names come from the production schemas). */
type RequestToolShape = Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>;

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    agentId: 'test-agent',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

describe('readModule (native)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'read-native-'));
    fileReadTracker.clear();
  });

  afterEach(async () => {
    fileReadTracker.clear();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('schema', () => {
    it('has correct metadata', () => {
      expect(readModule.schema.name).toBe('Read');
      expect(readModule.schema.readOnly).toBe(true);
      expect(readModule.schema.allowInPlanMode).toBe(true);
      expect(readModule.schema.permissionLevel).toBe('read');
      expect(readModule.schema.inputSchema.required).toContain('file_path');
    });

    it('tells a single-value read to Grep then use a narrow window, and documents embedded offset/limit', () => {
      const description = readModule.schema.description;
      expect(description).toContain('Never Bash cat');
      expect(description).toContain('Grep');
      expect(description).toContain('version');
      expect(description).toContain('limit=20');
      expect(description).toContain('never the repo');
      expect(description).toContain('offset=N limit=N');
      expect(description).toContain('lines N-M');
      expect(description).toContain('default 2000');
      expect(description).toContain('unread');
      const properties = readModule.schema.inputSchema.properties as Record<string, { description?: string }>;
      expect(properties.limit.description).toContain('Default 2000');
      expect(properties.limit.description).toContain('small limit');
    });
  });

  describe('validation', () => {
    it('rejects missing file_path', async () => {
      const handler = await readModule.createHandler();
      const result = await handler.execute({}, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects non-string file_path', async () => {
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: 123 }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });
  });

  describe('canUseTool gate', () => {
    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: path.join(tmpDir, 'x.txt') },
        makeCtx(),
        denyAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when abortSignal fired', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: path.join(tmpDir, 'x.txt') },
        makeCtx({ abortSignal: ctrl.signal }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });
  });

  describe('reading files', () => {
    it('reads an existing file with line numbers', async () => {
      const file = path.join(tmpDir, 'hello.txt');
      await fs.writeFile(file, 'line1\nline2\nline3', 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('1\tline1');
        expect(result.output).toContain('2\tline2');
        expect(result.output).toContain('3\tline3');
        expect(result.meta?.artifact).toMatchObject({
          kind: 'text',
          sourceTool: 'Read',
          path: file,
        });
      }
    });

    it('returns a read EvidenceRef with digest and shown range metadata', async () => {
      const file = path.join(tmpDir, 'evidence.txt');
      await fs.writeFile(file, 'alpha\nbeta\ngamma\n', 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: file, offset: 2, limit: 1 },
        makeCtx(),
        allowAll,
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.meta?.evidenceRef).toMatchObject({
          kind: 'read',
          ref: `${file}#L2-L2`,
          source: 'Read',
          freshness: {
            state: 'read',
            digest: expect.any(String),
          },
          redactionStatus: 'clean',
        });
        expect(result.meta?.shownRange).toEqual({
          startLine: 2,
          endLine: 2,
          totalLines: 4,
        });
        const record = fileReadTracker.getReadRecord(file);
        expect(record?.digest).toBe(result.meta?.digest);
        expect(record?.evidenceRef).toEqual(result.meta?.evidenceRef);
      }
    });

    it('supports offset/limit for partial reads', async () => {
      const file = path.join(tmpDir, 'big.txt');
      const content = Array.from({ length: 100 }, (_, i) => `line${i + 1}`).join('\n');
      await fs.writeFile(file, content, 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: file, offset: 10, limit: 3 },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('10\tline10');
        expect(result.output).toContain('11\tline11');
        expect(result.output).toContain('12\tline12');
        expect(result.output).not.toContain('line13');
        expect(result.output).toContain('[Read incomplete] Showed lines 10-12 (3 lines).');
        expect(result.output).toContain('88 lines remain unread and were not returned.');
        expect(result.output).toContain('Continue with Read offset=13');
        expect(result.output.trimEnd().endsWith('... (88 more lines)')).toBe(true);
      }
    });

    it('keeps the default 2000-line window and fail-loud when the file is longer', async () => {
      const file = path.join(tmpDir, 'over-default.txt');
      const content = Array.from({ length: 2001 }, (_, i) => `L${i + 1}`).join('\n');
      await fs.writeFile(file, content, 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('2000\tL2000');
        expect(result.output).not.toContain('\tL2001');
        expect(result.output).toContain('[Read incomplete] Showed lines 1-2000 (2000 lines).');
        expect(result.output).toContain('1 line remains unread and was not returned.');
        expect(result.output).toContain('Continue with Read offset=2001');
        expect(result.output.trimEnd().endsWith('... (1 more lines)')).toBe(true);
      }
    });

    it('does not add an incomplete notice when the window covers the file', async () => {
      const file = path.join(tmpDir, 'short.txt');
      await fs.writeFile(file, 'only\n', 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).not.toContain('[Read incomplete]');
        expect(result.output).not.toContain('more lines');
      }
    });

    it('truncates long lines to 2000 chars and says how many chars were not returned', async () => {
      const file = path.join(tmpDir, 'long.txt');
      await fs.writeFile(file, 'x'.repeat(3000), 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('... [line truncated; 1000 chars on this line were not returned]');
        const body = result.output.split('\t')[1] ?? '';
        expect(body.startsWith('x'.repeat(2000))).toBe(true);
      }
    });

    it('returns ENOENT for non-existent file', async () => {
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: path.join(tmpDir, 'missing.txt') },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.error).toContain('not found');
        expect(result.meta?.hostReason).toBeUndefined();
      }
    });

    it('ENOENT on a chat upload path explains the upload expired instead of a bare not-found', async () => {
      // 聊天上传的临时副本随 webServer 启动/关停整体清空：重启后再读就是 ENOENT。
      // 此时要说「上传已过期，请重新上传」，不能只回 not found 让模型干瞪眼。
      const uploadPath = path.join(os.tmpdir(), 'code-agent-uploads', 'uuid-1', 'sales.csv');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: uploadPath }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.error).toBe(
          `File not found: ${uploadPath}（该文件是聊天上传的副本，已失效——请直接告诉用户：附件已失效，请重新拖入）`,
        );
        expect(result.meta?.hostReason).toEqual({
          code: HostReasonCode.UploadExpired,
          modelText: result.error,
        });
      }
    });

    it('ENOENT on a chat upload path in the realpath form still explains the upload expired', async () => {
      // macOS os.tmpdir() 返回 /var/...（软链别名），document-evidence/上传回执里的
      // 路径是 realpath 形态 /private/var/...（realrun20 实录）。词法前缀比对漏配时
      // 模型只拿到一句 not found，转而告诉用户「临时文件已被系统清理」。
      const rawBase = await fs.mkdtemp(path.join(os.tmpdir(), 'read-upload-alias-'));
      // base 自身可能落在 /var 软链层下（macOS）：规范成 realpath 真身，
      // 「词法根 ≠ 规范根」的形态才与 macOS 生产一致（Linux 无别名时由
      // lex-tmp 软链兜出同样的形态差异）。
      const base = await fs.realpath(rawBase);
      const canonicalTmp = path.join(base, 'real-tmp');
      const lexicalTmp = path.join(base, 'lex-tmp');
      await fs.mkdir(path.join(canonicalTmp, 'code-agent-uploads'), { recursive: true });
      await fs.symlink(canonicalTmp, lexicalTmp);
      const originalTmpdir = process.env.TMPDIR;
      process.env.TMPDIR = lexicalTmp;
      try {
        expect(os.tmpdir()).toBe(lexicalTmp);
        expect(await fs.realpath(lexicalTmp)).toBe(canonicalTmp);
        // 文件与其 uuid 目录都没了（重启清空），路径本身是规范（/private 形）形态。
        const realpathForm = path.join(canonicalTmp, 'code-agent-uploads', 'uuid-9', 'sales.csv');
        const handler = await readModule.createHandler();
        const result = await handler.execute({ file_path: realpathForm }, makeCtx(), allowAll);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('ENOENT');
          expect(result.error).toContain('附件已失效，请重新拖入');
        }
      } finally {
        if (originalTmpdir === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = originalTmpdir;
        await fs.rm(base, { recursive: true, force: true });
      }
    });

    it('ENOENT on a non-upload path keeps the bare not-found text', async () => {
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: path.join(tmpDir, 'plain-missing.txt') },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.error).toBe(`File not found: ${path.join(tmpDir, 'plain-missing.txt')}`);
      }
    });

    it('reads a file under the per-data-dir uploads root without extra permission or slot blocks', async () => {
      const uploadDir = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME, 'uuid-live');
      const uploadFile = path.join(uploadDir, 'contract-clause3.md');
      await fs.mkdir(uploadDir, { recursive: true });
      await fs.writeFile(uploadFile, 'Clause 3: Net 30 payment terms', 'utf-8');
      try {
        expect(evaluateToolSlotDataDirAccess('Read', { file_path: uploadFile }, tmpDir)).toEqual({ allowed: true });
        expect(readArgumentsRequirePermission('Read', { file_path: uploadFile }, { workingDirectory: tmpDir })).toBe(false);
        const classifier = new PermissionClassifier({ enableLlm: false });
        const decision = await classifier.classify('Read', { file_path: uploadFile }, {
          workingDirectory: tmpDir,
          permissionLevel: 'read',
        });
        expect(decision.decision).toBe('approve');

        const handler = await readModule.createHandler();
        const result = await handler.execute({ file_path: uploadFile }, makeCtx({ workingDir: tmpDir }), allowAll);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output).toContain('Clause 3: Net 30 payment terms');
        }
      } finally {
        await fs.rm(uploadDir, { recursive: true, force: true });
      }
    });

    it('ENOENT on the per-data-dir uploads root yields UploadExpired (both text and binary)', async () => {
      const missingText = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME, 'uuid-gone', 'notes.md');
      const missingPdf = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME, 'uuid-gone', 'contract.pdf');
      const handler = await readModule.createHandler();

      for (const target of [missingText, missingPdf]) {
        const result = await handler.execute({ file_path: target }, makeCtx(), allowAll);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('ENOENT');
          expect(result.meta?.hostReason).toMatchObject({ code: HostReasonCode.UploadExpired });
        }
      }
    });

    it('ENOENT on an expired chat-upload image yields UploadExpired, not the image hint', async () => {
      const missing = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME, 'uuid-gone', 'photo.png');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: missing }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.meta?.hostReason).toMatchObject({ code: HostReasonCode.UploadExpired });
      }
    });

    it('ENOENT on a missing sales.csv under the per-data-dir uploads root returns the full UploadExpired sentence and zh/en user copy', async () => {
      const missingCsv = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME, randomUUID(), 'sales.csv');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: missingCsv }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('Expected Read to fail with ENOENT');
      }
      expect(result.code).toBe('ENOENT');
      expect(result.error).toBe(
        `File not found: ${missingCsv}（该文件是聊天上传的副本，已失效——请直接告诉用户：附件已失效，请重新拖入）`,
      );
      const hostReason = result.meta?.hostReason;
      expect(isHostReasonPayload(hostReason)).toBe(true);
      if (!isHostReasonPayload(hostReason)) {
        throw new Error('Expected structured hostReason payload');
      }
      expect(hostReason.code).toBe(HostReasonCode.UploadExpired);
      expect(resolveHostReasonCopy(hostReason, zh)).toEqual({
        summary: '这个上传的文件已过期，读取不了',
        detail: '请重新上传该文件。',
        structured: true,
      });
      expect(resolveHostReasonCopy(hostReason, en)).toEqual({
        summary: 'This uploaded file has expired and cannot be read',
        detail: 'Please upload the file again.',
        structured: true,
      });
    });

    it('ENOENT on a missing sales.csv outside upload roots returns bare File not found without hostReason or expired copy', async () => {
      const missingCsv = path.join(tmpDir, 'sales.csv');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: missingCsv }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('Expected Read to fail with ENOENT');
      }
      expect(result.code).toBe('ENOENT');
      expect(result.error).toBe(`File not found: ${missingCsv}`);
      expect(result.meta?.hostReason).toBeUndefined();
      expect(result.error).not.toContain('附件已失效');
    });

    it.each(['missing.PNG', 'missing.mp4', 'missing.wav'])('reports missing media before format hints for %s', async name => {
      const file = path.join(tmpDir, name);
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result).toMatchObject({ ok: false, code: 'ENOENT', error: `File not found: ${file}` });
    });

    it('rejects .xlsx with redirect hint', async () => {
      const file = path.join(tmpDir, 'data.xlsx');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx({ requestToolNames: ['Read', 'read_xlsx'] }), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('read_xlsx');
      }
    });

    it('rejects .pdf with redirect hint', async () => {
      const file = path.join(tmpDir, 'doc.pdf');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx({ requestToolNames: ['Read', 'read_pdf'] }), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('read_pdf');
        expect(result.error).toContain('call it before you answer; do not stop at this refusal');
        expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
      }
    });

    it('reads slide text only, without registering an editable text version', async () => {
      const { default: JSZip } = await import('jszip');
      const file = path.join(tmpDir, 'sample.pptx');
      const zip = new JSZip();
      zip.file('ppt/presentation.xml', '<p:presentation/>');
      zip.file('ppt/slides/slide2.xml', '<a:t>甲&amp;乙</a:t>');
      zip.file('ppt/notesSlides/notesSlide2.xml', '<a:t>private note</a:t>');
      const data = await zip.generateAsync({ type: 'nodebuffer' });
      await fs.writeFile(file, data);
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok && result.output).toContain('甲&乙');
      expect(result.ok && result.output).not.toContain('private note');
      expect(await fs.readFile(file)).toEqual(data);
    });

    it('rejects .pptx without naming a fake text reader', async () => {
      const file = path.join(tmpDir, 'deck.pptx');
      const handler = await readModule.createHandler();
      const result = await handler.execute({ file_path: file }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
        expect(result.error).toContain('no text reader for .pptx is available here; tell the user plainly.');
        expect(result.error).toContain("If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user's language and do not quote this message or name tools.");
        expect(result.error).not.toContain('read_file 不支持此格式');
        expect(result.error).not.toMatch(/Use \S+ tool instead/);
      }
    });

    it('redirects a >=300KB PNG to a short hint instead of returning binary garbage as text', async () => {
      const file = path.join(tmpDir, 'screenshot.png');
      const body = Buffer.alloc(320 * 1024);
      for (let i = 0; i < body.length; i++) body[i] = (i * 131 + 7) & 0xff;
      await fs.writeFile(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), body]));
      const requestTools: RequestToolShape[] = [
        { name: readModule.schema.name, description: readModule.schema.description, inputSchema: readModule.schema.inputSchema },
        { name: imageAnalyzeSchema.name, description: imageAnalyzeSchema.description, inputSchema: imageAnalyzeSchema.inputSchema },
      ];
      const requestToolNames = requestTools.map((tool) => tool.name);
      const handler = await readModule.createHandler();
      for (const name of ['screenshot.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.webp', 'a.bmp']) {
        const target = path.join(tmpDir, name);
        if (name !== 'screenshot.png') await fs.copyFile(file, target);
        const result = await handler.execute({ file_path: target }, makeCtx({ requestToolNames }), allowAll);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
          expect(result.error.length).toBeLessThan(1024);
          expect(result.error).toBe(
            `This is an image, not text. To understand a picture use image_analyze. If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user's language and do not quote this message or name tools.\nPath: ${target}`,
          );
        }
      }
    });

    it('includes the browser_action clause without ToolSearch when both image_analyze and browser_action are listed', async () => {
      const target = path.join(tmpDir, 'webpage-shot.png');
      await fs.writeFile(target, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0xfe)]));
      const handler = await readModule.createHandler();
      for (const requestToolNames of [
        ['Read', 'image_analyze', 'browser_action'],
        ['Read', 'image_analyze', 'browser_action', 'ToolSearch'],
      ]) {
        const result = await handler.execute({ file_path: target }, makeCtx({ requestToolNames }), allowAll);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
          expect(result.error).toBe(
            `This is an image, not text. For what is on a web page use browser_action get_content / get_dom_snapshot; to understand a picture use image_analyze. If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user's language and do not quote this message or name tools.\nPath: ${target}`,
          );
          expect(result.error).not.toContain('ToolSearch');
          expect(result.error).not.toContain('select:image_analyze');
        }
      }
    });

    it('omits ToolSearch and browser_action when image_analyze and ToolSearch are listed without browser_action', async () => {
      const target = path.join(tmpDir, 'toolsearch-only.png');
      await fs.writeFile(target, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0xfe)]));
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: target },
        makeCtx({ requestToolNames: ['Read', 'image_analyze', 'ToolSearch'] }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
        expect(result.error).toBe(
          `This is an image, not text. To understand a picture use image_analyze. If an alternative is named above, call it before you answer; do not stop at this refusal. When you reply, restate in the user's language and do not quote this message or name tools.\nPath: ${target}`,
        );
        expect(result.error).not.toContain('ToolSearch');
        expect(result.error).not.toContain('browser_action');
        expect(result.error).not.toContain('select:image_analyze');
      }
    });

    it('keeps the ToolSearch pointer for a not-yet-loaded image_analyze when ToolSearch is in the request list', async () => {
      const target = path.join(tmpDir, 'local-photo.png');
      await fs.writeFile(target, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0xfe)]));
      const requestTools: RequestToolShape[] = [
        { name: readModule.schema.name, description: readModule.schema.description, inputSchema: readModule.schema.inputSchema },
        { name: toolSearchSchema.name, description: toolSearchSchema.description, inputSchema: toolSearchSchema.inputSchema },
      ];
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: target },
        makeCtx({ requestToolNames: requestTools.map((tool) => tool.name) }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('already in the conversation');
        expect(result.error).toContain('load image_analyze first with ToolSearch select:image_analyze.');
        for (const absent of ['browser_action', 'get_content', 'get_dom_snapshot']) {
          expect(result.error).not.toContain(absent);
        }
      }
    });

    it('omits removed tool names from image refusal when image_analyze is filtered out of requestToolNames or unknown', async () => {
      const pngBytes = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(256, 0xfe),
      ]);
      const fullTools: RequestToolShape[] = [
        { name: readModule.schema.name, description: readModule.schema.description, inputSchema: readModule.schema.inputSchema },
        { name: imageAnalyzeSchema.name, description: imageAnalyzeSchema.description, inputSchema: imageAnalyzeSchema.inputSchema },
      ];
      const postPreflightTools = fullTools.filter((tool) => tool.name !== 'image_analyze');
      const handler = await readModule.createHandler();

      for (const name of ['dialog.png', 'dialog-noext', 'dialog-renamed.txt']) {
        const target = path.join(tmpDir, name);
        await fs.writeFile(target, pngBytes);
        for (const ctxOverrides of [
          // Post-preflight request list lacks image_analyze even though foreground allowedToolNames still includes it.
          { allowedToolNames: fullTools.map((t) => t.name), requestToolNames: postPreflightTools.map((t) => t.name) },
          // Unknown request tool list (omitted).
          {},
        ]) {
          const result = await handler.execute({ file_path: target }, makeCtx(ctxOverrides), allowAll);
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.code).toBe('BINARY_FILE_NOT_TEXT');
            expect(result.error).toContain('This is an image, not text.');
            expect(result.error).toContain('already in the conversation');
            expect(result.error).toContain(target);
            for (const forbidden of ['image_analyze', 'ToolSearch', 'select:image_analyze', 'browser_action', 'get_content', 'get_dom_snapshot']) {
              expect(result.error).not.toContain(forbidden);
            }
          }
        }
      }
    });

    it('resolves relative paths against workingDir', async () => {
      const file = path.join(tmpDir, 'rel.txt');
      await fs.writeFile(file, 'relative content', 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: 'rel.txt' },
        makeCtx({ workingDir: tmpDir }),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('relative content');
      }
    });
  });

  it('always returns file content on repeated reads and keeps stale-edit evidence across forgetShownRanges', async () => {
    const file = path.join(tmpDir, 'repeat.txt');
    await fs.writeFile(file, 'alpha\nbeta\ngamma');
    const handler = await readModule.createHandler();
    const read = (extra: Record<string, unknown> = {}) => handler.execute({ file_path: file, ...extra }, makeCtx(), allowAll);
    await read();
    // 同范围重复读必须仍返回正文（PTC 程序化调用直接消费返回值，不能拿到回执）
    const repeated = await read({ offset: 2, limit: 1 });
    expect(repeated).toMatchObject({ ok: true, output: expect.stringContaining('beta') });
    expect(repeated.meta).not.toMatchObject({ deduplicated: true });
    fileReadTracker.forgetShownRanges();
    const kept = fileReadTracker.getReadRecord(file, 'test-session:test-agent');
    expect(kept?.digest).toBeDefined();
    expect(kept?.shownRange).toBeUndefined();
    expect(await read()).toMatchObject({ output: expect.stringContaining('alpha') });
  });


  describe('embedded param compatibility', () => {
    it('parses "file offset=N limit=N" format', async () => {
      const file = path.join(tmpDir, 'embed.txt');
      const content = Array.from({ length: 50 }, (_, i) => `L${i + 1}`).join('\n');
      await fs.writeFile(file, content, 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: `${file} offset=5 limit=2` },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('5\tL5');
        expect(result.output).toContain('6\tL6');
        expect(result.output).toContain('[Read incomplete] Showed lines 5-6 (2 lines).');
        expect(result.output).toContain('44 lines remain unread and were not returned.');
        expect(result.output).toContain('Continue with Read offset=7');
      }
    });

    it('parses "file lines 3-5" format', async () => {
      const file = path.join(tmpDir, 'lines.txt');
      const content = Array.from({ length: 10 }, (_, i) => `R${i + 1}`).join('\n');
      await fs.writeFile(file, content, 'utf-8');

      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: `${file} lines 3-5` },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('3\tR3');
        expect(result.output).toContain('5\tR5');
        expect(result.output).not.toContain('6\tR6');
      }
    });
  });

  describe('progress events', () => {
    it('emits starting and completing stages on success', async () => {
      const file = path.join(tmpDir, 'p.txt');
      await fs.writeFile(file, 'ok', 'utf-8');

      const events: string[] = [];
      const handler = await readModule.createHandler();
      const result = await handler.execute(
        { file_path: file },
        makeCtx(),
        allowAll,
        (p) => events.push(p.stage),
      );
      expect(result.ok).toBe(true);
      expect(events).toContain('starting');
      expect(events).toContain('completing');
    });
  });
});
