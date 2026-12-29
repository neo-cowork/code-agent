import { HTTP_MAX_RESPONSE_SIZE } from '../../../src/shared/constants';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { clearFetchCache, fetchDocument, fetchNativeDocument } from '../../../src/host/tools/web/fetchDocument';
import { scrapeWithFirecrawl } from '../../../src/host/tools/web/firecrawlClient';

vi.mock('../../../src/host/tools/web/firecrawlClient', () => ({ scrapeWithFirecrawl: vi.fn() }));
vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({ generateBashDescription: async () => null }));

const url = 'https://example.com/article?q=one';
const prompt = 'What is the title of ' + url;
const face = withSessionCommandCenterBrain(undefined, prompt);
const outbound = vi.fn<typeof fetch>();
function dispatch(target: string, foregroundUserPrompt = prompt, name = 'web_fetch') {
  vi.stubGlobal('fetch', outbound);
  const executor = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission: async () => true });
  executor.setAuditEnabled(false);
  return executor.execute(name, { url: target, prompt: 'Title?', ...(name === 'WebFetch' ? { action: 'request', method: 'POST' } : {}) }, {
    sessionId: 'foreground-page', foregroundToolFace: true, allowedToolNames: face.allowedToolNames, foregroundUserPrompt,
  });
}

