import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runInAppArtifactPreviewHealth } from '../../../../../src/host/agent/runtime/browser/inAppArtifactPreviewHealth';
import { browserPool, getBrowserService } from '../../../../../src/host/services/infra/browserPool';
import {
  clearManagedBrowserCookiesViaService,
  importBrowserProfileCookiesViaService,
} from '../../../../../src/host/services/infra/browser/managedBrowserCookieImport';
import { enforceBrowserCaptchaTakeoverGate } from '../../../../../src/host/tools/vision/browserCaptchaGate';
import { typeSecret } from '../../../../../src/host/tools/vision/browserSecretRefGuard';
import { executeSmartAction } from '../../../../../src/host/tools/vision/computerUseSmartBrowserActions';
import type { BrowserCookieImportRequest } from '../../../../../src/shared/contract/desktop';

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  return `http://127.0.0.1:${address.port}`;
}

function nonDataCount(value: unknown): number {
  if (typeof value === 'function') return 1;
  if (!value || typeof value !== 'object') return 0;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return 1;
  return Object.values(value).reduce<number>((sum, child) => sum + nonDataCount(child), 0);
}

describe('managed browser session commands in Chromium', () => {
  const agentId = randomUUID();
  const browserService = getBrowserService(agentId);
  const artifact = path.join(tmpdir(), agentId, 'index.html');
  const inside = path.join(path.dirname(artifact), 'inside.txt');
  const token = randomUUID();
  const rewritten: string[] = [];
  const raw: string[] = [];
  let origin: string;
  let otherOrigin: string;
  let tabId: string;
  const other = createServer((req, res) => {
    raw.push(req.url ?? '');
    res.end();
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', origin);
    if (url.pathname === '/api/health/detail') {
      res.end(JSON.stringify({ status: 'ok', serverRoot: tmpdir() }));
    } else if (url.pathname === '/api/workspace/file') {
      const file = url.searchParams.get('path') ?? '';
      if (url.searchParams.get('token') !== token) return res.writeHead(403).end();
      if (file !== artifact) {
        rewritten.push(file);
        res.end();
        return;
      }
      // Chromium collapses literal ../ before routing. The encoded slash also
      // exercises the final filesystem containment check after URL decoding.
      res.setHeader('Content-Type', 'text/html');
      res.end(`<main>Preview</main>
        <img src="inside.txt"><img src="../outside.txt"><img src="/absolute.txt">
        <img src="${otherOrigin}/api/workspace/foreign.txt"><img src="..%2Foutside.txt">`);
    } else if (url.pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>Fixture</title><h1>Verify you are human</h1><input id="field">');
    } else {
      raw.push(url.pathname);
      res.end();
    }
  });

  beforeAll(async () => {
    otherOrigin = await listen(other);
    origin = await listen(server);
    await browserService.launch({ provider: 'playwright-bundled', mode: 'headless', profileMode: 'isolated' });
    tabId = await browserService.newTab(origin);
  }, 30000);

  afterAll(async () => {
    try {
      await browserPool.releaseAgent(agentId);
    } finally {
      server.close();
      other.close();
    }
  });

  it('exchanges only plain requests and results and confines preview rewrites', async () => {
    const dispatch = vi.spyOn(browserService, 'dispatchSessionCommand');
    try {
      const located = await executeSmartAction({ action: 'locate_element', selector: '#field' }, agentId);
      expect(located.metadata?.box).toBeDefined();
      const gate = await enforceBrowserCaptchaTakeoverGate({ browserService, action: 'click', tabId });
      expect(gate?.metadata?.code).toBe('MANUAL_TAKEOVER_REQUIRED');
      expect(await browserService.dispatchSessionCommand({ op: 'liveTabUrl', tabId })).toBe(`${origin}/`);
      const applied = await browserService.dispatchSessionCommand({
        op: 'applyCookies',
        cookies: [{
          domain: '127.0.0.1', name: 'fixture', value: randomUUID(), path: '/',
          expires: -1, httpOnly: true, secure: false, sameSite: 'Lax',
        }],
      });
      expect(applied.cookieCount).toBe(1);
      expect((await clearManagedBrowserCookiesViaService(browserService)).cookieCount).toBe(0);
      const preview = await runInAppArtifactPreviewHealth(artifact, {
        browserService, webServerBaseUrl: origin, webServerToken: token,
        viewports: [{ name: 'mobile', width: 390, height: 780 }],
      });
      expect(preview.route).toBe('in-app-browser');
      const ops = dispatch.mock.calls.map(([request]) => request.op);
      expect(ops).toEqual(['smartAction', 'readChallengeSignals', 'liveTabUrl', 'applyCookies', 'clearCookies', 'isolatedPreviewDiagnostics']);
      let invalid = 0;
      for (const [index, [request]] of dispatch.mock.calls.entries()) {
        const result = await dispatch.mock.results[index].value;
        if (request.op === 'readChallengeSignals') expect(result).toMatchObject({ headings: ['Verify you are human'] });
        for (const dto of [request, result]) {
          invalid += nonDataCount(dto);
          expect(structuredClone(dto)).toEqual(dto);
          expect(JSON.parse(JSON.stringify(dto))).toEqual(dto);
        }
      }
      console.info('DTO operations=%s requests=%d results=%d functionsOrPlaywrightObjects=%d', ops.join(','), ops.length, ops.length, invalid);
      expect(invalid).toBe(0);
      const outside = rewritten.filter((file) => file !== inside);
      console.info('preview insideRewrites=%d outsideRewrites=%d', rewritten.length - outside.length, outside.length);
      expect(outside).toHaveLength(0);
      expect(rewritten).toContain(inside);
      expect(raw).toEqual(expect.arrayContaining(['/api/outside.txt', '/absolute.txt', '/api/workspace/foreign.txt', '/api/workspace/..%2Foutside.txt']));
    } finally {
      dispatch.mockRestore();
    }
  }, 30000);

  it('refuses a secret for another origin before typing', async () => {
    const name = 'CODE_AGENT_BROWSER_SECRET_SESSION_TEST';
    vi.stubEnv(name, randomUUID());
    vi.stubEnv(`${name}_ORIGINS`, otherOrigin);
    try {
      const result = await typeSecret({ browserService, tabId, selector: '#field', secretRef: `env:${name}` });
      const value = await browserService.getActiveTab()?.page.inputValue('#field');
      console.info('secret code=%s typedCharacters=%d', result.metadata?.code, value?.length);
      expect(result.metadata?.code).toBe('SECRET_REF_ORIGIN_MISMATCH');
      expect(value).toBe('');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses an unconfirmed import before applying cookies', async () => {
    const dispatch = vi.spyOn(browserService, 'dispatchSessionCommand');
    try {
      const result = await importBrowserProfileCookiesViaService(browserService, {
        source: 'chrome', profileId: 'Default',
      } as BrowserCookieImportRequest);
      const cookies = await browserService.getActiveTab()?.page.context().cookies();
      console.info('import code=%s dispatches=%d contextCookies=%d', result.failureCode, dispatch.mock.calls.length, cookies?.length);
      expect(result.failureCode).toBe('not_confirmed');
      expect(dispatch).not.toHaveBeenCalled();
      expect(cookies).toEqual([]);
    } finally {
      dispatch.mockRestore();
    }
  });
});
