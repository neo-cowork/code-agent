import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CanUseToolFn,
  Logger,
  ToolContext,
} from '../../../../../src/host/protocol/tools';

const { fetchDocumentMock } = vi.hoisted(() => ({
  fetchDocumentMock: vi.fn(),
}));

vi.mock('../../../../../src/host/tools/web/fetchDocument', () => ({
  fetchDocument: (...args: unknown[]) => fetchDocumentMock(...args),
}));

const { extractHtmlTitleMock, smartHtmlToTextMock, smartTruncateMock, buildExtractionPromptMock } = vi.hoisted(() => ({
  extractHtmlTitleMock: vi.fn(),
  smartHtmlToTextMock: vi.fn(),
  smartTruncateMock: vi.fn(),
  buildExtractionPromptMock: vi.fn(),
}));

vi.mock('../../../../../src/host/tools/web/htmlUtils', () => ({
  extractHtmlTitle: (...args: unknown[]) => extractHtmlTitleMock(...args),
  smartHtmlToText: (...args: unknown[]) => smartHtmlToTextMock(...args),
  smartTruncate: (...args: unknown[]) => smartTruncateMock(...args),
  buildExtractionPrompt: (...args: unknown[]) => buildExtractionPromptMock(...args),
}));

const { executeHttpRequestMock } = vi.hoisted(() => ({
  executeHttpRequestMock: vi.fn(),
}));

vi.mock('../../../../../src/host/tools/modules/network/httpRequest', () => ({
  executeHttpRequest: (...args: unknown[]) => executeHttpRequestMock(...args),
}));

import { webFetchUnifiedSchema } from '../../../../../src/host/tools/modules/network/webFetchUnified.schema';
import { webFetchModule } from '../../../../../src/host/tools/modules/network/webFetch';
import { webFetchUnifiedModule } from '../../../../../src/host/tools/modules/network/webFetchUnified';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(): ToolContext {
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchDocumentMock.mockResolvedValue({
    content: '# hello web',
    contentType: 'text/markdown',
    finalUrl: 'https://example.com/docs',
    crossDomainRedirect: false,
    statusCode: 200,
    fromCache: false,
  });
  extractHtmlTitleMock.mockReturnValue(null);
  smartHtmlToTextMock.mockReturnValue('hello html');
  smartTruncateMock.mockImplementation((content: string) => content);
  buildExtractionPromptMock.mockReturnValue('extract prompt');
  executeHttpRequestMock.mockResolvedValue({
    ok: true,
    output: 'HTTP 200 OK\n\n--- Response Body ---\n{"ok":true}',
    meta: {
      status: 200,
      statusText: 'OK',
      duration: 12,
      url: 'https://api.example.com/data',
      method: 'GET',
      contentType: 'application/json',
    },
  });
});

