// ============================================================================
// read_pdf (native ToolModule) Tests — P0-6.3 Batch 8
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const accessMock = vi.fn();
const readFileMock = vi.fn();
const statMock = vi.fn();

vi.mock('fs/promises', () => ({
  default: {
    access: (...args: unknown[]) => accessMock(...args),
    readFile: (...args: unknown[]) => readFileMock(...args),
    stat: (...args: unknown[]) => statMock(...args),
  },
  access: (...args: unknown[]) => accessMock(...args),
  readFile: (...args: unknown[]) => readFileMock(...args),
  stat: (...args: unknown[]) => statMock(...args),
}));

const getApiKeyMock = vi.fn();
const getSettingsMock = vi.fn();
const execFileMock = vi.fn();

vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: getApiKeyMock,
    getSettings: getSettingsMock,
  }),
}));

const FREE_VISION = 'meta/muse-ember-1.1:free';
function openRouterSettings(openrouter: Record<string, unknown> | undefined) {
  return { models: { providers: { openrouter } } };
}
const freeVisionOnly = {
  enabled: true,
  models: { [FREE_VISION]: { enabled: true, supportsVision: true, capabilities: ['general', 'vision'] } },
};

vi.mock('node:child_process', () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
}));

import { readPdfModule, pickPdfVisionModel } from '../../../../../src/host/tools/modules/network/readPdf';
import { isDeliverableArtifact } from '../../../../../src/shared/contract/artifactRoleRegistry';
import { collectToolArtifactsFromMetadata } from '../../../../../src/shared/contract/artifactBlob';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: '/work',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await readPdfModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

const fetchMock = vi.fn();