afterEach(() => {
  clearFetchCache();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('foreground page host dispatch', () => {
  it.each([
    ['What is the date of publication on https://example.com?', '2026-12-20'],
    ['What is the name of the author of https://example.com?', 'Alex Example'],
  ])('binds the requested metadata to the current page for %s', async (question, field) => {
    const target = 'https://example.com';
    outbound.mockResolvedValue(new Response('<p>Published 2026-12-20 by Alex Example</p>', {
      headers: { 'content-type': 'text/html' },
    }));
    expect((await dispatch(target + '/other', question)).error).toBe('FOREGROUND_PAGE_MISMATCH');
    expect(outbound).not.toHaveBeenCalled();
    expect(await dispatch(target, question)).toMatchObject({ success: true, output: expect.stringContaining(field) });
    expect(outbound).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({ redirect: 'manual' }));
    expect(scrapeWithFirecrawl).not.toHaveBeenCalled();
  });

  it.each([
    'https://example.com 的标题是什么？', '请问 https://example.com 的标题是什么？',
    '读一下https://example.com的标题是什么？', '请问https://example.com的标题是什么？',
    'Could you please tell me the title of https://example.com?', 'look at https://example.com and tell me the title',
  ])(
    'reads only the supplied page for %s', async (question) => {
      outbound.mockResolvedValue(new Response('<title>Example Domain</title>', { headers: { 'content-type': 'text/html' } }));
      expect((await dispatch('https://example.com/other', question)).error).toBe('FOREGROUND_PAGE_MISMATCH');
      expect(outbound).not.toHaveBeenCalled();
      expect(await dispatch('https://example.com', question)).toMatchObject({
        success: true, output: expect.stringContaining('Title: Example Domain'),
      });
      expect(outbound).toHaveBeenCalledExactlyOnceWith('https://example.com', expect.objectContaining({ redirect: 'manual' }));
      expect(scrapeWithFirecrawl).not.toHaveBeenCalled();
    },
  );

  it.each(['https://other.example/article?q=one', 'https://example.com/other?q=one', 'https://example.com/article?q=two'])(
    'rejects changed target before outbound work %s', async (target) => {
      outbound.mockResolvedValue(new Response('wrong'));
      const result = await dispatch(target);
      expect(result.error).toBe('FOREGROUND_PAGE_MISMATCH');
      expect(outbound).not.toHaveBeenCalled();
      expect(scrapeWithFirecrawl).not.toHaveBeenCalled();
    },
  );

  it.each([
    'https://example.co中文', 'https://example.co中文.中国:8443', 'https://example.co中文.中2:8443',
    'https://example.co中文.中国:8443/article',
  ])('rejects a shortened host for the full IDN %s', async (target) => {
    const question = 'What is the title of ' + target + '?';
    outbound.mockResolvedValue(new Response('<title>Example Domain</title>', { headers: { 'content-type': 'text/html' } }));
    expect((await dispatch('https://example.co/', question)).error).toBe('FOREGROUND_PAGE_MISMATCH');
    expect(outbound).not.toHaveBeenCalled();
    const canonical = new URL(target).href;
    expect((await dispatch(canonical, question)).success).toBe(true);
    expect(outbound).toHaveBeenCalledExactlyOnceWith(canonical, expect.objectContaining({ redirect: 'manual' }));
  });

  it('keeps Chinese path and query text and question marks inside a query', async () => {
    const target = 'https://example.com/文章?text=标题是什么?';
    const question = '请问 ' + target + ' 的标题是什么？';
    expect((await dispatch(target.slice(0, -1), question)).error).toBe('FOREGROUND_PAGE_MISMATCH');
    expect(outbound).not.toHaveBeenCalled();
    outbound.mockResolvedValue(new Response('Article'));
    expect((await dispatch(target, question)).success).toBe(true);
    expect(outbound).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({ redirect: 'manual' }));
  });

  it.each([
    '不要联网，解释 https://example.com/article?q=one 中的 q 参数是什么',
    'Without going online, what does the query in https://example.com/article?q=one mean?',
  ])('does not fetch the exact URL when the user asks to stay offline: %s', async (question) => {
    outbound.mockResolvedValue(new Response('wrong'));
    expect((await dispatch(url, question)).error).toBe('FOREGROUND_PAGE_MISMATCH');
    expect(outbound).not.toHaveBeenCalled();
    expect(scrapeWithFirecrawl).not.toHaveBeenCalled();
  });

  it('requires a current request even with a stale allowlist', async () => {
    expect((await dispatch(url, 'Read the link above')).success).toBe(false);
    expect(outbound).not.toHaveBeenCalled();
  });

  it.each(['WebFetch', 'http_request', 'Browser', 'Bash'])('denies %s including unified request/POST', async (name) => {
    expect((await dispatch(url, prompt, name)).success).toBe(false);
    expect(outbound).not.toHaveBeenCalled();
  });

  it('ignores cached third-party content and reads the checked native page', async () => {
    vi.stubGlobal('fetch', outbound);
    vi.mocked(scrapeWithFirecrawl).mockResolvedValueOnce({
      ok: true, contentType: 'text/markdown', markdown: 'stale', finalUrl: url, statusCode: 200, credentialMode: 'keyless',
    });
    expect((await fetchDocument(url)).content).toBe('stale');
    outbound.mockResolvedValue(new Response('<title>Fresh</title><p>example</p>', { headers: { 'content-type': 'text/html' } }));
    expect(await dispatch(url)).toMatchObject({ success: true, output: expect.stringContaining('Title: Fresh') });
    expect(outbound).toHaveBeenCalledTimes(1);
    expect(scrapeWithFirecrawl).toHaveBeenCalledTimes(1);
  });

  it.each(['http://localhost/', 'http://192.168.0.1/'])('blocks initial and redirected %s', async (privateUrl) => {
    vi.stubGlobal('fetch', outbound);
    await expect(fetchNativeDocument(privateUrl)).rejects.toThrow('blocked');
    expect(outbound).not.toHaveBeenCalled();
    outbound.mockResolvedValue(new Response(null, { status: 302, headers: { location: privateUrl } }));
    expect((await dispatch(url)).success).toBe(false);
    expect(outbound).toHaveBeenCalledTimes(1);
    expect(outbound).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'manual' }));
  });

  it.each(['application/pdf', 'application/zip', 'image/png', 'application/octet-stream', ''])(
    'cancels non-page bodies without returning their contents (%s)', async (type) => {
      const cancel = vi.fn();
      const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); controller.close(); }, cancel });
      outbound.mockResolvedValue(new Response(body, { headers: { 'content-type': type } }));
      expect(await dispatch(url)).toMatchObject({
        success: false, error: 'I could not read this page. Would you like me to open it in the background?',
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(outbound).toHaveBeenCalledOnce();
    },
  );

  it('stops oversized streamed text even with a misleading length', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<title>Partial</title>'));
        controller.enqueue(new Uint8Array(HTTP_MAX_RESPONSE_SIZE));
        controller.close();
      },
    });
    outbound.mockResolvedValue(new Response(body, { headers: { 'content-type': 'Text/HTML', 'content-length': '1' } }));
    const result = await dispatch(url);
    expect(result.success).toBe(false);
    expect(result.error).toContain('open it in the background?');
    expect(result.output ?? '').not.toContain('Partial');
  });

  it.each([
    [503, 'The site is having a temporary problem, so I could not read this page.'], [401, 'This page requires sign-in.'],
    [404, 'This page does not exist at that address.'], [403, 'I could not read this page.'],
  ] as const)(
    'offers background without guessing on HTTP %s', async (status, reason) => {
      outbound.mockImplementation(async () => new Response('<title>Invented</title>', { status }));
      const result = await dispatch(url);
      expect(result.success).toBe(false);
      expect(result.metadata?.foregroundSignInRequired === true).toBe(status === 401);
      expect(result.error).toBe(reason + ' Would you like me to open it in the background?');
      expect(result.output ?? '').not.toContain('Invented');
      expect(outbound).toHaveBeenCalled();
    }, 15000,
  );

  it('treats a sign-in-only page as sign-in without returning its text', async () => {
    outbound.mockResolvedValue(new Response('<title>Members</title><form><input type="password" name="pw"></form>', {
      headers: { 'content-type': 'text/html' },
    }));
    const result = await dispatch(url);
    expect(result).toMatchObject({ success: false, error: 'This page requires sign-in. Would you like me to open it in the background?' });
    expect(result.metadata?.foregroundSignInRequired).toBe(true);
    expect(result.output ?? '').not.toContain('Members');
  });
});