describe('webFetchUnifiedModule', () => {
  it('requires only url in the model-visible schema and defaults action to fetch', () => {
    expect(webFetchUnifiedSchema.inputSchema.required).toEqual(['url']);
    expect(webFetchUnifiedSchema.description).toContain('"action": "fetch"');
    expect(webFetchUnifiedSchema.description).toContain('default action');
  });

  it('rejects missing url before asking for network permission', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute({ action: 'request' }, makeCtx(), canUseTool);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('url');
    }
    expect(canUseTool).not.toHaveBeenCalled();
  });

  it('rejects fetch without a prompt before asking for network permission', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute(
      { action: 'fetch', url: 'https://example.com' },
      makeCtx(),
      canUseTool,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('prompt');
    }
    expect(canUseTool).not.toHaveBeenCalled();
  });

  it('returns at once when the user stops while the page is still being read or summarised', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();
    const never = () => new Promise<never>(() => undefined);

    // The chat reads pages through the older entry; stopping a reply has to work there too.
    const chatEntry = await webFetchModule.createHandler();
    const chatStop = new AbortController();
    fetchDocumentMock.mockImplementationOnce(never);
    const chatReading = chatEntry.execute(
      { url: 'https://example.com/chat', prompt: 'extract' },
      { ...makeCtx(), abortSignal: chatStop.signal },
      canUseTool,
    );
    await vi.waitFor(() => expect(fetchDocumentMock).toHaveBeenCalledWith('https://example.com/chat'));
    chatStop.abort();
    await expect(chatReading).resolves.toMatchObject({ ok: false, code: 'ABORTED' });

    // Zhihu is a site we add retry advice for; a stop must not be dressed up as a blocked page.
    for (const url of ['https://example.com/docs', 'https://zhuanlan.zhihu.com/p/1']) {
      const controller = new AbortController();
      fetchDocumentMock.mockImplementationOnce(never);
      const reading = handler.execute({ url, prompt: 'extract' }, { ...makeCtx(), abortSignal: controller.signal }, canUseTool);
      await vi.waitFor(() => expect(fetchDocumentMock).toHaveBeenCalledWith(url));
      controller.abort();
      await expect(reading).resolves.toEqual({ ok: false, error: 'aborted', code: 'ABORTED' });
    }

    const controller = new AbortController();
    const modelCallback = vi.fn(never);
    smartHtmlToTextMock.mockReturnValue('a long page');
    fetchDocumentMock.mockResolvedValueOnce({ content: '<p>a long page</p>', contentType: 'text/html', finalUrl: 'https://example.com/', statusCode: 200 });
    const summarising = handler.execute(
      { url: 'https://example.com/', prompt: 'extract' },
      { ...makeCtx(), abortSignal: controller.signal, modelCallback },
      canUseTool,
    );
    await vi.waitFor(() => expect(modelCallback).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(summarising).resolves.toEqual({ ok: false, error: 'aborted', code: 'ABORTED' });
  });

  it('does not start a paid summary for a page that arrives after the stop', async () => {
    const controller = new AbortController();
    const modelCallback = vi.fn(async () => 'x'.repeat(80));
    let deliver!: (doc: unknown) => void;
    fetchDocumentMock.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve; }));
    const handler = await webFetchUnifiedModule.createHandler();
    const reading = handler.execute(
      { url: 'https://example.com/', prompt: 'extract' },
      { ...makeCtx(), abortSignal: controller.signal, modelCallback },
      vi.fn(async () => ({ allow: true })) as CanUseToolFn,
    );
    await vi.waitFor(() => expect(fetchDocumentMock).toHaveBeenCalled());
    controller.abort();
    await reading;

    deliver({ content: '<p>late</p>', contentType: 'text/html', finalUrl: 'https://example.com/', statusCode: 200 });
    await vi.waitFor(() => expect(smartTruncateMock).toHaveBeenCalled());
    expect(modelCallback).not.toHaveBeenCalled();
  });

  it('adds unified artifact metadata for successful fetches', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute(
      { action: 'fetch', url: 'https://example.com/docs', prompt: 'extract' },
      makeCtx(),
      canUseTool,
    );

    expect(result.ok).toBe(true);
    expect(fetchDocumentMock).toHaveBeenCalledWith('https://example.com/docs');
    if (result.ok) {
      expect(result.output).toContain('Fetched content from: https://example.com/docs');
      expect(result.meta).toMatchObject({
        finalUrl: 'https://example.com/docs',
        requestedUrl: 'https://example.com/docs',
        statusCode: 200,
        contentType: 'text/markdown',
        extractionMode: 'markdown',
      });
      expect(result.meta?.artifact).toMatchObject({
        kind: 'web',
        sourceTool: 'WebFetch',
        url: 'https://example.com/docs',
        mimeType: 'text/markdown',
        metadata: expect.objectContaining({
          action: 'fetch',
          finalUrl: 'https://example.com/docs',
          statusCode: 200,
        }),
      });
      expect(result.meta?.artifact).toHaveProperty('artifactId');
    }
  });

  it('defaults missing action to fetch for url+prompt calls', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute(
      { url: 'https://example.com/docs', prompt: 'extract' },
      makeCtx(),
      canUseTool,
    );

    expect(result.ok).toBe(true);
    expect(fetchDocumentMock).toHaveBeenCalledWith('https://example.com/docs');
    if (result.ok) {
      expect(result.meta?.artifact).toMatchObject({
        kind: 'web',
        sourceTool: 'WebFetch',
        metadata: expect.objectContaining({
          action: 'fetch',
        }),
      });
    }
  });

  it('uses model extraction for HTML fetches when modelCallback is present', async () => {
    fetchDocumentMock.mockResolvedValue({
      content: '<main>Hello</main>',
      contentType: 'text/html',
      finalUrl: 'https://example.com/page',
      crossDomainRedirect: false,
      statusCode: 200,
      fromCache: false,
    });
    const ctx = {
      ...makeCtx(),
      modelCallback: vi.fn(async () => 'extracted answer with enough detail to pass the fallback guard'),
    } as ToolContext;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute(
      { action: 'fetch', url: 'https://example.com/page', prompt: 'extract' },
      ctx,
      async () => ({ allow: true }),
    );

    expect(result.ok).toBe(true);
    expect(smartHtmlToTextMock).toHaveBeenCalledWith('<main>Hello</main>', 'https://example.com/page');
    expect(ctx.modelCallback).toHaveBeenCalledWith('extract prompt');
    if (result.ok) {
      expect(result.output).toContain('extracted answer');
      expect(result.meta?.usedModel).toBe(true);
      expect(result.meta?.extractionMode).toBe('html');
    }
  });

  it('delegates request action to native http_request and adds web artifact', async () => {
    const canUseTool = vi.fn(async () => ({ allow: true })) as CanUseToolFn;
    const handler = await webFetchUnifiedModule.createHandler();

    const result = await handler.execute(
      { action: 'request', url: 'https://api.example.com/data' },
      makeCtx(),
      canUseTool,
    );

    expect(result.ok).toBe(true);
    expect(executeHttpRequestMock).toHaveBeenCalledTimes(1);
    if (result.ok) {
      expect(result.meta?.artifact).toMatchObject({
        kind: 'web',
        sourceTool: 'WebFetch',
        url: 'https://api.example.com/data',
        mimeType: 'application/http',
        metadata: expect.objectContaining({
          action: 'request',
          status: 200,
          method: 'GET',
        }),
      });
    }
  });
});