beforeEach(() => {
  accessMock.mockReset();
  readFileMock.mockReset();
  statMock.mockReset();
  getApiKeyMock.mockReset();
  getSettingsMock.mockReset();
  getSettingsMock.mockReturnValue(openRouterSettings(freeVisionOnly));
  execFileMock.mockReset();
  fetchMock.mockReset();

  accessMock.mockResolvedValue(undefined);
  readFileMock.mockResolvedValue(Buffer.from('pdf-data'));
  statMock.mockResolvedValue({ size: 1024 * 1024 });

  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeJsonResponse(payload: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

describe('readPdfModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(readPdfModule.schema.name).toBe('read_pdf');
      expect(readPdfModule.schema.category).toBe('network');
      expect(readPdfModule.schema.permissionLevel).toBe('read');
      expect(readPdfModule.schema.readOnly).toBe(true);
      expect(readPdfModule.schema.allowInPlanMode).toBe(true);
      expect(readPdfModule.schema.inputSchema.required).toEqual(['file_path']);
    });
  });

  describe('validation & errors', () => {
    it('rejects missing file_path', async () => {
      const result = await run({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const result = await run({ file_path: '/abs/file.pdf' }, makeCtx(), denyAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when signal aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const result = await run({ file_path: '/abs/file.pdf' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('returns ENOENT when file missing', async () => {
      const enoent: NodeJS.ErrnoException = new Error('not found');
      enoent.code = 'ENOENT';
      accessMock.mockRejectedValue(enoent);
      const result = await run({ file_path: '/abs/missing.pdf' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ENOENT');
    });

    it('returns UploadExpired hostReason when a chat upload PDF is missing', async () => {
      const os = await import('node:os');
      const path = await import('node:path');
      const { HostReasonCode } = await import('../../../../../src/shared/contract/permission');
      const enoent: NodeJS.ErrnoException = new Error('not found');
      enoent.code = 'ENOENT';
      accessMock.mockRejectedValue(enoent);
      const uploadPdf = path.join(os.tmpdir(), 'code-agent-uploads', 'uuid-pdf', 'contract.pdf');
      const result = await run({ file_path: uploadPdf });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.meta?.hostReason).toMatchObject({ code: HostReasonCode.UploadExpired });
      }
    });

    it('rejects non-pdf extension', async () => {
      const result = await run({ file_path: '/abs/foo.txt' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('INVALID_ARGS');
        expect(result.error).toContain('PDF');
      }
    });
  });

  describe('happy paths', () => {
    it('nested PDF routing dispatches ReadDocument to local selectable text with the exact authorized path', async () => {
      const { readDocumentModule } = await import('../../../../../src/host/tools/modules/network/readDocument');
      const handler = await readDocumentModule.createHandler();
      const args = { file_path: '/uploads/batch/合同/合同.pdf' };
      const text = 'Weekly cleaning, CNY 260 per visit, 15 days written notice';
      getApiKeyMock.mockReturnValue(undefined);
      execFileMock.mockImplementation((_bin, _args, _opts, cb) => cb(null, text));
      const permit = vi.fn(allowAll);
      const result = await handler.execute(args, makeCtx(), permit);
      expect(permit).toHaveBeenCalledWith('ReadDocument', args);
      expect(execFileMock.mock.calls[0][1]).toEqual(['-layout', args.file_path, '-']);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).toContain(text);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('uses direct OpenRouter when api key present', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      execFileMock.mockImplementation((
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout?: string) => void,
      ) => {
        cb(new Error('should not extract when vision is configured'));
      });
      fetchMock.mockResolvedValue(
        makeJsonResponse({ choices: [{ message: { content: 'PDF summary' } }] }),
      );
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, options] = fetchMock.mock.calls[0];
      expect((options.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-key');
      expect(execFileMock).not.toHaveBeenCalled();
      if (result.ok) {
        expect(result.output).toContain('PDF summary');
        expect(result.output).toContain('视觉模型');
        expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe('PDF summary');
        expect(result.meta).toMatchObject({ processingMethod: 'vision', fileName: 'doc.pdf', visionModel: expect.any(String) });
        expect(result.meta?.artifact).toMatchObject({
          kind: 'document',
          role: 'material',
          sourceTool: 'read_pdf',
          path: '/abs/doc.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024 * 1024,
          metadata: {
            processingMethod: 'vision',
            fileSizeMB: 1,
          },
        });
        // The PDF it read is input: never offered as this turn's draft / publishable output.
        expect(collectToolArtifactsFromMetadata(result.meta).filter(isDeliverableArtifact)).toEqual([]);
      }
    });

    it('extracts selectable text when OpenRouter is not configured', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      execFileMock.mockImplementation((...args: unknown[]) => {
        const cb = args.find((value) => typeof value === 'function') as
          ((err: Error | null, stdout?: string, stderr?: string) => void);
        cb(null, 'DocBench selectable body', '');
      });
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(execFileMock).toHaveBeenCalled();
      const opts = execFileMock.mock.calls[0].find((value: unknown) =>
        Boolean(value) && typeof value === 'object' && 'timeout' in (value as object),
      ) as { timeout: number; signal: AbortSignal };
      expect(opts.timeout).toBeGreaterThan(0);
      expect(opts.signal).toBeInstanceOf(AbortSignal);
      if (result.ok) {
        expect(result.output).toContain('DocBench selectable body');
        expect(result.output).toContain('本地文本抽取');
        // No page break from pdftotext means the pages cannot be checked, so the text is not called complete.
        expect(result.output).toContain('说明: 以下是从文档中提取的文本。');
        expect(result.output).not.toContain('无需再次提取');
        expect(result.output).not.toContain('prompt');
        expect(result.meta).toMatchObject({ processingMethod: 'text', fileName: 'doc.pdf', allPagesHaveText: false });
        expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe('DocBench selectable body');
        expect(result.meta).not.toHaveProperty('visionModel');
      }
    });

    it('states the page count from pdftotext page breaks so the text needs no shell check', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      const pages = '第一页正文\n\f第二页正文\n\f';
      execFileMock.mockImplementation((...args: unknown[]) => {
        const cb = args.find((value) => typeof value === 'function') as
          ((err: Error | null, stdout?: string, stderr?: string) => void);
        cb(null, pages, '');
      });
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('页数: 2\n');
        expect(result.output).toContain('说明: 以下是全部 2 页中可选中的所有文字，再次提取也不会多出内容，无需核对页数；图片（如扫描件）里的文字不在其中。');
        // Only selectable text is promised, never the whole document.
        expect(result.output).not.toMatch(/完整文本|全文/);
        expect(result.output).not.toContain('以下是从文档中提取的全部文本');
        expect(result.meta).toMatchObject({ processingMethod: 'text', pageCount: 2, allPagesHaveText: true });
        expect(result.meta).not.toHaveProperty('textlessPages');
        expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe(pages);
      }
    });

    it('names pages without a text layer instead of calling the text complete', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      const pages = '第一页正文\n\f  \n\f第三页正文\n\f';
      execFileMock.mockImplementation((...args: unknown[]) => {
        const cb = args.find((value) => typeof value === 'function') as
          ((err: Error | null, stdout?: string, stderr?: string) => void);
        cb(null, pages, '');
      });
      const result = await run({ file_path: '/abs/scan.pdf' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('页数: 3\n');
        expect(result.output).toContain('说明: 第 2 页没有可提取的文字（可能是扫描图片），以下文本不含这些页的内容。');
        expect(result.output).not.toContain('完整文本');
        expect(result.output).not.toContain('无需再次提取');
        expect(result.meta).toMatchObject({ pageCount: 3, allPagesHaveText: false, textlessPages: [2] });
        expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe(pages);
      }
    });

    it('returns ABORTED when pdftotext is cancelled mid-extract', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      const ctrl = new AbortController();
      execFileMock.mockImplementation((
        _bin: string,
        _args: string[],
        opts: { signal?: AbortSignal },
        cb: (err: Error | null, stdout?: string) => void,
      ) => {
        opts.signal?.addEventListener('abort', () => {
          cb(Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' }));
        });
      });
      const pending = run({ file_path: '/abs/doc.pdf' }, makeCtx({ abortSignal: ctrl.signal }));
      await vi.waitFor(() => expect(execFileMock).toHaveBeenCalled());
      ctrl.abort();
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ABORTED');
        expect(result.error).toBe('aborted');
      }
      expect(execFileMock).toHaveBeenCalledTimes(1);
    });

    it('surfaces pdftotext password errors instead of telling the user to install poppler', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      const ctx = makeCtx();
      execFileMock.mockImplementation((
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout?: string) => void,
      ) => {
        cb(Object.assign(new Error('Command Line Error: Incorrect password'), { code: 1 as unknown as string }));
      });
      const result = await run({ file_path: '/abs/doc.pdf' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('Incorrect password');
        expect(result.error).not.toContain('brew install poppler');
      }
      expect(ctx.logger.warn).toHaveBeenCalled();
    });

    it('returns TIMEOUT when pdftotext is killed by the extract timeout', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      execFileMock.mockImplementation((
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout?: string) => void,
      ) => {
        cb(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }));
      });
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('TIMEOUT');
        expect(result.error).toContain('timed out');
      }
      expect(execFileMock).toHaveBeenCalledTimes(1);
    });

    it('returns a configuration error when OpenRouter is missing and text extract is empty', async () => {
      getApiKeyMock.mockReturnValue(undefined);
      execFileMock.mockImplementation((
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout?: string) => void,
      ) => {
        cb(new Error('ENOENT'));
      });
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      if (!result.ok) {
        expect(result.error).toContain('支持 PDF/文件输入的视觉模型配置');
        expect(result.error).toContain('OPENROUTER_API_KEY');
        expect(result.error).toContain('当前版本可识别的配置');
        expect(result.error).toContain('pdftotext');
        expect(result.error).toContain('poppler');
      }
    });

    it('returns the direct OpenRouter failure instead of using a cloud proxy fallback', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      execFileMock.mockImplementation((_bin, _args, _opts, cb) => cb(new Error('cannot extract text')));
      fetchMock
        .mockResolvedValueOnce(makeJsonResponse({ error: 'rate limited' }, false))
        .mockResolvedValueOnce(
          makeJsonResponse({ choices: [{ message: { content: 'fallback summary' } }] }),
        );
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('OpenRouter');
    });

    it('passes custom prompt to model request', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      fetchMock.mockResolvedValue(
        makeJsonResponse({ choices: [{ message: { content: 'ok' } }] }),
      );
      await run({ file_path: '/abs/doc.pdf', prompt: 'Just summarize page 1' });
      const [, options] = fetchMock.mock.calls[0];
      const body = JSON.parse(options.body as string);
      expect(body.messages[0].content[0].text).toBe('Just summarize page 1');
    });

    it('returns error when both providers fail', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      execFileMock.mockImplementation((_bin, _args, _opts, cb) => cb(new Error('cannot extract text')));
      fetchMock.mockResolvedValue(makeJsonResponse({ error: 'down' }, false));
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('NETWORK_ERROR');
        expect(result.error).toContain('PDF 解析失败');
      }
    });

    it('wraps fetch network errors as NETWORK_ERROR', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      execFileMock.mockImplementation((_bin, _args, _opts, cb) => cb(new Error('cannot extract text')));
      fetchMock.mockRejectedValue(new Error('socket hang up'));
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('NETWORK_ERROR');
    });
  });

  describe('vision recovery', () => {
    const body = '{"error":{"message":"This model is unavailable for free.","code":404}}';
    const text = 'Contract terms\n\f \n\f';
    const file_path = '/uploads/batch/contract.pdf';

    beforeEach(() => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      execFileMock.mockImplementation((_bin, _args, _options, cb) => cb(null, text));
    });

    it.each(['read_pdf', 'ReadDocument'])('recovers a 404 through %s', async (tool) => {
      fetchMock.mockResolvedValue(new Response(body, { status: 404 }));
      const { readDocumentModule } = await import('../../../../../src/host/tools/modules/network/readDocument');
      const handler = await (tool === 'read_pdf' ? readPdfModule : readDocumentModule).createHandler();
      const ctx = makeCtx();
      const progress = vi.fn();
      const result = await handler.execute({ file_path }, ctx, allowAll, progress);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.meta).toMatchObject({ processingMethod: 'text', pageCount: 2, textlessPages: [2] });
      expect(result.meta).not.toHaveProperty('visionModel');
      expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe(text);
      expect(result.output).toContain('the text below was extracted locally');
      expect(result.output).not.toContain(body);
      expect(result.output).not.toContain('没有启用');
      expect(JSON.stringify(progress.mock.calls)).not.toContain('没有启用');
      expect(execFileMock.mock.calls[0][1]).toEqual(['-layout', file_path, '-']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ctx.logger.warn).toHaveBeenCalledExactlyOnceWith('PDF vision failed; local text was used', { model: FREE_VISION, status: 404 });
    });

    it.each([
      ['rejected fetch', async () => { throw new TypeError('network down'); }, 'TypeError'],
      ['empty choices', async () => new Response('{"choices":[]}'), 'EmptyVisionContentError'],
      ['whitespace content', async () => new Response('{"choices":[{"message":{"content":" "}}]}'), 'EmptyVisionContentError'],
      ['non-JSON body', async () => new Response('<html>'), 'SyntaxError'],
    ] as const)('recovers from %s', async (_label, respond, errorName) => {
      fetchMock.mockImplementation(respond);
      const ctx = makeCtx();
      const result = await run({ file_path }, ctx);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.meta?.processingMethod).toBe('text');
      expect(result.meta).not.toHaveProperty('visionModel');
      expect(result.output.slice(result.meta?.sourceTextOffset as number)).toBe(text);
      expect(result.output).not.toMatch(/没有启用|network down|<html>/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ctx.logger.warn).toHaveBeenCalledExactlyOnceWith('PDF vision failed; local text was used', { model: FREE_VISION, errorName });
    });

    it('does not start local extraction after aborting vision', async () => {
      const ctrl = new AbortController();
      fetchMock.mockImplementation(async () => {
        ctrl.abort();
        return new Response(body, { status: 404 });
      });
      expect(await run({ file_path }, makeCtx({ abortSignal: ctrl.signal }))).toMatchObject({ ok: false, code: 'ABORTED' });
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('does not start local extraction when the file disappears during vision', async () => {
      fetchMock.mockImplementation(async () => {
        accessMock.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
        return new Response(body, { status: 404 });
      });
      expect(await run({ file_path })).toMatchObject({ ok: false, code: 'ENOENT' });
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('cancels the HTTP error stream before extracting local text', async () => {
      const cancel = vi.fn();
      const stream = new ReadableStream({ cancel });
      fetchMock.mockResolvedValue(new Response(stream, { status: 502 }));
      execFileMock.mockImplementation((_bin, _args, _options, cb) => {
        expect(cancel).toHaveBeenCalledTimes(1);
        cb(null, text);
      });
      expect(await run({ file_path })).toMatchObject({ ok: true });
    });

    it('reports both failures without setup instructions', async () => {
      fetchMock.mockResolvedValue(new Response(body, { status: 404 }));
      execFileMock.mockImplementation((_bin, _args, _options, cb) => cb(null, '\f'));
      const result = await run({ file_path });
      expect(result).toMatchObject({ ok: false, code: 'NETWORK_ERROR' });
      if (result.ok) return;
      expect(result.error).toContain('PDF 解析失败: OpenRouter 404');
      expect(result.error).toContain('empty text');
      expect(result.error).not.toMatch(/OPENROUTER_API_KEY|brew install|unavailable for free/);
    });
  });

  describe('model choice (no silent paid calls)', () => {
    const PAID_CATALOG_IDS = [
      'google/gemini-3-flash-preview', 'google/gemini-3-pro-preview', 'google/gemma-3n-e2b-it:free',
      'anthropic/claude-opus-4.5', 'anthropic/claude-sonnet-4.5', 'anthropic/claude-haiku-4.5',
      'openai/gpt-5.2', 'openai/gpt-5.2-codex', 'meta-llama/llama-3.3-70b-instruct:free',
      'meta-llama/llama-4-maverick', 'deepseek/deepseek-v3.2', 'deepseek/deepseek-r1-0528:free',
    ];

    it('falls back to local text when the key exists but no OpenRouter vision model is enabled', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      getSettingsMock.mockReturnValue(openRouterSettings({ enabled: false }));
      execFileMock.mockImplementation((
        _bin: string, _args: string[], _opts: unknown,
        cb: (err: Error | null, stdout?: string) => void,
      ) => cb(null, 'local text'));
      const result = await run({ file_path: '/abs/doc.pdf' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).toContain('本地文本抽取');
    });

    it('uses the enabled free vision model with the free cloudflare-ai parser', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      fetchMock.mockResolvedValue(makeJsonResponse({ choices: [{ message: { content: 'ok' } }] }));
      const result = await run({ file_path: '/abs/doc.pdf' });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(body.model).toBe(FREE_VISION);
      expect(body.plugins).toEqual([{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }]);
      if (result.ok) expect(result.output).toContain(FREE_VISION);
    });

    it('prefers a :free vision model over an enabled paid one', () => {
      expect(pickPdfVisionModel({
        enabled: true,
        models: {
          'paid/vision': { enabled: true, supportsVision: true },
          [FREE_VISION]: { enabled: true, supportsVision: true },
        },
      } as never)).toBe(FREE_VISION);
    });

    it('never picks catalog models the user switched off', () => {
      const off = Object.fromEntries(PAID_CATALOG_IDS.map((id) => [id, { enabled: false }]));
      expect(pickPdfVisionModel({ enabled: true, models: off } as never)).toBeNull();
      expect(pickPdfVisionModel({
        enabled: true,
        models: { ...off, 'nvidia/nemotron-3-ultra-550b-a55b:free': { enabled: true, supportsVision: false } },
      } as never)).toBeNull();
    });
  });

  describe('onProgress', () => {
    it('emits starting progress', async () => {
      getApiKeyMock.mockReturnValue('sk-test-key');
      fetchMock.mockResolvedValue(
        makeJsonResponse({ choices: [{ message: { content: 'ok' } }] }),
      );
      const onProgress = vi.fn();
      await run({ file_path: '/abs/doc.pdf' }, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});
