import { expect, it, vi } from 'vitest';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { getSessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

type Face = { allowedToolNames?: string[]; foregroundToolFace?: boolean };

export function foregroundPageCases(baseUrl: () => string, mockRun: ReturnType<typeof vi.fn>, config: () => Face) {
  it.each([
    ['What is the date of publication on https://example.com?', 'https://example.com'],
    ['What is the name of the author of https://example.com?', 'https://example.com'],
    ['看看 https://example.com 的标题和第一段', 'https://example.com'],
    ['What is the first paragraph of https://example.com?', 'https://example.com'],
    ['请问 https://example.com/的士服务 的标题是什么？', 'https://example.com/的士服务'],
    ['Please use web_fetch to tell me the title of https://example.com.', 'https://example.com'],
  ])('Web and desktop bind the complete page URL for %s', async (prompt, url) => {
    mockRun.mockResolvedValueOnce(undefined);
    const response = await fetch(`${baseUrl()}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, sessionId: 'web-page' }),
    });
    await response.text();
    expect(response.ok).toBe(true);
    const desktop = withSessionCommandCenterBrain(undefined, prompt);
    const outbound = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
      '<title>Page title</title><p>First paragraph.</p><p>Published 2026-12-20 by Alex Example</p>', { headers: { 'content-type': 'text/html' } },
    ));
    vi.stubGlobal('fetch', outbound);
    try {
      for (const [sessionId, face] of [['web-page', config()], ['desktop-page', desktop]] as const) {
        expect(face.foregroundToolFace).toBe(true);
        expect(face.allowedToolNames).toEqual([...getTextForegroundToolNames(), 'web_fetch']);
        const executor = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission: async () => true });
        executor.setAuditEnabled(false);
        const read = (target: string) => executor.execute('web_fetch', { url: target, prompt }, {
          sessionId, foregroundUserPrompt: prompt, foregroundToolFace: face.foregroundToolFace,
          allowedToolNames: face.allowedToolNames,
        });
        const replacement = url === 'https://example.com' ? url + '/other' : 'https://example.com/';
        expect((await read(replacement)).error).toBe('FOREGROUND_PAGE_MISMATCH');
        expect(outbound).not.toHaveBeenCalled();
        const result = await read(url);
        expect(result).toMatchObject({ success: true, output: expect.stringContaining('Title: Page title') });
        expect(result.output).toContain('First paragraph.');
        expect(result.output).toContain('Published 2026-12-20 by Alex Example');
        expect(outbound).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ redirect: 'manual' }));
        outbound.mockClear();
        expect(getSessionCommandCenter().list(sessionId)).toHaveLength(0);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
}
